import type { ApiConfig, ChatMessage, ChatSession, Persona } from '../../types';
import { normalizeBaseUrl } from '../aiService';
import {
  estimateTextTokens,
  getModelCalibration,
  truncateTextToTokenBudget,
} from '../contextBudget';
import {
  formatCurrentDateAnchor,
  formatLocalIsoDate,
  formatRelativeMemoryAge,
} from './timeContext';

export type RecallGateReason = 'explicit' | 'title_match' | 'skip';

export interface RecallGateResult {
  shouldRun: boolean;
  reason: RecallGateReason;
  matchedSessionIds: string[];
}

export interface SessionIndexBuildResult {
  indexText: string;
  shortIdToRealId: Map<string, string>;
  realIdToShortId: Map<string, string>;
}

export interface SelectRelevantSessionsInput {
  userText: string;
  candidates: readonly ChatSession[];
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'apiKey' | 'model'>;
  now?: number;
  gateReason: Exclude<RecallGateReason, 'skip'>;
  signal?: AbortSignal;
}

export interface FormatRecalledSessionsInput {
  sessions: readonly ChatSession[];
  userText: string;
  userName: string;
  personaName: string;
  maxTokens: number;
  calibration?: number;
  now?: number;
  hasCustomLore?: boolean;
}

export interface RecallPastConversationsInput {
  userText: string;
  sessions: readonly ChatSession[];
  characterId: string;
  activeSessionId?: string | null;
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'apiKey' | 'model'>;
  persona: Pick<Persona, 'name'>;
  userName: string;
  maxTokens: number;
  calibration?: number;
  now?: number;
  hasCustomLore?: boolean;
  signal?: AbortSignal;
}

export interface RecallPastConversationsResult {
  block: string;
  selectedSessionIds: string[];
  gateReason: RecallGateReason;
}

export const MAX_RECALL_CANDIDATE_SESSIONS = 35;
export const MAX_RECALLED_SESSIONS = 2;
export const MIN_RECALLED_HISTORY_PROMPT_TOKENS = 400;
export const MAX_RECALLED_HISTORY_PROMPT_TOKENS = 1_000;
export const RECALL_SELECTOR_TIMEOUT_MS = 6_500;

const MAX_SELECTOR_INDEX_TOKENS = 1_200;
const CJK_CHAR_RUN_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g;
const HAS_CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

const EXPLICIT_PAST_CHAT_PATTERNS: readonly RegExp[] = [
  // Indonesian
  /\b(?:kemarin|tadi(?:\s+(?:pagi|siang|sore|malam))?|sebelumnya|obrolan\s+(?:lalu|sebelumnya|kemarin|tadi|terakhir|kita|lama)|chat\s+(?:lalu|sebelumnya|kemarin|tadi|terakhir|lama)|sesi\s+(?:lalu|sebelumnya|kemarin|lama)|waktu\s+itu|tempo\s+hari|minggu\s+lalu|bulan\s+lalu|pernah\s+(?:bahas|ngobrol|cerita|bilang|tanya|saranin|sarankan|kasih|sebut)|masih\s+ingat(?:\s+(?:nggak|gak|ga|tidak))?|lanjut(?:in|kan)?\s+(?:pembahasan|obrolan|topik|yang\s+(?:kemarin|tadi|sebelumnya)))\b/i,
  // English
  /\b(?:yesterday|earlier\s+today|last\s+time|previous\s+(?:chat|session|conversation)|past\s+(?:chat|session|conversation)|other\s+day|last\s+(?:week|month)|we\s+(?:talked|discussed|chatted|mentioned)|you\s+(?:mentioned|suggested|said|told\s+me)\s+(?:before|earlier|yesterday|last\s+time)|do\s+you\s+remember\s+(?:when|what\s+we)|back\s+to\s+what\s+we|earlier\s+(?:chat|conversation|session))\b/i,
  // Japanese
  /(?:昨日|さっき|前回|前のチャット|以前の会話|この前|先週|先月|前に話した|覚えてる|覚えている|前の話|前回の続き)/,
];

