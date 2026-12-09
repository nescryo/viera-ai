import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/types';
import {
  CALIBRATION_MAX,
  CALIBRATION_MIN,
  DEFAULT_CLOUD_CONTEXT_BUDGET,
  DEFAULT_LOCAL_CONTEXT_BUDGET,
  MAX_CONTEXT_BUDGET_CAP,
  MAX_SUMMARIZER_INPUT_TOKENS,
  MESSAGE_OVERHEAD_TOKENS,
  MIN_HISTORY_BUDGET_TOKENS,
  estimateMessageTokens,
  estimateTextTokens,
  extractModelContextLength,
  getModelCalibration,
  isLocalEndpoint,
  planCompaction,
  recordPromptUsageCalibration,
  resetCalibrationCache,
  resolveContextBudgets,
  selectActiveMessages,
  truncatePlainTextToTokenBudget,
  truncateTextToTokenBudget,
  updateCalibrationFactor,
} from '../src/services/contextBudget';
import { readSSEResponseStream } from '../src/services/aiService';

function msg(
  id: string,
  sender: 'user' | 'ai',
  text: string,
  rawText?: string
): ChatMessage {
  return {
    id,
    sender,
    characterId: 'deepseek-chan',
    text,
    ...(rawText ? { rawText } : {}),
    timestamp: '12:00',
  };
}

function makeConversation(turns: number, charsPerMessage: number): ChatMessage[] {
  const list: ChatMessage[] = [];
  for (let i = 0; i < turns; i++) {
    list.push(msg(`u-${i}`, 'user', `u${i}: ` + 'a'.repeat(Math.max(1, charsPerMessage - 5))));
    list.push(msg(`a-${i}`, 'ai', `a${i}: ` + 'b'.repeat(Math.max(1, charsPerMessage - 5))));
  }
  return list;
}

beforeEach(() => {
  resetCalibrationCache();
});

describe('token estimation (CJK-aware)', () => {
  it('returns 0 for empty text and estimates Latin text at ~4 chars/token', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens('a'.repeat(400))).toBe(100);
  });

  it('estimates Japanese/CJK text at higher token density (~1.5 chars/token)', () => {
    const japanese = 'こんにちは世界今日もいい天気ですね'.repeat(10); // 170 CJK chars
    const latin = 'a'.repeat(japanese.length);
    expect(estimateTextTokens(japanese)).toBeGreaterThan(estimateTextTokens(latin) * 2);
  });

  it('prefers rawText over clean text when estimating message tokens (japanese-dub)', () => {
    const m = msg(
      '1',
      'ai',
      'Hello there!',
      '[happy] <ja>こんにちは！今日も会えて嬉しいです。</ja> Hello there!'
    );
    const plain = msg('2', 'ai', 'Hello there!');
    expect(estimateMessageTokens(m)).toBeGreaterThan(estimateMessageTokens(plain));
    expect(estimateMessageTokens(plain)).toBe(
      MESSAGE_OVERHEAD_TOKENS + estimateTextTokens('Hello there!')
    );
  });

  it('clamps out-of-range calibration multipliers safely', () => {
    const base = estimateTextTokens('a'.repeat(400), 1);
    expect(estimateTextTokens('a'.repeat(400), 10)).toBe(Math.ceil(base * CALIBRATION_MAX));
    expect(estimateTextTokens('a'.repeat(400), 0.05)).toBe(Math.ceil(base * CALIBRATION_MIN));
  });
});

