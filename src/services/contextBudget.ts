import type { ApiConfig, ChatMessage } from '../types';

/** Fraction of a model's reported context_length allocated to our working context budget. */
export const CONTEXT_UTILIZATION_RATIO = 0.7;

/** Hard ceiling for total working budget (stays safely under common 200k long-context pricing cliffs). */
export const MAX_CONTEXT_BUDGET_CAP = 180_000;

/** Fallback total context budget when `/models` does not report `context_length` for cloud endpoints. */
export const DEFAULT_CLOUD_CONTEXT_BUDGET = 16_000;

/** Fallback total context budget when `/models` does not report `context_length` for local endpoints. */
export const DEFAULT_LOCAL_CONTEXT_BUDGET = 6_000;

/** Default token reserve for model completion output (matches `max_tokens: 4096`). */
export const DEFAULT_OUTPUT_RESERVE_TOKENS = 4_096;

/** Minimum usable history budget floor so small local models never collapse to zero history. */
export const MIN_HISTORY_BUDGET_TOKENS = 1_024;

/** Trigger rolling compaction once unsummarized history reaches 80% of the history budget. */
export const COMPACTION_TRIGGER_RATIO = 0.8;

/** Compact the oldest ~35% of the history budget so ~50-60% of recent turns stay raw. */
export const COMPACTION_SLICE_RATIO = 0.35;

/** Minimum number of unsummarized messages required before rolling compaction can run. */
export const MIN_UNSUMMARIZED_TO_COMPACT = 4;

/** Always retain at least the newest turn (2 messages) raw when splitting for compaction. */
export const MIN_RAW_TAIL_MESSAGES = 2;

/** Estimated per-message framing overhead (role tags, separators). */
export const MESSAGE_OVERHEAD_TOKENS = 4;

/** Cap a single background summarization request so large windows stay within timeout limits. */
export const MAX_SUMMARIZER_INPUT_TOKENS = 48_000;

/** Clamping bounds and EMA smoothing weight for passive `usage.prompt_tokens` calibration. */
export const CALIBRATION_MIN = 0.6;
export const CALIBRATION_MAX = 1.6;
export const CALIBRATION_ALPHA = 0.35;
const MIN_CALIBRATION_TOKENS = 200;

/** Marker inserted when an oversized single message must be truncated for background compaction. */
const TRUNCATION_MARKER = '\n...[truncated for memory compaction]...\n';

/** Matches CJK ideographs, Japanese Kana, Korean Hangul, and fullwidth symbols. */
const CJK_CHAR_REGEX = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/g;

export type BudgetSource = 'model-metadata' | 'local-default' | 'cloud-default';

export interface ContextBudget {
  totalBudget: number;
  historyBudget: number;
  /** Effective completion token budget (`max_tokens`) scaled safely for small local models. */
  outputReserveTokens: number;
  triggerTokens: number;
  compactionSliceTokens: number;
  detectedContextLength?: number;
  source: BudgetSource;
}

export interface ActiveContextSelection {
  messages: ChatMessage[];
  /** Clamped `lastSummarizedIndex` where unsummarized history starts. */
  startIndex: number;
  /** Index in the full `messages` array of the first message actually sent to the LLM. */
  activeStartIndex: number;
  /** Estimated total tokens of the selected active messages. */
  totalTokens: number;
  /** True when tail safety trimming dropped older unsummarized messages to stay within budget. */
  trimmed: boolean;
}

export interface CompactionPlan {
  /** Inclusive start index in `messages` for the slice to summarize. */
  fromIndex: number;
  /** Exclusive end index in `messages` (becomes the new `lastSummarizedIndex`). */
  toIndex: number;
  /** Only the oldest unsummarized messages to feed into `generateEpisodicMemory` (oversized head copies truncated safely). */
  messagesToCompact: ChatMessage[];
  /** Estimated tokens of `messagesToCompact` (guaranteed `<= maxInputTokens`). */
  sliceTokens: number;
  /** Maximum transcript token budget enforced for this compaction call. */
  maxInputTokens: number;
  /** Estimated tokens of all unsummarized messages before compaction. */
  unsummarizedTokens: number;
}

