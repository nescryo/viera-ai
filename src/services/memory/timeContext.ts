import type { ChatSession } from '../../types';

export type TimeOfDayPeriod = 'late night' | 'morning' | 'afternoon' | 'evening' | 'night';

export interface ChatTimeContext {
  /** Epoch ms for "now"; defaults to `Date.now()`. */
  now?: number;
  /** Epoch ms of the latest prior interaction with this character, or `null` if first conversation. */
  lastInteractionAt?: number | null;
  /** True when Saved Memories, Custom Lorebook, or Session Summary already establish prior context. */
  hasPriorContext?: boolean;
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

/**
 * Formats a deterministic local calendar date anchor (`Weekday, YYYY-MM-DD`).
 */
export function formatCurrentDateAnchor(now: number = Date.now()): string {
  const date = new Date(resolveValidNow(now));
  const weekday = WEEKDAY_NAMES[date.getDay()];
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${weekday}, ${year}-${month}-${day}`;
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

/**
 * Finds the most recent prior interaction timestamp across all non-empty sessions
 * belonging to `characterId`, or `null` if no prior messages exist.
 */
export function resolveLastInteractionTimestamp(
  sessions: readonly Pick<ChatSession, 'characterId' | 'messages' | 'updatedAt'>[],
  characterId: string
): number | null {
  if (!characterId) return null;

  let latest: number | null = null;
  for (const session of sessions) {
    if (session.characterId !== characterId) continue;
    if (!Array.isArray(session.messages) || session.messages.length === 0) continue;
    if (!Number.isFinite(session.updatedAt) || session.updatedAt <= 0) continue;

    if (latest === null || session.updatedAt > latest) {
      latest = session.updatedAt;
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
  lines.push(
    '(Use this time context subtly and naturally only when relevant — e.g., appropriate time-of-day greetings, acknowledging a long absence, or distinguishing older vs. recent memories. Do not mechanically announce dates or timestamps in every reply. If anything conflicts with the User-Defined Scenario & Lorebook above, the Lorebook strictly takes precedence.)'
  );

  return lines.join('\n');
}