describe('extractModelContextLength & isLocalEndpoint', () => {
  it('extracts context length from common OpenAI-compatible provider shapes', () => {
    expect(extractModelContextLength({ id: 'm1', context_length: 131072 })).toBe(131072);
    expect(
      extractModelContextLength({ id: 'm2', top_provider: { context_length: 1_048_576 } })
    ).toBe(1_048_576);
    expect(extractModelContextLength({ id: 'm3', context_window: 32768 })).toBe(32768);
    expect(extractModelContextLength({ id: 'm4', max_model_len: 65536 })).toBe(65536);
    expect(extractModelContextLength({ id: 'm5', input_token_limit: 1_000_000 })).toBe(1_000_000);
    expect(extractModelContextLength({ id: 'm6', n_ctx: 8192 })).toBe(8192);
  });

  it('ignores missing, non-numeric, or tiny values', () => {
    expect(extractModelContextLength(null)).toBeUndefined();
    expect(extractModelContextLength({ id: 'm1' })).toBeUndefined();
    expect(extractModelContextLength({ id: 'm2', context_length: 128 })).toBeUndefined();
    expect(extractModelContextLength({ id: 'm3', context_length: 'invalid' })).toBeUndefined();
  });

  it('identifies local endpoints and providers accurately', () => {
    expect(isLocalEndpoint('http://localhost:11434/v1', 'ollama')).toBe(true);
    expect(isLocalEndpoint('http://127.0.0.1:1234/v1', 'custom')).toBe(true);
    expect(isLocalEndpoint('https://api.deepseek.com', 'deepseek')).toBe(false);
    expect(isLocalEndpoint('https://openrouter.ai/api/v1', 'openrouter')).toBe(false);
  });
});

describe('resolveContextBudgets', () => {
  it('uses 70% of detected context_length and caps frontier 1M models at 180k', () => {
    const midModel = resolveContextBudgets({
      apiConfig: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'deepseek/deepseek-chat',
        modelContextLengths: { 'deepseek/deepseek-chat': 128_000 },
      },
      systemPromptTokens: 1_000,
    });
    expect(midModel.source).toBe('model-metadata');
    expect(midModel.totalBudget).toBe(Math.floor(128_000 * 0.7));
    expect(midModel.historyBudget).toBe(midModel.totalBudget - 1_000 - 4_096);

    const frontierModel = resolveContextBudgets({
      apiConfig: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'google/gemini-4-neon',
        modelContextLengths: { 'google/gemini-4-neon': 1_048_576 },
      },
      systemPromptTokens: 1_500,
    });
    expect(frontierModel.source).toBe('model-metadata');
    expect(frontierModel.totalBudget).toBe(MAX_CONTEXT_BUDGET_CAP);
    expect(frontierModel.historyBudget).toBe(MAX_CONTEXT_BUDGET_CAP - 1_500 - 4_096);
  });

  it('falls back to cloud/local defaults when context_length is absent', () => {
    const cloud = resolveContextBudgets({
      apiConfig: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
      systemPromptTokens: 1_200,
    });
    expect(cloud.source).toBe('cloud-default');
    expect(cloud.totalBudget).toBe(DEFAULT_CLOUD_CONTEXT_BUDGET);
    expect(cloud.outputReserveTokens).toBe(4_096);

    const local = resolveContextBudgets({
      apiConfig: { baseUrl: 'http://localhost:11434/v1', model: 'llama3', provider: 'ollama' },
      systemPromptTokens: 1_200,
    });
    expect(local.source).toBe('local-default');
    expect(local.totalBudget).toBe(DEFAULT_LOCAL_CONTEXT_BUDGET);
    // Output reserve scales proportionally on small local models so prompt + max_tokens stays valid
    expect(local.outputReserveTokens).toBe(Math.floor(DEFAULT_LOCAL_CONTEXT_BUDGET * 0.35));
    expect(local.historyBudget).toBeGreaterThanOrEqual(MIN_HISTORY_BUDGET_TOKENS);

    const tiny4k = resolveContextBudgets({
      apiConfig: {
        baseUrl: 'http://localhost:1234/v1',
        model: 'tiny-4k',
        modelContextLengths: { 'tiny-4k': 4_096 },
      },
      systemPromptTokens: 800,
    });
    expect(tiny4k.outputReserveTokens).toBeLessThan(4_096);
    expect(tiny4k.historyBudget + 800 + tiny4k.outputReserveTokens).toBeLessThanOrEqual(4_096);
  });
});