const calibrationCache = new Map<string, number>();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getCalibrationKey(baseUrl: string, model: string): string {
  return `${(baseUrl || '').trim().toLowerCase()}::${(model || '').trim().toLowerCase()}`;
}

/**
 * Detects whether an API endpoint is a local inference server (Ollama, LM Studio, localhost).
 */
export function isLocalEndpoint(baseUrl?: string, provider?: string): boolean {
  const normalizedProvider = (provider || '').trim().toLowerCase();
  if (normalizedProvider === 'ollama' || normalizedProvider === 'lmstudio') {
    return true;
  }

  const trimmedUrl = (baseUrl || '').trim().toLowerCase();
  if (!trimmedUrl) return false;

  try {
    const withProtocol = /^https?:\/\//i.test(trimmedUrl) ? trimmedUrl : `http://${trimmedUrl}`;
    const hostname = new URL(withProtocol).hostname.toLowerCase();
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      hostname === '[::1]' ||
      hostname.endsWith('.local')
    );
  } catch {
    return /(?:localhost|127\.0\.0\.1|0\.0\.0\.0)/.test(trimmedUrl);
  }
}

/**
 * Extracts a positive model context length from common OpenAI-compatible `/models` entry shapes.
 * Supports OpenRouter (`context_length`, `top_provider.context_length`), Groq (`context_window`),
 * vLLM (`max_model_len`), Gemini-style (`input_token_limit`), and local runners (`n_ctx`).
 */
export function extractModelContextLength(rawModel: unknown): number | undefined {
  if (!rawModel || typeof rawModel !== 'object') return undefined;
  const obj = rawModel as Record<string, unknown>;
  const topProvider = obj.top_provider && typeof obj.top_provider === 'object'
    ? (obj.top_provider as Record<string, unknown>)
    : undefined;

  const candidates: unknown[] = [
    obj.context_length,
    topProvider?.context_length,
    obj.context_window,
    obj.max_model_len,
    obj.input_token_limit,
    obj.max_context_length,
    obj.n_ctx,
  ];

  for (const candidate of candidates) {
    const num = typeof candidate === 'number' ? candidate : Number(candidate);
    if (Number.isFinite(num) && num >= 512) {
      return Math.floor(num);
    }
  }

  return undefined;
}

/**
 * Estimates token count for arbitrary text using a fast, CJK-aware heuristic.
 * Latin/ASCII text averages ~4 chars/token; CJK/Japanese text averages ~1.5 chars/token.
 */
export function estimateTextTokens(text: string, calibration = 1): number {
  if (!text) return 0;
  const safeCalibration = Number.isFinite(calibration)
    ? clamp(calibration, CALIBRATION_MIN, CALIBRATION_MAX)
    : 1;

  const cjkMatches = text.match(CJK_CHAR_REGEX);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  const rawEstimate = cjkCount / 1.5 + otherCount / 4;

  return Math.max(1, Math.ceil(rawEstimate * safeCalibration));
}

/**
 * Estimates token count for a single chat message including role/framing overhead.
 */
export function estimateMessageTokens(
  message: Pick<ChatMessage, 'text' | 'rawText'>,
  calibration = 1
): number {
  const content = message.rawText || message.text || '';
  return MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(content, calibration);
}

function avoidBrokenHighSurrogateEnd(text: string, endIndex: number): number {
  if (endIndex <= 0 || endIndex >= text.length) return endIndex;
  const code = text.charCodeAt(endIndex - 1);
  // Avoid ending on an unpaired UTF-16 high surrogate (0xD800..0xDBFF).
  return code >= 0xd800 && code <= 0xdbff ? endIndex - 1 : endIndex;
}

