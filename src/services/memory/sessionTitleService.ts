import type { ApiConfig, ChatMessage, ChatSession, Persona, UserProfile } from '../../types';
import { getUserFormattedName, normalizeBaseUrl } from '../aiService';
import { getModelCalibration, truncateTextToTokenBudget } from '../contextBudget';
import { generateAutoTitle } from '../historyService';

export interface GenerateSessionTitleInput {
  messages: readonly Pick<ChatMessage, 'sender' | 'text' | 'rawText'>[];
  persona: Pick<Persona, 'name'>;
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'apiKey' | 'model'>;
  userProfile?: Partial<UserProfile> | null;
  signal?: AbortSignal;
}

export const MAX_SESSION_TITLE_CHARS = 60;

const TITLE_TIMEOUT_MS = 10_000;
const MAX_TITLE_TRANSCRIPT_TOKENS = 500;
const CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const PUNCTUATION_OR_SYMBOL_ONLY_REGEX = /^[\s\p{P}\p{S}]+$/u;

const PHATIC_OR_TEST_ONLY_PATTERN =
  /^(?:(?:tes+|test(?:ing)?|cek|check|ping|ok+|oke+|okay+|k|kk|sip+|siap|mantap|nice|cool|great|good|wow|yay|yup|yep|nope|yes|no|ya+|iya+|yah|nggak|enggak|gak|ga|tidak|thanks(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you(?:\s+so\s+much|\s+very\s+much)?|thx|ty|makasih(?:\s+banyak)?|terima\s+kasih(?:\s+banyak)?|sama-?sama|haha(?:ha)*|hehe(?:he)*|hihi(?:hi)*|wkwk(?:wk)*|lol+|lmao+|rofl|hmm+|uh+|umm+|oh+|ah+|eh+|halo+|hai+|hi+|hey+|hello+|pagi|siang|sore|malam|selamat\s+(?:pagi|siang|sore|malam)|good\s+(?:morning|afternoon|evening|night)|bye+|dadah|おはよう(?:ございます)?|こんにちは|こんばんは|ありがとう(?:ございます)?|はい|うん|了解|おやすみ|テスト|w+|草)[\s!?.,~…]*)+$/i;

const GENERIC_TITLE_BLOCKLIST = new Set([
  'new conversation',
  'untitled',
  'untitled chat',
  'chat',
  'conversation',
  'percakapan baru',
  'obrolan baru',
  'none',
  'n/a',
]);

function truncateSafely(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

/**
 * Returns true when a user message carries enough topical signal to generate
 * a meaningful conversation title (filtering out greetings, pings, and test messages).
 */
export function isSubstantiveForTitle(text: string): boolean {
  const cleaned = (text || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return false;
  if (PUNCTUATION_OR_SYMBOL_ONLY_REGEX.test(cleaned)) return false;
  if (PHATIC_OR_TEST_ONLY_PATTERN.test(cleaned)) return false;
  if (!CJK_REGEX.test(cleaned) && cleaned.length < 4) return false;
  return true;
}

/**
 * Checks whether a session is eligible for 1x background LLM auto-titling without
 * ever overwriting a manual rename or an already auto-titled session.
 */
export function shouldGenerateSessionTitle(
  session: Pick<ChatSession, 'title' | 'titleSource'>,
  messages: readonly Pick<ChatMessage, 'sender' | 'text'>[]
): boolean {
  if (session.titleSource === 'manual' || session.titleSource === 'auto') {
    return false;
  }

  const userMessages = messages.filter((m) => m.sender === 'user' && m.text.trim().length > 0);
  const hasCompletedAiReply = messages.some((m) => m.sender === 'ai' && m.text.trim().length > 0);
  if (userMessages.length === 0 || !hasCompletedAiReply) {
    return false;
  }

  const hasSubstantiveTurn = userMessages.some((m) => isSubstantiveForTitle(m.text));
  if (!hasSubstantiveTurn) {
    return false;
  }

  if (session.titleSource === 'default') {
    return true;
  }

  const currentTitle = (session.title || '').trim();
  if (!currentTitle || currentTitle === 'New conversation') {
    return true;
  }

  const firstUserText = userMessages[0].text;
  return currentTitle === generateAutoTitle(firstUserText);
}

/**
 * Normalizes and validates an LLM-generated session title into a clean, compact topic label.
 */
export function sanitizeGeneratedTitle(raw: string): string | null {
  if (typeof raw !== 'string') return null;

  let cleaned = raw.trim();
  if (!cleaned) return null;

  const fenceMatch = cleaned.match(/```(?:\w+)?\s*([\s\S]*?)```/);
  if (fenceMatch && fenceMatch[1]?.trim()) {
    cleaned = fenceMatch[1].trim();
  }

  const firstLine = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  cleaned = firstLine
    .replace(/^(?:title|judul|topic|topik|subject)\s*[:：-]\s*/i, '')
    .replace(/^#+\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .trim();

  // Strip symmetric wrapping quotes repeatedly in case the model nested them.
  let prev = '';
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned
      .replace(/^["'“”‘’「『](.*)["'“”‘’」』]$/, '$1')
      .trim();
  }

  cleaned = cleaned
    .replace(/\s+/g, ' ')
    .replace(/[.。:;]+$/, '')
    .trim();

  if (!cleaned) return null;
  if (!CJK_REGEX.test(cleaned) && cleaned.length < 2) return null;
  if (GENERIC_TITLE_BLOCKLIST.has(cleaned.toLowerCase())) return null;

  return truncateSafely(cleaned, MAX_SESSION_TITLE_CHARS);
}

/**
 * Generates a concise 3–7 word descriptive topic title for a conversation in the background.
 * Fails silently by returning `null` so chat flow is never interrupted.
 */
export async function generateSessionTitle(
  input: GenerateSessionTitleInput
): Promise<string | null> {
  const { messages, persona, apiConfig, userProfile, signal } = input;
  const normalizedBaseUrl = normalizeBaseUrl(apiConfig.baseUrl);
  const apiKey = (apiConfig.apiKey || '').trim();
  const model = (apiConfig.model || '').trim();

  if (!normalizedBaseUrl || !model || messages.length === 0) {
    return null;
  }

  const nonEmptyMessages = messages.filter((m) => (m.text || m.rawText || '').trim().length > 0);
  if (nonEmptyMessages.length === 0) {
    return null;
  }

  const sampleMessages = nonEmptyMessages.slice(-6);
  const userName = getUserFormattedName(userProfile) || 'User';
  const calibration = getModelCalibration(normalizedBaseUrl, model);
  const rawTranscript = sampleMessages
    .map((msg) => `${msg.sender === 'user' ? userName : persona.name}: ${msg.text || msg.rawText}`)
    .join('\n');
  const transcript = truncateTextToTokenBudget(
    rawTranscript,
    MAX_TITLE_TRANSCRIPT_TOKENS,
    calibration
  );

  const systemPrompt = `You generate ultra-concise conversation titles for a chat history search index.
Rules:
- Return ONLY the plain title text (3 to 7 words, max ${MAX_SESSION_TITLE_CHARS} characters).
- Capture the concrete topic, task, or subject discussed so it is easy to find later.
- Match the primary language of the user's messages (e.g., Indonesian, English, or Japanese).
- Do NOT include quotes, markdown, numbering, prefixes like "Title:", emojis, or trailing periods.`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TITLE_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      return null;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
    }
    if (normalizedBaseUrl.includes('openrouter.ai')) {
      headers['HTTP-Referer'] =
        typeof window !== 'undefined' ? window.location.origin : 'https://viera.app';
      headers['X-Title'] = 'Viera AI Companion';
    }

    const response = await fetch(`${normalizedBaseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Conversation excerpt:\n${transcript}\n\nTitle:` },
        ],
        temperature: 0.2,
        // Generous headroom so reasoning-enabled models do not exhaust max_tokens before emitting content.
        max_tokens: 256,
        stream: false,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      return null;
    }

    return sanitizeGeneratedTitle(content);
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