describe('selectActiveMessages', () => {
  it('keeps >50 short casual messages untouched when well within token budget', () => {
    const msgs = makeConversation(40, 40); // 80 short messages (~1,120 tokens)
    const selection = selectActiveMessages(msgs, 0, 10_000);
    expect(selection.trimmed).toBe(false);
    expect(selection.messages).toHaveLength(80);
    expect(selection.activeStartIndex).toBe(0);
  });

  it('starts at lastSummarizedIndex and trims from tail if over budget', () => {
    const msgs = makeConversation(10, 400); // 20 messages, ~104 tokens each
    const selection = selectActiveMessages(msgs, 4, 450);
    expect(selection.startIndex).toBe(4);
    expect(selection.trimmed).toBe(true);
    expect(selection.totalTokens).toBeLessThanOrEqual(450);
    expect(selection.messages[0].sender).toBe('user');
    expect(selection.messages[selection.messages.length - 1].id).toBe('a-9');
  });

  it('always retains at least the latest message even if lastSummarizedIndex is stale', () => {
    const msgs = makeConversation(2, 40); // 4 messages
    const selection = selectActiveMessages(msgs, 10, 1_000);
    expect(selection.messages).toHaveLength(1);
    expect(selection.messages[0].id).toBe('a-1');
  });

  it('skips leading orphaned assistant messages on the non-trimmed path when a user turn follows', () => {
    const msgs: ChatMessage[] = [
      msg('u-0', 'user', 'First prompt'),
      msg('a-0', 'ai', 'Orphaned reply'),
      msg('a-chess', 'ai', 'Consecutive assistant message'),
      msg('u-1', 'user', 'Next user turn'),
      msg('a-1', 'ai', 'Reply to next user turn'),
    ];
    const selection = selectActiveMessages(msgs, 1, 10_000);
    expect(selection.startIndex).toBe(1);
    expect(selection.activeStartIndex).toBe(3);
    expect(selection.trimmed).toBe(false);
    expect(selection.messages.map((m) => m.id)).toEqual(['u-1', 'a-1']);
    expect(selection.totalTokens).toBe(
      estimateMessageTokens(msgs[3]) + estimateMessageTokens(msgs[4])
    );
  });
});

