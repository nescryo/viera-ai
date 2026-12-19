import { describe, expect, it } from 'vitest';
import { estimateTextTokens } from '../src/services/contextBudget';
import {
  buildShortIdMap,
  formatSavedMemoriesForPrompt,
  normalizeMemoryCategory,
  parseMemoryExtractorResponse,
  reconcileMemoryOperations,
  resolveSavedMemoryTokenCap,
} from '../src/services/memory/memoryReconciler';
import {
  DEFAULT_MEMORY_PRIORITY,
  MANUAL_MEMORY_PRIORITY,
  MAX_MEMORY_ITEM_CHARS,
  MAX_MEMORY_OPS_PER_TURN,
  MAX_SAVED_MEMORIES_PER_CHARACTER,
  formatMemoryPriorityLevel,
  normalizeMemoryPriority,
  parseOptionalMemoryPriority,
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
    category: 'memory',
    priority: DEFAULT_MEMORY_PRIORITY,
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
  it('normalizes legacy and unknown values to the single unified category', () => {
    expect(normalizeMemoryCategory('PROFILE')).toBe('memory');
    expect(normalizeMemoryCategory(' preference ')).toBe('memory');
    expect(normalizeMemoryCategory('project')).toBe('memory');
    expect(normalizeMemoryCategory('relationship')).toBe('memory');
    expect(normalizeMemoryCategory('instruction')).toBe('memory');
    expect(normalizeMemoryCategory('hobby')).toBe('memory');
    expect(normalizeMemoryCategory('completely_unknown')).toBe('memory');
    expect(normalizeMemoryCategory(null)).toBe('memory');
  });
});

