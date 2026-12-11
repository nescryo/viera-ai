import { useCallback, useEffect, useRef, useState } from 'react';
import type { Color, Square } from 'chess.js';
import type { ApiConfig, ChatMessage, Persona, UserProfile } from '../types';
import { sendStreamingChatMessage } from '../services/aiService';
import { extractAndValidateDialogue } from '../services/dubbingValidator';
import { ChessSession } from '../services/chess/chessSession';
import type { ChessGameRecord, ChessHistoryEntry, ChessSnapshot, PromotionPiece } from '../services/chess/chessSession';
import {
  CHESS_SYSTEM_PROMPT_ADDENDUM,
  buildChessChatPrompt,
  buildChessTurnPrompt,
  shouldRequestLlmCommentary,
  trimChessContext
} from '../services/chess/commentary';
import { DEFAULT_DIFFICULTY_ID, getDifficultyPreset } from '../services/chess/difficulty';
import type { DifficultyId, DifficultyPreset } from '../services/chess/difficulty';
import { createStockfishEngine } from '../services/chess/engine';
import type { ChessEngine } from '../services/chess/engine';
import { resolveChessMood } from '../services/chess/evalMood';
import { detectGameEvent } from '../services/chess/gameEvents';
import { buildReviewChatPrompt } from '../services/chess/moveReview';
import { useChessReview } from './useChessReview';
import type { ChessReviewState } from './useChessReview';

export interface ChessReaction {
  text: string;
  emotion: string;
}

export type ChessStatus = 'playing' | 'thinking' | 'finished';

export interface UseChessGameOptions {
  persona?: Persona;
  apiConfig?: ApiConfig;
  userProfile?: UserProfile | null;
  /** Optional callback to speak a completed LLM reaction via TTS. */
  onSpeakReaction?: (message: ChatMessage) => void;
  /** Saved game to resume. Read once, when the hook mounts. */
  initialGame?: ChessGameRecord;
  /** Called with the full game record after every change, so it can be stored in the conversation. */
  onGameChange?: (record: ChessGameRecord) => void;
  /** Called with chat lines (typed chat and spoken replies) to append to the conversation, tagged with the game id. */
  onChatMessages?: (messages: ChatMessage[]) => void;
}

export interface UseChessGame extends ChessSnapshot {
  status: ChessStatus;
  difficulty: DifficultyPreset;
  /** Current Live2D emotion ID derived from board evaluation, events, or LLM tag. */
  mood: string;
  /** Latest notable spoken reaction from DeepSeek-chan, or null on ordinary quiet moves. */
  reaction: ChessReaction | null;
  canUndo: boolean;
  /** True when at least one user move exists and the engine is not busy. */
  canReview: boolean;
  /** Active move review state (analyzing, stepping through moments, or idle). */
  review: ChessReviewState;
  /** True when persona and API config allow free-form chat with the opponent. */
  chatEnabled: boolean;
  /** Sends a free-form user message with board or review context. Returns false if empty, analyzing, or no LLM is configured. */
  sendUserChat(text: string): boolean;
  startReview(): void;
  prevReviewMoment(): void;
  nextReviewMoment(): void;
  exitReview(): void;
  legalMovesFrom(square: Square): Square[];
  isPromotionMove(from: Square, to: Square): boolean;
  tryUserMove(from: Square, to: Square, promotion?: PromotionPiece): boolean;
  newGame(userColor?: Color): void;
  resign(): void;
  undo(): void;
  setDifficulty(id: DifficultyId): void;
}