const RECALL_STOPWORDS = new Set([
  // Indonesian common words + meta chat words
  'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'dengan', 'pada', 'ini', 'itu',
  'aku', 'saya', 'gue', 'gw', 'kamu', 'lu', 'lo', 'kita', 'kami', 'dia', 'mereka',
  'apa', 'ada', 'ya', 'iya', 'nggak', 'enggak', 'gak', 'ga', 'tidak', 'bisa',
  'mau', 'lagi', 'aja', 'saja', 'sudah', 'udah', 'belum', 'dong', 'sih', 'kok',
  'kan', 'nih', 'deh', 'halo', 'hai', 'tolong', 'bantu', 'soal', 'tentang',
  'gimana', 'bagaimana', 'kenapa', 'kapan', 'mana', 'berapa', 'jadi', 'kalau',
  'kalo', 'tapi', 'atau', 'juga', 'masih', 'baru', 'kemarin', 'tadi', 'sebelumnya',
  'lalu', 'chat', 'obrolan', 'sesi', 'bahas', 'pembahasan', 'ngobrol', 'cerita',
  'ingat', 'lanjut', 'lanjutkan', 'lanjutin', 'buat', 'bikin', 'pakai', 'pake',
  'nya', 'yuk', 'sama', 'lebih', 'hanya', 'cuma', 'karena',
  // English common words + meta chat words
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'had',
  'was', 'were', 'are', 'you', 'your', 'about', 'what', 'when', 'where', 'how',
  'can', 'could', 'would', 'should', 'just', 'like', 'some', 'into', 'more',
  'very', 'also', 'then', 'than', 'been', 'will', 'did', 'does', 'not', 'but',
  'all', 'any', 'our', 'their', 'his', 'her', 'its', 'them', 'they', 'who',
  'why', 'hello', 'hey', 'hi', 'please', 'help', 'remember', 'yesterday',
  'earlier', 'previous', 'last', 'time', 'past', 'conversation', 'session',
  'talked', 'discussed', 'mentioned', 'continue', 'still', 'back', 'today',
]);

interface TurnPair {
  index: number;
  messages: Pick<ChatMessage, 'sender' | 'text' | 'rawText' | 'createdAt'>[];
  combinedText: string;
}

