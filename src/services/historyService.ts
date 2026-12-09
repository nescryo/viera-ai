import type { ChatMessage, ChatSession, SessionTitleSource } from '../types';
import type { ChessGameRecord } from './chess/chessSession';
import { DEFAULT_CHARACTER_PACKAGE } from '../characters/registry';

function getSessionsKey(userId: string): string {
  return `viera_sessions_${userId}`;
}

function getActiveSessionKey(userId: string): string {
  return `viera_active_session_${userId}`;
}

export function generateAutoTitle(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (!clean) return 'New conversation';
  if (clean.length <= 35) return clean;
  return clean.substring(0, 35) + '...';
}

export function getSessions(userId: string): ChatSession[] {
  if (!userId) return [];
  try {
    const raw = localStorage.getItem(getSessionsKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ChatSession[];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.warn("Failed to load sessions for user:", userId, e);
    return [];
  }
}

export function saveSessions(userId: string, sessions: ChatSession[]): void {
  if (!userId) return;
  try {
    localStorage.setItem(getSessionsKey(userId), JSON.stringify(sessions));
  } catch (e) {
    console.error("Failed to save sessions for user:", userId, e);
  }
}

export function getActiveSessionId(userId: string): string | null {
  if (!userId) return null;
  return localStorage.getItem(getActiveSessionKey(userId));
}

export function setActiveSessionId(userId: string, sessionId: string): void {
  if (!userId) return;
  localStorage.setItem(getActiveSessionKey(userId), sessionId);
}

export function createSession(userId: string, characterId: string = DEFAULT_CHARACTER_PACKAGE.id, provider: string = 'universal'): ChatSession {
  const newSession: ChatSession = {
    id: Date.now().toString(),
    title: 'New conversation',
    titleSource: 'default',
    characterId,
    provider,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: []
  };

  const existing = getSessions(userId);
  const updated = [newSession, ...existing];
  saveSessions(userId, updated);
  setActiveSessionId(userId, newSession.id);
  return newSession;
}

export function updateSessionMessages(
  userId: string,
  sessionId: string,
  messages: ChatMessage[]
): ChatSession | null {
  if (!userId || !sessionId) return null;

  const sessions = getSessions(userId);
  let updatedSession: ChatSession | null = null;

  const newSessions = sessions.map((s) => {
    if (s.id === sessionId) {
      let title = s.title;
      // Auto-title from first user message if current title is default
      if (s.title === 'New conversation' || !s.title) {
        const firstUserMsg = messages.find((m) => m.sender === 'user');
        if (firstUserMsg && firstUserMsg.text) {
          title = generateAutoTitle(firstUserMsg.text);
        }
      }

      updatedSession = {
        ...s,
        title,
        updatedAt: Date.now(),
        messages
      };
      return updatedSession;
    }
    return s;
  });

  if (updatedSession) {
    saveSessions(userId, newSessions);
  }
  return updatedSession;
}

export function updateSessionTitle(
  userId: string,
  sessionId: string,
  newTitle: string,
  titleSource: SessionTitleSource = 'manual'
): ChatSession | null {
  if (!userId || !sessionId) return null;
  const sessions = getSessions(userId);
  let updatedSession: ChatSession | null = null;
  const updated = sessions.map((s) => {
    if (s.id === sessionId) {
      updatedSession = {
        ...s,
        title: newTitle,
        titleSource,
        updatedAt: Date.now(),
      };
      return updatedSession;
    }
    return s;
  });
  if (updatedSession) {
    saveSessions(userId, updated);
  }
  return updatedSession;
}

/**
 * Applies an LLM-generated session title only if the session has not already been
 * manually renamed or auto-titled, preventing concurrent manual renames from being overwritten.
 */
export function applyAutoSessionTitle(
  userId: string,
  sessionId: string,
  newTitle: string
): ChatSession | null {
  if (!userId || !sessionId || !newTitle.trim()) return null;
  const sessions = getSessions(userId);
  let updatedSession: ChatSession | null = null;
  const updated = sessions.map((s) => {
    if (s.id !== sessionId) return s;
    if (s.titleSource === 'manual' || s.titleSource === 'auto') {
      return s;
    }
    if (s.titleSource === undefined) {
      const firstUserText = s.messages.find((m) => m.sender === 'user' && m.text.trim())?.text ?? '';
      const trimmedCurrent = s.title.trim();
      const isDefaultTitle =
        !trimmedCurrent ||
        trimmedCurrent === 'New conversation' ||
        (firstUserText.length > 0 && trimmedCurrent === generateAutoTitle(firstUserText));
      if (!isDefaultTitle) {
        return s;
      }
    }
    updatedSession = {
      ...s,
      title: newTitle.trim(),
      titleSource: 'auto',
      updatedAt: Date.now(),
    };
    return updatedSession;
  });
  if (updatedSession) {
    saveSessions(userId, updated);
  }
  return updatedSession;
}

export function updateSessionSummary(
  userId: string,
  sessionId: string,
  summary: string,
  lastSummarizedIndex: number
): ChatSession | null {
  if (!userId || !sessionId) return null;
  const sessions = getSessions(userId);
  let updatedSession: ChatSession | null = null;

  const newSessions = sessions.map((s) => {
    if (s.id === sessionId) {
      updatedSession = {
        ...s,
        summary,
        lastSummarizedIndex,
        updatedAt: Date.now()
      };
      return updatedSession;
    }
    return s;
  });

  if (updatedSession) {
    saveSessions(userId, newSessions);
  }
  return updatedSession;
}

export function updateSessionEmotion(
  userId: string,
  sessionId: string,
  currentEmotion: string
): ChatSession | null {
  if (!userId || !sessionId) return null;
  const sessions = getSessions(userId);
  let updatedSession: ChatSession | null = null;

  const newSessions = sessions.map((s) => {
    if (s.id === sessionId) {
      updatedSession = {
        ...s,
        currentEmotion,
        updatedAt: Date.now()
      };
      return updatedSession;
    }
    return s;
  });

  if (updatedSession) {
    saveSessions(userId, newSessions);
  }
  return updatedSession;
}

/** Inserts or updates a chess game in a conversation. A game with no moves is removed. */
export function updateSessionChessGame(
  userId: string,
  sessionId: string,
  game: ChessGameRecord
): ChatSession | null {
  if (!userId || !sessionId) return null;
  const sessions = getSessions(userId);
  let updatedSession: ChatSession | null = null;

  const newSessions = sessions.map((s) => {
    if (s.id !== sessionId) return s;
    const others = (s.chessGames ?? []).filter((g) => g.id !== game.id);
    const hasMoves = game.entries.length > 0;
    const existing = (s.chessGames ?? []).some((g) => g.id === game.id);
    if (!hasMoves && !existing) {
      updatedSession = s;
      return s;
    }
    const chessGames = hasMoves
      ? (existing
          ? (s.chessGames ?? []).map((g) => (g.id === game.id ? game : g))
          : [...others, game])
      : others;
    updatedSession = { ...s, chessGames, updatedAt: Date.now() };
    return updatedSession;
  });

  if (updatedSession) {
    saveSessions(userId, newSessions);
  }
  return updatedSession;
}

export function getSession(userId: string, sessionId: string): ChatSession | null {
  if (!userId || !sessionId) return null;
  const sessions = getSessions(userId);
  return sessions.find((s) => s.id === sessionId) || null;
}

export function deleteSession(userId: string, sessionId: string): ChatSession[] {
  if (!userId || !sessionId) return [];
  const sessions = getSessions(userId);
  const remaining = sessions.filter((s) => s.id !== sessionId);
  saveSessions(userId, remaining);

  const activeId = getActiveSessionId(userId);
  if (activeId === sessionId) {
    if (remaining.length > 0) {
      setActiveSessionId(userId, remaining[0].id);
    } else {
      localStorage.removeItem(getActiveSessionKey(userId));
    }
  }
  return remaining;
}

export function clearAllSessions(userId: string): void {
  if (!userId) return;
  localStorage.removeItem(getSessionsKey(userId));
  localStorage.removeItem(getActiveSessionKey(userId));
}
