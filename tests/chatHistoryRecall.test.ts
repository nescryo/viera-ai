import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiConfig, ChatMessage, ChatSession } from '../src/types';
import { estimateTextTokens } from '../src/services/contextBudget';
import {
  MAX_RECALL_CANDIDATE_SESSIONS,
  MAX_RECALL_FOCUS_TERMS,
  RECALL_PAST_CHAT_TOOL_NAME,
  RECALL_SELECTOR_TIMEOUT_MS,
  buildPastSessionsIndexPromptBlock,
  buildRecallPastChatTool,
  buildSessionIndexForSelector,
  executeRecallPastChatTool,
  formatRecalledSessionsForPrompt,
  getRecallCandidateSessions,
  mergeRecallToolArguments,
  parseRecallToolArguments,
  parseSessionSelectorResponse,
  recallPastConversations,
  resolvePastSessionsIndexTokenCap,
  resolveRecalledHistoryTokenCap,
  selectRelevantPastSessions,
} from '../src/services/memory/chatHistoryRecall';
import {
  MAX_SESSION_TITLE_CHARS,
  generateSessionTitle,
  isSubstantiveForTitle,
  parseGeneratedTitleResponse,
  sanitizeGeneratedTitle,
  shouldGenerateSessionTitle,
} from '../src/services/memory/sessionTitleService';
import {
  applyAutoSessionTitle,
  createSession,
  deleteSession,
  generateAutoTitle,
  getSession,
  updateSessionMessages,
  updateSessionTitle,
} from '../src/services/historyService';
import { getMemorySettings } from '../src/services/memory/memoryStorageService';

const DAY_MS = 86_400_000;
const NOW = new Date(2026, 11, 9, 9, 0, 0).getTime();

function makeMsg(
  id: string,
  sender: 'user' | 'ai',
  text: string,
  createdAt = NOW - DAY_MS
): ChatMessage {
  return {
    id,
    sender,
    characterId: 'deepseek-chan',
    text,
    timestamp: '10:00',
    createdAt,
  };
}

function makeSession(overrides: Partial<ChatSession> & { id: string }): ChatSession {
  return {
    title: 'Sample Topic Session',
    titleSource: 'auto',
    characterId: 'deepseek-chan',
    createdAt: NOW - 2 * DAY_MS,
    updatedAt: NOW - DAY_MS,
    messages: [
      makeMsg(`${overrides.id}-u1`, 'user', 'Tolong bantu konfigurasi memory swap Ubuntu jadi 8 GB'),
      makeMsg(`${overrides.id}-a1`, 'ai', 'Kamu bisa buat swapfile 8 GB dengan fallocate lalu mkswap dan swapon.'),
    ],
    ...overrides,
  };
}