/** State for one chess game against DeepSeek-chan. The opponent is created with the hook and disposed on unmount. */
export function useChessGame(options: UseChessGameOptions = {}): UseChessGame {
  const { persona, apiConfig, userProfile, onSpeakReaction, initialGame, onGameChange, onChatMessages } = options;

  const [session] = useState(() => (initialGame ? ChessSession.restore(initialGame) : new ChessSession('w')));
  const [snapshot, setSnapshot] = useState<ChessSnapshot>(() => session.snapshot());
  const [difficulty, setDifficultyState] = useState<DifficultyPreset>(() =>
    getDifficultyPreset(initialGame?.difficultyId ?? DEFAULT_DIFFICULTY_ID)
  );
  const initialDifficultyIdRef = useRef<DifficultyId>(initialGame?.difficultyId ?? DEFAULT_DIFFICULTY_ID);
  const gameIdRef = useRef(initialGame?.id ?? `chess-${Date.now()}`);
  const startedAtRef = useRef(initialGame?.startedAt ?? Date.now());
  const [thinking, setThinking] = useState(false);
  const [mood, setMood] = useState<string>('relaxed');
  const [reaction, setReaction] = useState<ChessReaction | null>(null);

  const engineRef = useRef<ChessEngine | null>(null);
  // Bumped to invalidate an engine reply that is still pending (new game, resign, unmount)
  const tokenRef = useRef(0);
  // Bumped to invalidate an in-flight LLM stream when a newer LLM comment starts or game resets
  const llmTokenRef = useRef(0);
  // Multi-turn in-memory context window for the active chess game (cleared on newGame)
  const chessMessagesRef = useRef<ChatMessage[]>([]);
  const lastCommentedPlyRef = useRef<number | null>(null);
  const evalCpRef = useRef<number | undefined>(undefined);
  const liveMoodRef = useRef('relaxed');
  const moodRef = useRef('relaxed');
  useEffect(() => {
    moodRef.current = mood;
  }, [mood]);

  const optionsRef = useRef({ persona, apiConfig, userProfile, onSpeakReaction, difficulty, onGameChange, onChatMessages });
  useEffect(() => {
    optionsRef.current = { persona, apiConfig, userProfile, onSpeakReaction, difficulty, onGameChange, onChatMessages };
  }, [persona, apiConfig, userProfile, onSpeakReaction, difficulty, onGameChange, onChatMessages]);

  useEffect(() => {
    engineRef.current = createStockfishEngine({
      initialDifficulty: getDifficultyPreset(initialDifficultyIdRef.current)
    });
    return () => {
      tokenRef.current += 1;
      llmTokenRef.current += 1;
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  /**
   * Streams one in-character LLM reply for `promptText` and appends both turns to the chess context.
   * The newest request wins: starting one invalidates any stream still in flight (commentary or chat).
   * Returns false when no LLM is configured.
   */
  const requestReply = useCallback(
    (
      promptText: string,
      idTag: string,
      fallbackMood: string,
      notifyError: boolean,
      preallocatedToken?: number,
      persistUserText?: string,
      onComplete?: (reaction: ChessReaction) => void,
      onError?: () => void
    ): boolean => {
      const {
        persona: activePersona,
        apiConfig: activeConfig,
        userProfile: activeUser,
        onSpeakReaction: speakFn
      } = optionsRef.current;

      if (!activePersona || !activeConfig?.baseUrl?.trim() || !activeConfig?.model?.trim()) {
        return false;
      }

      const requestToken = preallocatedToken ?? ++llmTokenRef.current;
      const clock = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      const userNow = Date.now();
      const userTurnMsg: ChatMessage = {
        id: `chess-${idTag}-${userNow}`,
        characterId: activePersona.id,
        sender: 'user',
        text: promptText,
        timestamp: clock(),
        createdAt: userNow
      };

      if (persistUserText) {
        optionsRef.current.onChatMessages?.([{ ...userTurnMsg, text: persistUserText, gameId: gameIdRef.current }]);
      }

      const historyForLlm = trimChessContext([...chessMessagesRef.current, userTurnMsg]);
      chessMessagesRef.current = historyForLlm;

      const chessPersona: Persona = {
        ...activePersona,
        systemPrompt: `${activePersona.systemPrompt || ''}\n\n${CHESS_SYSTEM_PROMPT_ADDENDUM}`
      };

      void sendStreamingChatMessage(
        historyForLlm,
        chessPersona,
        activeConfig,
        (_token, fullTextSoFar) => {
          if (requestToken !== llmTokenRef.current) return;
          const parsed = extractAndValidateDialogue(fullTextSoFar);
          const clean = parsed.cleanText.replace(/<narrative>[\s\S]*?<\/narrative>/gi, '').trim();
          const nextEmotion = parsed.emotion ?? fallbackMood;
          setMood(nextEmotion);
          if (clean) {
            setReaction({ text: clean, emotion: nextEmotion });
          }
        },
        (fullText, emotions) => {
          if (requestToken !== llmTokenRef.current) return;
          const parsed = extractAndValidateDialogue(fullText);
          const clean = parsed.cleanText.replace(/<narrative>[\s\S]*?<\/narrative>/gi, '').trim();
          const finalEmotion = emotions[0] ?? parsed.emotion ?? fallbackMood;
          setMood(finalEmotion);
          if (clean) {
            const finalReaction = { text: clean, emotion: finalEmotion };
            setReaction(finalReaction);
            const aiNow = Date.now();
            const aiMsg: ChatMessage = {
              id: `chess-ai-${idTag}-${aiNow}`,
              characterId: activePersona.id,
              sender: 'ai',
              text: clean,
              rawText: fullText,
              jaText: parsed.jaText ?? undefined,
              emotions: [finalEmotion],
              timestamp: clock(),
              createdAt: aiNow
            };
            chessMessagesRef.current = trimChessContext([...chessMessagesRef.current, aiMsg]);
            optionsRef.current.onChatMessages?.([{ ...aiMsg, gameId: gameIdRef.current }]);
            speakFn?.(aiMsg);
            onComplete?.(finalReaction);
          }
        },
        () => {
          if (requestToken !== llmTokenRef.current) return;
          onError?.();
          // Commentary errors stay silent; a chat message the user typed gets visible feedback.
          if (!notifyError) return;
          setReaction({ text: 'Connection problem. Try sending that again.', emotion: fallbackMood });
        },
        activeUser,
        undefined,
        fallbackMood,
        undefined,
        undefined,
        undefined,
        undefined,
        { omitNarrativePrompt: true }
      );
      return true;
    },
    []
  );

  const cancelLlm = useCallback(() => {
    llmTokenRef.current += 1;
  }, []);

  const applyReviewReaction = useCallback((nextReaction: ChessReaction | null, nextMood?: string) => {
    setReaction(nextReaction);
    if (nextMood) setMood(nextMood);
  }, []);

  const requestReviewReply = useCallback(
    (
      promptText: string,
      idTag: string,
      fallbackMood: string,
      onComplete?: (finalReaction: ChessReaction) => void,
      onError?: () => void
    ) => requestReply(promptText, idTag, fallbackMood, false, undefined, undefined, onComplete, onError),
    [requestReply]
  );

  const reviewHook = useChessReview({
    engineRef,
    requestReviewReply,
    cancelLlm,
    applyReaction: applyReviewReaction,
    getLiveMood: () => liveMoodRef.current
  });

  const {
    startReview: startReviewSession,
    prevMoment: prevReviewMoment,
    nextMoment: nextReviewMoment,
    exitReview
  } = reviewHook;

  const reviewStateRef = useRef<ChessReviewState>({
    phase: reviewHook.phase,
    progress: reviewHook.progress,
    moments: reviewHook.moments,
    currentIndex: reviewHook.currentIndex,
    currentMoment: reviewHook.currentMoment,
    gameResult: reviewHook.gameResult,
    errorMessage: reviewHook.errorMessage
  });
  useEffect(() => {
    reviewStateRef.current = {
      phase: reviewHook.phase,
      progress: reviewHook.progress,
      moments: reviewHook.moments,
      currentIndex: reviewHook.currentIndex,
      currentMoment: reviewHook.currentMoment,
      gameResult: reviewHook.gameResult,
      errorMessage: reviewHook.errorMessage
    };
  }, [
    reviewHook.phase,
    reviewHook.progress,
    reviewHook.moments,
    reviewHook.currentIndex,
    reviewHook.currentMoment,
    reviewHook.gameResult,
    reviewHook.errorMessage
  ]);

  const triggerLlmCommentary = useCallback(
    (
      next: ChessSnapshot,
      event: ReturnType<typeof detectGameEvent>,
      currentEvalCp: number | undefined,
      fallbackMood: string
    ) => {
      const {
        persona: activePersona,
        apiConfig: activeConfig,
        difficulty: activeDifficulty
      } = optionsRef.current;

      if (!activePersona || !activeConfig?.baseUrl?.trim() || !activeConfig?.model?.trim()) {
        return;
      }

      const plyCount = next.entries.length;
      if (
        !shouldRequestLlmCommentary({
          event,
          plyCount,
          lastCommentedPly: lastCommentedPlyRef.current
        })
      ) {
        return;
      }

      lastCommentedPlyRef.current = plyCount;

      const promptText = buildChessTurnPrompt({
        event,
        entries: next.entries,
        evalCp: currentEvalCp,
        difficultyLabel: `${activeDifficulty.label} (${activeDifficulty.displayElo})`,
        result: next.result
      });

      requestReply(promptText, `turn-${plyCount}`, fallbackMood, false);
    },
    [requestReply]
  );

  const sendUserChat = useCallback(
    (rawText: string): boolean => {
      const text = rawText.trim();
      if (!text) return false;
      const { persona: activePersona, apiConfig: activeConfig } = optionsRef.current;
      if (!activePersona || !activeConfig?.baseUrl?.trim() || !activeConfig?.model?.trim()) {
        return false;
      }

      const activeReview = reviewStateRef.current;
      if (activeReview.phase === 'analyzing') {
        return false;
      }
      if (activeReview.phase === 'ready' && activeReview.currentMoment) {
        const promptText = buildReviewChatPrompt({
          move: activeReview.currentMoment,
          position: activeReview.currentIndex + 1,
          total: activeReview.moments.length,
          result: activeReview.gameResult,
          text
        });
        return requestReply(promptText, 'review-chat', moodRef.current, true, undefined, text);
      }

      const next = session.snapshot();
      const difficultyLabel = `${optionsRef.current.difficulty.label} (${optionsRef.current.difficulty.displayElo})`;
      const currentEvalCp = evalCpRef.current;
      const fallbackMood = moodRef.current;
      const engine = engineRef.current;

      // Hint only on the user's turn: on DeepSeek-chan's turn it would be her own pending move,
      // and the search queues behind her move so the FEN would be stale by the time it resolves.
      if (!next.result && next.turn === 'user' && engine?.getHintMove) {
        const token = ++llmTokenRef.current;
        void engine
          .getHintMove(next.fen)
          .catch(() => null)
          .then((hintUci) => {
            if (token !== llmTokenRef.current) return;
            const promptText = buildChessChatPrompt({
              text,
              fen: next.fen,
              entries: next.entries,
              evalCp: currentEvalCp,
              difficultyLabel,
              result: next.result,
              suggestedMove: hintUci ?? undefined,
              userToMove: true
            });
            requestReply(promptText, 'chat', fallbackMood, true, token, text);
          });
        return true;
      }

      const promptText = buildChessChatPrompt({
        text,
        fen: next.fen,
        entries: next.entries,
        evalCp: currentEvalCp,
        difficultyLabel,
        result: next.result,
        userToMove: next.turn === 'user'
      });
      return requestReply(promptText, 'chat', fallbackMood, true, undefined, text);
    },
    [session, requestReply]
  );

  const afterMove = useCallback(
    (entry: ChessHistoryEntry, latestEvalCp?: number): ChessSnapshot => {
      const next = session.snapshot();
      setSnapshot(next);

      const prevEvalCp = evalCpRef.current;
      const currentEvalCp = latestEvalCp ?? prevEvalCp;
      if (latestEvalCp !== undefined) {
        evalCpRef.current = latestEvalCp;
      }

      let event = detectGameEvent({
        entry,
        fen: next.fen,
        plyCount: next.entries.length,
        prevEvalCp,
        currentEvalCp,
        result: next.result
      });

      // If DeepSeek-chan's reply was a quiet blocking/evading move after a notable user move,
      // preserve the user's notable event (e.g. check, promotion, major capture) for LLM commentary.
      const prevEntry = next.entries.length >= 2 ? next.entries[next.entries.length - 2] : undefined;
      if (entry.by === 'deepseek' && event.kind === 'ordinary' && prevEntry?.by === 'user') {
        const userEvent = detectGameEvent({
          entry: prevEntry,
          fen: next.fen,
          plyCount: next.entries.length,
          prevEvalCp,
          currentEvalCp
        });
        if (userEvent.kind !== 'ordinary') {
          event = userEvent;
        }
      }

      const resolvedMood = resolveChessMood({
        evalCp: currentEvalCp,
        event,
        result: next.result
      });
      liveMoodRef.current = resolvedMood;
      setMood(resolvedMood);

      // Trigger LLM commentary after DeepSeek-chan's reply or when the game ends
      if (entry.by === 'deepseek' || next.result) {
        triggerLlmCommentary(next, event, currentEvalCp, resolvedMood);
      }

      return next;
    },
    [session, triggerLlmCommentary]
  );

  const runEngine = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const token = ++tokenRef.current;
    setThinking(true);
    try {
      const uci = await engine.getBestMove(session.fen);
      if (token !== tokenRef.current) return;
      const latestEvalCp = engine.getLastEvalCp?.();
      const entry = session.engineMove(uci);
      if (entry) afterMove(entry, latestEvalCp);
    } catch (error) {
      console.warn('Chess engine failed to move:', error);
    }
    if (token === tokenRef.current) setThinking(false);
  }, [session, afterMove]);

  // A resumed game may be waiting on DeepSeek-chan's move
  useEffect(() => {
    if (initialGame && session.snapshot().turn === 'deepseek' && !session.isOver()) {
      void runEngine();
    }
    // Runs once on mount; initialGame is only read at start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancelPending = useCallback(() => {
    tokenRef.current += 1;
    setThinking(false);
  }, []);

  const tryUserMove = useCallback(
    (from: Square, to: Square, promotion?: PromotionPiece): boolean => {
      if (reviewStateRef.current.phase !== 'idle') return false;
      const entry = session.userMove(from, to, promotion);
      if (!entry) return false;
      const next = afterMove(entry);
      if (!next.result) void runEngine();
      return true;
    },
    [session, afterMove, runEngine]
  );

  const newGame = useCallback(
    (userColor?: Color) => {
      exitReview();
      cancelPending();
      llmTokenRef.current += 1;
      gameIdRef.current = `chess-${Date.now()}`;
      startedAtRef.current = Date.now();
      chessMessagesRef.current = [];
      lastCommentedPlyRef.current = null;
      evalCpRef.current = undefined;
      liveMoodRef.current = 'relaxed';
      session.reset(userColor);
      setSnapshot(session.snapshot());
      setMood('relaxed');
      setReaction(null);
      // When the user plays black, DeepSeek-chan opens
      if (session.snapshot().turn === 'deepseek') void runEngine();
    },
    [session, cancelPending, runEngine, exitReview]
  );

  const resign = useCallback(() => {
    exitReview();
    cancelPending();
    session.resign();
    const next = session.snapshot();
    setSnapshot(next);
    if (next.result) {
      const event = detectGameEvent({
        fen: next.fen,
        plyCount: next.entries.length,
        prevEvalCp: evalCpRef.current,
        currentEvalCp: evalCpRef.current,
        result: next.result
      });
      const resolvedMood = resolveChessMood({
        evalCp: evalCpRef.current,
        event,
        result: next.result
      });
      liveMoodRef.current = resolvedMood;
      setMood(resolvedMood);
      triggerLlmCommentary(next, event, evalCpRef.current, resolvedMood);
    }
  }, [session, cancelPending, triggerLlmCommentary, exitReview]);

  const undo = useCallback(() => {
    if (reviewStateRef.current.phase !== 'idle') return;
    if (!session.undo()) return;
    llmTokenRef.current += 1;
    const next = session.snapshot();
    if (lastCommentedPlyRef.current !== null && next.entries.length < lastCommentedPlyRef.current) {
      lastCommentedPlyRef.current = next.entries.length > 0 ? next.entries.length : null;
    }
    setSnapshot(next);
    setReaction(null);
  }, [session]);

  const startReview = useCallback(() => {
    if (thinking) return;
    startReviewSession(session.snapshot());
  }, [thinking, session, startReviewSession]);

  const setDifficulty = useCallback((id: DifficultyId) => {
    const nextPreset = getDifficultyPreset(id);
    setDifficultyState(nextPreset);
    engineRef.current?.setDifficulty?.(nextPreset);
  }, []);

  // Save the game into the conversation after every change (moves, resign, undo, difficulty)
  const savedOnceRef = useRef(false);
  useEffect(() => {
    if (!savedOnceRef.current) {
      savedOnceRef.current = true;
      return;
    }
    optionsRef.current.onGameChange?.({
      ...session.serialize(),
      id: gameIdRef.current,
      difficultyId: difficulty.id,
      result: snapshot.result,
      startedAt: startedAtRef.current,
      updatedAt: Date.now()
    });
  }, [session, snapshot, difficulty.id]);

  const legalMovesFrom = useCallback((square: Square) => session.legalTargets(square), [session]);
  const isPromotionMove = useCallback(
    (from: Square, to: Square) => session.isPromotionMove(from, to),
    [session]
  );

  const status: ChessStatus = snapshot.result ? 'finished' : thinking ? 'thinking' : 'playing';
  const hasUserMoves = snapshot.entries.some((entry) => entry.by === 'user');
  const canUndo =
    reviewHook.phase === 'idle' &&
    status === 'playing' &&
    snapshot.turn === 'user' &&
    hasUserMoves;
  const canReview = reviewHook.phase === 'idle' && status !== 'thinking' && hasUserMoves;
  const chatEnabled = Boolean(persona && apiConfig?.baseUrl?.trim() && apiConfig?.model?.trim());
  const review: ChessReviewState = {
    phase: reviewHook.phase,
    progress: reviewHook.progress,
    moments: reviewHook.moments,
    currentIndex: reviewHook.currentIndex,
    currentMoment: reviewHook.currentMoment,
    gameResult: reviewHook.gameResult,
    errorMessage: reviewHook.errorMessage
  };

  return {
    ...snapshot,
    status,
    difficulty,
    mood,
    reaction,
    canUndo,
    canReview,
    review,
    chatEnabled,
    sendUserChat,
    startReview,
    prevReviewMoment,
    nextReviewMoment,
    exitReview,
    legalMovesFrom,
    isPromotionMove,
    tryUserMove,
    newGame,
    resign,
    undo,
    setDifficulty
  };
}