function normalizeForTokenization(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts topic-bearing tokens (Latin words excluding stopwords + CJK character bigrams)
 * for multilingual ID/EN/JA overlap scoring.
 */
export function tokenizeForRecall(text: string): Set<string> {
  const normalized = normalizeForTokenization(text);
  const tokens = new Set<string>();
  if (!normalized) return tokens;

  const words = normalized.split(' ').filter((w) => w.length > 0);
  for (const word of words) {
    const cjkRuns = word.match(CJK_CHAR_RUN_REGEX);
    if (cjkRuns) {
      for (const run of cjkRuns) {
        if (run.length === 1) {
          tokens.add(run);
        } else {
          for (let i = 0; i < run.length - 1; i++) {
            tokens.add(run.slice(i, i + 2));
          }
        }
      }
      const nonCjk = word.replace(CJK_CHAR_RUN_REGEX, '').trim();
      if (nonCjk.length >= 2 && !RECALL_STOPWORDS.has(nonCjk)) {
        tokens.add(nonCjk);
      }
    } else if (word.length >= 2 && !RECALL_STOPWORDS.has(word)) {
      tokens.add(word);
    }
  }
  return tokens;
}

function isGenericSessionTitle(title: string | undefined): boolean {
  const cleaned = (title || '').trim().toLowerCase();
  return !cleaned || cleaned === 'new conversation' || cleaned === 'untitled';
}

function getSessionRecencyTimestamp(session: Pick<ChatSession, 'messages' | 'updatedAt' | 'createdAt'>): number {
  let latestMsgTs = 0;
  for (const msg of session.messages) {
    const text = (msg.text || msg.rawText || '').trim();
    if (!text) continue;
    if (typeof msg.createdAt === 'number' && Number.isFinite(msg.createdAt) && msg.createdAt > latestMsgTs) {
      latestMsgTs = msg.createdAt;
    }
  }
  if (latestMsgTs > 0) return latestMsgTs;
  if (Number.isFinite(session.updatedAt) && session.updatedAt > 0) return session.updatedAt;
  return Number.isFinite(session.createdAt) && session.createdAt > 0 ? session.createdAt : 0;
}

function countTokenOverlap(queryTokens: ReadonlySet<string>, targetTokens: ReadonlySet<string>): {
  count: number;
  matchedTokens: string[];
} {
  if (queryTokens.size === 0 || targetTokens.size === 0) {
    return { count: 0, matchedTokens: [] };
  }
  const matchedTokens: string[] = [];
  for (const token of queryTokens) {
    if (targetTokens.has(token)) {
      matchedTokens.push(token);
    }
  }
  return { count: matchedTokens.length, matchedTokens };
}

/**
 * Computes the dynamic token cap for on-demand recalled past conversations based on
 * the active model's total context budget (~400 local up to 1,000 cloud).
 */
export function resolveRecalledHistoryTokenCap(totalBudget: number): number {
  if (!Number.isFinite(totalBudget) || totalBudget <= 0) {
    return MIN_RECALLED_HISTORY_PROMPT_TOKENS;
  }
  const safeBudget = Math.floor(totalBudget);
  const floor = Math.min(MIN_RECALLED_HISTORY_PROMPT_TOKENS, Math.floor(safeBudget * 0.12));
  return Math.min(
    MAX_RECALLED_HISTORY_PROMPT_TOKENS,
    Math.max(floor, Math.floor(safeBudget * 0.06))
  );
}

/**
 * Selects up to `maxCandidates` past non-empty sessions for `characterId` (excluding the active session),
 * ordered newest interaction first.
 */
export function getRecallCandidateSessions(
  sessions: readonly ChatSession[],
  characterId: string,
  activeSessionId?: string | null,
  maxCandidates = MAX_RECALL_CANDIDATE_SESSIONS
): ChatSession[] {
  if (!characterId || maxCandidates <= 0) return [];

  return sessions
    .filter((session) => {
      if (session.characterId !== characterId) return false;
      if (activeSessionId && session.id === activeSessionId) return false;
      if (!Array.isArray(session.messages) || session.messages.length === 0) return false;
      return session.messages.some((m) => (m.text || m.rawText || '').trim().length > 0);
    })
    .sort((a, b) => {
      const timeDiff = getSessionRecencyTimestamp(b) - getSessionRecencyTimestamp(a);
      if (timeDiff !== 0) return timeDiff;
      return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
    })
    .slice(0, maxCandidates);
}

/**
 * Pure Dual Gate deciding whether to run past-session recall for the current user message:
 * triggers on explicit ID/EN/JA past-chat references OR strong topic overlap with any past session title.
 */
export function shouldRecallPastSessions(
  userText: string,
  candidates: readonly ChatSession[]
): RecallGateResult {
  const cleaned = (userText || '').trim();
  if (!cleaned || candidates.length === 0) {
    return { shouldRun: false, reason: 'skip', matchedSessionIds: [] };
  }

  const queryTokens = tokenizeForRecall(cleaned);
  const titleMatches: Array<{ id: string; count: number; ratio: number; recency: number }> = [];

  for (const session of candidates) {
    if (isGenericSessionTitle(session.title)) continue;
    const titleTokens = tokenizeForRecall(session.title);
    if (titleTokens.size === 0) continue;

    const { count, matchedTokens } = countTokenOverlap(queryTokens, titleTokens);
    if (count === 0) continue;

    const ratio = count / titleTokens.size;
    const singleDistinctiveMatch =
      count === 1 &&
      ratio >= 0.5 &&
      (HAS_CJK_REGEX.test(matchedTokens[0]) || matchedTokens[0].length >= 4);

    if (count >= 2 || singleDistinctiveMatch) {
      titleMatches.push({
        id: session.id,
        count,
        ratio,
        recency: getSessionRecencyTimestamp(session),
      });
    }
  }

  titleMatches.sort(
    (a, b) => b.count - a.count || b.ratio - a.ratio || b.recency - a.recency
  );
  const matchedSessionIds = titleMatches.map((m) => m.id);

  const hasExplicitCue = EXPLICIT_PAST_CHAT_PATTERNS.some((pattern) => pattern.test(cleaned));
  if (hasExplicitCue) {
    return { shouldRun: true, reason: 'explicit', matchedSessionIds };
  }

  if (matchedSessionIds.length > 0) {
    return { shouldRun: true, reason: 'title_match', matchedSessionIds };
  }

  return { shouldRun: false, reason: 'skip', matchedSessionIds: [] };
}

function getFallbackPreviewSnippet(session: ChatSession): string {
  const firstUser = session.messages.find((m) => m.sender === 'user' && m.text.trim().length > 0);
  const raw = (firstUser?.text || session.messages[0]?.text || '').trim().replace(/\s+/g, ' ');
  if (!raw) return '';
  return raw.length <= 60 ? raw : `${raw.slice(0, 57).trimEnd()}...`;
}

/**
 * Builds a compact, short-ID-indexed session list (`s1..sN`) for the JSON selector LLM.
 */
export function buildSessionIndexForSelector(
  candidates: readonly ChatSession[],
  now = Date.now(),
  calibration = 1
): SessionIndexBuildResult {
  const shortIdToRealId = new Map<string, string>();
  const realIdToShortId = new Map<string, string>();
  const lines: string[] = [];

  candidates.forEach((session, idx) => {
    const shortId = `s${idx + 1}`;
    shortIdToRealId.set(shortId, session.id);
    realIdToShortId.set(session.id, shortId);

    const recencyTs = getSessionRecencyTimestamp(session);
    const ageLabel = formatRelativeMemoryAge(recencyTs, now);
    const isoDate = formatLocalIsoDate(recencyTs);
    const dateTag = isoDate ? `${ageLabel}, ${isoDate}` : ageLabel;

    const cleanTitle = (session.title || '').trim().replace(/\s+/g, ' ');
    let label = cleanTitle || 'New conversation';
    if (isGenericSessionTitle(cleanTitle) || cleanTitle.length < 6) {
      const preview = getFallbackPreviewSnippet(session);
      if (preview && preview.toLowerCase() !== cleanTitle.toLowerCase()) {
        label = isGenericSessionTitle(cleanTitle) ? preview : `${cleanTitle} — ${preview}`;
      }
    }

    lines.push(`- [${shortId}] (${dateTag}) ${label}`);
  });

  const indexText = truncateTextToTokenBudget(
    lines.join('\n'),
    MAX_SELECTOR_INDEX_TOKENS,
    calibration
  );

  return { indexText, shortIdToRealId, realIdToShortId };
}

function extractBalancedJsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  for (let start = 0; start < text.length; start++) {
    const openChar = text[start];
    if (openChar !== '{' && openChar !== '[') continue;
    const closeChar = openChar === '{' ? '}' : ']';

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === openChar) {
        depth += 1;
      } else if (ch === closeChar) {
        depth -= 1;
        if (depth === 0) {
          candidates.push(text.slice(start, i + 1));
          break;
        }
      }
    }
  }
  return candidates;
}

function parseJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fenced / balanced scanner.
  }

  const fenceMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const match of fenceMatches) {
    const inner = match[1]?.trim();
    if (!inner) continue;
    try {
      return JSON.parse(inner);
    } catch {
      // Try next block.
    }
  }

  for (const candidate of extractBalancedJsonCandidates(trimmed)) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (
        Array.isArray(parsed) ||
        (parsed &&
          typeof parsed === 'object' &&
          ('sessionIds' in (parsed as Record<string, unknown>) ||
            'session_ids' in (parsed as Record<string, unknown>) ||
            'ids' in (parsed as Record<string, unknown>)))
      ) {
        return parsed;
      }
    } catch {
      // Try next balanced candidate.
    }
  }

  return null;
}

/**
 * Tolerantly parses the JSON selector's response into resolved real session IDs.
 * Returns `null` when the response cannot be parsed (triggering fail-open client fallback),
 * and returns `[]` when the LLM validly returned an empty selection.
 */
export function parseSessionSelectorResponse(
  rawText: string,
  shortIdToRealId: ReadonlyMap<string, string>,
  maxSelected = MAX_RECALLED_SESSIONS
): string[] | null {
  const payload = parseJsonPayload(rawText);
  if (!payload) return null;

  let rawIds: unknown[] | null = null;
  if (Array.isArray(payload)) {
    rawIds = payload;
  } else if (typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    if (Array.isArray(rec.sessionIds)) rawIds = rec.sessionIds;
    else if (Array.isArray(rec.session_ids)) rawIds = rec.session_ids;
    else if (Array.isArray(rec.ids)) rawIds = rec.ids;
  }

  if (!rawIds) return null;

  const validRealIds = new Set(shortIdToRealId.values());
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const entry of rawIds) {
    if (resolved.length >= maxSelected) break;
    if (typeof entry !== 'string') continue;
    const cleaned = entry.trim().replace(/^\[|\]$/g, '');
    if (!cleaned) continue;

    const mapped =
      shortIdToRealId.get(cleaned) ??
      shortIdToRealId.get(cleaned.toLowerCase()) ??
      (validRealIds.has(cleaned) ? cleaned : undefined);

    if (!mapped || seen.has(mapped)) continue;
    seen.add(mapped);
    resolved.push(mapped);
  }

  return resolved;
}