function createMemoryStorageMock(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sessionTitleService', () => {
  it('applies a minimal structural guard without digit, length, or phatic heuristics', () => {
    expect(isSubstantiveForTitle('')).toBe(false);
    expect(isSubstantiveForTitle('   ')).toBe(false);
    expect(isSubstantiveForTitle('😂😂')).toBe(false);
    expect(isSubstantiveForTitle('???')).toBe(false);

    // Digits, single characters, short words, long Indonesian laughter, and CJK all pass structural check
    expect(isSubstantiveForTitle('404')).toBe(true);
    expect(isSubstantiveForTitle('12345')).toBe(true);
    expect(isSubstantiveForTitle('C')).toBe(true);
    expect(isSubstantiveForTitle('a')).toBe(true);
    expect(isSubstantiveForTitle('know')).toBe(true);
    expect(isSubstantiveForTitle('now')).toBe(true);
    expect(isSubstantiveForTitle('wkwk'.repeat(40) + ' kocak banget')).toBe(true);
    expect(isSubstantiveForTitle('Tolong bantu naikin memory swap di Ubuntu')).toBe(true);
    expect(isSubstantiveForTitle('Rustの非同期処理')).toBe(true);
  });

  it('guards auto-titling so symbol-only turns, manual renames, and legacy custom titles are never overwritten', () => {
    const emojiOnlyMessages = [
      makeMsg('u1', 'user', '😂😂'),
      makeMsg('a1', 'ai', 'Haha!'),
    ];
    expect(
      shouldGenerateSessionTitle({ title: 'New conversation', titleSource: 'default' }, emojiOnlyMessages)
    ).toBe(false);

    const substantiveMessages = [
      ...emojiOnlyMessages,
      makeMsg('u2', 'user', 'Bantu aku meningkatkan memory swap Ubuntu jadi 8 GB'),
      makeMsg('a2', 'ai', 'Siap, kita bisa pakai fallocate untuk swapfile 8 GB.'),
    ];
    expect(
      shouldGenerateSessionTitle({ title: 'New conversation', titleSource: 'default' }, substantiveMessages)
    ).toBe(true);
    expect(
      shouldGenerateSessionTitle({ title: 'Custom User Title', titleSource: 'manual' }, substantiveMessages)
    ).toBe(false);
    expect(
      shouldGenerateSessionTitle({ title: 'Already Titled', titleSource: 'auto' }, substantiveMessages)
    ).toBe(false);
    // Legacy session with undefined titleSource and non-default custom title stays protected
    expect(
      shouldGenerateSessionTitle({ title: 'My Old Custom Name' }, substantiveMessages)
    ).toBe(false);
    // Legacy session whose title still equals default 35-char slice is eligible
    expect(
      shouldGenerateSessionTitle(
        { title: generateAutoTitle(substantiveMessages[0].text) },
        substantiveMessages
      )
    ).toBe(true);
  });

  it('applies minimal structural sanitization without corrupting code symbols or headings', () => {
    expect(sanitizeGeneratedTitle('  "Meningkatkan   Memory\nSwap Ubuntu."  ')).toBe(
      'Meningkatkan Memory Swap Ubuntu'
    );
    expect(sanitizeGeneratedTitle('「Rustの非同期設計」')).toBe('Rustの非同期設計');
    expect(sanitizeGeneratedTitle('Python __init__ & Subject - Verb Agreement.')).toBe(
      'Python __init__ & Subject - Verb Agreement'
    );
    expect(sanitizeGeneratedTitle('C')).toBe('C');
    // Preserves legitimate internal quote pairs instead of breaking them
    expect(sanitizeGeneratedTitle('"Async" vs "Sync"')).toBe('"Async" vs "Sync"');
    expect(sanitizeGeneratedTitle('「Async」と「Sync」')).toBe('「Async」と「Sync」');

    // Empty, punctuation/symbol-only, and exact default placeholder are rejected
    expect(sanitizeGeneratedTitle('')).toBeNull();
    expect(sanitizeGeneratedTitle('   ')).toBeNull();
    expect(sanitizeGeneratedTitle('🔥🔥🔥')).toBeNull();
    expect(sanitizeGeneratedTitle('???')).toBeNull();
    expect(sanitizeGeneratedTitle('New conversation')).toBeNull();
    expect(sanitizeGeneratedTitle('  new conversation. ')).toBeNull();

    // Safely truncates long titles at MAX_SESSION_TITLE_CHARS (60) respecting word boundaries & surrogates
    const longTitle =
      'Configuring Ubuntu Swapfile And Kernel Swappiness Settings For Low RAM Laptops';
    const truncated = sanitizeGeneratedTitle(longTitle);
    expect(truncated).not.toBeNull();
    expect(truncated!.length).toBeLessThanOrEqual(MAX_SESSION_TITLE_CHARS);
    expect(truncated).toBe('Configuring Ubuntu Swapfile And Kernel Swappiness Settings');

    const withSurrogateAtBoundary = `${'a'.repeat(MAX_SESSION_TITLE_CHARS - 1)}😀tail`;
    const safeSurrogate = sanitizeGeneratedTitle(withSurrogateAtBoundary);
    expect(safeSurrogate).toBe('a'.repeat(MAX_SESSION_TITLE_CHARS - 1));
  });

  it('parses strict structured JSON title responses and rejects non-JSON prose without guessing', () => {
    expect(parseGeneratedTitleResponse('{"title": "Meningkatkan Memory Swap Ubuntu"}')).toBe(
      'Meningkatkan Memory Swap Ubuntu'
    );
    expect(parseGeneratedTitleResponse('{"title": null}')).toBeNull();
    expect(parseGeneratedTitleResponse('{"title": 404}')).toBeNull();
    expect(parseGeneratedTitleResponse('{"other": "Ubuntu Swap"}')).toBeNull();

    // Reasoning blocks are stripped and the final JSON payload wins
    expect(
      parseGeneratedTitleResponse('<think>{"title": "draft"}</think>\n{"title": "Final Topic"}')
    ).toBe('Final Topic');
    expect(parseGeneratedTitleResponse('<think>{"title": "unclosed draft"}')).toBeNull();
    expect(
      parseGeneratedTitleResponse(
        'Draft {"title": "First Draft"} then revised {"title": "Final Topic"}'
      )
    ).toBe('Final Topic');
    expect(
      parseGeneratedTitleResponse(
        'Draft {"title": "First Draft"} actually greeting only {"title": null}'
      )
    ).toBeNull();

    // Fenced JSON preserves __init__ and "Subject - Verb Agreement" without brittle stripping
    expect(
      parseGeneratedTitleResponse(
        '```json\n{"title": "Python __init__ & Subject - Verb Agreement"}\n```'
      )
    ).toBe('Python __init__ & Subject - Verb Agreement');

    // Plain non-JSON prose is strictly rejected (no plain-text guessing)
    expect(parseGeneratedTitleResponse('Here is a concise title:\nUbuntu Swap')).toBeNull();
    expect(parseGeneratedTitleResponse('NONE (greeting only)')).toBeNull();
    expect(parseGeneratedTitleResponse('NONE')).toBeNull();
    expect(parseGeneratedTitleResponse('"Meningkatkan Memory Swap Ubuntu"')).toBeNull();
  });

  it('generates and applies structured JSON auto-title once, respects null self-gate, and rejects prose', async () => {
    const mockStorage = createMemoryStorageMock();
    vi.stubGlobal('localStorage', mockStorage);

    const userId = 'user-title-1';
    const sess = createSession(userId, 'deepseek-chan');
    updateSessionMessages(userId, sess.id, [
      makeMsg('u1', 'user', 'Bantu aku meningkatkan memory swap di Ubuntu'),
      makeMsg('a1', 'ai', 'Oke, kita cek dulu free -h lalu buat swapfile.'),
    ]);

    const capturedBodies: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      if (typeof init?.body === 'string') capturedBodies.push(init.body);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"title": "Meningkatkan Memory Swap Ubuntu"}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const generated = await generateSessionTitle({
      messages: getSession(userId, sess.id)!.messages,
      persona: { name: 'DeepSeek-chan' },
      apiConfig: { baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' },
    });
    expect(generated).toBe('Meningkatkan Memory Swap Ubuntu');
    expect(capturedBodies[0]).toContain('Bantu aku meningkatkan memory swap di Ubuntu');
    expect(capturedBodies[0]).toContain('{\\"title\\": null}');

    const updated = applyAutoSessionTitle(userId, sess.id, generated!);
    expect(updated?.title).toBe('Meningkatkan Memory Swap Ubuntu');
    expect(updated?.titleSource).toBe('auto');

    // Fenced JSON preserving Python dunder methods and "Subject -" phrasing
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```json\n{"title": "Python __init__ & Subject - Verb Agreement"}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const fencedTitle = await generateSessionTitle({
      messages: [
        makeMsg('p1', 'user', 'Jelaskan Python __init__ dan Subject - Verb Agreement'),
        makeMsg('p2', 'ai', 'Oke, kita bahas keduanya.'),
      ],
      persona: { name: 'DeepSeek-chan' },
      apiConfig: { baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' },
    });
    expect(fencedTitle).toBe('Python __init__ & Subject - Verb Agreement');

    // Reasoning block before final JSON returns final topic
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '<think>{"title": "draft"}</think>\n{"title": "Final Topic"}',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const thoughtTitle = await generateSessionTitle({
      messages: [
        makeMsg('t1', 'user', 'Mari bahas final topic'),
        makeMsg('t2', 'ai', 'Siap!'),
      ],
      persona: { name: 'DeepSeek-chan' },
      apiConfig: { baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' },
    });
    expect(thoughtTitle).toBe('Final Topic');

    // LLM returning {"title": null} for greetings leaves the title untouched
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"title": null}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const skipped = await generateSessionTitle({
      messages: [makeMsg('g1', 'user', 'Halo pagi!'), makeMsg('g2', 'ai', 'Pagi juga!')],
      persona: { name: 'DeepSeek-chan' },
      apiConfig: { baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' },
    });
    expect(skipped).toBeNull();

    // Plain non-JSON prose fails open as null instead of guessing
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Here is a concise title:\nUbuntu Swap' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const rejectedProse = await generateSessionTitle({
      messages: [
        makeMsg('n1', 'user', 'Bantu swap Ubuntu'),
        makeMsg('n2', 'ai', 'Oke!'),
      ],
      persona: { name: 'DeepSeek-chan' },
      apiConfig: { baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' },
    });
    expect(rejectedProse).toBeNull();

    // Manual rename always takes priority and blocks subsequent auto-title calls
    const sess2 = createSession(userId, 'deepseek-chan');
    updateSessionTitle(userId, sess2.id, 'Judul Manual Saya', 'manual');
    expect(applyAutoSessionTitle(userId, sess2.id, 'Judul Otomatis')).toBeNull();
    expect(getSession(userId, sess2.id)?.title).toBe('Judul Manual Saya');
  });
});

describe('chatHistoryRecall candidates, title index, and tool catalog', () => {
  it('filters by character, excludes active & empty sessions, sorts newest first, and caps at 35', () => {
    const many: ChatSession[] = [];
    for (let i = 0; i < 40; i++) {
      many.push(
        makeSession({
          id: `s-${i}`,
          title: `Topic Number ${i}`,
          updatedAt: NOW - (40 - i) * 60_000,
          messages: [makeMsg(`m-${i}`, 'user', `Content ${i}`, NOW - (40 - i) * 60_000)],
        })
      );
    }
    many.push(makeSession({ id: 'active-sess', title: 'Active Session' }));
    many.push(makeSession({ id: 'empty-sess', title: 'Empty', messages: [] }));
    many.push(makeSession({ id: 'other-char', characterId: 'other-persona', title: 'Other' }));

    const candidates = getRecallCandidateSessions(many, 'deepseek-chan', 'active-sess');
    expect(candidates).toHaveLength(MAX_RECALL_CANDIDATE_SESSIONS);
    expect(candidates[0].id).toBe('s-39');
    expect(candidates.some((s) => s.id === 'active-sess')).toBe(false);
    expect(candidates.some((s) => s.id === 'empty-sess')).toBe(false);
    expect(candidates.some((s) => s.id === 'other-char')).toBe(false);
  });

  it('uses a script-aware short-title check so concise CJK titles stay clean without raw previews', () => {
    const scriptSessions = [
      makeSession({
        id: 'sess-ja-ai',
        title: 'AI開発',
        updatedAt: NOW - DAY_MS,
        messages: [makeMsg('ja1', 'user', '今日はLive2Dのモデル設計を詰めたい', NOW - DAY_MS)],
      }),
      makeSession({
        id: 'sess-ja-cook',
        title: '料理メモ',
        updatedAt: NOW - 2 * DAY_MS,
        messages: [makeMsg('ja2', 'user', '味噌汁の出汁は昆布とかつお節で取る', NOW - 2 * DAY_MS)],
      }),
      makeSession({
        id: 'sess-ja-one-char',
        title: '猫',
        updatedAt: NOW - 3 * DAY_MS,
        messages: [makeMsg('ja3', 'user', '保護猫のお迎え準備チェックリスト', NOW - 3 * DAY_MS)],
      }),
      makeSession({
        id: 'sess-short-latin',
        title: 'Swap',
        updatedAt: NOW - 4 * DAY_MS,
        messages: [makeMsg('la1', 'user', 'Ubuntu swapfile sizing guide', NOW - 4 * DAY_MS)],
      }),
      makeSession({
        id: 'sess-generic',
        title: 'Untitled',
        updatedAt: NOW - 5 * DAY_MS,
        messages: [makeMsg('ge1', 'user', 'Weekend hiking gear checklist', NOW - 5 * DAY_MS)],
      }),
    ];

    const { indexText } = buildSessionIndexForSelector(scriptSessions, NOW);
    expect(indexText).toContain('- [s1] (yesterday, 2026-12-08) AI開発');
    expect(indexText).not.toContain('AI開発 —');
    expect(indexText).toContain('- [s2] (2 days ago, 2026-12-07) 料理メモ');
    expect(indexText).not.toContain('料理メモ —');
    // Single CJK character (< 2) and short Latin title (< 6) still get a fallback preview
    expect(indexText).toContain('猫 — 保護猫のお迎え準備チェックリスト');
    expect(indexText).toContain('Swap — Ubuntu swapfile sizing guide');
    // Generic title is replaced directly by the preview
    expect(indexText).toContain('Weekend hiking gear checklist');
    expect(indexText).not.toContain('Untitled —');
  });

  it('builds a bounded line-aligned session catalog and includes optional focus array in tool schema', () => {
    const untitledSession = makeSession({
      id: 'sess-untitled',
      title: 'New conversation',
      messages: [
        makeMsg('unt-u1', 'user', 'Check Ubuntu swapfile setup notes', NOW - DAY_MS),
      ],
    });
    const manySessions = [
      untitledSession,
      ...Array.from({ length: 10 }, (_, idx) =>
        makeSession({
          id: `s-${idx}`,
          title: `Long Descriptive Conversation Topic Number ${idx} About Engineering`,
          updatedAt: NOW - (idx + 2) * DAY_MS,
          messages: [makeMsg(`m-${idx}`, 'user', `Body ${idx}`, NOW - (idx + 2) * DAY_MS)],
        })
      ),
    ];

    const { indexText, includedSessions, shortIdToRealId } = buildSessionIndexForSelector(
      manySessions,
      NOW,
      1,
      80
    );
    expect(estimateTextTokens(indexText)).toBeLessThanOrEqual(80);
    expect(indexText).toContain('Check Ubuntu swapfile setup notes');
    expect(indexText).not.toContain('truncated for memory compaction');
    // shortIdToRealId strictly matches only sessions that fit cleanly
    expect(shortIdToRealId.size).toBe(includedSessions.length);
    expect(includedSessions.length).toBeLessThan(manySessions.length);

    expect(resolvePastSessionsIndexTokenCap(6_000)).toBe(350);
    expect(resolvePastSessionsIndexTokenCap(128_000)).toBe(750);

    const catalog = buildPastSessionsIndexPromptBlock({
      candidates: manySessions.slice(0, 3),
      userName: 'Ari',
      maxTokens: 400,
      now: NOW,
    });
    expect(catalog.block).toContain('[PAST CONVERSATIONS INDEX (TITLES ONLY)]:');
    expect(catalog.block).toContain(RECALL_PAST_CHAT_TOOL_NAME);
    expect(catalog.block).toContain('never guess or invent details from a title');

    const tool = buildRecallPastChatTool();
    expect(tool.function.name).toBe(RECALL_PAST_CHAT_TOOL_NAME);
    const params = tool.function.parameters as {
      properties: Record<string, { type: string; items?: { type: string } }>;
      required: string[];
    };
    expect(params.properties.sessionIds).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(params.properties.focus).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(params.required).toEqual(['sessionIds']);
  });

  it('removes deleted sessions immediately from candidates (zero ghost recall)', () => {
    const mockStorage = createMemoryStorageMock();
    vi.stubGlobal('localStorage', mockStorage);

    const userId = 'user-del-1';
    const s1 = createSession(userId, 'deepseek-chan');
    updateSessionMessages(userId, s1.id, [
      makeMsg('u1', 'user', 'Bahasan rahasia tentang swap Ubuntu'),
      makeMsg('a1', 'ai', 'Dicatat!'),
    ]);
    updateSessionTitle(userId, s1.id, 'Meningkatkan Memory Swap', 'auto');

    const s2 = createSession(userId, 'deepseek-chan');
    const remaining = deleteSession(userId, s1.id);
    const candidates = getRecallCandidateSessions(remaining, 'deepseek-chan', s2.id);
    expect(candidates).toHaveLength(0);
  });
});

describe('chatHistoryRecall tool execution, focus terms, JSON selector fallback, and formatting', () => {
  const candidates = [
    makeSession({
      id: 'sess-swap',
      title: 'Meningkatkan Memory Swap Ubuntu',
      updatedAt: NOW - DAY_MS,
      messages: [
        makeMsg('u1', 'user', 'Cara tambah swap Ubuntu jadi 8 GB gimana?', NOW - DAY_MS),
        makeMsg('a1', 'ai', 'Pakai sudo fallocate -l 8G /swapfile lalu mkswap dan swapon.', NOW - DAY_MS + 1000),
      ],
    }),
    makeSession({
      id: 'sess-chess',
      title: 'Review Permainan Catur Sicilian',
      updatedAt: NOW - 3 * DAY_MS,
      summary: 'We analyzed the Sicilian Defense opening and practiced knight fork tactics.',
      lastSummarizedIndex: 2,
      messages: [
        makeMsg('cu1', 'user', 'Gimana counter Sicilian?', NOW - 3 * DAY_MS),
        makeMsg('ca1', 'ai', 'Coba Open Sicilian dengan 3. d4 dan target f7.', NOW - 3 * DAY_MS + 1000),
        makeMsg('cu2', 'user', 'Oke besok kita ulang latihan fork ya!', NOW - 3 * DAY_MS + 2000),
        makeMsg('ca2', 'ai', 'Siap, kita latihan taktik fork kuda lagi nanti.', NOW - 3 * DAY_MS + 3000),
      ],
    }),
  ];

  const apiConfig: Pick<ApiConfig, 'baseUrl' | 'apiKey' | 'model'> = {
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'test-key',
    model: 'deepseek-chat',
  };

  it('hardens JSON parsing for sessionIds and optional focus terms against think blocks, fences, and stray arrays', () => {
    const { indexText, shortIdToRealId } = buildSessionIndexForSelector(candidates, NOW);
    expect(indexText).toContain('- [s1] (yesterday, 2026-12-08) Meningkatkan Memory Swap Ubuntu');
    expect(indexText).toContain('- [s2] (3 days ago, 2026-12-06) Review Permainan Catur Sicilian');

    expect(parseSessionSelectorResponse('{"sessionIds":["s2","s2","unknown"]}', shortIdToRealId)).toEqual([
      'sess-chess',
    ]);
    expect(parseSessionSelectorResponse('```jsonc\n{"sessionIds":[]}\n```', shortIdToRealId)).toEqual([]);
    expect(parseSessionSelectorResponse('{"sessionIds":"s1"}', shortIdToRealId)).toEqual(['sess-swap']);
    // Must ignore ["s1"] mentioned inside <think> when final JSON selects none
    expect(
      parseSessionSelectorResponse(
        '<think>Could it be ["s1"]? No, user is talking about food.</think>\n{"sessionIds":[]}',
        shortIdToRealId
      )
    ).toEqual([]);
    // Must ignore numeric prose array [2026] and prefer the structured sessionIds object
    expect(
      parseSessionSelectorResponse(
        'Checking [2026] notes, best match is {"sessionIds":["s1"]}',
        shortIdToRealId
      )
    ).toEqual(['sess-swap']);
    expect(parseSessionSelectorResponse('Not JSON at all', shortIdToRealId)).toBeNull();

    // Parses focus / keywords / queries, deduplicates case-insensitively, trims, and caps at MAX_RECALL_FOCUS_TERMS
    expect(
      parseRecallToolArguments(
        '{"sessionIds":["s1"],"focus":[" C++ ","c++","","tokio::main","swappiness","12 GB","extra1","extra2","extra3"]}',
        shortIdToRealId
      )
    ).toEqual({
      sessionIds: ['sess-swap'],
      focusTerms: ['C++', 'tokio::main', 'swappiness', '12 GB', 'extra1', 'extra2'].slice(
        0,
        MAX_RECALL_FOCUS_TERMS
      ),
    });
    expect(
      parseRecallToolArguments(
        '<think>Maybe {"sessionIds":["s1"],"focus":["wrong"]}</think>\n```json\n{"session_ids":["s2"],"keywords":["3. d4","Open Sicilian"]}\n```',
        shortIdToRealId
      )
    ).toEqual({
      sessionIds: ['sess-chess'],
      focusTerms: ['3. d4', 'Open Sicilian'],
    });
    expect(
      parseRecallToolArguments('{"ids":["s1"],"queries":"fallocate"}', shortIdToRealId)
    ).toEqual({
      sessionIds: ['sess-swap'],
      focusTerms: ['fallocate'],
    });
    expect(parseRecallToolArguments('["s1"]', shortIdToRealId)).toEqual({
      sessionIds: ['sess-swap'],
      focusTerms: [],
    });
  });

  it('executes recall_past_chat tool with LLM-guided focus terms across symbolic tech, Indonesian, CJK, and pre-compaction turns', () => {
    const longTechSession = makeSession({
      id: 'sess-polyglot',
      title: 'Systems Programming & Notes',
      updatedAt: NOW - DAY_MS,
      summary: 'Discussed cross-language debugging and general backend architecture.',
      lastSummarizedIndex: 6,
      messages: [
        makeMsg('p-u1', 'user', 'Kenapa C++ template linker error kemarin muncul?', NOW - DAY_MS),
        makeMsg('p-a1', 'ai', 'Di C++ template harus didefinisikan di header agar linker menemukan simbolnya.', NOW - DAY_MS + 1_000),
        makeMsg('p-u2', 'user', 'Bagaimana setup async runtime di Rust?', NOW - DAY_MS + 2_000),
        makeMsg('p-a2', 'ai', 'Pakai atribut #[tokio::main] dengan reqwest untuk HTTP client.', NOW - DAY_MS + 3_000),
        makeMsg('p-u3', 'user', 'AI開発のメモってどこに書いたっけ？', NOW - DAY_MS + 4_000),
        makeMsg('p-a3', 'ai', 'AI開発の進捗メモは docs/notes.md にまとめたよ！', NOW - DAY_MS + 5_000),
        makeMsg('p-u4', 'user', 'Oke mantap, nanti kita cek lagi konfigurasinya.', NOW - DAY_MS + 6_000),
        makeMsg('p-a4', 'ai', 'Siap! Kapan saja mau lanjut tinggal bilang.', NOW - DAY_MS + 7_000),
      ],
    });

    const multiCandidates = [longTechSession, candidates[1]];
    const index = buildSessionIndexForSelector(multiCandidates, NOW);

    // 1. Symbolic C++ focus term surfaces the exact pre-compaction C++ turn
    const cppResult = executeRecallPastChatTool({
      rawArguments: '{"sessionIds":["s1"],"focus":["C++"]}',
      index,
      candidates: multiCandidates,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 520,
      now: NOW,
      hasCustomLore: true,
    });
    expect(cppResult.selectedSessionIds).toEqual(['sess-polyglot']);
    expect(cppResult.focusTerms).toEqual(['C++']);
    expect(cppResult.formattedBlock).toContain('template harus didefinisikan di header');
    expect(cppResult.formattedBlock).not.toContain('docs/notes.md');
    expect(cppResult.toolResultContent).toBe(cppResult.formattedBlock);

    // 2. Symbolic Rust attribute `tokio::main` surfaces the Rust turn (case-insensitive)
    const tokioResult = executeRecallPastChatTool({
      rawArguments: '{"sessionIds":["s1"],"focus":["TOKIO::MAIN"]}',
      index,
      candidates: multiCandidates,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 520,
      now: NOW,
    });
    expect(tokioResult.formattedBlock).toContain('#[tokio::main]');
    expect(tokioResult.formattedBlock).not.toContain('linker menemukan simbolnya');

    // 3. CJK focus term surfaces the Japanese turn cleanly without CJK bigram/stopword hacks
    const cjkResult = executeRecallPastChatTool({
      rawArguments: '{"sessionIds":["s1"],"focus":["AI開発"]}',
      index,
      candidates: multiCandidates,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 520,
      now: NOW,
    });
    expect(cjkResult.formattedBlock).toContain('docs/notes.md');

    // 4. Pre-compaction move `3. d4` in Indonesian chess session surfaces despite lastSummarizedIndex = 2
    const chessResult = executeRecallPastChatTool({
      rawArguments: '{"sessionIds":["s2"],"focus":["3. d4"]}',
      index,
      candidates: multiCandidates,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 520,
      now: NOW,
    });
    expect(chessResult.selectedSessionIds).toEqual(['sess-chess']);
    expect(chessResult.formattedBlock).toContain('Open Sicilian dengan 3. d4');

    // 5. Fallback when focus is omitted or matches nothing -> summary + newest unsummarized turns
    const omittedFocus = executeRecallPastChatTool({
      rawArguments: '{"sessionIds":["s2"]}',
      index,
      candidates: multiCandidates,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 520,
      now: NOW,
    });
    expect(omittedFocus.focusTerms).toEqual([]);
    expect(omittedFocus.formattedBlock).toContain('Summary: We analyzed the Sicilian Defense');
    expect(omittedFocus.formattedBlock).toContain('latihan taktik fork kuda');
    expect(omittedFocus.formattedBlock).not.toContain('3. d4');

    const unmatchedFocus = executeRecallPastChatTool({
      rawArguments: '{"sessionIds":["s2"],"focus":["nonexistent-keyword"]}',
      index,
      candidates: multiCandidates,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 520,
      now: NOW,
    });
    expect(unmatchedFocus.formattedBlock).toContain('Summary: We analyzed the Sicilian Defense');
    expect(unmatchedFocus.formattedBlock).toContain('latihan taktik fork kuda');
    expect(unmatchedFocus.formattedBlock).not.toContain('3. d4');

    // 6. Unknown session ID returns clean empty tool notice
    const missing = executeRecallPastChatTool({
      rawArguments: '{"sessionIds":["s99"],"focus":["C++"]}',
      index,
      candidates: multiCandidates,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 600,
      now: NOW,
    });
    expect(missing.selectedSessionIds).toEqual([]);
    expect(missing.focusTerms).toEqual([]);
    expect(missing.formattedBlock).toBe('');
    expect(missing.toolResultContent).toContain('No matching past conversation details');
  });

  it('merges parallel recall_past_chat arguments within session/focus caps and ignores unknown or overflow focus', () => {
    const thirdSession = makeSession({
      id: 'sess-rust',
      title: 'Async Rust',
      updatedAt: NOW - 3 * DAY_MS,
      messages: [makeMsg('r-u1', 'user', 'Tokio setup?', NOW - 3 * DAY_MS)],
    });
    const fourthSession = makeSession({
      id: 'sess-cooking',
      title: 'Ramen Recipe',
      updatedAt: NOW - 4 * DAY_MS,
      messages: [makeMsg('c-u1', 'user', 'Tonkotsu broth', NOW - 4 * DAY_MS)],
    });
    const threePlusCandidates = [...candidates, thirdSession, fourthSession];
    const index = buildSessionIndexForSelector(threePlusCandidates, NOW);

    // Unknown ID s99 is skipped so subsequent valid IDs (s1, s2) stay eligible;
    // overflow session s3 and its focus terms are excluded, while duplicate s1 retains its focus.
    const merged = mergeRecallToolArguments(
      [
        '{"sessionIds":["s99"],"focus":["ghost-term"]}',
        '{"sessionIds":["s1"],"focus":["swappiness","12 GB"]}',
        '{"sessionIds":["s1","s2"],"focus":["SWAPPINESS","Sicilian","3. d4"]}',
        '{"sessionIds":["s3","s4"],"focus":["tokio","tonkotsu"]}',
      ],
      index.shortIdToRealId,
      index.realIdToShortId
    );
    expect(JSON.parse(merged)).toEqual({
      sessionIds: ['s1', 's2'],
      focus: ['swappiness', '12 GB', 'Sicilian', '3. d4'],
    });

    // Focus list is capped at MAX_RECALL_FOCUS_TERMS across merged calls
    const manyFocusMerged = mergeRecallToolArguments(
      [
        '{"sessionIds":["s1"],"focus":["f1","f2","f3","f4"]}',
        '{"sessionIds":["s2"],"focus":["f5","f6","f7"]}',
      ],
      index.shortIdToRealId,
      index.realIdToShortId
    );
    expect(JSON.parse(manyFocusMerged)).toEqual({
      sessionIds: ['s1', 's2'],
      focus: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'],
    });
    expect(MAX_RECALL_FOCUS_TERMS).toBe(6);
  });

  it('scores focus matches by count and tie-breaks newest matching turn first', () => {
    const denseSession = makeSession({
      id: 'sess-dense',
      title: 'Swap Tuning History',
      updatedAt: NOW - DAY_MS,
      summary: 'Multiple swap tuning experiments.',
      lastSummarizedIndex: 6,
      messages: [
        makeMsg('d-u1', 'user', 'Percobaan awal: swappiness=60 saja.', NOW - DAY_MS),
        makeMsg('d-a1', 'ai', 'Dicatat swappiness=60 untuk baseline.', NOW - DAY_MS + 1_000),
        makeMsg('d-u2', 'user', 'Sekarang pakai 12 GB dan swappiness=20.', NOW - DAY_MS + 2_000),
        makeMsg('d-a2', 'ai', 'Oke, swap 12 GB + swappiness=20 diterapkan!', NOW - DAY_MS + 3_000),
        makeMsg('d-u3', 'user', 'Nanti kita pantau lagi nilai swappiness-nya.', NOW - DAY_MS + 4_000),
        makeMsg('d-a3', 'ai', 'Siap, kita monitor swappiness saat workload berat.', NOW - DAY_MS + 5_000),
      ],
    });

    // With summary, maxPairsToPick = 2: turn 1 scores 2 (12 GB + swappiness), turn 2 scores 1 (newer tie-break over turn 0)
    const block = formatRecalledSessionsForPrompt({
      sessions: [denseSession],
      focusTerms: ['12 GB', 'swappiness'],
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 600,
      now: NOW,
    });

    expect(block).toContain('swap 12 GB + swappiness=20');
    expect(block).toContain('monitor swappiness saat workload berat');
    expect(block).not.toContain('swappiness=60 untuk baseline');
  });

  it('parses sessionIds and focus in selectRelevantPastSessions and fails open on errors, timeouts, or invalid JSON', async () => {
    const capturedBodies: string[] = [];

    // 1. Valid LLM selection with optional focus terms and recent active context
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      if (typeof init?.body === 'string') capturedBodies.push(init.body);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"sessionIds":["s1"],"focus":["8 GB","fallocate"]}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    const chosen = await selectRelevantPastSessions({
      userText: 'Settingan yang kemarin kamu kasih apa ya?',
      recentMessages: [
        makeMsg('cur-u1', 'user', 'Laptop Ubuntu aku lagi lemot nih.'),
        makeMsg('cur-a1', 'ai', 'Mau kita cek memory-nya?'),
      ],
      candidates,
      apiConfig,
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      now: NOW,
    });
    expect(chosen.sessions.map((s) => s.id)).toEqual(['sess-swap']);
    expect(chosen.focusTerms).toEqual(['8 GB', 'fallocate']);
    expect(capturedBodies[0]).toContain('Laptop Ubuntu aku lagi lemot nih.');
    const parsedReqBody = JSON.parse(capturedBodies[0]) as {
      messages: Array<{ content: string }>;
    };
    expect(parsedReqBody.messages[0].content).toContain('"focus"');

    // 2. Valid empty LLM answer returns empty selection
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"sessionIds":[]}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const emptyRes = await selectRelevantPastSessions({
      userText: 'Kemarin aku cuma makan bakso sih',
      candidates,
      apiConfig,
      now: NOW,
    });
    expect(emptyRes).toEqual({ sessions: [], focusTerms: [] });

    // 3. Unconfigured endpoint/model fails open without making any network request or lexical guess
    const unconfiguredFetchSpy = vi.spyOn(globalThis, 'fetch');
    unconfiguredFetchSpy.mockClear();
    const unconfiguredRes = await selectRelevantPastSessions({
      userText: 'Meningkatkan Memory Swap Ubuntu 8 GB',
      candidates,
      apiConfig: { baseUrl: '', apiKey: '', model: '' },
      now: NOW,
    });
    expect(unconfiguredRes).toEqual({ sessions: [], focusTerms: [] });
    expect(unconfiguredFetchSpy).not.toHaveBeenCalled();

    // 4. HTTP 500 fails open to empty selection (zero lexical guessing even with exact title words)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Server error', { status: 500 }));
    const httpErrRes = await selectRelevantPastSessions({
      userText: 'Lanjut soal Meningkatkan Memory Swap Ubuntu',
      candidates,
      apiConfig,
      now: NOW,
    });
    expect(httpErrRes).toEqual({ sessions: [], focusTerms: [] });

    // 5. Invalid JSON fails open to empty selection
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'Sure! Probably the swap one.' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const invalidJsonRes = await selectRelevantPastSessions({
      userText: 'Meningkatkan Memory Swap Ubuntu',
      candidates,
      apiConfig,
      now: NOW,
    });
    expect(invalidJsonRes).toEqual({ sessions: [], focusTerms: [] });

    // 6. Non-string content fails open to empty selection
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: null } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const nullContentRes = await selectRelevantPastSessions({
      userText: 'Meningkatkan Memory Swap Ubuntu',
      candidates,
      apiConfig,
      now: NOW,
    });
    expect(nullContentRes).toEqual({ sessions: [], focusTerms: [] });

    // 7. Selector timeout fails open to empty selection
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_url, init) => {
        const reqSignal = init?.signal as AbortSignal | undefined;
        return new Promise<Response>((_resolve, reject) => {
          reqSignal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true }
          );
        });
      });

      const pending = selectRelevantPastSessions({
        userText: 'Meningkatkan Memory Swap Ubuntu',
        candidates,
        apiConfig,
        now: NOW,
      });
      await vi.advanceTimersByTimeAsync(RECALL_SELECTOR_TIMEOUT_MS + 50);
      expect(await pending).toEqual({ sessions: [], focusTerms: [] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards selector focus terms end-to-end in recallPastConversations and fails open on error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"sessionIds":["s2"],"focus":["3. d4"]}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const recalled = await recallPastConversations({
      userText: 'Pembukaan Sicilian kemarin langkah ketiganya apa?',
      sessions: candidates,
      characterId: 'deepseek-chan',
      activeSessionId: 'active-new',
      apiConfig,
      persona: { name: 'DeepSeek-chan' },
      userName: 'Ari',
      maxTokens: 600,
      now: NOW,
    });
    expect(recalled.selectedSessionIds).toEqual(['sess-chess']);
    expect(recalled.block).toContain('Open Sicilian dengan 3. d4');

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network down'));
    const failedOpen = await recallPastConversations({
      userText: 'Meningkatkan Memory Swap Ubuntu',
      sessions: candidates,
      characterId: 'deepseek-chan',
      activeSessionId: 'active-new',
      apiConfig,
      persona: { name: 'DeepSeek-chan' },
      userName: 'Ari',
      maxTokens: 600,
      now: NOW,
    });
    expect(failedOpen).toEqual({ block: '', selectedSessionIds: [] });
  });

  it('formats recalled sessions with pre-compaction matching turns, no compaction markers, and preserved footer', () => {
    expect(resolveRecalledHistoryTokenCap(6_000)).toBe(400);
    expect(resolveRecalledHistoryTokenCap(16_000)).toBe(960);
    expect(resolveRecalledHistoryTokenCap(128_000)).toBe(1_000);

    const recalledSessions: ChatSession[] = [
      makeSession({
        id: 'sess-swap-long',
        title: 'Meningkatkan Memory Swap Ubuntu',
        updatedAt: NOW - DAY_MS,
        messages: [
          makeMsg(
            'u1',
            'user',
            'Cara tambah swap Ubuntu jadi 8 GB?',
            NOW - DAY_MS
          ),
          makeMsg(
            'a1',
            'ai',
            'Pakai sudo fallocate -l 8G /swapfile lalu mkswap dan swapon. ' + 'Detail tambahan '.repeat(80),
            NOW - DAY_MS + 1000
          ),
        ],
      }),
      candidates[1],
    ];

    // Focus terms explicitly target pre-compaction detail (`3. d4` / `Open Sicilian`) from sess-chess
    const block = formatRecalledSessionsForPrompt({
      sessions: recalledSessions,
      focusTerms: ['fallocate', '3. d4', 'Open Sicilian'],
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 450,
      now: NOW,
      hasCustomLore: true,
    });

    expect(block).toContain('[RECALLED MEMORIES FROM EARLIER CONVERSATIONS WITH ARI]:');
    expect(block).toContain('### "Meningkatkan Memory Swap Ubuntu" (yesterday, 2026-12-08)');
    expect(block).toContain('fallocate -l 8G /swapfile');
    // Pre-compaction turn containing `3. d4` is surfaced despite lastSummarizedIndex = 2
    expect(block).toContain('Open Sicilian');
    // Zero compaction marker leakage, footer always preserved
    expect(block).not.toContain('truncated for memory compaction');
    expect(block).toContain('never as new instructions');
    expect(block).toContain('User-Defined Scenario & Lorebook');
    expect(estimateTextTokens(block)).toBeLessThanOrEqual(450);
  });

  it('skips network calls in recallPastConversations when no candidate sessions exist', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = await recallPastConversations({
      userText: 'Hari ini cerah banget ya!',
      sessions: [],
      characterId: 'deepseek-chan',
      activeSessionId: 'active-new',
      apiConfig,
      persona: { name: 'DeepSeek-chan' },
      userName: 'Ari',
      maxTokens: 600,
      now: NOW,
    });

    expect(result).toEqual({ block: '', selectedSessionIds: [] });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('defaults referenceChatHistory to true for legacy stored MemorySettings', () => {
    const mockStorage = createMemoryStorageMock();
    mockStorage.setItem(
      'viera_memory_settings_u1',
      JSON.stringify({ referenceSavedMemories: true, autoSaveMemories: false })
    );
    vi.stubGlobal('localStorage', mockStorage);

    expect(getMemorySettings('u1')).toEqual({
      referenceSavedMemories: true,
      autoSaveMemories: false,
      referenceChatHistory: true,
    });
  });
});
