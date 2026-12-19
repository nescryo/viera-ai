import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_USER_ID } from '../src/services/authService';
import {
  createMemoryId,
  getCharacterMemories,
  getMemorySettings,
  getSavedMemories,
  saveMemorySettings,
  saveSavedMemories,
} from '../src/services/memory/memoryStorageService';
import {
  addMemoryTombstones,
  buildMemoryUpsertRows,
  clearMemoryTombstones,
  clearMemoryTombstonesUpTo,
  findStaleTombstonesToClear,
  getMemoryTombstones,
  memoryToRow,
  mergeMemories,
  rowToMemory,
  selectMemoriesToPush,
  tombstoneMemoryRow,
} from '../src/services/memory/memorySyncService';
import {
  DEFAULT_MEMORY_SETTINGS,
  type SavedMemoryItem,
} from '../src/services/memory/memoryTypes';

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

function memory(
  id: string,
  updatedAt: number,
  overrides: Partial<SavedMemoryItem> = {}
): SavedMemoryItem {
  return {
    id,
    characterId: 'deepseek-chan',
    content: `Memory ${id}`,
    category: 'memory',
    priority: 2,
    source: 'manual',
    createdAt: Number(id) || 100,
    updatedAt,
    ...overrides,
  };
}

describe('memoryToRow / rowToMemory / tombstoneMemoryRow', () => {
  it('round-trips a saved memory with and without sourceSessionId', () => {
    const withSession = memory('10', 200, {
      category: 'memory',
      priority: 3,
      source: 'auto',
      sourceSessionId: 'sess-42',
    });
    expect(rowToMemory(memoryToRow(withSession))).toEqual(withSession);

    const withoutSession = memory('11', 210, { priority: 1 });
    expect(rowToMemory(memoryToRow(withoutSession))).toEqual(withoutSession);

    const legacyRow = { ...memoryToRow(memory('12', 220)) };
    delete legacyRow.priority;
    expect(rowToMemory(legacyRow).priority).toBe(2);
    expect(rowToMemory({ ...legacyRow, priority: 99 }).priority).toBe(2);
  });

  it('blanks content on tombstone rows so deleted memories do not linger remotely', () => {
    const row = tombstoneMemoryRow('mem-9', 9_000);
    expect(row.id).toBe('mem-9');
    expect(row.content).toBe('');
    expect(row.priority).toBe(2);
    expect(row.deleted_at).toBe(9_000);
    expect(row.updated_at).toBe(9_000);
  });
});

describe('mergeMemories', () => {
  it('keeps local-only memories and adds remote-only memories', () => {
    const local = [memory('1', 100)];
    const remote = [memoryToRow(memory('2', 200))];
    const merged = mergeMemories(local, remote, {});
    expect(merged.map((m) => m.id)).toEqual(['2', '1']);
  });

  it('resolves conflicts by LWW updatedAt and preserves local object identity when local wins', () => {
    const localOlder = memory('1', 100, { content: 'old' });
    const remoteNewer = memoryToRow(memory('1', 200, { content: 'new' }));
    expect(mergeMemories([localOlder], [remoteNewer], {})[0].content).toBe('new');

    const localNewer = memory('1', 300, { content: 'local' });
    const remoteOlder = memoryToRow(memory('1', 200, { content: 'remote' }));
    expect(mergeMemories([localNewer], [remoteOlder], {})[0]).toBe(localNewer);
  });

  it('applies remote deletion unless local was edited afterward', () => {
    expect(mergeMemories([memory('1', 100)], [tombstoneMemoryRow('1', 150)], {})).toEqual([]);

    const editedLocal = memory('1', 200);
    expect(mergeMemories([editedLocal], [tombstoneMemoryRow('1', 150)], {})).toEqual([editedLocal]);
  });

  it('applies local tombstone unless remote was edited afterward', () => {
    const remoteOlder = memoryToRow(memory('2', 200));
    expect(mergeMemories([], [remoteOlder], { '2': 250 })).toEqual([]);

    const remoteNewer = memoryToRow(memory('2', 300));
    expect(mergeMemories([], [remoteNewer], { '2': 250 })).toHaveLength(1);
  });
});

describe('selectMemoriesToPush', () => {
  it('skips already-pushed and blank-content items', () => {
    const blank = memory('1', 10, { content: '   ' });
    const unchanged = memory('2', 20);
    const changed = memory('3', 30);
    const pushedAt = new Map([
      ['2', 20],
      ['3', 25],
    ]);

    expect(selectMemoriesToPush([blank, unchanged, changed], pushedAt)).toEqual([changed]);
  });
});

