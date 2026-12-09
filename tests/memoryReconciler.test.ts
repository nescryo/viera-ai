import { describe, expect, it } from 'vitest';
import { estimateTextTokens } from '../src/services/contextBudget';
import {
  buildShortIdMap,
  formatSavedMemoriesForPrompt,
  normalizeMemoryCategory,
  parseMemoryExtractorResponse,
  reconcileMemoryOperations,
  resolveSavedMemoryTokenCap,
  revertMemoryMutationBatch,
  summarizeMutationBatch,
} from '../src/services/memory/memoryReconciler';
import {
  MAX_MEMORY_ITEM_CHARS,
  MAX_MEMORY_OPS_PER_TURN,
  MAX_SAVED_MEMORIES_PER_CHARACTER,
  type SavedMemoryItem,
} from '../src/services/memory/memoryTypes';

function makeMemory(
  id: string,
  content: string,
  overrides: Partial<SavedMemoryItem> = {}
): SavedMemoryItem {
  return {
    id,
    characterId: 'deepseek-chan',
    content,
    category: 'preference',
    source: 'auto',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe('buildShortIdMap', () => {
  it('builds bidirectional m1..mN mappings', () => {
    const items = [makeMemory('uuid-a', 'A'), makeMemory('uuid-b', 'B')];
    const { shortIdToRealId, realIdToShortId } = buildShortIdMap(items);

    expect(shortIdToRealId.get('m1')).toBe('uuid-a');
    expect(shortIdToRealId.get('m2')).toBe('uuid-b');
    expect(realIdToShortId.get('uuid-a')).toBe('m1');
    expect(realIdToShortId.get('uuid-b')).toBe('m2');
  });
});

describe('normalizeMemoryCategory', () => {
  it('accepts canonical categories case-insensitively', () => {
    expect(normalizeMemoryCategory('PROFILE')).toBe('profile');
    expect(normalizeMemoryCategory(' preference ')).toBe('preference');
    expect(normalizeMemoryCategory('project')).toBe('project');
    expect(normalizeMemoryCategory('relationship')).toBe('relationship');
    expect(normalizeMemoryCategory('instruction')).toBe('instruction');
  });

  it('maps common aliases and falls back safely for unknown values', () => {
    expect(normalizeMemoryCategory('hobby')).toBe('preference');
    expect(normalizeMemoryCategory('rule')).toBe('instruction');
    expect(normalizeMemoryCategory('work')).toBe('project');
    expect(normalizeMemoryCategory('nickname')).toBe('relationship');
    expect(normalizeMemoryCategory('completely_unknown')).toBe('profile');
    expect(normalizeMemoryCategory(null)).toBe('profile');
  });
});

describe('parseMemoryExtractorResponse', () => {
  const shortMap = new Map([
    ['m1', 'real-id-1'],
    ['m2', 'real-id-2'],
  ]);

  it('parses fenced JSON inside prose and maps short IDs to real IDs', () => {
    const raw = `Sure, here are the updates:
\`\`\`json
{
  "operations": [
    { "op": "add", "category": "hobby", "content": "Plays acoustic guitar on weekends" },
    { "op": "update", "id": "m1", "content": "Drinks black coffee without sugar" },
    { "op": "delete", "id": "M2" }
  ]
}
\`\`\`
Hope that helps!`;

    expect(parseMemoryExtractorResponse(raw, shortMap)).toEqual([
      { op: 'add', category: 'preference', content: 'Plays acoustic guitar on weekends' },
      { op: 'update', id: 'real-id-1', content: 'Drinks black coffee without sugar' },
      { op: 'delete', id: 'real-id-2' },
    ]);
  });

  it('extracts raw JSON embedded in prose without markdown fences', () => {
    const raw = 'Analysis complete. {"operations":[{"op":"add","category":"unknown","content":"Lives in Bandung"}]} Done.';
    expect(parseMemoryExtractorResponse(raw, shortMap)).toEqual([
      { op: 'add', category: 'profile', content: 'Lives in Bandung' },
    ]);
  });

  it('caps parsed operations at MAX_MEMORY_OPS_PER_TURN', () => {
    const ops = Array.from({ length: MAX_MEMORY_OPS_PER_TURN + 3 }, (_, idx) => ({
      op: 'add',
      category: 'profile',
      content: `Fact number ${idx + 1}`,
    }));
    const parsed = parseMemoryExtractorResponse(JSON.stringify({ operations: ops }), shortMap);
    expect(parsed).toHaveLength(MAX_MEMORY_OPS_PER_TURN);
  });

  it('returns an empty array for malformed or non-JSON responses', () => {
    expect(parseMemoryExtractorResponse('not valid json at all', shortMap)).toEqual([]);
    expect(parseMemoryExtractorResponse('{"other": true}', shortMap)).toEqual([]);
  });

  it('ignores <think> blocks with example JSON and selects the final valid payload', () => {
    const thinkThenEmpty = `<think>
Could emit {"operations":[{"op":"add","category":"profile","content":"Transient draft"}]}
Actually this is just small talk, so emit empty operations.
</think>
{"operations":[]}`;
    expect(parseMemoryExtractorResponse(thinkThenEmpty, shortMap)).toEqual([]);

    const thinkThenFinal = `<think>
Maybe {"operations":[{"op":"add","category":"profile","content":"Wrong example"}]}
Wait, the user actually updated m1.
</think>
\`\`\`jsonc
{"operations":[{"op":"update","id":"m1","content":"Prefers pour-over coffee"}]}
\`\`\``;
    expect(parseMemoryExtractorResponse(thinkThenFinal, shortMap)).toEqual([
      { op: 'update', id: 'real-id-1', content: 'Prefers pour-over coffee' },
    ]);

    const unclosedThink = `<think>
Still deciding on {"operations":[{"op":"add","category":"profile","content":"Never emit"}]}`;
    expect(parseMemoryExtractorResponse(unclosedThink, shortMap)).toEqual([]);
  });

  it('prefers the last valid fenced or balanced operations payload over earlier examples and stray prose arrays', () => {
    const multipleFences = `Example format:
\`\`\`json
{"operations":[{"op":"add","category":"profile","content":"Example only"}]}
\`\`\`
Final output:
\`\`\`json5
{"operations":[{"op":"add","category":"project","content":"Builds Viera with Vite"}]}
\`\`\``;
    expect(parseMemoryExtractorResponse(multipleFences, shortMap)).toEqual([
      { op: 'add', category: 'project', content: 'Builds Viera with Vite' },
    ]);

    const proseWithExamples =
      'In [2026], instead of {"operations":[{"op":"add","category":"profile","content":"Old draft"}]}, return {"operations":[{"op":"add","category":"preference","content":"Prefers dark themes"}]}.';
    expect(parseMemoryExtractorResponse(proseWithExamples, shortMap)).toEqual([
      { op: 'add', category: 'preference', content: 'Prefers dark themes' },
    ]);

    const bareArray = '[{"op":"add","category":"preference","content":"Likes ramen"}]';
    expect(parseMemoryExtractorResponse(bareArray, shortMap)).toEqual([
      { op: 'add', category: 'preference', content: 'Likes ramen' },
    ]);
  });
});

describe('reconcileMemoryOperations', () => {
  it('adds normalized items, truncates over 240 chars, skips empty content, and builds Undo snapshot', () => {
    let idSeq = 0;
    const createId = () => `id-${++idSeq}`;
    const longContent = 'A'.repeat(MAX_MEMORY_ITEM_CHARS + 40);

    const result = reconcileMemoryOperations(
      [],
      'deepseek-chan',
      [
        { op: 'add', category: 'profile', content: '  Likes   green   tea  ' },
        { op: 'add', category: 'project', content: longContent },
        { op: 'add', category: 'profile', content: '   ' },
      ],
      { now: 5_000, createId, source: 'auto', sourceSessionId: 'sess-1' }
    );

    expect(result.batch).not.toBeNull();
    expect(result.batch?.addedIds).toEqual(['id-1', 'id-2']);
    expect(result.batch?.previousAffectedItems).toEqual([]);
    expect(result.batch?.deletedIds).toEqual([]);
    expect(result.batch?.appliedOps).toHaveLength(2);
    expect(result.skippedCount).toBe(1);
    expect(result.hitCapacity).toBe(false);
    expect(result.nextAllItems).toHaveLength(2);
    expect(result.nextAllItems.some((m) => m.content === 'Likes green tea')).toBe(true);
    expect(result.nextAllItems.some((m) => m.content.length === MAX_MEMORY_ITEM_CHARS)).toBe(true);
    expect(result.nextAllItems[0].sourceSessionId).toBe('sess-1');
  });

  it('deduplicates identical normalized text and high Jaccard (>= 0.85) near-duplicates', () => {
    const existing = [
      makeMemory('m-1', 'Prefers drinking black coffee without sugar in the morning every single day'),
      makeMemory('m-2', '私は毎朝ブラックコーヒーを飲むのが好きです'),
    ];

    const result = reconcileMemoryOperations(
      existing,
      'deepseek-chan',
      [
        // Normalized exact match (case + punctuation)
        { op: 'add', category: 'preference', content: 'prefers drinking black coffee without sugar in the morning every single day!' },
        // High Jaccard overlap (11/12 = 0.916 >= 0.85)
        { op: 'add', category: 'preference', content: 'Prefers drinking black coffee without sugar in the morning every day' },
        // Japanese exact/high-overlap duplicate
        { op: 'add', category: 'preference', content: '私は毎朝ブラックコーヒーを飲むのが好きです。' },
        // Distinct fact should pass
        { op: 'add', category: 'project', content: 'Building Viera Live2D companion' },
      ],
      { now: 2_000, createId: () => 'new-1' }
    );

    expect(result.skippedCount).toBe(3);
    expect(result.nextAllItems).toHaveLength(3);
    expect(result.batch?.appliedOps).toEqual([
      { op: 'add', category: 'project', content: 'Building Viera Live2D companion' },
    ]);
  });

  it('deduplicates mixed CJK and Latin memories without mashing adjacent Latin tokens together', () => {
    const existing = [
      makeMemory('m-rust-short', 'RustのTokio'),
      makeMemory('m-rust-http', 'RustのTokioでHTTPクライアントを作る'),
    ];

    const result = reconcileMemoryOperations(
      existing,
      'deepseek-chan',
      [
        // Adjacent Latin words separated by CJK run (`rust`, `tokio`) match regardless of order
        { op: 'add', category: 'project', content: 'TokioのRust' },
        // Same tokens (`rust`, `tokio`, `http`, plus CJK bigrams) exceed Jaccard threshold (>= 0.85)
        { op: 'add', category: 'project', content: 'Rust TokioでHTTPクライアントを作る' },
        // Distinct mixed CJK + Latin fact is still added
        { op: 'add', category: 'project', content: 'PythonのFastAPIでRESTサーバーを作る' },
      ],
      { now: 2_500, createId: () => 'new-mixed-1' }
    );

    expect(result.skippedCount).toBe(2);
    expect(result.nextAllItems).toHaveLength(3);
    expect(result.batch?.appliedOps).toEqual([
      { op: 'add', category: 'project', content: 'PythonのFastAPIでRESTサーバーを作る' },
    ]);
  });

  it('enforces exact-ID integrity within the active character and supports merge (update + delete)', () => {
    const existing = [
      makeMemory('c1-a', 'Building a Live2D app', { updatedAt: 100 }),
      makeMemory('c1-b', 'The app is named Viera', { updatedAt: 110 }),
      makeMemory('other-char-1', 'Other character memory', { characterId: 'other-char' }),
    ];

    const result = reconcileMemoryOperations(
      existing,
      'deepseek-chan',
      [
        { op: 'update', id: 'c1-a', content: 'Building Viera, a Live2D companion app', category: 'project' },
        { op: 'delete', id: 'c1-b' },
        // Cross-character IDs and unknown IDs must be rejected
        { op: 'delete', id: 'other-char-1' },
        { op: 'update', id: 'non-existent', content: 'Should skip' },
      ],
      { now: 9_000, createId: () => 'batch-1' }
    );

    expect(result.skippedCount).toBe(2);
    expect(result.batch?.deletedIds).toEqual(['c1-b']);
    expect(result.batch?.addedIds).toEqual([]);
    expect(result.batch?.previousAffectedItems).toEqual([existing[1], existing[0]]);
    expect(result.nextAllItems).toHaveLength(2);
    expect(result.nextAllItems.find((m) => m.id === 'c1-a')?.content).toBe(
      'Building Viera, a Live2D companion app'
    );
    expect(result.nextAllItems.find((m) => m.id === 'c1-a')?.updatedAt).toBe(9_000);
    expect(result.nextAllItems.find((m) => m.id === 'other-char-1')?.content).toBe(
      'Other character memory'
    );
  });

  it('stops auto-add at MAX_SAVED_MEMORIES_PER_CHARACTER while still allowing update and delete', () => {
    const fullItems = Array.from({ length: MAX_SAVED_MEMORIES_PER_CHARACTER }, (_, i) =>
      makeMemory(`id-${i}`, `Unique saved fact number ${i} about topic ${i * 7}`)
    );

    const addBlocked = reconcileMemoryOperations(
      fullItems,
      'deepseek-chan',
      [{ op: 'add', category: 'profile', content: 'Brand new fact beyond capacity' }],
      { now: 3_000 }
    );
    expect(addBlocked.batch).toBeNull();
    expect(addBlocked.hitCapacity).toBe(true);
    expect(addBlocked.skippedCount).toBe(1);
    expect(addBlocked.nextAllItems).toHaveLength(MAX_SAVED_MEMORIES_PER_CHARACTER);

    const updateAndDelete = reconcileMemoryOperations(
      fullItems,
      'deepseek-chan',
      [
        { op: 'update', id: 'id-0', content: 'Updated fact zero' },
        { op: 'delete', id: 'id-1' },
      ],
      { now: 4_000 }
    );
    expect(updateAndDelete.batch).not.toBeNull();
    expect(updateAndDelete.hitCapacity).toBe(false);
    expect(updateAndDelete.nextAllItems).toHaveLength(MAX_SAVED_MEMORIES_PER_CHARACTER - 1);
    expect(updateAndDelete.nextAllItems.find((m) => m.id === 'id-0')?.content).toBe('Updated fact zero');

    // A batch emitting [add, delete] at full capacity must free the deleted slot first
    const addBeforeDelete = reconcileMemoryOperations(
      fullItems,
      'deepseek-chan',
      [
        { op: 'add', category: 'profile', content: 'Brand new fact replacing deleted slot' },
        { op: 'delete', id: 'id-2' },
      ],
      { now: 4_500, createId: () => 'replacement-1' }
    );
    expect(addBeforeDelete.batch).not.toBeNull();
    expect(addBeforeDelete.hitCapacity).toBe(false);
    expect(addBeforeDelete.skippedCount).toBe(0);
    expect(addBeforeDelete.nextAllItems).toHaveLength(MAX_SAVED_MEMORIES_PER_CHARACTER);
    expect(addBeforeDelete.nextAllItems.some((m) => m.id === 'id-2')).toBe(false);
    expect(addBeforeDelete.nextAllItems.some((m) => m.id === 'replacement-1')).toBe(true);
  });

  it('rejects update ops that duplicate another item while allowing phrasing tweaks and merge+delete', () => {
    const existing = [
      makeMemory('m-1', 'Prefers drinking black coffee without sugar in the morning every single day'),
      makeMemory('m-2', 'Building Viera Live2D companion app with React and TypeScript'),
      makeMemory('m-3', 'Viera uses Supabase for cloud sync'),
    ];

    const dupUpdate = reconcileMemoryOperations(
      existing,
      'deepseek-chan',
      [
        // Exact/near-duplicate of m-1 on m-2 must be skipped
        {
          op: 'update',
          id: 'm-2',
          content: 'Prefers drinking black coffee without sugar in the morning every day',
        },
        // Slight phrasing refinement of m-1 itself must still succeed
        {
          op: 'update',
          id: 'm-1',
          content: 'Prefers drinking black coffee without sugar in the morning every day',
        },
      ],
      { now: 5_000 }
    );

    expect(dupUpdate.skippedCount).toBe(1);
    expect(dupUpdate.batch?.appliedOps).toEqual([
      {
        op: 'update',
        id: 'm-1',
        content: 'Prefers drinking black coffee without sugar in the morning every day',
      },
    ]);

    // Merge batch where update is listed before delete and updated m-3 closely matches m-2:
    // delete runs first, so m-3's update is not falsely blocked as a duplicate of m-2.
    const mergeBatch = reconcileMemoryOperations(
      existing,
      'deepseek-chan',
      [
        {
          op: 'update',
          id: 'm-3',
          content: 'Building Viera Live2D companion app with React and TypeScript and Supabase',
        },
        { op: 'delete', id: 'm-2' },
      ],
      { now: 6_000 }
    );

    expect(mergeBatch.skippedCount).toBe(0);
    expect(mergeBatch.batch?.appliedOps).toHaveLength(2);
    expect(mergeBatch.nextAllItems.some((m) => m.id === 'm-2')).toBe(false);
    expect(mergeBatch.nextAllItems.find((m) => m.id === 'm-3')?.content).toBe(
      'Building Viera Live2D companion app with React and TypeScript and Supabase'
    );
  });
});

describe('revertMemoryMutationBatch', () => {
  it('reverts batch add, update, and delete while preserving concurrent additions, edits, and deletions', () => {
    let idSeq = 0;
    const createId = () => `batch-id-${++idSeq}`;
    const initial = [
      makeMemory('orig-update', 'Drinks latte every morning', { updatedAt: 100 }),
      makeMemory('orig-delete', 'Plays Valorant on weekends', { updatedAt: 100 }),
      makeMemory('unrelated-keep', 'Prefers dark mode', { updatedAt: 100 }),
      makeMemory('unrelated-delete-later', 'Lives in Jakarta', { updatedAt: 100 }),
    ];

    const reconciled = reconcileMemoryOperations(
      initial,
      'deepseek-chan',
      [
        { op: 'add', category: 'profile', content: 'Prefers to be called Ari' },
        { op: 'update', id: 'orig-update', content: 'Drinks black coffee without sugar' },
        { op: 'delete', id: 'orig-delete' },
      ],
      { now: 5_000, createId }
    );

    expect(reconciled.batch).not.toBeNull();
    const batch = reconciled.batch!;

    // Simulate concurrent changes before Undo is clicked:
    // 1. User manually adds a new memory
    // 2. User manually deletes 'unrelated-delete-later'
    // 3. User manually edits 'unrelated-keep'
    const afterConcurrentChanges: SavedMemoryItem[] = [
      ...reconciled.nextAllItems
        .filter((item) => item.id !== 'unrelated-delete-later')
        .map((item) =>
          item.id === 'unrelated-keep'
            ? { ...item, content: 'Prefers OLED dark mode', updatedAt: 6_000 }
            : item
        ),
      makeMemory('manual-added', 'Uses NeoVim for TypeScript', { updatedAt: 6_500 }),
    ];

    const reverted = revertMemoryMutationBatch(afterConcurrentChanges, batch, 7_000);
    const byId = new Map(reverted.map((item) => [item.id, item]));

    // Batch addition removed, batch update & delete restored with bumped timestamp
    expect(byId.has('batch-id-1')).toBe(false);
    expect(byId.get('orig-update')?.content).toBe('Drinks latte every morning');
    expect(byId.get('orig-update')?.updatedAt).toBe(7_000);
    expect(byId.get('orig-delete')?.content).toBe('Plays Valorant on weekends');
    expect(byId.get('orig-delete')?.updatedAt).toBe(7_000);

    // Concurrent changes are intact
    expect(byId.get('manual-added')?.content).toBe('Uses NeoVim for TypeScript');
    expect(byId.get('unrelated-keep')?.content).toBe('Prefers OLED dark mode');
    expect(byId.has('unrelated-delete-later')).toBe(false);
  });
});

describe('resolveSavedMemoryTokenCap', () => {
  it('scales dynamically from small local models to large cloud models', () => {
    expect(resolveSavedMemoryTokenCap(2_000)).toBe(300);
    expect(resolveSavedMemoryTokenCap(3_000)).toBe(400);
    expect(resolveSavedMemoryTokenCap(6_000)).toBe(600);
    expect(resolveSavedMemoryTokenCap(16_000)).toBe(1_600);
    expect(resolveSavedMemoryTokenCap(20_000)).toBe(2_000);
    expect(resolveSavedMemoryTokenCap(128_000)).toBe(2_000);
    expect(resolveSavedMemoryTokenCap(0)).toBe(400);
  });
});

describe('formatSavedMemoriesForPrompt', () => {
  it('returns empty string when no items or zero token cap', () => {
    expect(formatSavedMemoriesForPrompt([], 'Ari', 600)).toBe('');
    expect(formatSavedMemoriesForPrompt([makeMemory('1', 'Likes coffee')], 'Ari', 0)).toBe('');
  });

  it('prioritizes instruction items first, then newest updatedAt, within token budget', () => {
    const now = new Date(2026, 11, 8, 14, 30, 0).getTime();
    const dayMs = 86_400_000;
    const items: SavedMemoryItem[] = [
      makeMemory('old-pref', 'Older preference item about movies and cinema', {
        category: 'preference',
        updatedAt: now - 5 * dayMs,
      }),
      makeMemory('new-proj', 'Working on Viera Live2D companion application', {
        category: 'project',
        updatedAt: now - dayMs,
      }),
      makeMemory('inst-1', 'Always reply concisely in Indonesian', {
        category: 'instruction',
        updatedAt: now - 10 * 60_000,
      }),
    ];

    const full = formatSavedMemoriesForPrompt(items, 'Ari', 600, 1, now);
    expect(full).toContain('[SAVED MEMORIES ABOUT ARI (FROM PREVIOUS CONVERSATIONS)]:');
    const instIdx = full.indexOf('- (instruction) Always reply concisely in Indonesian');
    const projIdx = full.indexOf('- (project, yesterday) Working on Viera Live2D companion application');
    const prefIdx = full.indexOf('- (preference, 5 days ago) Older preference item about movies and cinema');
    expect(instIdx).toBeGreaterThan(-1);
    expect(projIdx).toBeGreaterThan(instIdx);
    expect(prefIdx).toBeGreaterThan(projIdx);
    expect(full).not.toContain('User-Defined Scenario & Lorebook');

    const withLore = formatSavedMemoriesForPrompt(items, 'Ari', 600, 1, now, true);
    expect(withLore).toContain('User-Defined Scenario & Lorebook above, the Lorebook takes precedence');

    // Tight budget should keep instruction first and never exceed maxTokens
    const tightBudget = 90;
    const tight = formatSavedMemoriesForPrompt(items, 'Ari', tightBudget, 1, now);
    expect(tight).toContain('Always reply concisely in Indonesian');
    expect(estimateTextTokens(tight)).toBeLessThanOrEqual(tightBudget);
  });
});

describe('summarizeMutationBatch', () => {
  it('formats single and multi-operation toast summaries concisely', () => {
    expect(
      summarizeMutationBatch({
        batchId: 'b1',
        appliedOps: [{ op: 'add', category: 'preference', content: 'Prefers black coffee' }],
        addedIds: ['m-new'],
        previousAffectedItems: [],
        deletedIds: [],
        timestamp: 1,
      })
    ).toBe('Remembered: "Prefers black coffee"');

    expect(
      summarizeMutationBatch({
        batchId: 'b2',
        appliedOps: [
          { op: 'update', id: 'm1', content: 'Updated fact' },
          { op: 'delete', id: 'm2' },
        ],
        addedIds: [],
        previousAffectedItems: [],
        deletedIds: ['m2'],
        timestamp: 2,
      })
    ).toBe('Updated 1 memory, forgot 1 memory');

    expect(
      summarizeMutationBatch({
        batchId: 'b3',
        appliedOps: [{ op: 'delete', id: 'm1' }],
        addedIds: [],
        previousAffectedItems: [],
        deletedIds: ['m1'],
        timestamp: 3,
      })
    ).toBe('Forgot 1 memory');
  });
});
