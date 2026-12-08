import type { ChatMessage, ChatSession } from '../../types';

export type TimeOfDayPeriod = 'late night' | 'morning' | 'afternoon' | 'evening' | 'night';

export interface ChatTimeContext {
  /** Epoch ms for "now"; defaults to `Date.now()`. */
  now?: number;
  /** Epoch ms of the latest prior interaction with this character, or `null` if first conversation. */
  lastInteractionAt?: number | null;
  /** True when Saved Memories, Custom Lorebook, or Session Summary already establish prior context. */
  hasPriorContext?: boolean;
  /** True when the persona has a user-defined Custom Lorebook block. */
  hasCustomLore?: boolean;
}

export interface ResolveLastInteractionOptions {
  /** Active session ID whose in-flight messages override stored messages (e.g. during Regenerate). */
  activeSessionId?: string | null;
  /** Messages in `activeSessionId` prior to the current pending user turn. */
  activeSessionPriorMessages?: readonly Pick<ChatMessage, 'sender' | 'text' | 'createdAt'>[];
}

export const SESSION_GAP_THRESHOLD_MS = 6 * 60 * 60 * 1000;

const DAY_MS = 86_400_000;
const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

function resolveValidNow(now: number): number {
  return Number.isFinite(now) ? now : Date.now();
}

