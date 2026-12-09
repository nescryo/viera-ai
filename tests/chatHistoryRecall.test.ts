import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiConfig, ChatMessage, ChatSession } from '../src/types';
import { estimateTextTokens } from '../src/services/contextBudget';
import {
  MAX_RECALL_CANDIDATE_SESSIONS,
  buildSessionIndexForSelector,
  formatRecalledSessionsForPrompt,
  getRecallCandidateSessions,
  parseSessionSelectorResponse,
  recallPastConversations,
  resolveRecalledHistoryTokenCap,
  selectFallbackPastSessions,
  selectRelevantPastSessions,
  shouldRecallPastSessions,
} from '../src/services/memory/chatHistoryRecall';
import {
  generateSessionTitle,
  isSubstantiveForTitle,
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
  it('applies a minimal structural guard without a brittle phatic regex (and runs linearly on long laughter)', () => {
    expect(isSubstantiveForTitle('')).toBe(false);
    expect(isSubstantiveForTitle('   ')).toBe(false);
    expect(isSubstantiveForTitle('😂😂')).toBe(false);
    expect(isSubstantiveForTitle('???')).toBe(false);
    expect(isSubstantiveForTitle('12345')).toBe(false);
    expect(isSubstantiveForTitle('a')).toBe(false);

    // Words like "know" / "now" and long Indonesian laughter must never be rejected or stall regex backtracking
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

  it('sanitizes think blocks, markdown prefixes, quotes, and rejects NONE, emojis, or secrets', () => {
    expect(sanitizeGeneratedTitle('Title: "Meningkatkan Memory Swap Ubuntu."')).toBe(
      'Meningkatkan Memory Swap Ubuntu'
    );
    expect(sanitizeGeneratedTitle('**Title:** Meningkatkan Memory Swap Ubuntu')).toBe(
      'Meningkatkan Memory Swap Ubuntu'
    );
    expect(sanitizeGeneratedTitle('## Title: Swap Ubuntu')).toBe('Swap Ubuntu');
    expect(sanitizeGeneratedTitle('タイトル: 「Rustの非同期設計」')).toBe('Rustの非同期設計');
    expect(sanitizeGeneratedTitle('```plain-text\n**Saved Vs Episodic Memory Design**\n```')).toBe(
      'Saved Vs Episodic Memory Design'
    );
    expect(
      sanitizeGeneratedTitle('<think>\nLet me pick a title...\n</think>\nMeningkatkan Memory Swap Ubuntu')
    ).toBe('Meningkatkan Memory Swap Ubuntu');
    // Unclosed <think> should never leak `<think>` as a permanent session title
    expect(sanitizeGeneratedTitle('<think>\nStill thinking without closing tag')).toBeNull();
    // Preserves legitimate internal quote pairs instead of breaking them
    expect(sanitizeGeneratedTitle('"Async" vs "Sync"')).toBe('"Async" vs "Sync"');
    expect(sanitizeGeneratedTitle('「Async」と「Sync」')).toBe('「Async」と「Sync」');

    // LLM self-gate `NONE`, generic placeholders, symbols only, and secrets are rejected
    expect(sanitizeGeneratedTitle('NONE')).toBeNull();
    expect(sanitizeGeneratedTitle('none.')).toBeNull();
    expect(sanitizeGeneratedTitle('New conversation')).toBeNull();
    expect(sanitizeGeneratedTitle('Chat')).toBeNull();
    expect(sanitizeGeneratedTitle('🔥🔥🔥')).toBeNull();
    expect(sanitizeGeneratedTitle('Using sk-or-v1-abc123def456ghi789 Key')).toBeNull();
  });

  it('generates and applies auto-title once, respects LLM NONE self-gate, redacts secrets, and protects manual renames', async () => {
    const mockStorage = createMemoryStorageMock();
    vi.stubGlobal('localStorage', mockStorage);

    const userId = 'user-title-1';
    const sess = createSession(userId, 'deepseek-chan');
    updateSessionMessages(userId, sess.id, [
      makeMsg('u1', 'user', 'Bantu aku meningkatkan memory swap di Ubuntu pakai key sk-or-v1-abc123def456ghi789'),
      makeMsg('a1', 'ai', 'Oke, kita cek dulu free -h lalu buat swapfile.'),
    ]);

    const capturedBodies: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      if (typeof init?.body === 'string') capturedBodies.push(init.body);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '"Meningkatkan Memory Swap Ubuntu"' } }],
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
    expect(capturedBodies[0]).not.toContain('sk-or-v1-abc123def456ghi789');
    expect(capturedBodies[0]).toContain('[redacted]');

    const updated = applyAutoSessionTitle(userId, sess.id, generated!);
    expect(updated?.title).toBe('Meningkatkan Memory Swap Ubuntu');
    expect(updated?.titleSource).toBe('auto');

    // LLM returning NONE for greetings leaves the title untouched
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'NONE' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const skipped = await generateSessionTitle({
      messages: [makeMsg('g1', 'user', 'Halo pagi!'), makeMsg('g2', 'ai', 'Pagi juga!')],
      persona: { name: 'DeepSeek-chan' },
      apiConfig: { baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' },
    });
    expect(skipped).toBeNull();

    // Manual rename always takes priority and blocks subsequent auto-title calls
    const sess2 = createSession(userId, 'deepseek-chan');
    updateSessionTitle(userId, sess2.id, 'Judul Manual Saya', 'manual');
    expect(applyAutoSessionTitle(userId, sess2.id, 'Judul Otomatis')).toBeNull();
    expect(getSession(userId, sess2.id)?.title).toBe('Judul Manual Saya');
  });
});