function avoidBrokenLowSurrogateStart(text: string, startIndex: number): number {
  if (startIndex <= 0 || startIndex >= text.length) return startIndex;
  const code = text.charCodeAt(startIndex);
  // Avoid starting on an unpaired UTF-16 low surrogate (0xDC00..0xDFFF).
  return code >= 0xdc00 && code <= 0xdfff ? startIndex + 1 : startIndex;
}

function takePrefixWithinTokens(text: string, maxTokens: number, calibration: number): string {
  if (!text || maxTokens <= 0) return '';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTextTokens(text.slice(0, mid), calibration) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, avoidBrokenHighSurrogateEnd(text, lo));
}

function takeSuffixWithinTokens(text: string, maxTokens: number, calibration: number): string {
  if (!text || maxTokens <= 0) return '';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const start = text.length - mid;
    if (estimateTextTokens(text.slice(start), calibration) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const start = avoidBrokenLowSurrogateStart(text, text.length - lo);
  return text.slice(start);
}

/**
 * Truncates text so its estimated token count is guaranteed to be `<= maxTokens`.
 * Preserves both the beginning (~75%) and ending (~25%) of oversized content so context
 * and conclusions are retained for memory summarization.
 */
export function truncateTextToTokenBudget(
  text: string,
  maxTokens: number,
  calibration = 1
): string {
  if (!text || maxTokens <= 0) return '';
  const safeMaxTokens = Math.floor(maxTokens);
  if (safeMaxTokens <= 0) return '';
  if (estimateTextTokens(text, calibration) <= safeMaxTokens) {
    return text;
  }

  const markerTokens = estimateTextTokens(TRUNCATION_MARKER, calibration);
  if (safeMaxTokens <= markerTokens + 2) {
    return takePrefixWithinTokens(text, safeMaxTokens, calibration);
  }

  const contentBudget = safeMaxTokens - markerTokens;
  const headBudget = Math.max(1, Math.floor(contentBudget * 0.75));
  const tailBudget = Math.max(1, contentBudget - headBudget);

  const head = takePrefixWithinTokens(text, headBudget, calibration);
  const tail = takeSuffixWithinTokens(text, tailBudget, calibration);
  return `${head}${TRUNCATION_MARKER}${tail}`;
}

/**
 * Truncates text cleanly to a prefix ending in `...` so its estimated token count is
 * strictly `<= maxTokens` without injecting multi-line compaction markers.
 */
export function truncatePlainTextToTokenBudget(
  text: string,
  maxTokens: number,
  calibration = 1
): string {
  if (!text || !Number.isFinite(maxTokens) || maxTokens <= 0) return '';
  const safeMaxTokens = Math.floor(maxTokens);
  if (safeMaxTokens <= 0) return '';
  if (estimateTextTokens(text, calibration) <= safeMaxTokens) {
    return text;
  }

  const ellipsis = '...';
  const ellipsisTokens = estimateTextTokens(ellipsis, calibration);
  if (safeMaxTokens <= ellipsisTokens) {
    return takePrefixWithinTokens(text, safeMaxTokens, calibration).trimEnd();
  }

  let prefix = takePrefixWithinTokens(text, safeMaxTokens - ellipsisTokens, calibration).trimEnd();
  if (!prefix) {
    return takePrefixWithinTokens(text, safeMaxTokens, calibration).trimEnd();
  }

  // Prefer breaking cleanly on a space near the end for spaced scripts.
  if (prefix.length < text.length && !/\s/.test(text[prefix.length] ?? '')) {
    const lastSpace = prefix.lastIndexOf(' ');
    if (lastSpace > Math.floor(prefix.length * 0.7)) {
      prefix = prefix.slice(0, lastSpace).trimEnd();
    }
  }

  let candidate = `${prefix}${ellipsis}`;
  while (prefix.length > 0 && estimateTextTokens(candidate, calibration) > safeMaxTokens) {
    const nextLen = avoidBrokenHighSurrogateEnd(prefix, prefix.length - 1);
    prefix = prefix.slice(0, nextLen).trimEnd();
    candidate = prefix ? `${prefix}${ellipsis}` : '';
  }

  return candidate;
}

/**
 * Resolves the active context and compaction token budgets for the configured provider/model.
 */
export function resolveContextBudgets(input: {
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'model' | 'provider' | 'modelContextLengths'>;
  systemPromptTokens: number;
  outputReserveTokens?: number;
}): ContextBudget {
  const { apiConfig, systemPromptTokens, outputReserveTokens = DEFAULT_OUTPUT_RESERVE_TOKENS } = input;
  const modelKey = (apiConfig.model || '').trim();
  const rawDetected = modelKey ? apiConfig.modelContextLengths?.[modelKey] : undefined;
  const detectedContextLength =
    typeof rawDetected === 'number' && Number.isFinite(rawDetected) && rawDetected >= 512
      ? Math.floor(rawDetected)
      : undefined;

  let totalBudget: number;
  let source: BudgetSource;

  if (detectedContextLength !== undefined) {
    totalBudget = Math.min(
      Math.floor(detectedContextLength * CONTEXT_UTILIZATION_RATIO),
      MAX_CONTEXT_BUDGET_CAP
    );
    source = 'model-metadata';
  } else if (isLocalEndpoint(apiConfig.baseUrl, apiConfig.provider)) {
    totalBudget = DEFAULT_LOCAL_CONTEXT_BUDGET;
    source = 'local-default';
  } else {
    totalBudget = DEFAULT_CLOUD_CONTEXT_BUDGET;
    source = 'cloud-default';
  }

  // Keep output reserve proportional on small local models so history never gets squeezed out.
  const effectiveOutputReserve = Math.max(
    1,
    Math.min(outputReserveTokens, Math.floor(totalBudget * 0.35))
  );
  const safeSystemTokens = Math.max(0, Math.floor(systemPromptTokens));
  const historyBudget = Math.max(
    MIN_HISTORY_BUDGET_TOKENS,
    totalBudget - safeSystemTokens - effectiveOutputReserve
  );

  return {
    totalBudget,
    historyBudget,
    outputReserveTokens: effectiveOutputReserve,
    triggerTokens: Math.floor(historyBudget * COMPACTION_TRIGGER_RATIO),
    compactionSliceTokens: Math.floor(historyBudget * COMPACTION_SLICE_RATIO),
    detectedContextLength,
    source,
  };
}

/**
 * Selects the active raw messages to send to the LLM, starting at `lastSummarizedIndex`
 * and applying a tail safety trim if unsummarized messages still exceed `historyBudget`.
 */
export function selectActiveMessages(
  messages: readonly ChatMessage[],
  lastSummarizedIndex: number | undefined,
  historyBudget: number,
  calibration = 1
): ActiveContextSelection {
  if (messages.length === 0) {
    return {
      messages: [],
      startIndex: 0,
      activeStartIndex: 0,
      totalTokens: 0,
      trimmed: false,
    };
  }

  // Always retain at least the newest message even if `lastSummarizedIndex` is stale/out-of-range.
  const startIndex = clamp(Math.floor(lastSummarizedIndex ?? 0), 0, messages.length - 1);
  const unsummarized = messages.slice(startIndex);

  const tokenCounts = unsummarized.map((msg) => estimateMessageTokens(msg, calibration));
  const fullTokens = tokenCounts.reduce((sum, count) => sum + count, 0);

  let keptStartOffset = 0;
  let keptTokens = fullTokens;
  let trimmed = false;

  if (fullTokens > historyBudget) {
    // Tail safety trim: keep as many newest messages as fit, always keeping at least the latest one.
    keptStartOffset = unsummarized.length - 1;
    keptTokens = tokenCounts[keptStartOffset];

    for (let i = unsummarized.length - 2; i >= 0; i--) {
      if (keptTokens + tokenCounts[i] > historyBudget) break;
      keptTokens += tokenCounts[i];
      keptStartOffset = i;
    }
    trimmed = keptStartOffset > 0;
  }

  // Avoid starting the active window on an orphaned assistant message when a user turn follows.
  if (unsummarized[keptStartOffset].sender !== 'user') {
    const firstUserOffset = unsummarized.findIndex((m, idx) => idx >= keptStartOffset && m.sender === 'user');
    if (firstUserOffset > keptStartOffset) {
      for (let i = keptStartOffset; i < firstUserOffset; i++) {
        keptTokens -= tokenCounts[i];
      }
      keptStartOffset = firstUserOffset;
    }
  }

  return {
    messages: unsummarized.slice(keptStartOffset),
    startIndex,
    activeStartIndex: startIndex + keptStartOffset,
    totalTokens: keptTokens,
    trimmed,
  };
}

/**
 * Plans a rolling/incremental background compaction when unsummarized messages reach
 * the trigger threshold (~80% of `historyBudget`). Summarizes only the oldest slice (~35%),
 * leaving the newest ~50-60% untouched as raw context.
 */
export function planCompaction(input: {
  messages: readonly ChatMessage[];
  lastSummarizedIndex?: number;
  budget: ContextBudget;
  calibration?: number;
}): CompactionPlan | null {
  const { messages, lastSummarizedIndex, budget, calibration = 1 } = input;
  const startIndex = clamp(Math.floor(lastSummarizedIndex ?? 0), 0, messages.length);
  const unsummarizedCount = messages.length - startIndex;

  if (unsummarizedCount < MIN_UNSUMMARIZED_TO_COMPACT) {
    return null;
  }

  const tokenCounts: number[] = [];
  let unsummarizedTokens = 0;
  for (let i = startIndex; i < messages.length; i++) {
    const tokens = estimateMessageTokens(messages[i], calibration);
    tokenCounts.push(tokens);
    unsummarizedTokens += tokens;
  }

  if (unsummarizedTokens < budget.triggerTokens) {
    return null;
  }

  const maxSplitIndex = messages.length - MIN_RAW_TAIL_MESSAGES;
  if (maxSplitIndex <= startIndex) {
    return null;
  }

  const summarizerCap = Math.min(
    MAX_SUMMARIZER_INPUT_TOKENS,
    Math.max(MIN_HISTORY_BUDGET_TOKENS, budget.totalBudget - 2_000)
  );
  const targetSliceTokens = Math.min(budget.compactionSliceTokens, summarizerCap);

  let splitIndex = startIndex;
  let sliceTokens = 0;
  let truncatedHeadMessage: ChatMessage | null = null;

  while (splitIndex < maxSplitIndex) {
    const nextTokens = tokenCounts[splitIndex - startIndex];
    if (splitIndex === startIndex && nextTokens > summarizerCap) {
      // Prevent head-of-line deadlock when a single pasted message exceeds `summarizerCap`:
      // truncate a copy for the summarizer without mutating the stored UI message.
      // Reserve room for its immediate AI reply when possible so the turn stays intact.
      const original = messages[startIndex];
      const nextReplyTokens =
        original.sender === 'user' &&
        startIndex + 2 <= maxSplitIndex &&
        messages[startIndex + 1]?.sender === 'ai'
          ? tokenCounts[1]
          : 0;
      const replyReserve =
        nextReplyTokens > 0 && nextReplyTokens <= Math.floor(summarizerCap / 2)
          ? nextReplyTokens
          : 0;
      const maxContentTokens = Math.max(1, summarizerCap - MESSAGE_OVERHEAD_TOKENS - replyReserve);
      const truncatedContent = truncateTextToTokenBudget(
        original.rawText || original.text || '',
        maxContentTokens,
        calibration
      );
      truncatedHeadMessage = {
        ...original,
        text: truncatedContent,
        ...(original.rawText !== undefined ? { rawText: truncatedContent } : {}),
      };
      sliceTokens = estimateMessageTokens(truncatedHeadMessage, calibration);
      splitIndex = startIndex + 1;
      break;
    }
    if (splitIndex > startIndex && sliceTokens + nextTokens > summarizerCap) {
      break;
    }
    sliceTokens += nextTokens;
    splitIndex += 1;
    if (sliceTokens >= targetSliceTokens) {
      break;
    }
  }

  // Snap to a clean turn boundary so we do not separate a user message from its immediate AI reply.
  if (
    splitIndex > startIndex &&
    splitIndex < messages.length &&
    messages[splitIndex - 1]?.sender === 'user' &&
    messages[splitIndex]?.sender === 'ai'
  ) {
    const replyTokens = tokenCounts[splitIndex - startIndex];
    if (splitIndex + 1 <= maxSplitIndex && sliceTokens + replyTokens <= summarizerCap) {
      splitIndex += 1;
      sliceTokens += replyTokens;
    } else if (splitIndex - 1 > startIndex) {
      splitIndex -= 1;
      sliceTokens -= tokenCounts[splitIndex - startIndex];
    }
  }

  if (splitIndex <= startIndex) {
    return null;
  }

  const messagesToCompact = messages.slice(startIndex, splitIndex);
  if (truncatedHeadMessage) {
    messagesToCompact[0] = truncatedHeadMessage;
  }

  return {
    fromIndex: startIndex,
    toIndex: splitIndex,
    messagesToCompact,
    sliceTokens,
    maxInputTokens: summarizerCap,
    unsummarizedTokens,
  };
}

/**
 * Pure EMA update for passive token-estimator calibration based on provider-reported `prompt_tokens`.
 */
export function updateCalibrationFactor(
  previousFactor: number,
  estimatedPromptTokens: number,
  actualPromptTokens: number
): number {
  const safePrev = Number.isFinite(previousFactor)
    ? clamp(previousFactor, CALIBRATION_MIN, CALIBRATION_MAX)
    : 1;

  if (
    !Number.isFinite(estimatedPromptTokens) ||
    !Number.isFinite(actualPromptTokens) ||
    estimatedPromptTokens < MIN_CALIBRATION_TOKENS ||
    actualPromptTokens < MIN_CALIBRATION_TOKENS
  ) {
    return safePrev;
  }

  // `estimatedPromptTokens` already includes `safePrev`, so recover the uncalibrated base estimate first.
  const baseEstimate = estimatedPromptTokens / safePrev;
  if (baseEstimate <= 0) return safePrev;

  const observedFactor = clamp(actualPromptTokens / baseEstimate, CALIBRATION_MIN, CALIBRATION_MAX);
  const nextFactor = safePrev * (1 - CALIBRATION_ALPHA) + observedFactor * CALIBRATION_ALPHA;
  return Math.round(clamp(nextFactor, CALIBRATION_MIN, CALIBRATION_MAX) * 1000) / 1000;
}

/**
 * Reads the current passive calibration multiplier for a `(baseUrl, model)` pair (defaults to `1`).
 */
export function getModelCalibration(baseUrl: string, model: string): number {
  return calibrationCache.get(getCalibrationKey(baseUrl, model)) ?? 1;
}

/**
 * Records provider-reported `prompt_tokens` to gently calibrate future local estimates for this model.
 */
export function recordPromptUsageCalibration(
  baseUrl: string,
  model: string,
  estimatedPromptTokens: number,
  actualPromptTokens: number
): number {
  const key = getCalibrationKey(baseUrl, model);
  const prev = calibrationCache.get(key) ?? 1;
  const next = updateCalibrationFactor(prev, estimatedPromptTokens, actualPromptTokens);
  calibrationCache.set(key, next);
  return next;
}

/**
 * Clears in-memory calibration multipliers (intended for unit tests).
 */
export function resetCalibrationCache(): void {
  calibrationCache.clear();
}