function getLocalStartOfDay(ts: number): number {
  const date = new Date(ts);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function getCalendarDaysAgo(timestamp: number, now: number): number {
  const todayStart = getLocalStartOfDay(now);
  const tsStart = getLocalStartOfDay(timestamp);
  const diffDays = Math.round((todayStart - tsStart) / DAY_MS);
  return diffDays > 0 ? diffDays : 0;
}

/**
 * Maps the local hour of `now` into a coarse, prompt-cache-friendly period of day.
 */
export function getTimeOfDayPeriod(now: number = Date.now()): TimeOfDayPeriod {
  const hour = new Date(resolveValidNow(now)).getHours();
  if (hour <= 4) return 'late night';
  if (hour <= 11) return 'morning';
  if (hour <= 16) return 'afternoon';
  if (hour <= 20) return 'evening';
  return 'night';
}

function formatDateYmd(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formats a valid timestamp into local `YYYY-MM-DD`, or `null` if invalid/non-positive.
 */
export function formatLocalIsoDate(timestamp: number): string | null {
  if (!hasValidTimestamp(timestamp)) return null;
  return formatDateYmd(new Date(timestamp));
}

/**
 * Formats a deterministic local calendar date anchor (`Weekday, YYYY-MM-DD`).
 */
export function formatCurrentDateAnchor(now: number = Date.now()): string {
  const date = new Date(resolveValidNow(now));
  const weekday = WEEKDAY_NAMES[date.getDay()];
  return `${weekday}, ${formatDateYmd(date)}`;
}

/**
 * Formats a compact relative age label for a memory's `updatedAt` timestamp.
 */
export function formatRelativeMemoryAge(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return 'today';
  }
  const safeNow = resolveValidNow(now);
  const daysAgo = getCalendarDaysAgo(timestamp, safeNow);

  if (daysAgo <= 0) return 'today';
  if (daysAgo === 1) return 'yesterday';
  if (daysAgo < 14) return `${daysAgo} days ago`;
  if (daysAgo < 60) return `${Math.floor(daysAgo / 7)} weeks ago`;
  if (daysAgo < 365) return `${Math.min(11, Math.floor(daysAgo / 30))} months ago`;
  if (daysAgo < 730) return '1 year ago';
  return `${Math.floor(daysAgo / 365)} years ago`;
}

function resolveSessionInteractionTimestamp(
  messages: readonly Pick<ChatMessage, 'sender' | 'text' | 'createdAt'>[],
  fallbackUpdatedAt: number
): number | null {
  let latestCompletedAiTs: number | null = null;
  let hasLegacyCompletedAi = false;
  let hasAnyLegacyNonEmpty = false;
  let hasAnyCreatedAt = false;

  for (const msg of messages) {
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    const hasTs =
      typeof msg.createdAt === 'number' && Number.isFinite(msg.createdAt) && msg.createdAt > 0;
    if (hasTs) {
      hasAnyCreatedAt = true;
    }
    if (!text) continue;

    if (msg.sender === 'ai') {
      if (hasTs) {
        latestCompletedAiTs =
          latestCompletedAiTs === null ? msg.createdAt! : Math.max(latestCompletedAiTs, msg.createdAt!);
      } else {
        hasLegacyCompletedAi = true;
      }
    } else if (!hasTs) {
      hasAnyLegacyNonEmpty = true;
    }
  }

  if (latestCompletedAiTs !== null) {
    return latestCompletedAiTs;
  }
  if (hasLegacyCompletedAi || (!hasAnyCreatedAt && hasAnyLegacyNonEmpty)) {
    return Number.isFinite(fallbackUpdatedAt) && fallbackUpdatedAt > 0 ? fallbackUpdatedAt : null;
  }
  return null;
}

/**
 * Finds the most recent completed interaction timestamp across all non-empty sessions
 * belonging to `characterId`, or `null` if no prior completed interaction exists.
 */
export function resolveLastInteractionTimestamp(
  sessions: readonly (Pick<ChatSession, 'characterId' | 'messages' | 'updatedAt'> & { id?: string })[],
  characterId: string,
  options?: ResolveLastInteractionOptions
): number | null {
  if (!characterId) return null;

  let latest: number | null = null;
  for (const session of sessions) {
    if (session.characterId !== characterId) continue;

    const usePriorOverride =
      Boolean(options?.activeSessionId) &&
      session.id === options?.activeSessionId &&
      options?.activeSessionPriorMessages !== undefined;
    const messages = usePriorOverride ? options!.activeSessionPriorMessages! : session.messages;
    if (!Array.isArray(messages) || messages.length === 0) continue;

    const sessionTs = resolveSessionInteractionTimestamp(messages, session.updatedAt);
    if (sessionTs === null) continue;

    if (latest === null || sessionTs > latest) {
      latest = sessionTs;
    }
  }
  return latest;
}

/**
 * Formats a coarse cross-session gap description when the absence is meaningful (`>= 6h`)
 * or when this is the user's first conversation with the character.
 */
export function formatSessionGapLabel(
  lastInteractionAt: number | null | undefined,
  now: number = Date.now(),
  hasPriorContext = false
): string | null {
  if (lastInteractionAt === undefined) return null;
  if (lastInteractionAt === null) {
    return hasPriorContext ? null : 'First conversation with this user.';
  }
  if (!Number.isFinite(lastInteractionAt) || lastInteractionAt <= 0) return null;

  const safeNow = resolveValidNow(now);
  const elapsedMs = safeNow - lastInteractionAt;
  if (elapsedMs < SESSION_GAP_THRESHOLD_MS) {
    return null;
  }

  const daysAgo = getCalendarDaysAgo(lastInteractionAt, safeNow);
  if (daysAgo <= 0) return 'Last conversation was earlier today.';
  if (daysAgo === 1) return 'Last conversation was yesterday.';
  if (daysAgo < 14) return `Last conversation was ${daysAgo} days ago.`;
  if (daysAgo < 60) return `Last conversation was ${Math.floor(daysAgo / 7)} weeks ago.`;
  if (daysAgo < 365) return `Last conversation was ${Math.min(11, Math.floor(daysAgo / 30))} months ago.`;
  if (daysAgo < 730) return 'Last conversation was about a year ago.';
  return `Last conversation was ${Math.floor(daysAgo / 365)} years ago.`;
}

function hasValidTimestamp(ts: unknown): ts is number {
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0;
}

/**
 * Formats a conversation transcript for memory extraction or episodic compaction.
 * Emits `[Date: ...]` segment headers whenever at least one message carries `createdAt`
 * so multi-day sessions are never anchored to the wrong calendar date.
 */
export function formatTranscriptWithDateAnchors(
  messages: readonly Pick<ChatMessage, 'sender' | 'text' | 'rawText' | 'createdAt'>[],
  userName: string,
  personaName: string
): string {
  const hasAnyDatedMessage = messages.some((msg) => hasValidTimestamp(msg.createdAt));
  if (!hasAnyDatedMessage) {
    return messages
      .map((msg) => `${msg.sender === 'user' ? userName : personaName}: ${msg.rawText || msg.text}`)
      .join('\n');
  }

  const lines: string[] = [];
  let lastDateHeader: string | null = null;

  for (const msg of messages) {
    const dateHeader = hasValidTimestamp(msg.createdAt)
      ? formatCurrentDateAnchor(msg.createdAt)
      : 'unknown';
    if (dateHeader !== lastDateHeader) {
      lines.push(`[Date: ${dateHeader}]`);
      lastDateHeader = dateHeader;
    }
    const speaker = msg.sender === 'user' ? userName : personaName;
    lines.push(`${speaker}: ${msg.rawText || msg.text}`);
  }

  return lines.join('\n');
}

/**
 * Builds the subtle, prompt-cache-friendly `[CURRENT TIME CONTEXT]` block for chat system prompts.
 */
export function buildTimeContextPromptSection(timeContext?: ChatTimeContext): string {
  const now = resolveValidNow(timeContext?.now ?? Date.now());
  const dateAnchor = formatCurrentDateAnchor(now);
  const period = getTimeOfDayPeriod(now);
  const gapLine = formatSessionGapLabel(
    timeContext?.lastInteractionAt,
    now,
    Boolean(timeContext?.hasPriorContext)
  );

  const lines = [
    '[CURRENT TIME CONTEXT]:',
    `- Current local date: ${dateAnchor} (${period})`,
  ];
  if (gapLine) {
    lines.push(`- ${gapLine}`);
  }
  const guidanceParts = [
    'Background awareness only — do not announce the date, time period, or gap unless it naturally fits the conversation.',
    'You only know the date and rough time of day, not the exact clock time, so never invent a specific hour or minute.',
    'Only acknowledge a long absence when the user opens casually (skip it if they jump straight into a specific question), and never re-greet mid-conversation just because the time period shifted.',
  ];
  if (timeContext?.hasCustomLore) {
    guidanceParts.push(
      'If anything here conflicts with the User-Defined Scenario & Lorebook above, the Lorebook strictly takes precedence.'
    );
  }
  lines.push(`(${guidanceParts.join(' ')})`);

  return lines.join('\n');
}
