import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatSession } from '../src/types';
import {
  SESSION_GAP_THRESHOLD_MS,
  buildTimeContextPromptSection,
  formatCurrentDateAnchor,
  formatLocalIsoDate,
  formatRelativeMemoryAge,
  formatSessionGapLabel,
  formatTranscriptWithDateAnchors,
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

function makeDummyMessage(
  id = 'msg-1',
  overrides: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    id,
    sender: 'user',
    characterId: 'deepseek-chan',
    text: 'hello',
    timestamp: '14:00',
    ...overrides,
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

describe('formatLocalIsoDate', () => {
  it('formats valid positive timestamps as local YYYY-MM-DD and returns null for invalid values', () => {
    expect(formatLocalIsoDate(makeLocalTime(2026, 9, 5, 14, 30))).toBe('2026-10-05');
    expect(formatLocalIsoDate(makeLocalTime(2025, 0, 4, 9, 0))).toBe('2025-01-04');
    expect(formatLocalIsoDate(0)).toBeNull();
    expect(formatLocalIsoDate(-100)).toBeNull();
    expect(formatLocalIsoDate(Number.NaN)).toBeNull();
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
  it('picks latest updatedAt across non-empty legacy sessions for the target character only', () => {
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

  it('prefers completed AI message createdAt over mutable session.updatedAt', () => {
    const oldAiTs = 10_000;
    const bumpedUpdatedAt = 99_000; // e.g. manual emotion switch or rename
    const sessions: ChatSession[] = [
      makeSession({
        id: 'modern',
        updatedAt: bumpedUpdatedAt,
        messages: [
          makeDummyMessage('u1', { sender: 'user', createdAt: 9_500 }),
          makeDummyMessage('a1', { sender: 'ai', text: 'Hi!', createdAt: oldAiTs }),
        ],
      }),
    ];

    expect(resolveLastInteractionTimestamp(sessions, 'deepseek-chan')).toBe(oldAiTs);
  });

  it('ignores trailing user message and empty AI placeholder from a failed send', () => {
    const oldAiTs = 10_000;
    const failedUserTs = 90_000;
    const sessions: ChatSession[] = [
      makeSession({
        id: 'retry',
        updatedAt: failedUserTs + 50,
        messages: [
          makeDummyMessage('u1', { sender: 'user', createdAt: 9_000 }),
          makeDummyMessage('a1', { sender: 'ai', text: 'Previous reply', createdAt: oldAiTs }),
          makeDummyMessage('u2', { sender: 'user', text: 'Hello after 5 days', createdAt: failedUserTs }),
          makeDummyMessage('a2', { sender: 'ai', text: '' }),
        ],
      }),
    ];

    expect(resolveLastInteractionTimestamp(sessions, 'deepseek-chan')).toBe(oldAiTs);

    const firstFailedSessions: ChatSession[] = [
      makeSession({
        id: 'first-failed',
        updatedAt: failedUserTs + 50,
        messages: [
          makeDummyMessage('u1', { sender: 'user', text: 'First hello', createdAt: failedUserTs }),
          makeDummyMessage('a1', { sender: 'ai', text: '' }),
        ],
      }),
    ];
    expect(resolveLastInteractionTimestamp(firstFailedSessions, 'deepseek-chan')).toBeNull();
  });

  it('excludes regenerated AI reply via activeSessionPriorMessages override', () => {
    const priorAiTs = 10_000;
    const regeneratedAiTs = 90_000;
    const priorMessages = [
      makeDummyMessage('u1', { sender: 'user', createdAt: 9_000 }),
      makeDummyMessage('a1', { sender: 'ai', text: 'Earlier reply', createdAt: priorAiTs }),
    ];
    const sessions: ChatSession[] = [
      makeSession({
        id: 'active-sess',
        updatedAt: regeneratedAiTs,
        messages: [
          ...priorMessages,
          makeDummyMessage('u2', { sender: 'user', text: 'New hello', createdAt: 89_500 }),
          makeDummyMessage('a2', { sender: 'ai', text: 'Reply being regenerated', createdAt: regeneratedAiTs }),
        ],
      }),
    ];

    expect(
      resolveLastInteractionTimestamp(sessions, 'deepseek-chan', {
        activeSessionId: 'active-sess',
        activeSessionPriorMessages: priorMessages,
      })
    ).toBe(priorAiTs);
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
  it('renders current date anchor, period, optional gap line, and conditional Lorebook precedence', () => {
    const now = makeLocalTime(2026, 11, 8, 14, 30);

    const withGapAndLore = buildTimeContextPromptSection({
      now,
      lastInteractionAt: now - 4 * DAY_MS,
      hasCustomLore: true,
    });
    expect(withGapAndLore).toContain('[CURRENT TIME CONTEXT]:');
    expect(withGapAndLore).toContain('- Current local date: Tuesday, 2026-12-08 (afternoon)');
    expect(withGapAndLore).toContain('- Last conversation was 4 days ago.');
    expect(withGapAndLore).toContain('not the exact clock time');
    expect(withGapAndLore).toContain('Background awareness only');
    expect(withGapAndLore).toContain('Lorebook strictly takes precedence');

    const activeChatNoLore = buildTimeContextPromptSection({
      now,
      lastInteractionAt: now - 15 * 60_000,
    });
    expect(activeChatNoLore).toContain('- Current local date: Tuesday, 2026-12-08 (afternoon)');
    expect(activeChatNoLore).toContain('not the exact clock time');
    expect(activeChatNoLore).not.toContain('Last conversation was');
    expect(activeChatNoLore).not.toContain('User-Defined Scenario & Lorebook');

    const withPriorContext = buildTimeContextPromptSection({
      now,
      lastInteractionAt: null,
      hasPriorContext: true,
    });
    expect(withPriorContext).not.toContain('First conversation');
  });
});

describe('formatTranscriptWithDateAnchors', () => {
  it('omits date headers when no messages carry createdAt', () => {
    const messages = [
      makeDummyMessage('u1', { sender: 'user', text: 'Hello' }),
      makeDummyMessage('a1', { sender: 'ai', text: 'Hi there!' }),
    ];

    expect(formatTranscriptWithDateAnchors(messages, 'Ari', 'DeepSeek-chan')).toBe(
      'Ari: Hello\nDeepSeek-chan: Hi there!'
    );
  });

  it('emits one date header for single-day messages', () => {
    const day = makeLocalTime(2026, 11, 8, 10, 0);
    const messages = [
      makeDummyMessage('u1', { sender: 'user', text: 'Morning!', createdAt: day }),
      makeDummyMessage('a1', { sender: 'ai', text: 'Morning Ari!', createdAt: day + 60_000 }),
    ];

    expect(formatTranscriptWithDateAnchors(messages, 'Ari', 'DeepSeek-chan')).toBe(
      '[Date: Tuesday, 2026-12-08]\nAri: Morning!\nDeepSeek-chan: Morning Ari!'
    );
  });

  it('emits separate date headers across multi-day segments', () => {
    const day1 = makeLocalTime(2026, 11, 1, 20, 0);
    const day2 = makeLocalTime(2026, 11, 8, 14, 30);
    const messages = [
      makeDummyMessage('u1', { sender: 'user', text: 'Exam tomorrow!', createdAt: day1 }),
      makeDummyMessage('a1', { sender: 'ai', text: 'Good luck!', createdAt: day1 + 5_000 }),
      makeDummyMessage('u2', { sender: 'user', text: 'Back now.', createdAt: day2 }),
    ];

    expect(formatTranscriptWithDateAnchors(messages, 'Ari', 'DeepSeek-chan')).toBe(
      '[Date: Tuesday, 2026-12-01]\nAri: Exam tomorrow!\nDeepSeek-chan: Good luck!\n[Date: Tuesday, 2026-12-08]\nAri: Back now.'
    );
  });

  it('marks undated segments as [Date: unknown] when mixed with dated messages', () => {
    const day2 = makeLocalTime(2026, 11, 8, 14, 30);
    const messages = [
      makeDummyMessage('u1', { sender: 'user', text: 'Legacy message' }),
      makeDummyMessage('u2', { sender: 'user', text: 'Dated message', createdAt: day2 }),
    ];

    expect(formatTranscriptWithDateAnchors(messages, 'Ari', 'DeepSeek-chan')).toBe(
      '[Date: unknown]\nAri: Legacy message\n[Date: Tuesday, 2026-12-08]\nAri: Dated message'
    );
  });
});
