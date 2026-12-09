export interface MemoryGateInput {
  userText: string;
  assistantText?: string;
  recentUncheckedUserTexts?: readonly string[];
}

export type MemoryGateReason = 'substantive' | 'skip';

export interface MemoryGateResult {
  shouldRun: boolean;
  reason: MemoryGateReason;
}

const PUNCTUATION_OR_EMOJI_ONLY_PATTERN = /^[\s\p{P}\p{S}]+$/u;

function normalizeText(text: string | undefined): string {
  return (text || '').trim().replace(/\s+/g, ' ');
}

/**
 * Minimal structural pre-filter that skips empty or purely punctuation/symbol/emoji
 * user turns and delegates all remaining turns to the background memory extractor LLM.
 */
export function shouldEvaluateTurnForMemory(input: MemoryGateInput): MemoryGateResult {
  const candidates = [
    ...(input.recentUncheckedUserTexts ?? []),
    input.userText,
  ]
    .map(normalizeText)
    .filter((text) => text.length > 0);

  if (
    candidates.length === 0 ||
    candidates.every((text) => PUNCTUATION_OR_EMOJI_ONLY_PATTERN.test(text))
  ) {
    return { shouldRun: false, reason: 'skip' };
  }

  return { shouldRun: true, reason: 'substantive' };
}
