import { getSupabaseClient } from '../authService';
import { normalizeMemoryCategory } from './memoryReconciler';
import type { SavedMemoryItem, SavedMemorySource } from './memoryTypes';

const TABLE = 'saved_memories';

/** A row of the `saved_memories` table in Supabase. */
export interface RemoteSavedMemoryRow {
  id: string;
  character_id: string;
  content: string;
  category: string;
  source: string;
  source_session_id: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

/** Memory IDs deleted on this device and not yet sent to Supabase, mapped to the deletion time. */
export type MemoryTombstones = Record<string, number>;

function getMemoryTombstonesKey(userId: string): string {
  return `viera_memory_sync_tombstones_${userId}`;
}

/** Convert a local saved memory item to a Supabase row. */
export function memoryToRow(item: SavedMemoryItem): RemoteSavedMemoryRow {
  return {
    id: item.id,
    character_id: item.characterId,
    content: item.content,
    category: item.category,
    source: item.source,
    source_session_id: item.sourceSessionId ?? null,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
    deleted_at: null,
  };
}

/** Build a deletion row. Content is blanked so deleted memories do not stay on the server. */
export function tombstoneMemoryRow(id: string, deletedAt: number): RemoteSavedMemoryRow {
  return {
    id,
    character_id: '',
    content: '',
    category: 'profile',
    source: 'manual',
    source_session_id: null,
    created_at: deletedAt,
    updated_at: deletedAt,
    deleted_at: deletedAt,
  };
}

/** Convert a Supabase row back to a local saved memory item. */
export function rowToMemory(row: RemoteSavedMemoryRow): SavedMemoryItem {
  const source: SavedMemorySource = row.source === 'auto' ? 'auto' : 'manual';
  const item: SavedMemoryItem = {
    id: row.id,
    characterId: row.character_id,
    content: row.content,
    category: normalizeMemoryCategory(row.category),
    source,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
  if (row.source_session_id !== null && row.source_session_id.length > 0) {
    item.sourceSessionId = row.source_session_id;
  }
  return item;
}

/**
 * Merge local memories with Supabase rows. For each memory, the newer `updatedAt` wins.
 * A deletion (local tombstone or remote `deleted_at`) wins unless the memory was edited after it.
 * Local objects are returned unchanged when local wins, so callers can detect changes by identity.
 * The result is sorted newest-updated first.
 */
export function mergeMemories(
  local: SavedMemoryItem[],
  remote: RemoteSavedMemoryRow[],
  tombstones: MemoryTombstones
): SavedMemoryItem[] {
  const remoteById = new Map(remote.map((r) => [r.id, r]));
  const localIds = new Set(local.map((item) => item.id));
  const merged = new Map<string, SavedMemoryItem>();

  for (const item of local) {
    const row = remoteById.get(item.id);
    if (!row) {
      merged.set(item.id, item);
    } else if (row.deleted_at !== null) {
      if (item.updatedAt > Number(row.deleted_at)) {
        merged.set(item.id, item);
      }
    } else {
      merged.set(item.id, Number(row.updated_at) > item.updatedAt ? rowToMemory(row) : item);
    }
  }

  for (const row of remote) {
    if (merged.has(row.id) || row.deleted_at !== null) continue;
    if (localIds.has(row.id)) continue;
    const deletedAt = tombstones[row.id];
    if (deletedAt !== undefined && deletedAt >= Number(row.updated_at)) continue;
    merged.set(row.id, rowToMemory(row));
  }

  return [...merged.values()].sort(
    (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt
  );
}

/** Read pending local memory deletions. */
export function getMemoryTombstones(userId: string): MemoryTombstones {
  if (!userId) return {};
  try {
    const raw = localStorage.getItem(getMemoryTombstonesKey(userId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' ? (parsed as MemoryTombstones) : {};
  } catch {
    return {};
  }
}

/** Record local memory deletions so they reach Supabase on the next push. */
export function addMemoryTombstones(
  userId: string,
  ids: string[],
  deletedAt: number = Date.now()
): void {
  if (!userId || ids.length === 0) return;
  const tombstones = getMemoryTombstones(userId);
  for (const id of ids) tombstones[id] = deletedAt;
  try {
    localStorage.setItem(getMemoryTombstonesKey(userId), JSON.stringify(tombstones));
  } catch (err) {
    console.warn('[Viera Memory Sync] Could not record deleted memories.', err);
  }
}

/** Forget memory deletions that were sent to Supabase or cancelled by Undo. */
export function clearMemoryTombstones(userId: string, ids: string[]): void {
  if (!userId || ids.length === 0) return;
  const tombstones = getMemoryTombstones(userId);
  for (const id of ids) delete tombstones[id];
  try {
    if (Object.keys(tombstones).length === 0) {
      localStorage.removeItem(getMemoryTombstonesKey(userId));
    } else {
      localStorage.setItem(getMemoryTombstonesKey(userId), JSON.stringify(tombstones));
    }
  } catch {
    // Ignore: tombstones are resent next time.
  }
}

/** Saved memories worth uploading: non-empty content and changed since the last push. */
export function selectMemoriesToPush(
  items: SavedMemoryItem[],
  pushedAt: Map<string, number>
): SavedMemoryItem[] {
  return items.filter(
    (item) => item.content.trim().length > 0 && pushedAt.get(item.id) !== item.updatedAt
  );
}

/** Fetch all of the signed-in user's saved memory rows, including deletions. */
export async function fetchRemoteMemories(userId: string): Promise<RemoteSavedMemoryRow[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from(TABLE)
    .select(
      'id,character_id,content,category,source,source_session_id,created_at,updated_at,deleted_at'
    )
    .eq('user_id', userId);
  if (error) throw error;
  return (data ?? []) as RemoteSavedMemoryRow[];
}

/** Upsert changed saved memories and pending deletions. Row-level security rejects any other `user_id`. */
export async function pushMemoryChanges(
  userId: string,
  items: SavedMemoryItem[],
  tombstones: MemoryTombstones
): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  const rows = [
    ...items.map(memoryToRow),
    ...Object.entries(tombstones).map(([id, deletedAt]) => tombstoneMemoryRow(id, deletedAt)),
  ].map((row) => ({ ...row, user_id: userId }));
  if (rows.length === 0) return;
  const { error } = await supabase.from(TABLE).upsert(rows, { onConflict: 'user_id,id' });
  if (error) throw error;
}
