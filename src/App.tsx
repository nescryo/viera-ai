import { useState, useCallback, useEffect, useRef } from 'react';
import type { ChatMessage, Persona, ApiConfig, UserProfile } from './types';
import { DEFAULT_CHARACTER_PACKAGE } from './characters/registry';
import {
  buildChatSystemPrompt,
  generateEpisodicMemory,
  getUserFormattedName,
  normalizeBaseUrl,
  parseResponseText,
  resetToolSupportCache,
  sendStreamingChatMessage,
  type StreamingChatRecallOptions,
} from './services/aiService';
import {
  MESSAGE_OVERHEAD_TOKENS,
  estimateTextTokens,
  getModelCalibration,
  planCompaction,
  resolveContextBudgets,
} from './services/contextBudget';
import { getProviderById, AI_PROVIDERS } from './data/aiProviders';
import { getSavedView, saveView } from './services/viewStateService';
import { getSavedBackgroundTheme, saveBackgroundTheme } from './services/backgroundThemeService';
import type { BackgroundThemeId } from './data/backgroundThemes';
import { subscribeToAuth, saveCurrentUser, logoutUser, getGuestSession, startGuestSession, GUEST_USER_ID } from './services/authService';
import { getCustomCharacterName, saveCustomCharacterName } from './services/characterNameService';
import { isCloudSyncAvailable } from './services/chatSyncService';
import { getSession, getSessions } from './services/historyService';
import { soundService } from './services/soundService';
import { shouldEvaluateTurnForMemory } from './services/memory/memoryGate';
import { extractSavedMemoryOperations } from './services/memory/memoryExtractor';
import { resolveLastInteractionTimestamp } from './services/memory/timeContext';
import {
  buildPastSessionsIndexPromptBlock,
  buildRecallPastChatTool,
  executeRecallPastChatTool,
  getRecallCandidateSessions,
  mergeRecallToolArguments,
  recallPastConversations,
  resolvePastSessionsIndexTokenCap,
  resolveRecalledHistoryTokenCap,
} from './services/memory/chatHistoryRecall';
import {
  generateSessionTitle,
  shouldGenerateSessionTitle,
} from './services/memory/sessionTitleService';

import { useToasts } from './hooks/useToasts';
import { useSpeechAudio } from './hooks/useSpeechAudio';
import { isTtsEnabled, resolveInitialTtsEnabled } from './services/tts/ttsConfigResolver';
import { useChatSessions } from './hooks/useChatSessions';
import { useSavedMemories } from './hooks/useSavedMemories';
import { useMobileViewport } from './hooks/useMobileViewport';

import { Header } from './components/ui/Header';
import { ChatOverlay } from './components/ui/ChatOverlay';
import { SettingsModal, type SettingsTab } from './components/ui/SettingsModal';
import { LoginModal } from './components/ui/LoginModal';
import { SetupOnboardingModal } from './components/ui/SetupOnboardingModal';
import { ConversationHistoryModal } from './components/ui/ConversationHistoryModal';
import { UserProfileModal } from './components/ui/UserProfileModal';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { ToastContainer } from './components/ui/Toast';
import type { MinigameId } from './data/minigames';
import type { ChessGameRecord } from './services/chess/chessSession';
import { MinigameModal } from './components/ui/MinigameModal';
import { ChessPanel } from './components/ui/ChessPanel';
import { Scene } from './components/live2d/Scene';

import './App.css';
import './styles/backgroundThemes.css';

type ActiveModal = 'settings' | 'history' | 'profile' | 'minigames' | null;

const MAX_AUTO_TITLE_ATTEMPTS = 5;