describe('chatHistoryRecall candidates & Dual Gate', () => {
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

  it('skips normal chat turns and triggers on explicit ID/EN/JA cues or title topic matches', () => {
    const candidates = [
      makeSession({ id: 'swap', title: 'Meningkatkan Memory Swap Ubuntu' }),
      makeSession({ id: 'rust', title: 'Rewriting Everything in Rust' }),
      makeSession({ id: 'rekaluna', title: 'Analisis Repository GitHub Rekaluna Dev' }),
    ];

    expect(shouldRecallPastSessions('Halo, apa kabar hari ini?', candidates)).toEqual({
      shouldRun: false,
      reason: 'skip',
      matchedSessionIds: [],
    });
    expect(shouldRecallPastSessions('Buatkan aku resep nasi goreng enak', candidates).shouldRun).toBe(
      false
    );

    const explicitId = shouldRecallPastSessions('Kemarin kita bahas apa ya?', candidates);
    expect(explicitId.shouldRun).toBe(true);
    expect(explicitId.reason).toBe('explicit');

    const explicitEn = shouldRecallPastSessions('What did we talk about last time?', candidates);
    expect(explicitEn.shouldRun).toBe(true);
    expect(explicitEn.reason).toBe('explicit');

    const explicitJa = shouldRecallPastSessions('前に話した内容覚えてる？', candidates);
    expect(explicitJa.shouldRun).toBe(true);
    expect(explicitJa.reason).toBe('explicit');

    const topicMatch = shouldRecallPastSessions(
      'Lanjut konfigurasi memory swap Ubuntu yuk',
      candidates
    );
    expect(topicMatch.shouldRun).toBe(true);
    expect(topicMatch.reason).toBe('title_match');
    expect(topicMatch.matchedSessionIds[0]).toBe('swap');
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

describe('chatHistoryRecall JSON selector, fallback, and formatting', () => {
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
        makeMsg('ca1', 'ai', 'Coba Open Sicilian dengan 3. d4.', NOW - 3 * DAY_MS + 1000),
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

  it('builds short-ID session index with relative age and parses valid / empty / malformed JSON', () => {
    const { indexText, shortIdToRealId } = buildSessionIndexForSelector(candidates, NOW);
    expect(indexText).toContain('- [s1] (yesterday, 2026-12-08) Meningkatkan Memory Swap Ubuntu');
    expect(indexText).toContain('- [s2] (3 days ago, 2026-12-06) Review Permainan Catur Sicilian');

    expect(parseSessionSelectorResponse('{"sessionIds":["s2","s2","unknown"]}', shortIdToRealId)).toEqual([
      'sess-chess',
    ]);
    expect(parseSessionSelectorResponse('```json\n{"sessionIds":[]}\n```', shortIdToRealId)).toEqual([]);
    expect(parseSessionSelectorResponse('Not JSON at all', shortIdToRealId)).toBeNull();
  });

  it('respects valid LLM empty selection and fails open to client fallback on HTTP error', async () => {
    // 1. Valid LLM selection
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"sessionIds":["s1"]}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const chosen = await selectRelevantPastSessions({
      userText: 'Kemarin kita bahas swap Ubuntu berapa GB ya?',
      candidates,
      apiConfig,
      now: NOW,
      gateReason: 'explicit',
    });
    expect(chosen.map((s) => s.id)).toEqual(['sess-swap']);

    // 2. Valid empty LLM answer must NOT be overridden by fallback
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
      gateReason: 'explicit',
    });
    expect(emptyRes).toEqual([]);

    // 3. HTTP 500 triggers fail-open fallback
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Server error', { status: 500 }));
    const fallbackRes = await selectRelevantPastSessions({
      userText: 'Lanjut soal memory swap Ubuntu tadi',
      candidates,
      apiConfig,
      now: NOW,
      gateReason: 'title_match',
    });
    expect(fallbackRes.map((s) => s.id)).toEqual(['sess-swap']);

    // 4. Generic explicit fallback returns newest sessions when no keyword matches
    const genericFallback = selectFallbackPastSessions(
      'Kemarin kita ngobrolin apa aja ya?',
      candidates,
      'explicit'
    );
    expect(genericFallback.map((s) => s.id)).toEqual(['sess-swap', 'sess-chess']);
  });

  it('formats recalled sessions with summary + unsummarized turns strictly within token budget', () => {
    expect(resolveRecalledHistoryTokenCap(6_000)).toBe(400);
    expect(resolveRecalledHistoryTokenCap(16_000)).toBe(960);
    expect(resolveRecalledHistoryTokenCap(128_000)).toBe(1_000);

    const block = formatRecalledSessionsForPrompt({
      sessions: candidates,
      userText: 'Kemarin swap Ubuntu berapa GB dan latihan catur apa?',
      userName: 'Ari',
      personaName: 'DeepSeek-chan',
      maxTokens: 600,
      now: NOW,
      hasCustomLore: true,
    });

    expect(block).toContain('[RECALLED PAST CONVERSATIONS (ON-DEMAND)]:');
    expect(block).toContain('### Session: "Meningkatkan Memory Swap Ubuntu" (yesterday, 2026-12-08)');
    expect(block).toContain('fallocate -l 8G /swapfile');
    expect(block).toContain('### Session: "Review Permainan Catur Sicilian" (3 days ago, 2026-12-06)');
    expect(block).toContain('Summary: We analyzed the Sicilian Defense opening');
    expect(block).toContain('User-Defined Scenario & Lorebook');
    expect(estimateTextTokens(block)).toBeLessThanOrEqual(600);
  });

  it('skips network calls entirely on normal turns in recallPastConversations', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = await recallPastConversations({
      userText: 'Hari ini cerah banget ya!',
      sessions: candidates,
      characterId: 'deepseek-chan',
      activeSessionId: 'active-new',
      apiConfig,
      persona: { name: 'DeepSeek-chan' },
      userName: 'Ari',
      maxTokens: 600,
      now: NOW,
    });

    expect(result).toEqual({ block: '', selectedSessionIds: [], gateReason: 'skip' });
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