/**
 * Deterministic fail-open client-side fallback selector used when the LLM selector
 * is unavailable, times out, or returns unparseable output.
 */
export function selectFallbackPastSessions(
  userText: string,
  candidates: readonly ChatSession[],
  gateReason: Exclude<RecallGateReason, 'skip'>,
  maxSelected = MAX_RECALLED_SESSIONS
): ChatSession[] {
  if (candidates.length === 0 || maxSelected <= 0) return [];

  const queryTokens = tokenizeForRecall(userText);
  const scored: Array<{ session: ChatSession; score: number; recency: number }> = [];

  for (const session of candidates) {
    let score = 0;
    if (queryTokens.size > 0) {
      if (!isGenericSessionTitle(session.title)) {
        score += countTokenOverlap(queryTokens, tokenizeForRecall(session.title)).count * 3;
      }
      const bodySample = [
        session.summary || '',
        ...session.messages.slice(-12).map((m) => m.text || m.rawText || ''),
      ].join('\n');
      score += countTokenOverlap(queryTokens, tokenizeForRecall(bodySample)).count;
    }
    scored.push({
      session,
      score,
      recency: getSessionRecencyTimestamp(session),
    });
  }

  const positiveMatches = scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.recency - a.recency);

  if (positiveMatches.length > 0) {
    return positiveMatches.slice(0, maxSelected).map((entry) => entry.session);
  }

  if (gateReason === 'explicit') {
    return candidates.slice(0, maxSelected);
  }

  return [];
}

/**
 * Uses a lightweight plain-JSON LLM call to choose 0–2 relevant past sessions from the title index,
 * failing open to deterministic client-side selection on network, timeout, or parse errors.
 */