describe('memory priority helpers', () => {
  it('parses low/normal/high labels and 1..3 integers strictly and rejects invalid values', () => {
    expect(parseOptionalMemoryPriority('low')).toBe(1);
    expect(parseOptionalMemoryPriority(' NORMAL ')).toBe(2);
    expect(parseOptionalMemoryPriority('HIGH')).toBe(3);
    expect(parseOptionalMemoryPriority('1')).toBe(1);
    expect(parseOptionalMemoryPriority('2')).toBe(2);
    expect(parseOptionalMemoryPriority('3')).toBe(3);
    expect(parseOptionalMemoryPriority(1)).toBe(1);
    expect(parseOptionalMemoryPriority(2)).toBe(2);
    expect(parseOptionalMemoryPriority(3)).toBe(3);

    expect(parseOptionalMemoryPriority(0)).toBeUndefined();
    expect(parseOptionalMemoryPriority(4)).toBeUndefined();
    expect(parseOptionalMemoryPriority(999)).toBeUndefined();
    expect(parseOptionalMemoryPriority(2.5)).toBeUndefined();
    expect(parseOptionalMemoryPriority('urgent')).toBeUndefined();
    expect(parseOptionalMemoryPriority(null)).toBeUndefined();
    expect(parseOptionalMemoryPriority(undefined)).toBeUndefined();

    expect(normalizeMemoryPriority('high')).toBe(3);
    expect(normalizeMemoryPriority('unknown')).toBe(DEFAULT_MEMORY_PRIORITY);
    expect(normalizeMemoryPriority(5, 3)).toBe(3);

    expect(formatMemoryPriorityLevel(1)).toBe('low');
    expect(formatMemoryPriorityLevel(2)).toBe('normal');
    expect(formatMemoryPriorityLevel(3)).toBe('high');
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
    { "op": "add", "category": "hobby", "priority": "low", "content": "Plays acoustic guitar on weekends" },
    { "op": "update", "id": "m1", "priority": "high", "content": "Drinks black coffee without sugar" },
    { "op": "delete", "id": "M2" }
  ]
}
\`\`\`
Hope that helps!`;

    expect(parseMemoryExtractorResponse(raw, shortMap)).toEqual([
      { op: 'add', category: 'memory', priority: 1, content: 'Plays acoustic guitar on weekends' },
      { op: 'update', id: 'real-id-1', priority: 3, content: 'Drinks black coffee without sugar' },
      { op: 'delete', id: 'real-id-2' },
    ]);
  });

  it('omits invalid priority values so updates do not downgrade existing memories', () => {
    const raw = '{"operations":[{"op":"add","priority":"urgent","content":"Lives in Depok"},{"op":"update","id":"m1","priority":99,"content":"Drinks espresso"}]}';
    expect(parseMemoryExtractorResponse(raw, shortMap)).toEqual([
      { op: 'add', category: 'memory', content: 'Lives in Depok' },
      { op: 'update', id: 'real-id-1', content: 'Drinks espresso' },
    ]);
  });

  it('extracts raw JSON embedded in prose without markdown fences', () => {
    const raw = 'Analysis complete. {"operations":[{"op":"add","category":"unknown","content":"Lives in Bandung"}]} Done.';
    expect(parseMemoryExtractorResponse(raw, shortMap)).toEqual([
      { op: 'add', category: 'memory', content: 'Lives in Bandung' },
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
      { op: 'add', category: 'memory', content: 'Builds Viera with Vite' },
    ]);

    const proseWithExamples =
      'In [2026], instead of {"operations":[{"op":"add","category":"profile","content":"Old draft"}]}, return {"operations":[{"op":"add","category":"preference","content":"Prefers dark themes"}]}.';
    expect(parseMemoryExtractorResponse(proseWithExamples, shortMap)).toEqual([
      { op: 'add', category: 'memory', content: 'Prefers dark themes' },
    ]);

    const bareArray = '[{"op":"add","category":"preference","content":"Likes ramen"}]';
    expect(parseMemoryExtractorResponse(bareArray, shortMap)).toEqual([
      { op: 'add', category: 'memory', content: 'Likes ramen' },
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
        { op: 'add', category: 'memory', content: '  Likes   green   tea  ' },
        { op: 'add', category: 'memory', content: longContent },
        { op: 'add', category: 'memory', content: '   ' },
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
        { op: 'add', category: 'memory', content: 'prefers drinking black coffee without sugar in the morning every single day!' },
        // High Jaccard overlap (11/12 = 0.916 >= 0.85)
        { op: 'add', category: 'memory', content: 'Prefers drinking black coffee without sugar in the morning every day' },
        // Japanese exact/high-overlap duplicate
        { op: 'add', category: 'memory', content: '私は毎朝ブラックコーヒーを飲むのが好きです。' },
        // Distinct fact should pass
        { op: 'add', category: 'memory', content: 'Building Viera Live2D companion' },
      ],
      { now: 2_000, createId: () => 'new-1' }
    );

    expect(result.skippedCount).toBe(3);
    expect(result.nextAllItems).toHaveLength(3);
    expect(result.batch?.appliedOps).toEqual([
      { op: 'add', category: 'memory', content: 'Building Viera Live2D companion' },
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
        { op: 'add', category: 'memory', content: 'TokioのRust' },
        // Same tokens (`rust`, `tokio`, `http`, plus CJK bigrams) exceed Jaccard threshold (>= 0.85)
        { op: 'add', category: 'memory', content: 'Rust TokioでHTTPクライアントを作る' },
        // Distinct mixed CJK + Latin fact is still added
        { op: 'add', category: 'memory', content: 'PythonのFastAPIでRESTサーバーを作る' },
      ],
      { now: 2_500, createId: () => 'new-mixed-1' }
    );

    expect(result.skippedCount).toBe(2);
    expect(result.nextAllItems).toHaveLength(3);
    expect(result.batch?.appliedOps).toEqual([
      { op: 'add', category: 'memory', content: 'PythonのFastAPIでRESTサーバーを作る' },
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
        { op: 'update', id: 'c1-a', content: 'Building Viera, a Live2D companion app', category: 'memory' },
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
      [{ op: 'add', category: 'memory', content: 'Brand new fact beyond capacity' }],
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
        { op: 'add', category: 'memory', content: 'Brand new fact replacing deleted slot' },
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
  it('assigns default priority 2 for auto adds and 3 for manual adds, and supports priority-only updates', () => {
    const autoResult = reconcileMemoryOperations(
      [],
      'deepseek-chan',
      [
        { op: 'add', category: 'memory', content: 'Likes green tea' },
        { op: 'add', category: 'memory', priority: 1, content: 'Watches sci-fi occasionally' },
      ],
      { now: 1_000, source: 'auto', createId: (() => { let i = 0; return () => `a-${++i}`; })() }
    );
    expect(autoResult.nextAllItems.find((m) => m.id === 'a-1')?.priority).toBe(DEFAULT_MEMORY_PRIORITY);
    expect(autoResult.nextAllItems.find((m) => m.id === 'a-2')?.priority).toBe(1);

    const manualResult = reconcileMemoryOperations(
      autoResult.nextAllItems,
      'deepseek-chan',
      [{ op: 'add', category: 'memory', content: 'Always answer in Indonesian' }],
      { now: 2_000, source: 'manual', createId: () => 'm-1' }
    );
    expect(manualResult.nextAllItems.find((m) => m.id === 'm-1')?.priority).toBe(MANUAL_MEMORY_PRIORITY);

    // Updating content without priority preserves existing priority
    const editTextOnly = reconcileMemoryOperations(
      manualResult.nextAllItems,
      'deepseek-chan',
      [{ op: 'update', id: 'm-1', content: 'Always answer concisely in Indonesian' }],
      { now: 3_000 }
    );
    expect(editTextOnly.nextAllItems.find((m) => m.id === 'm-1')?.priority).toBe(MANUAL_MEMORY_PRIORITY);

    // Updating priority alone still applies and records the Undo snapshot
    const reprioritizeOnly = reconcileMemoryOperations(
      editTextOnly.nextAllItems,
      'deepseek-chan',
      [{ op: 'update', id: 'a-1', content: 'Likes green tea', priority: 3 }],
      { now: 4_000, createId: () => 'batch-p' }
    );
    expect(reprioritizeOnly.batch).not.toBeNull();
    expect(reprioritizeOnly.nextAllItems.find((m) => m.id === 'a-1')?.priority).toBe(3);
    expect(reprioritizeOnly.batch?.previousAffectedItems[0].priority).toBe(2);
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

  it('prioritizes higher priority first, then newest updatedAt, without exposing scores in prompt', () => {
    const now = new Date(2026, 11, 8, 14, 30, 0).getTime();
    const dayMs = 86_400_000;
    const items: SavedMemoryItem[] = [
      makeMemory('low-new', 'Enjoys sci-fi movies on Friday nights', {
        priority: 1,
        updatedAt: now - 5 * 60_000,
      }),
      makeMemory('high-old', 'Always reply concisely in Indonesian', {
        priority: 3,
        updatedAt: now - 10 * dayMs,
      }),
      makeMemory('normal-mid', 'Working on Viera Live2D companion application', {
        priority: 2,
        updatedAt: now - dayMs,
      }),
    ];

    const full = formatSavedMemoriesForPrompt(items, 'Ari', 600, 1, now);
    expect(full).toContain('[SAVED MEMORIES ABOUT ARI (FROM PREVIOUS CONVERSATIONS)]:');
    const highIdx = full.indexOf('- (10 days ago) Always reply concisely in Indonesian');
    const normalIdx = full.indexOf('- (yesterday) Working on Viera Live2D companion application');
    const lowIdx = full.indexOf('- (today) Enjoys sci-fi movies on Friday nights');
    expect(highIdx).toBeGreaterThan(-1);
    expect(normalIdx).toBeGreaterThan(highIdx);
    expect(lowIdx).toBeGreaterThan(normalIdx);
    expect(full).not.toContain('priority');
    expect(full).not.toContain('User-Defined Scenario & Lorebook');

    const withLore = formatSavedMemoriesForPrompt(items, 'Ari', 600, 1, now, true);
    expect(withLore).toContain('User-Defined Scenario & Lorebook above, the Lorebook takes precedence');

    // Tight budget should keep high-priority item even though it is the oldest
    const tightBudget = 90;
    const tight = formatSavedMemoriesForPrompt(items, 'Ari', tightBudget, 1, now);
    expect(tight).toContain('Always reply concisely in Indonesian');
    expect(tight).not.toContain('Enjoys sci-fi movies on Friday nights');
    expect(estimateTextTokens(tight)).toBeLessThanOrEqual(tightBudget);
  });
});
