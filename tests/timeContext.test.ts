import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatSession } from '../src/types';
import {
  SESSION_GAP_THRESHOLD_MS,
  buildTimeContextPromptSection,
  formatCurrentDateAnchor,
  formatRelativeMemoryAge,
  formatSessionGapLabel,
  getTimeOfDayPeriod,
  resolveLastInteractionTimestamp,
} from '../src/services/memory/timeContext';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function makeLocalTime(
  year: number,
  monthZeroBased: number,
  day: number,
  hour = 14,
  minute = 30
): number {
  return new Date(year, monthZeroBased, day, hour, minute, 0, 0).getTime();
}

function makeDummyMessage(id = 'msg-1'): ChatMessage {
  return {
    id,
    sender: 'user',
    characterId: 'deepseek-chan',
    text: 'hello',
    timestamp: '14:00',
  };
}

function makeSession(overrides: Partial<ChatSession>): ChatSession {
  return {
    id: 'sess-1',
    title: 'Test session',
    characterId: 'deepseek-chan',
    createdAt: 1_000,
    updatedAt: 2_000,
    messages: [makeDummyMessage()],
    ...overrides,
  };
}

describe('getTimeOfDayPeriod', () => {
  it('maps local hours into coarse periods', () => {
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 2, 15))).toBe('late night');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 5, 0))).toBe('morning');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 11, 59))).toBe('morning');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 12, 0))).toBe('afternoon');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 16, 45))).toBe('afternoon');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 17, 0))).toBe('evening');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 20, 30))).toBe('evening');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 21, 0))).toBe('night');
    expect(getTimeOfDayPeriod(makeLocalTime(2026, 11, 8, 23, 59))).toBe('night');
  });
});

describe('formatCurrentDateAnchor', () => {
  it('formats deterministic local Weekday, YYYY-MM-DD', () => {
    expect(formatCurrentDateAnchor(makeLocalTime(2026, 11, 8, 14, 30))).toBe('Tuesday, 2026-12-08');
    expect(formatCurrentDateAnchor(makeLocalTime(2026, 0, 4, 9, 0))).toBe('Sunday, 2026-01-04');
  });
});

describe('formatRelativeMemoryAge', () => {
  const now = makeLocalTime(2026, 11, 8, 14, 30);

  it('formats today, yesterday, days, weeks, months, and years cleanly', () => {
    expect(formatRelativeMemoryAge(now - 2 * HOUR_MS, now)).toBe('today');
    expect(formatRelativeMemoryAge(now + 2 * DAY_MS, now)).toBe('today'); // clock skew clamp
    expect(formatRelativeMemoryAge(makeLocalTime(2026, 11, 7, 23, 50), now)).toBe('yesterday');
    expect(formatRelativeMemoryAge(makeLocalTime(2026, 11, 3, 10, 0), now)).toBe('5 days ago');
    expect(formatRelativeMemoryAge(makeLocalTime(2026, 10, 24, 10, 0), now)).toBe('2 weeks ago');
    expect(formatRelativeMemoryAge(makeLocalTime(2026, 9, 5, 10, 0), now)).toBe('2 months ago');
    expect(formatRelativeMemoryAge(makeLocalTime(2025, 11, 8, 10, 0), now)).toBe('1 year ago');
    expect(formatRelativeMemoryAge(makeLocalTime(2024, 10, 1, 10, 0), now)).toBe('2 years ago');
  });
});

describe('resolveLastInteractionTimestamp', () => {
  it('picks latest updatedAt across non-empty sessions for the target character only', () => {
    const sessions: ChatSession[] = [
      makeSession({ id: 'empty', characterId: 'deepseek-chan', updatedAt: 9_999, messages: [] }),
      makeSession({ id: 'other-char', characterId: 'other-char', updatedAt: 8_888 }),
      makeSession({ id: 'older', characterId: 'deepseek-chan', updatedAt: 3_000 }),
      makeSession({ id: 'newer', characterId: 'deepseek-chan', updatedAt: 5_000 }),
    ];

    expect(resolveLastInteractionTimestamp(sessions, 'deepseek-chan')).toBe(5_000);
    expect(resolveLastInteractionTimestamp(sessions, 'missing-char')).toBeNull();
    expect(resolveLastInteractionTimestamp([], 'deepseek-chan')).toBeNull();
  });
});

describe('formatSessionGapLabel', () => {
  const now = makeLocalTime(2026, 11, 8, 20, 0);

  it('omits short gaps under 6 hours and undefined values', () => {
    expect(formatSessionGapLabel(undefined, now)).toBeNull();
    expect(formatSessionGapLabel(now - (SESSION_GAP_THRESHOLD_MS - 1_000), now)).toBeNull();
    expect(formatSessionGapLabel(now + HOUR_MS, now)).toBeNull();
  });

  it('formats first conversation and coarse gaps >= 6 hours', () => {
    expect(formatSessionGapLabel(null, now)).toBe('First conversation with this user.');
    expect(formatSessionGapLabel(null, now, false)).toBe('First conversation with this user.');
    expect(formatSessionGapLabel(null, now, true)).toBeNull();
    expect(formatSessionGapLabel(now - 7 * HOUR_MS, now)).toBe('Last conversation was earlier today.');
    expect(formatSessionGapLabel(makeLocalTime(2026, 11, 7, 19, 0), now)).toBe('Last conversation was yesterday.');
    expect(formatSessionGapLabel(makeLocalTime(2026, 11, 4, 12, 0), now)).toBe('Last conversation was 4 days ago.');
    expect(formatSessionGapLabel(makeLocalTime(2026, 10, 15, 12, 0), now)).toBe('Last conversation was 3 weeks ago.');
    expect(formatSessionGapLabel(makeLocalTime(2026, 7, 15, 12, 0), now)).toBe('Last conversation was 3 months ago.');
    expect(formatSessionGapLabel(makeLocalTime(2025, 10, 15, 12, 0), now)).toBe('Last conversation was about a year ago.');
  });
});

describe('buildTimeContextPromptSection', () => {
  it('renders current date anchor, period, optional gap line, and Lorebook precedence', () => {
    const now = makeLocalTime(2026, 11, 8, 14, 30);

    const withGap = buildTimeContextPromptSection({
      now,
      lastInteractionAt: now - 4 * DAY_MS,
    });
    expect(withGap).toContain('[CURRENT TIME CONTEXT]:');
    expect(withGap).toContain('- Current local date: Tuesday, 2026-12-08 (afternoon)');
    expect(withGap).toContain('- Last conversation was 4 days ago.');
    expect(withGap).toContain('Lorebook strictly takes precedence');

    const activeChat = buildTimeContextPromptSection({
      now,
      lastInteractionAt: now - 15 * 60_000,
    });
    expect(activeChat).toContain('- Current local date: Tuesday, 2026-12-08 (afternoon)');
    expect(activeChat).not.toContain('Last conversation was');

    const withPriorContext = buildTimeContextPromptSection({
      now,
      lastInteractionAt: null,
      hasPriorContext: true,
    });
    expect(withPriorContext).not.toContain('First conversation');
  });
});