export function App() {
  useMobileViewport();

  // 1. Active Character Package with persistent custom display name and backstory
  const [currentPersona, setCurrentPersona] = useState<Persona>(() => {
    const savedLore = localStorage.getItem(`viera_custom_lore_${DEFAULT_CHARACTER_PACKAGE.id}`);
    const customName = getCustomCharacterName(DEFAULT_CHARACTER_PACKAGE.id);
    return {
      ...DEFAULT_CHARACTER_PACKAGE,
      name: customName || DEFAULT_CHARACTER_PACKAGE.name,
      defaultName: DEFAULT_CHARACTER_PACKAGE.name,
      ...(savedLore ? { customLore: savedLore } : {}),
    };
  });

  // 2. User Authentication & Profile State
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [pendingProfile, setPendingProfile] = useState<UserProfile | null>(null);
  const [isRestoringSession, setIsRestoringSession] = useState(true);

  useEffect(() => subscribeToAuth((authProfile) => {
    const profile = authProfile ?? getGuestSession();
    setUserProfile(profile?.isSetupComplete ? profile : null);
    setPendingProfile(profile && !profile.isSetupComplete ? profile : null);
    setIsRestoringSession(false);
    if (!profile) setActiveModal(null);
  }), []);

  const handleGuestLogin = () => setUserProfile(startGuestSession());

  // 3. Consolidated Modal State (Replaces scattered boolean flags)
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('chat');
  const [backgroundTheme, setBackgroundTheme] = useState<BackgroundThemeId>(() => getSavedBackgroundTheme());

  const openSettings = useCallback((tab: SettingsTab = 'chat') => {
    setSettingsInitialTab(tab);
    setActiveModal('settings');
  }, []);

  const handleSelectBackgroundTheme = useCallback((themeId: BackgroundThemeId) => {
    setBackgroundTheme(saveBackgroundTheme(themeId));
  }, []);

  // 4. API Gateway Configuration (loaded from localStorage, edited via Settings)
  const [apiConfig, setApiConfig] = useState<ApiConfig>(() => {
    const saved = localStorage.getItem('viera_api_config');

    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        const providerInfo = getProviderById(parsed.provider || 'openrouter');
        const resolvedApiKey = (parsed.apiKey || parsed.deepseekApiKey || parsed.openRouterApiKey || '').trim();
        const resolvedBaseUrl = (parsed.baseUrl || providerInfo.defaultBaseUrl || '').trim();
        const resolvedModel = (parsed.model || providerInfo.defaultModel || '').trim();
        const resolvedFishRefId = parsed.fishAudioReferenceId === '7f92f8afb8ec43bf81429cc1c9199cb1' ? '' : (parsed.fishAudioReferenceId || '');

        return {
          ...parsed,
          provider: parsed.provider || providerInfo.id,
          baseUrl: resolvedBaseUrl,
          apiKey: resolvedApiKey,
          model: resolvedModel,
          ttsProvider: (parsed.ttsProvider === 'voicevox' || parsed.ttsProvider === 'vits') ? 'fish-audio' : (parsed.ttsProvider || 'fish-audio'),
          ttsEnabled: resolveInitialTtsEnabled(parsed),
          fishAudioApiKey: parsed.fishAudioApiKey || '',
          fishAudioReferenceId: resolvedFishRefId
        };
      } catch (e) {
        console.warn("Failed to parse saved apiConfig:", e);
      }
    }

    const initialProvider = AI_PROVIDERS[0];
    return {
      provider: initialProvider.id,
      baseUrl: initialProvider.defaultBaseUrl,
      apiKey: '',
      model: initialProvider.defaultModel,
      availableModels: [],
      modelContextLengths: {},
      ttsEnabled: false,
      ttsProvider: 'fish-audio',
      fishAudioApiKey: '',
      fishAudioReferenceId: '',
      fishAudioModel: '',
      customTtsUrl: '',
      customTtsApiKey: '',
      customTtsModel: '',
      customTtsVoiceId: ''
    };
  });

  // 5. Custom Hooks (Modularized Subsystems)
  const { toasts, addToast, removeToast } = useToasts();
  const { isSpeaking, activeSpeakingId, speakMessage, stopSpeaking } = useSpeechAudio();

  // Cloud sync (chats & saved memories): always active for signed-in users when Supabase is configured
  const cloudSyncEnabled = Boolean(
    userProfile && userProfile.id !== GUEST_USER_ID && isCloudSyncAvailable()
  );
  const lastSyncErrorAt = useRef(0);
  const handleSyncError = useCallback(() => {
    // One toast per minute at most, so a long outage does not flood the screen
    if (Date.now() - lastSyncErrorAt.current < 60_000) return;
    lastSyncErrorAt.current = Date.now();
    addToast('error', 'Cloud sync failed', 'Your chats and saved memories are still saved on this device. Sync will retry on the next change.');
  }, [addToast]);
  const {
    sessions,
    activeSessionId,
    messages,
    setMessages,
    currentEmotion,
    setCurrentEmotion,
    syncMessagesToSession,
    appendMessages,
    saveChessGame,
    selectSession,
    createNewChat,
    renameSession,
    applyAutoTitle,
    deleteSession,
    clearAllSessions,
    updateSessionEmotion,
    updateSessionSummary
  } = useChatSessions(userProfile?.id, currentPersona.id, apiConfig.provider, cloudSyncEnabled, handleSyncError);

  const {
    memories: savedMemories,
    settings: memorySettings,
    updateSettings: updateMemorySettings,
    addMemory,
    editMemory,
    deleteMemory,
    clearCharacterMemories,
    applyExtractedOperations,
  } = useSavedMemories(userProfile?.id, currentPersona.id, cloudSyncEnabled, handleSyncError);

  const savedMemoriesRef = useRef(savedMemories);
  useEffect(() => {
    savedMemoriesRef.current = savedMemories;
  }, [savedMemories]);

  const memorySettingsRef = useRef(memorySettings);
  useEffect(() => {
    memorySettingsRef.current = memorySettings;
  }, [memorySettings]);

  const activeMemoryContextRef = useRef({
    userId: userProfile?.id,
    characterId: currentPersona.id,
    sessionId: activeSessionId,
  });
  useEffect(() => {
    activeMemoryContextRef.current = {
      userId: userProfile?.id,
      characterId: currentPersona.id,
      sessionId: activeSessionId,
    };
  }, [userProfile?.id, currentPersona.id, activeSessionId]);

  const [isLoading, setIsLoading] = useState(false);
  const compactingSessionsRef = useRef<Set<string>>(new Set());
  const extractingMemoriesRef = useRef<Set<string>>(new Set());
  const titlingSessionsRef = useRef<Set<string>>(new Set());
  const titleAttemptsRef = useRef<Map<string, number>>(new Map());
  const activeRequestIdRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeRequestIdRef.current += 1;
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    setIsLoading(false);
  }, [userProfile?.id, currentPersona.id, activeSessionId]);

  // 6. Global Keyboard Shortcuts (Esc to close active modal, Ctrl+K / Cmd+K for conversations)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveModal(null);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (userProfile && userProfile.isSetupComplete) {
          setActiveModal((prev) => (prev === 'history' ? null : 'history'));
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [userProfile]);

  // 7. Configuration & Authentication Handlers
  const handleSaveConfig = (newConfig: ApiConfig) => {
    resetToolSupportCache();
    setApiConfig(newConfig);
    localStorage.setItem('viera_api_config', JSON.stringify(newConfig));
    if (!isTtsEnabled(newConfig)) {
      stopSpeaking();
    }
    addToast('success', 'Configuration Saved', 'AI model and voice synthesis preferences updated successfully.');
  };

  const handleCompleteSetup = (completedProfile: UserProfile) => {
    saveCurrentUser(completedProfile);
    setUserProfile(completedProfile);
    setPendingProfile(null);
  };

  const handleUpdateProfile = (updated: UserProfile) => {
    saveCurrentUser(updated);
    setUserProfile(updated);
  };

  const handleLogout = async () => {
    try {
      await logoutUser();
      setUserProfile(null);
      setPendingProfile(null);
      setActiveModal(null);
    } catch {
      addToast('error', 'Sign-out failed', 'Please check your connection and try again.');
    }
  };

  // 8. Streaming Chat Execution
  const executeStreamingChat = (contextMessages: ChatMessage[]) => {
    setIsLoading(true);
    const requestId = ++activeRequestIdRef.current;
    chatAbortRef.current?.abort();
    const requestAbortController = new AbortController();
    chatAbortRef.current = requestAbortController;

    const aiMsgId = (Date.now() + 1).toString();
    const streamingMsgBase: ChatMessage = {
      id: aiMsgId,
      sender: 'ai',
      characterId: currentPersona.id,
      text: '',
      emotions: [],
      actions: [],
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    const requestNow = Date.now();
    const sessionsBeforeSend = userProfile ? getSessions(userProfile.id) : sessions;
    const priorMessages =
      contextMessages.length > 0 && contextMessages[contextMessages.length - 1].sender === 'user'
        ? contextMessages.slice(0, -1)
        : contextMessages;
    const lastInteractionAt = resolveLastInteractionTimestamp(
      sessionsBeforeSend,
      currentPersona.id,
      {
        activeSessionId,
        activeSessionPriorMessages: priorMessages,
      }
    );
    const chatTimeContext = { now: requestNow, lastInteractionAt };

    // Persist only the user's messages before streaming starts so aborting or switching
    // sessions mid-flight never leaves an orphaned empty AI placeholder in storage.
    syncMessagesToSession(contextMessages);

    let updateFrameId: number | null = null;
    let latestText = '';

    const targetSessionId = activeSessionId;
    const targetCharacterId = currentPersona.id;
    const currentSession =
      (userProfile && targetSessionId ? getSession(userProfile.id, targetSessionId) : null) ||
      sessions.find((s) => s.id === targetSessionId);
    const sessionSummary = currentSession?.summary;
    const lastSummarizedIndex = currentSession?.lastSummarizedIndex;
    const sessionEmotion = currentSession?.currentEmotion || currentEmotion;
    const activeSavedMemories = memorySettings.referenceSavedMemories ? savedMemories : undefined;

    // LLM-native past conversation recall: compact title catalog + single-hop `recall_past_chat` tool,
    // with automatic zero-regex selector fallback for endpoints/models without tool-calling support.
    let pastConversationRecall: StreamingChatRecallOptions | undefined;
    const latestUserMsgForRecall = [...contextMessages].reverse().find((m) => m.sender === 'user');
    if (
      memorySettingsRef.current.referenceChatHistory &&
      latestUserMsgForRecall?.text.trim()
    ) {
      const candidates = getRecallCandidateSessions(
        sessionsBeforeSend,
        targetCharacterId,
        targetSessionId
      );
      if (candidates.length > 0) {
        const normalizedBaseUrl = normalizeBaseUrl(apiConfig.baseUrl);
        const model = (apiConfig.model || '').trim();
        const calibration =
          normalizedBaseUrl && model ? getModelCalibration(normalizedBaseUrl, model) : 1;
        const budget = resolveContextBudgets({
          apiConfig: { ...apiConfig, baseUrl: normalizedBaseUrl, model },
          systemPromptTokens: 0,
        });
        const indexMaxTokens = resolvePastSessionsIndexTokenCap(budget.totalBudget);
        const recallMaxTokens = resolveRecalledHistoryTokenCap(budget.totalBudget);
        const formattedUserName = getUserFormattedName(userProfile);
        const hasCustomLore = Boolean(currentPersona.customLore?.trim());
        const catalog = buildPastSessionsIndexPromptBlock({
          candidates,
          userName: formattedUserName,
          maxTokens: indexMaxTokens,
          calibration,
          now: requestNow,
        });

        if (catalog.block) {
          pastConversationRecall = {
            indexPromptBlock: catalog.block,
            tool: buildRecallPastChatTool(),
            executeTool: (rawArguments) =>
              executeRecallPastChatTool({
                rawArguments,
                index: catalog.index,
                candidates,
                userText: latestUserMsgForRecall.text,
                userName: formattedUserName,
                personaName: currentPersona.name,
                maxTokens: recallMaxTokens,
                calibration,
                now: requestNow,
                hasCustomLore,
              }),
            mergeToolArguments: (rawArgumentsList) =>
              mergeRecallToolArguments(
                rawArgumentsList,
                catalog.index.shortIdToRealId,
                catalog.index.realIdToShortId
              ),
            resolveFallbackBlock: async (signal) => {
              if (!memorySettingsRef.current.referenceChatHistory) return '';
              const recallResult = await recallPastConversations({
                userText: latestUserMsgForRecall.text,
                sessions: sessionsBeforeSend,
                characterId: targetCharacterId,
                activeSessionId: targetSessionId,
                apiConfig,
                persona: currentPersona,
                userName: formattedUserName,
                maxTokens: recallMaxTokens,
                recentMessages: priorMessages.slice(-4),
                calibration,
                now: requestNow,
                hasCustomLore,
                signal,
              });
              return recallResult.block;
            },
          };
        }
      }
    }

    const releaseAbortController = () => {
      if (chatAbortRef.current === requestAbortController) {
        chatAbortRef.current = null;
      }
    };

    const removeLivePlaceholder = () => {
      setMessages((prev) => prev.filter((msg) => msg.id !== aiMsgId));
    };

    void sendStreamingChatMessage(
      contextMessages,
      currentPersona,
      apiConfig,
      (_token, fullTextSoFar) => {
        if (activeRequestIdRef.current !== requestId) return;
        latestText = fullTextSoFar;
        if (fullTextSoFar) {
          const { emotions } = parseResponseText(fullTextSoFar);
          if (emotions.length > 0) {
            const activeEmotion = emotions[emotions.length - 1];
            setCurrentEmotion(activeEmotion);
          }
        } else {
          setCurrentEmotion(sessionEmotion);
        }

        if (!updateFrameId) {
          updateFrameId = requestAnimationFrame(() => {
            updateFrameId = null;
            if (activeRequestIdRef.current !== requestId) return;
            if (!latestText) {
              setMessages((prev) => prev.filter((msg) => msg.id !== aiMsgId));
              return;
            }
            const parsed = parseResponseText(latestText);
            const liveMsg: ChatMessage = {
              ...streamingMsgBase,
              text: parsed.cleanText,
              originalText: parsed.cleanText,
              jaText: parsed.jaText,
              emotions: parsed.emotions,
              actions: parsed.actions,
            };
            setMessages((prev) =>
              prev.some((msg) => msg.id === aiMsgId)
                ? prev.map((msg) => (msg.id === aiMsgId ? liveMsg : msg))
                : [...prev, liveMsg]
            );
          });
        }
      },
      (fullText) => {
        if (updateFrameId) {
          cancelAnimationFrame(updateFrameId);
          updateFrameId = null;
        }
        releaseAbortController();
        if (activeRequestIdRef.current !== requestId) return;
        setIsLoading(false);
        if (!fullText.trim()) {
          removeLivePlaceholder();
          setCurrentEmotion(sessionEmotion);
          addToast('warning', 'Empty Response', 'The AI returned an empty response. Please try again.');
          return;
        }
        const { emotions, actions, cleanText, jaText } = parseResponseText(fullText);
        let finalEmotion = currentEmotion;
        if (emotions.length > 0) {
          finalEmotion = emotions[emotions.length - 1];
          updateSessionEmotion(finalEmotion);
        }

        const finalMsg: ChatMessage = {
          id: aiMsgId,
          sender: 'ai',
          characterId: currentPersona.id,
          text: cleanText || fullText,
          originalText: cleanText || fullText,
          rawText: fullText,
          jaText,
          emotions: emotions.length > 0 ? emotions : [finalEmotion],
          actions,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          createdAt: Date.now()
        };

        const next = [...contextMessages, finalMsg];
        syncMessagesToSession(next);

        soundService.playReceive();
        speakMessage(finalMsg, currentPersona, apiConfig);

        // Silent background descriptive auto-title (LLM self-gates via `NONE`, capped per session)
        const titleAttempts = targetSessionId
          ? (titleAttemptsRef.current.get(targetSessionId) ?? 0)
          : MAX_AUTO_TITLE_ATTEMPTS;
        if (
          userProfile &&
          targetSessionId &&
          titleAttempts < MAX_AUTO_TITLE_ATTEMPTS &&
          !titlingSessionsRef.current.has(targetSessionId)
        ) {
          const sessionForTitle = getSession(userProfile.id, targetSessionId);
          if (sessionForTitle && shouldGenerateSessionTitle(sessionForTitle, next)) {
            const titleUserId = userProfile.id;
            titlingSessionsRef.current.add(targetSessionId);
            titleAttemptsRef.current.set(targetSessionId, titleAttempts + 1);
            void generateSessionTitle({
              messages: next,
              persona: currentPersona,
              apiConfig,
              userProfile,
            })
              .then((generatedTitle) => {
                if (!generatedTitle) return;
                if (activeMemoryContextRef.current.userId !== titleUserId) return;
                applyAutoTitle(targetSessionId, generatedTitle);
              })
              .finally(() => {
                titlingSessionsRef.current.delete(targetSessionId);
              });
          }
        }

        // Silent background rolling compaction (token-based)
        if (userProfile && targetSessionId && !compactingSessionsRef.current.has(targetSessionId)) {
          // Re-read the latest persisted session so we never plan compaction on a stale closure
          // if an earlier compaction or cloud sync pull completed while this response streamed.
          const latestSession = getSession(userProfile.id, targetSessionId);
          if (latestSession) {
            const latestSummary = latestSession.summary;
            const latestLastSummarizedIndex = latestSession.lastSummarizedIndex;
            const normalizedBaseUrl = normalizeBaseUrl(apiConfig.baseUrl);
            const model = (apiConfig.model || '').trim();
            const calibration = getModelCalibration(normalizedBaseUrl, model);
            const latestSavedMemories = memorySettingsRef.current.referenceSavedMemories
              ? savedMemoriesRef.current
              : undefined;
            const compactionNow = Date.now();
            const promptForBudget = buildChatSystemPrompt(
              currentPersona,
              { ...apiConfig, baseUrl: normalizedBaseUrl, model },
              userProfile,
              latestSummary,
              finalEmotion,
              latestSavedMemories,
              { now: compactionNow, lastInteractionAt }
            );
            const systemPromptTokens =
              estimateTextTokens(promptForBudget, calibration) + MESSAGE_OVERHEAD_TOKENS;
            const budget = resolveContextBudgets({
              apiConfig: { ...apiConfig, baseUrl: normalizedBaseUrl, model },
              systemPromptTokens,
            });
            const compactionPlan = planCompaction({
              messages: latestSession.messages,
              lastSummarizedIndex: latestLastSummarizedIndex,
              budget,
              calibration,
            });

            if (compactionPlan) {
              compactingSessionsRef.current.add(targetSessionId);
              generateEpisodicMemory(
                compactionPlan.messagesToCompact,
                currentPersona,
                apiConfig,
                latestSummary,
                userProfile,
                compactionPlan.maxInputTokens,
                compactionNow
              )
                .then((newReflection) => {
                  if (newReflection) {
                    updateSessionSummary(newReflection, compactionPlan.toIndex, targetSessionId);
                  }
                })
                .finally(() => {
                  compactingSessionsRef.current.delete(targetSessionId);
                });
            }
          }
        }

        // Silent background Saved Memory extraction (post-turn)
        const latestMemSettings = memorySettingsRef.current;
        if (
          userProfile &&
          targetSessionId &&
          latestMemSettings.referenceSavedMemories &&
          latestMemSettings.autoSaveMemories &&
          !extractingMemoriesRef.current.has(targetSessionId)
        ) {
          const latestUserMsg = [...contextMessages].reverse().find((m) => m.sender === 'user');
          const gate = shouldEvaluateTurnForMemory({
            userText: latestUserMsg?.text || '',
            assistantText: finalMsg.text,
          });

          if (gate.shouldRun) {
            const recentMessages = next.slice(-4);
            const targetUserId = userProfile.id;
            const targetCharacterId = currentPersona.id;
            extractingMemoriesRef.current.add(targetSessionId);

            void extractSavedMemoryOperations({
              recentMessages,
              existingMemories: savedMemoriesRef.current,
              persona: currentPersona,
              apiConfig,
              userProfile,
              now: requestNow,
            })
              .then((ops) => {
                if (ops.length === 0) return;
                if (
                  !memorySettingsRef.current.referenceSavedMemories ||
                  !memorySettingsRef.current.autoSaveMemories
                ) {
                  return;
                }
                if (
                  activeMemoryContextRef.current.userId !== targetUserId ||
                  activeMemoryContextRef.current.characterId !== targetCharacterId
                ) {
                  return;
                }
                applyExtractedOperations(ops, targetSessionId);
              })
              .finally(() => {
                extractingMemoriesRef.current.delete(targetSessionId);
              });
          }
        }
      },
      (err) => {
        if (updateFrameId) {
          cancelAnimationFrame(updateFrameId);
          updateFrameId = null;
        }
        releaseAbortController();
        if (activeRequestIdRef.current !== requestId) return;
        removeLivePlaceholder();
        setCurrentEmotion(sessionEmotion);
        console.error("Streaming error:", err);
        setIsLoading(false);
        addToast('error', 'AI Gateway Error', 'Failed to retrieve response from AI engine. Please verify your connection or API key.');
      },
      userProfile,
      sessionSummary,
      sessionEmotion,
      lastSummarizedIndex,
      activeSavedMemories,
      chatTimeContext,
      undefined,
      {
        pastConversationRecall,
        signal: requestAbortController.signal,
      }
    ).catch((err: unknown) => {
      if (updateFrameId) {
        cancelAnimationFrame(updateFrameId);
        updateFrameId = null;
      }
      releaseAbortController();
      if (activeRequestIdRef.current !== requestId) return;
      removeLivePlaceholder();
      setCurrentEmotion(sessionEmotion);
      console.error('Streaming startup error:', err);
      setIsLoading(false);
      addToast('error', 'AI Gateway Error', err instanceof Error ? err.message : 'Failed to start AI chat request.');
    });
  };

  const handleSendMessage = (text: string) => {
    if (!text.trim() || isLoading) return;

    const now = Date.now();
    const userMsg: ChatMessage = {
      id: now.toString(),
      sender: 'user',
      characterId: currentPersona.id,
      text,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      createdAt: now
    };

    const updatedMessages = [...messages, userMsg];
    executeStreamingChat(updatedMessages);
  };

  const handleRegenerateResponse = () => {
    if (messages.length === 0 || isLoading) return;

    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender === 'user') {
        lastUserIndex = i;
        break;
      }
    }

    if (lastUserIndex === -1) return;

    const trimmedHistory = messages.slice(0, lastUserIndex + 1);
    executeStreamingChat(trimmedHistory);
  };

  const handleUpdateCharacterProfile = ({ name, lore }: { name: string; lore: string }) => {
    const defaultName = currentPersona.defaultName || DEFAULT_CHARACTER_PACKAGE.name;
    const effectiveName = saveCustomCharacterName(currentPersona.id, name, defaultName);
    const trimmedLore = lore.trim();
    const nameChanged = effectiveName !== currentPersona.name;
    const loreChanged = trimmedLore !== (currentPersona.customLore || '').trim();

    if (loreChanged) {
      if (trimmedLore) {
        localStorage.setItem(`viera_custom_lore_${currentPersona.id}`, trimmedLore);
      } else {
        localStorage.removeItem(`viera_custom_lore_${currentPersona.id}`);
      }
    }

    setCurrentPersona((prev) => ({
      ...prev,
      name: effectiveName,
      defaultName,
      customLore: trimmedLore || undefined,
    }));

    if (nameChanged && loreChanged) {
      addToast('success', 'Character Updated', `${effectiveName}'s name and backstory have been saved.`);
    } else if (nameChanged) {
      addToast(
        'success',
        'Character Updated',
        effectiveName === defaultName
          ? `Display name reset to ${defaultName}.`
          : `Display name changed to ${effectiveName}.`
      );
    } else if (loreChanged) {
      addToast(
        'success',
        'Backstory Updated',
        trimmedLore
          ? `${effectiveName}'s backstory and scenario have been saved.`
          : `Custom backstory cleared. ${effectiveName} is back to the default story.`
      );
    }
  };

  // 9. Chess minigame: a local emotion override, so game reactions never touch chat history
  const [isChessOpen, setIsChessOpen] = useState(false);
  const [chessEmotion, setChessEmotion] = useState<string | null>(null);
  const [chessInitialGame, setChessInitialGame] = useState<ChessGameRecord | undefined>(undefined);

  const openChess = () => {
    // Resume the newest unfinished game of this conversation, otherwise start fresh
    const games = sessions.find((s) => s.id === activeSessionId)?.chessGames ?? [];
    const unfinished = [...games].reverse().find((g) => !g.result);
    setChessInitialGame(unfinished);
    setIsChessOpen(true);
    saveView(userProfile?.id, 'chess');
  };

  const handleSelectMinigame = (id: MinigameId) => {
    if (id === 'chess') {
      openChess();
      setActiveModal(null);
    }
  };

  const handleCloseChess = useCallback(() => {
    setIsChessOpen(false);
    setChessEmotion(null);
    saveView(userProfile?.id, 'chat');
  }, [userProfile?.id]);

  // After a refresh, return to the chess screen once the conversation has loaded (once per user)
  const restoredViewForRef = useRef<string | null>(null);
  useEffect(() => {
    const userId = userProfile?.id;
    if (!userId || restoredViewForRef.current === userId) return;
    if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) return;
    restoredViewForRef.current = userId;
    if (getSavedView(userId) === 'chess') openChess();
    // openChess reads the loaded sessions; this must run only once per user
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile?.id, activeSessionId, sessions]);

  const handleSelectEmotion = useCallback((emotion: string) => {
    // While chess is open the scene shows the chess emotion, so a manual pick must go there
    if (isChessOpen) {
      setChessEmotion(emotion);
      return;
    }
    updateSessionEmotion(emotion);
  }, [isChessOpen, updateSessionEmotion]);

  const shownEmotion = isChessOpen && chessEmotion ? chessEmotion : currentEmotion;

  return (
    <div
      className={`app-container${isChessOpen ? ' chess-active' : ''}`}
      data-bg-theme={backgroundTheme}
    >
      <Scene
        currentPersona={currentPersona}
        currentEmotion={shownEmotion}
        isReplying={isLoading || isSpeaking}
      />

      <Header
        onOpenSettings={() => openSettings('chat')}
        onOpenProfile={() => setActiveModal('profile')}
        userProfile={userProfile}
        currentEmotion={shownEmotion}
        onSelectEmotion={handleSelectEmotion}
        onOpenHistory={() => setActiveModal('history')}
        onOpenMinigames={() => setActiveModal('minigames')}
      />

      {isChessOpen && (
        <ErrorBoundary>
          <ChessPanel
            opponentName={currentPersona.name}
            persona={currentPersona}
            apiConfig={apiConfig}
            userProfile={userProfile}
            onSpeakReaction={(msg) => speakMessage(msg, currentPersona, apiConfig)}
            initialGame={chessInitialGame}
            onGameChange={saveChessGame}
            onChatMessages={appendMessages}
            onEmotion={setChessEmotion}
            onClose={handleCloseChess}
          />
        </ErrorBoundary>
      )}

      <ChatOverlay
        messages={messages}
        currentPersona={currentPersona}
        userProfile={userProfile}
        onSendMessage={handleSendMessage}
        onRegenerateResponse={handleRegenerateResponse}
        onSpeakMessage={(msg) => speakMessage(msg, currentPersona, apiConfig)}
        onStopSpeaking={stopSpeaking}
        isSpeaking={isSpeaking}
        ttsEnabled={isTtsEnabled(apiConfig)}
        activeSpeakingId={activeSpeakingId}
        isLoading={isLoading}
        onErrorToast={(title, msg) => addToast('warning', title, msg)}
      />

      <ErrorBoundary>
        {/* 1. Supabase OAuth Auth Gate Modal */}
        {!isRestoringSession && !userProfile && !pendingProfile && (
          <LoginModal isRestoringSession={isRestoringSession} onGuestLogin={handleGuestLogin} />
        )}

        {/* 2. First-run profile setup modal */}
        {pendingProfile && (
          <SetupOnboardingModal
            key={pendingProfile.id}
            initialProfile={pendingProfile}
            onCompleteSetup={handleCompleteSetup}
          />
        )}

        {/* 3. Settings Modal */}
        {activeModal === 'settings' && (
          <SettingsModal
            apiConfig={apiConfig}
            onSaveConfig={handleSaveConfig}
            onClose={() => setActiveModal(null)}
            initialTab={settingsInitialTab}
            character={{
              persona: currentPersona,
              memories: savedMemories,
              settings: memorySettings,
              onUpdateSettings: updateMemorySettings,
              onAddMemory: addMemory,
              onEditMemory: editMemory,
              onDeleteMemory: deleteMemory,
              onClearAllMemories: clearCharacterMemories,
              onSaveCharacterProfile: handleUpdateCharacterProfile,
            }}
            appearance={{
              backgroundTheme,
              onSelectBackgroundTheme: handleSelectBackgroundTheme,
            }}
          />
        )}

        {/* 4. Conversation History Modal */}
        {activeModal === 'history' && (
          <ConversationHistoryModal
            sessions={sessions}
            activeSessionId={activeSessionId}
            onSelectSession={(id) => { handleCloseChess(); selectSession(id); setActiveModal(null); }}
            onCreateNewChat={() => { handleCloseChess(); createNewChat(); setActiveModal(null); }}
            onRenameSession={renameSession}
            onDeleteSession={deleteSession}
            onClearAllSessions={clearAllSessions}
            onClose={() => setActiveModal(null)}
          />
        )}

        {/* 5b. Minigames list */}
        {activeModal === 'minigames' && (
          <MinigameModal
            onSelect={handleSelectMinigame}
            onClose={() => setActiveModal(null)}
          />
        )}

        {/* 6. User Profile Modal */}
        {activeModal === 'profile' && userProfile && (
          <UserProfileModal
            userProfile={userProfile}
            onUpdateProfile={handleUpdateProfile}
            onLogout={handleLogout}
            onClose={() => setActiveModal(null)}
          />
        )}
      </ErrorBoundary>

      {/* 7. In-App Glass Toast Notifications */}
      <ToastContainer toasts={toasts} onDismiss={removeToast} />
    </div>
  );
}

export default App;