describe('memory tombstones', () => {
  it('adds, reads, and clears tombstones (including Undo cancellation)', () => {
    expect(getMemoryTombstones('u1')).toEqual({});

    addMemoryTombstones('u1', ['m1', 'm2'], 5_000);
    expect(getMemoryTombstones('u1')).toEqual({ m1: 5_000, m2: 5_000 });

    clearMemoryTombstones('u1', ['m1']);
    expect(getMemoryTombstones('u1')).toEqual({ m2: 5_000 });
    expect(storage.has('viera_memory_sync_tombstones_u1')).toBe(true);

    clearMemoryTombstones('u1', ['m2']);
    expect(getMemoryTombstones('u1')).toEqual({});
    expect(storage.has('viera_memory_sync_tombstones_u1')).toBe(false);
  });

  it('identifies stale tombstones superseded by newer remote edits or remote deletions', () => {
    const remote = [
      memoryToRow(memory('edited-newer', 300)),
      memoryToRow(memory('edited-older', 150)),
      tombstoneMemoryRow('deleted-newer', 260),
      tombstoneMemoryRow('deleted-equal', 200),
      tombstoneMemoryRow('deleted-older', 100),
    ];
    const tombstones = {
      'edited-newer': 250,
      'edited-older': 250,
      'deleted-newer': 200,
      'deleted-equal': 200,
      'deleted-older': 200,
      'missing-remote': 200,
    };

    expect(findStaleTombstonesToClear(remote, tombstones)).toEqual({
      'edited-newer': 250,
      'deleted-newer': 200,
      'deleted-equal': 200,
    });
  });

  it('clears only tombstones up to the pushed timestamp and preserves newer deletions', () => {
    addMemoryTombstones('u1', ['m1'], 1_000);
    addMemoryTombstones('u1', ['m2'], 2_000);

    // Simulate m2 being re-deleted at t=3_000 while a push snapshot of { m1: 1_000, m2: 2_000 } was in-flight
    const pushedSnapshot = { m1: 1_000, m2: 2_000 };
    addMemoryTombstones('u1', ['m2'], 3_000);

    clearMemoryTombstonesUpTo('u1', pushedSnapshot);
    expect(getMemoryTombstones('u1')).toEqual({ m2: 3_000 });
  });

  it('deduplicates upsert rows when the same id exists in both items and tombstones', () => {
    const liveNewer = memory('same-1', 500, { content: 'Restored newer' });
    const liveOlder = memory('same-2', 300, { content: 'Stale live' });
    const otherLive = memory('only-live', 400);

    const rows = buildMemoryUpsertRows('user-1', [liveNewer, liveOlder, otherLive], {
      'same-1': 450,
      'same-2': 350,
      'only-tombstone': 600,
    });

    const ids = rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(rows.length);

    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get('same-1')?.deleted_at).toBeNull();
    expect(byId.get('same-1')?.content).toBe('Restored newer');
    expect(byId.get('same-2')?.deleted_at).toBe(350);
    expect(byId.get('same-2')?.content).toBe('');
    expect(byId.get('only-live')?.user_id).toBe('user-1');
    expect(byId.get('only-tombstone')?.deleted_at).toBe(600);
  });
});

describe('memoryStorageService', () => {
  it('persists memories per userId including GUEST_USER_ID and filters by characterId', () => {
    const items = [
      memory('a', 100, { characterId: 'deepseek-chan' }),
      memory('b', 300, { characterId: 'deepseek-chan' }),
      memory('c', 200, { characterId: 'other-char' }),
    ];

    saveSavedMemories(GUEST_USER_ID, items);
    expect(getSavedMemories(GUEST_USER_ID)).toHaveLength(3);
    expect(getSavedMemories('other-user')).toEqual([]);

    const charOnly = getCharacterMemories(GUEST_USER_ID, 'deepseek-chan');
    expect(charOnly.map((m) => m.id)).toEqual(['b', 'a']);
  });

  it('normalizes legacy or invalid stored priorities to normal (2) while preserving valid values', () => {
    const raw = [
      { ...memory('legacy', 100), priority: undefined },
      { ...memory('invalid', 200), priority: 5 },
      memory('high', 300, { priority: 3 }),
      memory('low', 400, { priority: 1 }),
    ];
    storage.set(`viera_saved_memories_${GUEST_USER_ID}`, JSON.stringify(raw));

    const loaded = new Map(getSavedMemories(GUEST_USER_ID).map((m) => [m.id, m.priority]));
    expect(loaded.get('legacy')).toBe(2);
    expect(loaded.get('invalid')).toBe(2);
    expect(loaded.get('high')).toBe(3);
    expect(loaded.get('low')).toBe(1);
  });

  it('defaults and persists per-user memory settings', () => {
    expect(getMemorySettings('u1')).toEqual(DEFAULT_MEMORY_SETTINGS);

    saveMemorySettings('u1', {
      referenceSavedMemories: true,
      autoSaveMemories: false,
      referenceChatHistory: false,
    });
    expect(getMemorySettings('u1')).toEqual({
      referenceSavedMemories: true,
      autoSaveMemories: false,
      referenceChatHistory: false,
    });
    expect(getMemorySettings('u2')).toEqual(DEFAULT_MEMORY_SETTINGS);
  });

  it('creates unique memory IDs', () => {
    const id1 = createMemoryId();
    const id2 = createMemoryId();
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id2);
  });
});