describe('planCompaction (rolling / incremental)', () => {
  it('does not trigger below 80% of history budget even with >50 short messages', () => {
    const msgs = makeConversation(35, 40); // 70 short messages (~980 tokens)
    const budget = resolveContextBudgets({
      apiConfig: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
      systemPromptTokens: 1_000,
    });
    const plan = planCompaction({ messages: msgs, lastSummarizedIndex: 0, budget });
    expect(plan).toBeNull();
  });

  it('compacts only the oldest ~35% unsummarized slice and keeps newest turns raw on clean boundaries', () => {
    const msgs = makeConversation(20, 400); // 40 messages, ~104 tokens each (~4,160 tokens total)
    const budget = resolveContextBudgets({
      apiConfig: { baseUrl: 'http://localhost:11434/v1', model: 'llama3', provider: 'ollama' },
      systemPromptTokens: 900,
    });
    // Local default 6000 - 900 - 2100 = 3000 historyBudget -> trigger = 2400, slice target = 1050
    const plan = planCompaction({ messages: msgs, lastSummarizedIndex: 0, budget });
    expect(plan).not.toBeNull();
    expect(plan!.fromIndex).toBe(0);
    // Clean turn boundary: last compacted message should be an 'ai' reply, next unsummarized is 'user'
    expect(plan!.messagesToCompact[plan!.messagesToCompact.length - 1].sender).toBe('ai');
    expect(msgs[plan!.toIndex].sender).toBe('user');
    // Majority of messages remain raw
    expect(msgs.length - plan!.toIndex).toBeGreaterThan(plan!.messagesToCompact.length);

    // Second compaction cycle starts strictly at previous toIndex, never index 0
    const moreMsgs = [...msgs, ...makeConversation(15, 400).map((m, idx) => ({ ...m, id: `extra-${idx}` }))];
    const secondPlan = planCompaction({
      messages: moreMsgs,
      lastSummarizedIndex: plan!.toIndex,
      budget,
    });
    expect(secondPlan).not.toBeNull();
    expect(secondPlan!.fromIndex).toBe(plan!.toIndex);
    expect(secondPlan!.toIndex).toBeGreaterThan(plan!.toIndex);
  });

  it('caps a single summarizer slice at MAX_SUMMARIZER_INPUT_TOKENS for 1M-class budgets', () => {
    const msgs = makeConversation(120, 4_000); // 240 messages, ~1,004 tokens each (~240k tokens)
    const budget = resolveContextBudgets({
      apiConfig: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'google/gemini-4-neon',
        modelContextLengths: { 'google/gemini-4-neon': 1_048_576 },
      },
      systemPromptTokens: 1_500,
    });
    const plan = planCompaction({ messages: msgs, lastSummarizedIndex: 0, budget });
    expect(plan).not.toBeNull();
    expect(plan!.sliceTokens).toBeLessThanOrEqual(MAX_SUMMARIZER_INPUT_TOKENS);
    expect(plan!.maxInputTokens).toBe(MAX_SUMMARIZER_INPUT_TOKENS);
  });

  it('truncates an oversized head message copy to prevent head-of-line compaction deadlock', () => {
    const giantLog = 'HEAD_MARKER ' + 'log line '.repeat(40_000) + ' TAIL_MARKER'; // ~90k tokens
    const msgs: ChatMessage[] = [
      msg('u-giant', 'user', giantLog, giantLog),
      msg('a-0', 'ai', 'Got it, let me inspect that log.'),
      msg('u-1', 'user', 'What did you find?'),
      msg('a-1', 'ai', 'Looks like a timeout in the worker.'),
    ];
    const localBudget = resolveContextBudgets({
      apiConfig: { baseUrl: 'http://localhost:11434/v1', model: 'llama3', provider: 'ollama' },
      systemPromptTokens: 900,
    });
    const plan = planCompaction({ messages: msgs, lastSummarizedIndex: 0, budget: localBudget });
    expect(plan).not.toBeNull();
    expect(plan!.fromIndex).toBe(0);
    expect(plan!.toIndex).toBe(2);
    expect(msgs[plan!.toIndex].sender).toBe('user');
    expect(plan!.sliceTokens).toBeLessThanOrEqual(plan!.maxInputTokens);
    expect(plan!.sliceTokens).toBeLessThanOrEqual(MAX_SUMMARIZER_INPUT_TOKENS);
    // Truncated copy preserves both beginning and end while leaving original message untouched
    expect(plan!.messagesToCompact[0].text).toContain('HEAD_MARKER');
    expect(plan!.messagesToCompact[0].text).toContain('TAIL_MARKER');
    expect(plan!.messagesToCompact[0].text).toContain('truncated for memory compaction');
    expect(plan!.messagesToCompact[1].id).toBe('a-0');
    expect(msgs[0].text).toBe(giantLog);
  });

  it('keeps next turn valid when an oversized user message is followed by an oversized AI reply', () => {
    const giantUser = 'USER_START ' + 'u '.repeat(40_000) + ' USER_END';
    const giantAi = 'AI_START ' + 'a '.repeat(40_000) + ' AI_END';
    const msgs: ChatMessage[] = [
      msg('u-giant', 'user', giantUser, giantUser),
      msg('a-giant', 'ai', giantAi, giantAi),
      msg('u-1', 'user', 'Follow-up question'),
      msg('a-1', 'ai', 'Follow-up answer'),
    ];
    const localBudget = resolveContextBudgets({
      apiConfig: { baseUrl: 'http://localhost:11434/v1', model: 'llama3', provider: 'ollama' },
      systemPromptTokens: 900,
    });
    const plan = planCompaction({ messages: msgs, lastSummarizedIndex: 0, budget: localBudget });
    expect(plan).not.toBeNull();
    expect(plan!.toIndex).toBe(1);
    expect(plan!.sliceTokens).toBeLessThanOrEqual(plan!.maxInputTokens);

    // Even though `toIndex` landed on `a-giant`, active selection starts cleanly on `u-1`.
    const nextSelection = selectActiveMessages(msgs, plan!.toIndex, 100_000);
    expect(nextSelection.messages[0].sender).toBe('user');
    expect(nextSelection.messages[0].id).toBe('u-1');
  });
});

