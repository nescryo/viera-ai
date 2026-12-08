import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { GUEST_USER_ID } from '../services/authService';
import * as memoryStorage from '../services/memory/memoryStorageService';
import * as memorySync from '../services/memory/memorySyncService';
import {
  containsSensitiveSecret,
  reconcileMemoryOperations,
} from '../services/memory/memoryReconciler';
import {
  DEFAULT_MEMORY_SETTINGS,
  MAX_MEMORY_ITEM_CHARS,
  type MemoryMutationBatch,
  type MemoryOperation,
  type MemorySettings,
  type SavedMemoryCategory,
  type SavedMemoryItem,
} from '../services/memory/memoryTypes';

const PUSH_DEBOUNCE_MS = 2000;

function normalizeForDupCheck(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeManualContent(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (collapsed.length <= MAX_MEMORY_ITEM_CHARS) return collapsed;
  let end = MAX_MEMORY_ITEM_CHARS;
  const lastCode = collapsed.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return collapsed.slice(0, end).trimEnd();
}

/**
 * Saved Memories state, CRUD, undo rollback, and opt-in Supabase cloud sync for the active user and character.
 * Persists the user's full cross-character collection in localStorage while exposing the active character's view.
 */
export function useSavedMemories(
  userId: string | undefined,
  characterId: string,
  cloudSyncEnabled: boolean = false,
  onSyncError?: (error: unknown) => void
) {
  const [allMemories, setAllMemories] = useState<SavedMemoryItem[]>([]);
  const [settings, setSettings] = useState<MemorySettings>(() => ({ ...DEFAULT_MEMORY_SETTINGS }));

  // Always-current snapshot so async post-turn callbacks and Undo never operate on stale closures
  const allMemoriesRef = useRef<SavedMemoryItem[]>([]);
  useEffect(() => {
    allMemoriesRef.current = allMemories;
  }, [allMemories]);

  // Load persisted memories & settings when active user changes
  useEffect(() => {
    if (userId) {
      const loaded = memoryStorage.getSavedMemories(userId);
      allMemoriesRef.current = loaded;
      setAllMemories(loaded);
      setSettings(memoryStorage.getMemorySettings(userId));
    } else {
      allMemoriesRef.current = [];
      setAllMemories([]);
      setSettings({ ...DEFAULT_MEMORY_SETTINGS });
    }
  }, [userId]);

  const memories = useMemo(
    () =>
      allMemories
        .filter((item) => item.characterId === characterId)
        .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt),
    [allMemories, characterId]
  );

  // --- Cloud sync (opt-in, signed-in users only) ---
  const syncActive = Boolean(userId) && userId !== GUEST_USER_ID && cloudSyncEnabled;
  const onSyncErrorRef = useRef(onSyncError);
  useEffect(() => {
    onSyncErrorRef.current = onSyncError;
  }, [onSyncError]);

  // Last `updatedAt` known to be on the server, per memory ID
  const pushedAtRef = useRef(new Map<string, number>());
  // Pushing waits for the initial pull so stale local data never overwrites newer remote data
  const [pulledUserId, setPulledUserId] = useState<string | null>(null);

  const commitAllMemories = useCallback(
    (next: SavedMemoryItem[]) => {
      if (!userId) return;
      memoryStorage.saveSavedMemories(userId, next);
      allMemoriesRef.current = next;
      setAllMemories(next);
    },
    [userId]
  );

  const updateSettings = useCallback(
    (patch: Partial<MemorySettings>) => {
      setSettings((prev) => {
        const next: MemorySettings = { ...prev, ...patch };
        if (userId) {
          memoryStorage.saveMemorySettings(userId, next);
        }
        return next;
      });
    },
    [userId]
  );

  const addMemory = useCallback(
    (content: string, category: SavedMemoryCategory): boolean => {
      if (!userId || !characterId) return false;
      const result = reconcileMemoryOperations(
        allMemoriesRef.current,
        characterId,
        [{ op: 'add', content, category }],
        { source: 'manual' }
      );
      if (!result.batch) return false;
      commitAllMemories(result.nextAllItems);
      return true;
    },
    [userId, characterId, commitAllMemories]
  );

  const editMemory = useCallback(
    (id: string, content: string, category: SavedMemoryCategory): boolean => {
      if (!userId || !characterId) return false;
      const current = allMemoriesRef.current;
      const existing = current.find(
        (item) => item.id === id && item.characterId === characterId
      );
      if (!existing) return false;

      const normalized = normalizeManualContent(content);
      if (!normalized || containsSensitiveSecret(normalized)) return false;

      // No-op save: keep existing item and close editor cleanly
      if (existing.content === normalized && existing.category === category) {
        return true;
      }

      // Prevent editing into an exact duplicate of another memory for the same character
      const candidateKey = normalizeForDupCheck(normalized);
      const duplicatesAnother = current.some(
        (item) =>
          item.characterId === characterId &&
          item.id !== id &&
          normalizeForDupCheck(item.content) === candidateKey
      );
      if (duplicatesAnother) return false;

      const result = reconcileMemoryOperations(
        current,
        characterId,
        [{ op: 'update', id, content: normalized, category }],
        { source: 'manual' }
      );
      if (!result.batch) return false;
      commitAllMemories(result.nextAllItems);
      return true;
    },
    [userId, characterId, commitAllMemories]
  );

  const deleteMemory = useCallback(
    (id: string) => {
      if (!userId) return;
      const current = allMemoriesRef.current;
      if (!current.some((item) => item.id === id)) return;
      if (userId !== GUEST_USER_ID) {
        memorySync.addMemoryTombstones(userId, [id]);
      }
      const next = current.filter((item) => item.id !== id);
      commitAllMemories(next);
    },
    [userId, commitAllMemories]
  );

  const clearCharacterMemories = useCallback(() => {
    if (!userId || !characterId) return;
    const current = allMemoriesRef.current;
    const removedIds = current
      .filter((item) => item.characterId === characterId)
      .map((item) => item.id);
    if (removedIds.length === 0) return;
    if (userId !== GUEST_USER_ID) {
      memorySync.addMemoryTombstones(userId, removedIds);
    }
    const next = current.filter((item) => item.characterId !== characterId);
    commitAllMemories(next);
  }, [userId, characterId, commitAllMemories]);

  const applyExtractedOperations = useCallback(
    (ops: readonly MemoryOperation[], sessionId?: string): MemoryMutationBatch | null => {
      if (!userId || !characterId || ops.length === 0) return null;
      const result = reconcileMemoryOperations(allMemoriesRef.current, characterId, ops, {
        source: 'auto',
        sourceSessionId: sessionId,
      });
      if (!result.batch) return null;
      if (userId !== GUEST_USER_ID && result.batch.deletedIds.length > 0) {
        memorySync.addMemoryTombstones(
          userId,
          result.batch.deletedIds,
          result.batch.timestamp
        );
      }
      commitAllMemories(result.nextAllItems);
      return result.batch;
    },
    [userId, characterId, commitAllMemories]
  );

  const undoMutationBatch = useCallback(
    (batch: MemoryMutationBatch) => {
      if (!userId) return;
      const revertedIds = new Set<string>(batch.deletedIds);
      for (const op of batch.appliedOps) {
        if (op.op === 'update') {
          revertedIds.add(op.id);
        }
      }
      const undoTimestamp = Math.max(Date.now(), batch.timestamp + 1);
      const restored = batch.previousItems.map((item) =>
        revertedIds.has(item.id)
          ? { ...item, updatedAt: Math.max(item.updatedAt, undoTimestamp) }
          : { ...item }
      );
      const restoredIds = new Set(restored.map((item) => item.id));

      if (userId !== GUEST_USER_ID) {
        // Cancel any pending cloud tombstones for memories that Undo just restored
        if (batch.deletedIds.length > 0) {
          memorySync.clearMemoryTombstones(userId, batch.deletedIds);
        }

        // Force restored items (previously deleted or updated) to re-push with bumped updatedAt
        for (const id of revertedIds) {
          pushedAtRef.current.delete(id);
        }

        // If any newly added items from this batch had already been pushed before Undo, tombstone them remotely
        const addedAlreadyPushed = allMemoriesRef.current
          .filter((item) => !restoredIds.has(item.id) && pushedAtRef.current.has(item.id))
          .map((item) => item.id);
        if (addedAlreadyPushed.length > 0) {
          memorySync.addMemoryTombstones(userId, addedAlreadyPushed, undoTimestamp);
        }
      }

      commitAllMemories(restored);
    },
    [userId, commitAllMemories]
  );

  // Pull remote saved memories on sign-in / sync enable
  useEffect(() => {
    pushedAtRef.current = new Map();
    if (!syncActive || !userId) return;
    let cancelled = false;

    memorySync
      .fetchRemoteMemories(userId)
      .then((remote) => {
        if (cancelled) return;
        const local = memoryStorage.getSavedMemories(userId);
        const tombstones = memorySync.getMemoryTombstones(userId);
        const merged = memorySync.mergeMemories(local, remote, tombstones);
        const staleTombstones = memorySync.findStaleTombstonesToClear(remote, tombstones);
        if (Object.keys(staleTombstones).length > 0) {
          memorySync.clearMemoryTombstonesUpTo(userId, staleTombstones);
        }
        for (const row of remote) {
          if (row.deleted_at === null) {
            pushedAtRef.current.set(row.id, Number(row.updated_at));
          }
        }
        memoryStorage.saveSavedMemories(userId, merged);
        allMemoriesRef.current = merged;
        setAllMemories(merged);
        setPulledUserId(userId);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.warn('[Viera Memory Sync] Could not load saved memories from the cloud.', error);
        onSyncErrorRef.current?.(error);
      });

    return () => {
      cancelled = true;
      setPulledUserId(null);
    };
  }, [syncActive, userId]);

  // Debounced push of changed memories and pending tombstones after initial pull completes
  useEffect(() => {
    if (!syncActive || !userId || pulledUserId !== userId) return;
    const timer = window.setTimeout(() => {
      const changed = memorySync.selectMemoriesToPush(
        memoryStorage.getSavedMemories(userId),
        pushedAtRef.current
      );
      const tombstones = memorySync.getMemoryTombstones(userId);
      if (changed.length === 0 && Object.keys(tombstones).length === 0) return;

      const targetPushedAt = pushedAtRef.current;

      memorySync
        .pushMemoryChanges(userId, changed, tombstones)
        .then(() => {
          memorySync.clearMemoryTombstonesUpTo(userId, tombstones);
          if (pushedAtRef.current !== targetPushedAt) return;

          for (const item of changed) {
            if (tombstones[item.id] !== undefined && tombstones[item.id] >= item.updatedAt) {
              targetPushedAt.delete(item.id);
            } else {
              targetPushedAt.set(item.id, item.updatedAt);
            }
          }
        })
        .catch((error: unknown) => {
          if (pushedAtRef.current !== targetPushedAt) return;
          console.warn('[Viera Memory Sync] Could not save memories to the cloud.', error);
          onSyncErrorRef.current?.(error);
        });
    }, PUSH_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [syncActive, userId, pulledUserId, allMemories]);

  return {
    memories,
    allMemories,
    settings,
    updateSettings,
    addMemory,
    editMemory,
    deleteMemory,
    clearCharacterMemories,
    applyExtractedOperations,
    undoMutationBatch,
  };
}