export async function selectRelevantPastSessions(
  input: SelectRelevantSessionsInput
): Promise<ChatSession[]> {
  const { userText, candidates, apiConfig, now = Date.now(), gateReason, signal } = input;
  if (candidates.length === 0 || !userText.trim()) return [];

  const normalizedBaseUrl = normalizeBaseUrl(apiConfig.baseUrl);
  const apiKey = (apiConfig.apiKey || '').trim();
  const model = (apiConfig.model || '').trim();

  if (!normalizedBaseUrl || !model) {
    return selectFallbackPastSessions(userText, candidates, gateReason);
  }

  const calibration = getModelCalibration(normalizedBaseUrl, model);
  const { indexText, shortIdToRealId } = buildSessionIndexForSelector(candidates, now, calibration);
  const currentDate = formatCurrentDateAnchor(now);

  const systemPrompt = `You select relevant past chat sessions from a title index so the assistant can recall prior discussions.
Current local date: ${currentDate}.

Return ONLY valid JSON in the exact format:
{"sessionIds": ["s1"]}

Rules:
- Select 0 to ${MAX_RECALLED_SESSIONS} session IDs that are genuinely helpful to answer or continue the user's message.
- Match by topic, semantic intent, or temporal reference (e.g., "yesterday", "last time") against the listed titles and dates.
- If none of the past sessions are relevant, return {"sessionIds": []}.
- Output JSON only — no explanation.`;

  const userPrompt = `Past conversation index:\n${indexText}\n\nLatest user message:\n"${userText.trim()}"\n\nRespond with JSON only:`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), RECALL_SELECTOR_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      return [];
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
          { role: 'user', content: userPrompt },
        ],
        temperature: 0,
        // Generous headroom so reasoning-enabled models do not exhaust max_tokens before emitting JSON.
        max_tokens: 256,
        stream: false,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return selectFallbackPastSessions(userText, candidates, gateReason);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      return selectFallbackPastSessions(userText, candidates, gateReason);
    }

    const selectedIds = parseSessionSelectorResponse(content, shortIdToRealId, MAX_RECALLED_SESSIONS);
    if (selectedIds === null) {
      return selectFallbackPastSessions(userText, candidates, gateReason);
    }

    const byId = new Map(candidates.map((s) => [s.id, s]));
    return selectedIds
      .map((id) => byId.get(id))
      .filter((s): s is ChatSession => Boolean(s));
  } catch {
    if (signal?.aborted) {
      return [];
    }
    return selectFallbackPastSessions(userText, candidates, gateReason);
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function groupMessagesIntoTurns(
  messages: readonly Pick<ChatMessage, 'sender' | 'text' | 'rawText' | 'createdAt'>[]
): TurnPair[] {
  const nonEmpty = messages.filter((m) => (m.text || m.rawText || '').trim().length > 0);
  const pairs: TurnPair[] = [];

  for (let i = 0; i < nonEmpty.length; i++) {
    const current = nonEmpty[i];
    const next = nonEmpty[i + 1];
    if (current.sender === 'user' && next && next.sender === 'ai') {
      const grouped = [current, next];
      pairs.push({
        index: pairs.length,
        messages: grouped,
        combinedText: grouped.map((m) => m.text || m.rawText || '').join('\n'),
      });
      i += 1;
    } else {
      pairs.push({
        index: pairs.length,
        messages: [current],
        combinedText: current.text || current.rawText || '',
      });
    }
  }

  return pairs;
}

function formatTurnPair(
  pair: TurnPair,
  userLabel: string,
  personaName: string,
  perMessageTokenCap: number,
  calibration: number
): string {
  return pair.messages
    .map((msg) => {
      const speaker = msg.sender === 'user' ? userLabel : personaName;
      const body = (msg.text || msg.rawText || '').trim().replace(/\s+/g, ' ');
      const clipped = truncateTextToTokenBudget(body, perMessageTokenCap, calibration);
      return `${speaker}: ${clipped}`;
    })
    .join('\n');
}

function formatSingleRecalledSession(
  session: ChatSession,
  userText: string,
  userLabel: string,
  personaName: string,
  sessionTokenBudget: number,
  calibration: number,
  now: number
): string {
  if (sessionTokenBudget <= 20) return '';

  const recencyTs = getSessionRecencyTimestamp(session);
  const ageLabel = formatRelativeMemoryAge(recencyTs, now);
  const isoDate = formatLocalIsoDate(recencyTs);
  const dateTag = isoDate ? `${ageLabel}, ${isoDate}` : ageLabel;
  const cleanTitle = (session.title || 'Untitled conversation').trim().replace(/\s+/g, ' ');
  const header = `### Session: "${cleanTitle}" (${dateTag})`;

  const headerTokens = estimateTextTokens(header, calibration);
  let remaining = sessionTokenBudget - headerTokens - 4;
  if (remaining <= 10) return '';

  const parts: string[] = [header];
  const hasSummary = Boolean(session.summary?.trim());

  const unsummarizedStart =
    hasSummary && typeof session.lastSummarizedIndex === 'number' && session.lastSummarizedIndex > 0
      ? Math.min(session.lastSummarizedIndex, session.messages.length)
      : 0;
  const turnMessages = hasSummary
    ? session.messages.slice(unsummarizedStart)
    : session.messages;
  const turnPairs = groupMessagesIntoTurns(turnMessages);

  if (hasSummary) {
    const summaryShare = turnPairs.length > 0 ? Math.max(40, Math.floor(remaining * 0.65)) : remaining;
    const summaryBody = truncateTextToTokenBudget(
      session.summary!.trim(),
      Math.max(20, summaryShare - 4),
      calibration
    );
    if (summaryBody) {
      const summaryLine = `Summary: ${summaryBody}`;
      parts.push(summaryLine);
      remaining -= estimateTextTokens(summaryLine, calibration) + 2;
    }
  }

  if (turnPairs.length > 0 && remaining > 24) {
    const queryTokens = tokenizeForRecall(userText);
    const scoredTurns = turnPairs.map((pair) => ({
      pair,
      score:
        queryTokens.size > 0
          ? countTokenOverlap(queryTokens, tokenizeForRecall(pair.combinedText)).count
          : 0,
    }));

    const hasRelevantMatches = scoredTurns.some((t) => t.score > 0);
    const orderedCandidates = hasRelevantMatches
      ? [...scoredTurns].sort((a, b) => b.score - a.score || b.pair.index - a.pair.index)
      : [...scoredTurns].reverse();

    const perMessageTokenCap = Math.max(28, Math.min(120, Math.floor(remaining * 0.45)));
    const picked: Array<{ index: number; text: string }> = [];
    const maxPairsToPick = hasSummary ? 2 : 4;

    for (const candidate of orderedCandidates) {
      if (picked.length >= maxPairsToPick) break;
      const formatted = formatTurnPair(
        candidate.pair,
        userLabel,
        personaName,
        perMessageTokenCap,
        calibration
      );
      const cost = estimateTextTokens(formatted, calibration) + 2;
      if (cost <= remaining) {
        picked.push({ index: candidate.pair.index, text: formatted });
        remaining -= cost;
      } else if (picked.length === 0 && !hasSummary && remaining > 20) {
        const clipped = truncateTextToTokenBudget(formatted, remaining, calibration);
        if (clipped) {
          picked.push({ index: candidate.pair.index, text: clipped });
          remaining = 0;
        }
        break;
      }
    }

    if (picked.length > 0) {
      picked.sort((a, b) => a.index - b.index);
      parts.push(...picked.map((p) => p.text));
    }
  }

  return parts.length > 1 ? parts.join('\n') : '';
}

/**
 * Formats 1–2 selected past sessions into a compact on-demand prompt block strictly bounded
 * by `maxTokens`, intended for the dynamic tail of the chat system prompt.
 */
export function formatRecalledSessionsForPrompt(input: FormatRecalledSessionsInput): string {
  const {
    sessions,
    userText,
    userName,
    personaName,
    maxTokens,
    calibration = 1,
    now = Date.now(),
    hasCustomLore = false,
  } = input;

  if (sessions.length === 0 || !Number.isFinite(maxTokens) || maxTokens <= 0) {
    return '';
  }

  const safeMaxTokens = Math.floor(maxTokens);
  const userLabel = userName.trim() || 'User';
  const header = '[RECALLED PAST CONVERSATIONS (ON-DEMAND)]:';
  const precedenceTarget = hasCustomLore
    ? 'newer Saved Memories or the User-Defined Scenario & Lorebook above'
    : 'newer Saved Memories above';
  const footer = `(These excerpts were retrieved from earlier chat sessions with ${userLabel}. Use them naturally for continuity without claiming you searched a database. If anything conflicts with ${precedenceTarget}, those take precedence.)`;

  const overheadTokens =
    estimateTextTokens(header, calibration) + estimateTextTokens(footer, calibration) + 8;
  const availableForSessions = safeMaxTokens - overheadTokens;
  if (availableForSessions <= 30) {
    return '';
  }

  const boundedSessions = sessions.slice(0, MAX_RECALLED_SESSIONS);
  const perSessionBudget = Math.floor(availableForSessions / boundedSessions.length);
  const sessionBlocks: string[] = [];

  for (const session of boundedSessions) {
    const formatted = formatSingleRecalledSession(
      session,
      userText,
      userLabel,
      personaName,
      perSessionBudget,
      calibration,
      now
    );
    if (formatted) {
      sessionBlocks.push(formatted);
    }
  }

  if (sessionBlocks.length === 0) {
    return '';
  }

  const fullBlock = [header, sessionBlocks.join('\n\n'), footer].join('\n');
  if (estimateTextTokens(fullBlock, calibration) <= safeMaxTokens) {
    return fullBlock;
  }

  const compactBlock = [header, sessionBlocks.join('\n\n')].join('\n');
  if (estimateTextTokens(compactBlock, calibration) <= safeMaxTokens) {
    return compactBlock;
  }

  return truncateTextToTokenBudget(compactBlock, safeMaxTokens, calibration);
}

/**
 * End-to-end per-turn past-conversation recall orchestrator:
 * candidate filtering -> Dual Gate -> JSON selector (with client-side fallback) -> prompt block formatting.
 */
export async function recallPastConversations(
  input: RecallPastConversationsInput
): Promise<RecallPastConversationsResult> {
  const {
    userText,
    sessions,
    characterId,
    activeSessionId,
    apiConfig,
    persona,
    userName,
    maxTokens,
    calibration = 1,
    now = Date.now(),
    hasCustomLore = false,
    signal,
  } = input;

  const candidates = getRecallCandidateSessions(sessions, characterId, activeSessionId);
  const gate = shouldRecallPastSessions(userText, candidates);

  if (!gate.shouldRun || gate.reason === 'skip') {
    return { block: '', selectedSessionIds: [], gateReason: 'skip' };
  }

  const selectedSessions = await selectRelevantPastSessions({
    userText,
    candidates,
    apiConfig,
    now,
    gateReason: gate.reason,
    signal,
  });

  if (selectedSessions.length === 0) {
    return { block: '', selectedSessionIds: [], gateReason: gate.reason };
  }

  const block = formatRecalledSessionsForPrompt({
    sessions: selectedSessions,
    userText,
    userName,
    personaName: persona.name,
    maxTokens,
    calibration,
    now,
    hasCustomLore,
  });

  return {
    block,
    selectedSessionIds: selectedSessions.map((s) => s.id),
    gateReason: gate.reason,
  };
}