describe('truncateTextToTokenBudget', () => {
  it('enforces the token limit strictly for both Latin and CJK text under high calibration', () => {
    const cjk = '日本語の長い会話ログをテストしています。'.repeat(500);
    const truncatedCjk = truncateTextToTokenBudget(cjk, 300, CALIBRATION_MAX);
    expect(estimateTextTokens(truncatedCjk, CALIBRATION_MAX)).toBeLessThanOrEqual(300);

    const latin = 'BEGIN ' + 'word '.repeat(2_000) + ' END';
    const truncatedLatin = truncateTextToTokenBudget(latin, 200, 1.4);
    expect(estimateTextTokens(truncatedLatin, 1.4)).toBeLessThanOrEqual(200);
    expect(truncatedLatin).toContain('BEGIN');
    expect(truncatedLatin).toContain('END');
  });

  it('truncates plain text with an inline ellipsis without compaction markers', () => {
    const longLine = 'Ubuntu swap configuration with fallocate and swappiness tuning '.repeat(40);
    const clipped = truncatePlainTextToTokenBudget(longLine, 30, 1.2);
    expect(estimateTextTokens(clipped, 1.2)).toBeLessThanOrEqual(30);
    expect(clipped.endsWith('...')).toBe(true);
    expect(clipped).not.toContain('truncated for memory compaction');
    expect(clipped).not.toContain('\n');

    const cjk = '日本語の長い会話ログをテストしています。'.repeat(100);
    const clippedCjk = truncatePlainTextToTokenBudget(cjk, 25, CALIBRATION_MAX);
    expect(estimateTextTokens(clippedCjk, CALIBRATION_MAX)).toBeLessThanOrEqual(25);
    expect(clippedCjk.endsWith('...')).toBe(true);
  });
});

describe('passive prompt-token calibration & SSE usage parsing', () => {
  it('updates calibration smoothly via EMA and ignores tiny prompts', () => {
    expect(updateCalibrationFactor(1, 50, 80)).toBe(1);
    const next = updateCalibrationFactor(1, 1_000, 1_400);
    expect(next).toBeGreaterThan(1);
    expect(next).toBeLessThan(1.4);

    recordPromptUsageCalibration('https://api.deepseek.com', 'deepseek-chat', 1_000, 1_300);
    expect(getModelCalibration('https://api.deepseek.com', 'deepseek-chat')).toBeGreaterThan(1);
  });

  it('reads streamed tokens and optional usage.prompt_tokens from SSE chunks', async () => {
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"world!"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":1234,"completion_tokens":12,"total_tokens":1246}}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(ssePayload));
        controller.close();
      },
    });
    const response = new Response(stream);

    let receivedUsage: number | undefined;
    const text = await readSSEResponseStream(
      response,
      () => {},
      (usage) => {
        if (usage.promptTokens !== undefined) receivedUsage = usage.promptTokens;
      }
    );

    expect(text).toBe('Hello world!');
    expect(receivedUsage).toBe(1234);
  });
});
