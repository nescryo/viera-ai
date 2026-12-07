export interface MemoryGateInput {
  userText: string;
  assistantText?: string;
  recentUncheckedUserTexts?: readonly string[];
}

export type MemoryGateReason = 'explicit' | 'substantive' | 'skip';

export interface MemoryGateResult {
  shouldRun: boolean;
  reason: MemoryGateReason;
}

const MIN_SUBSTANTIVE_CHARS = 20;

/**
 * Explicit cross-language (ID / EN / JA) cues asking to remember, update, or forget facts.
 */
const EXPLICIT_MEMORY_CUE_PATTERNS: readonly RegExp[] = [
  // Indonesian
  /\b(?:ingat(?:kan|lah)?|inget|jangan\s+lupa|catat(?:lah)?|simpan\s+memori|lupakan(?:lah)?|hapus\s+memori|panggil\s+(?:aku|saya|gue|gw)|jangan\s+panggil|sebenarnya\s+(?:aku|saya|gue|gw))\b/i,
  // English
  /\b(?:remember|don'?t\s+forget|do\s+not\s+forget|keep\s+in\s+mind|note\s+that|call\s+me|refer\s+to\s+me\s+as|stop\s+calling\s+me|don'?t\s+call\s+me|forget(?:\s+that|\s+about)?|delete\s+(?:that\s+|my\s+)?memory|remove\s+(?:that\s+|my\s+)?memory|actually\s+i(?:'m|\s+am|\s+prefer|\s+like|\s+don'?t|\s+work|\s+live|\s+switched|\s+changed)?)\b/i,
  // Japanese
  /(?:覚えて|忘れないで|忘れて|って呼んで|と呼んで|って呼ばないで|と呼ばないで|記憶.{0,4}(?:消して|削除)|メモリ.{0,4}(?:消して|削除))/,
];

/**
 * Personal / preference / instruction cues that justify evaluation even on shorter messages.
 */
const PERSONAL_CUE_PATTERNS: readonly RegExp[] = [
  // Indonesian
  /\b(?:aku|saya|gue|gw|namaku|nama\s+saya|suka|hobi|favorit|benci|alergi|kerja|bekerja|kuliah|sekolah|jurusan|tinggal|proyek|project|selalu|bahasa|kopi|teh|kucing|anjing)\b/i,
  // English
  /\b(?:my|i'm|i\s+am|i\s+like|i\s+love|i\s+hate|i\s+prefer|i\s+enjoy|i\s+work|i\s+study|i\s+live|i\s+use|i\s+have|always|never\s+use|allergic|hobby|hobbies|favorite|favourite|project|work\s+as|working\s+on)\b/i,
  // Japanese
  /(?:私は|僕は|俺は|私の|僕の|好き|嫌い|趣味|仕事|勉強|住んで|プロジェクト|アレルギー|いつも|日本語で|英語で)/,
];

/**
 * Purely phatic / acknowledgement / laughter / greeting utterances that carry no durable facts.
 */
const PHATIC_ONLY_PATTERN =
  /^(?:(?:ok+|oke+|okay+|k|kk|sip+|siap|mantap|nice|cool|great|good|wow|yay|yup|yep|nope|yes|no|ya+|iya+|yah|nggak|enggak|gak|ga|tidak|thanks(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you(?:\s+so\s+much|\s+very\s+much)?|thx|ty|makasih(?:\s+banyak)?|terima\s+kasih(?:\s+banyak)?|sama-?sama|haha(?:ha)*|hehe(?:he)*|hihi(?:hi)*|wkwk(?:wk)*|lol+|lmao+|rofl|hmm+|uh+|umm+|oh+|ah+|eh+|halo+|hai+|hi+|hey+|hello+|pagi|siang|sore|malam|good\s+(?:morning|afternoon|evening|night)|bye+|dadah|おはよう(?:ございます)?|こんにちは|こんばんは|ありがとう(?:ございます)?|はい|うん|了解|おやすみ|w+|草)[\s!?.,~…]*)+$/i;

const PUNCTUATION_OR_EMOJI_ONLY_PATTERN = /^[\s\p{P}\p{S}]+$/u;

function normalizeText(text: string | undefined): string {
  return (text || '').trim().replace(/\s+/g, ' ');
}

function hasExplicitCue(text: string): boolean {
  return EXPLICIT_MEMORY_CUE_PATTERNS.some((pattern) => pattern.test(text));
}

function hasPersonalCue(text: string): boolean {
  return PERSONAL_CUE_PATTERNS.some((pattern) => pattern.test(text));
}

function isPurelyPhatic(text: string): boolean {
  if (!text) return true;
  if (PUNCTUATION_OR_EMOJI_ONLY_PATTERN.test(text)) return true;
  return PHATIC_ONLY_PATTERN.test(text);
}

/**
 * Pure client-side pre-filter that decides whether a completed chat turn is worth
 * sending to the background memory extractor LLM.
 */
export function shouldEvaluateTurnForMemory(input: MemoryGateInput): MemoryGateResult {
  const userText = normalizeText(input.userText);
  const uncheckedTexts = (input.recentUncheckedUserTexts ?? [])
    .map(normalizeText)
    .filter((text) => text.length > 0);

  if (!userText && uncheckedTexts.length === 0) {
    return { shouldRun: false, reason: 'skip' };
  }

  // 1. Immediate trigger on explicit remember/forget/rename cues across ID/EN/JA.
  if (hasExplicitCue(userText) || uncheckedTexts.some(hasExplicitCue)) {
    return { shouldRun: true, reason: 'explicit' };
  }

  // 2. Skip purely phatic messages (unless accumulated unchecked turns are non-phatic).
  const nonPhaticTexts = [...uncheckedTexts, userText].filter((text) => !isPurelyPhatic(text));
  if (nonPhaticTexts.length === 0) {
    return { shouldRun: false, reason: 'skip' };
  }

  const combined = nonPhaticTexts.join(' ').trim();

  // 3. Trigger if message has personal/preference cues even when shorter than 20 chars.
  if (hasPersonalCue(combined)) {
    return { shouldRun: true, reason: 'substantive' };
  }

  // 4. Skip trivially short messages with no personal/preference cues.
  if (combined.length < MIN_SUBSTANTIVE_CHARS) {
    return { shouldRun: false, reason: 'skip' };
  }

  return { shouldRun: true, reason: 'substantive' };
}
