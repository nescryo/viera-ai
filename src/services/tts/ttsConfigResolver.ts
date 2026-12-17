import type { ApiConfig, Persona, TtsEngineProvider } from '../../types';

export type ResolvedTtsProvider = TtsEngineProvider | 'webspeech';

export interface ResolvedTtsSettings {
  mode: 'japanese' | 'normal';
  provider: ResolvedTtsProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
  voiceId: string;
  referenceId: string;
  isFallbackWebSpeech: boolean;
  isMissingModel: boolean;
}

/**
 * Returns true if the resolved TTS provider requires an explicit model selection.
 */
export function requiresTtsModel(provider: ResolvedTtsProvider): boolean {
  return provider === 'fish-audio' || provider === 'universal' || provider === 'custom';
}

/**
 * Returns true only when TTS voice output is explicitly enabled.
 */
export function isTtsEnabled(apiConfig?: Partial<ApiConfig>): boolean {
  return apiConfig?.ttsEnabled === true;
}

/**
 * Resolves initial `ttsEnabled` when hydrating saved settings.
 * Defaults to `false` for fresh configs and legacy configs without dedicated TTS setup,
 * while preserving `true` for legacy users who explicitly configured TTS keys, URLs, or Edge.
 */
export function resolveInitialTtsEnabled(config?: Partial<ApiConfig>): boolean {
  if (typeof config?.ttsEnabled === 'boolean') {
    return config.ttsEnabled;
  }
  return Boolean(
    config?.normalTtsApiKey?.trim() ||
    config?.jpTtsApiKey?.trim() ||
    config?.fishAudioApiKey?.trim() ||
    config?.customTtsApiKey?.trim() ||
    config?.normalTtsUrl?.trim() ||
    config?.jpTtsUrl?.trim() ||
    config?.customTtsUrl?.trim() ||
    config?.normalTtsProvider === 'edge' ||
    config?.jpTtsProvider === 'edge' ||
    config?.ttsProvider === 'edge'
  );
}

/**
 * Resolves active TTS configuration based on language detection,
 * speech mode (follow-chat vs japanese-dub), and configured provider credentials.
 * Seamlessly supports modern split TTS options while maintaining 100% backward compatibility
 * with legacy configuration fields.
 */
export function resolveTtsSettings(
  apiConfig: ApiConfig | undefined,
  text: string,
  _persona?: Persona
): ResolvedTtsSettings {
  const hasJapaneseChars = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(text);
  const isJapaneseMode = apiConfig?.ttsMode === 'japanese-dub' || hasJapaneseChars;

  let rawProvider: string | undefined;
  let rawApiKey: string | undefined;
  let rawUrl: string | undefined;
  let rawModel: string | undefined;
  let rawVoiceId: string | undefined;
  let rawRefId: string | undefined;

  if (isJapaneseMode && (apiConfig?.jpTtsProvider || apiConfig?.jpTtsApiKey || apiConfig?.jpTtsUrl)) {
    // Japanese-specific configuration
    rawProvider = apiConfig.jpTtsProvider;
    rawApiKey = apiConfig.jpTtsApiKey;
    rawUrl = apiConfig.jpTtsUrl;
    rawModel = apiConfig.jpTtsModel;
    rawVoiceId = apiConfig.jpTtsVoice;
    rawRefId = apiConfig.jpTtsReferenceId;
  } else {
    // Normal chat configuration
    rawProvider = apiConfig?.normalTtsProvider;
    rawApiKey = apiConfig?.normalTtsApiKey;
    rawUrl = apiConfig?.normalTtsUrl;
    rawModel = apiConfig?.normalTtsModel;
    rawVoiceId = apiConfig?.normalTtsVoice;
    rawRefId = apiConfig?.normalTtsReferenceId;
  }

  // Fallbacks to legacy fields if modern split fields are not set
  if (!rawProvider) {
    rawProvider = apiConfig?.ttsProvider || 'fish-audio';
  }
  if (!rawApiKey) {
    rawApiKey = (rawProvider === 'fish-audio' ? apiConfig?.fishAudioApiKey : apiConfig?.customTtsApiKey)
      || apiConfig?.apiKey
      || apiConfig?.openRouterApiKey
      || '';
  }
  if (!rawUrl) {
    rawUrl = apiConfig?.customTtsUrl
      || (apiConfig?.baseUrl && !apiConfig.baseUrl.includes('deepseek') ? apiConfig.baseUrl : 'https://api.openai.com/v1');
  }
  if (rawModel === undefined) {
    rawModel = (rawProvider === 'fish-audio' ? apiConfig?.fishAudioModel : apiConfig?.customTtsModel) || '';
  }
  if (!rawVoiceId) {
    rawVoiceId = apiConfig?.customTtsVoiceId || 'nova';
  }
  if (!rawRefId) {
    rawRefId = apiConfig?.fishAudioReferenceId || '';
  }

  // Normalize provider
  let provider: ResolvedTtsProvider = 'fish-audio';
  if (rawProvider === 'edge') {
    provider = 'edge';
  } else if (rawProvider === 'webspeech') {
    provider = 'webspeech';
  } else if (rawProvider === 'universal' || rawProvider === 'custom') {
    provider = 'universal';
  } else {
    provider = 'fish-audio';
  }

  const apiKey = (rawApiKey || '').trim();
  const baseUrl = (rawUrl || '').trim();
  const voiceId = (rawVoiceId || 'nova').trim();
  const referenceId = (rawRefId || '').trim();

  const model = (rawModel || '').trim();
  const isMissingModel = requiresTtsModel(provider) && !model;

  // Determine whether we should fall back to Web Speech
  const isLocalUniversal = baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1');
  const isFallbackWebSpeech =
    provider === 'webspeech' ||
    (provider === 'fish-audio' && !apiKey) ||
    (provider === 'universal' && !apiKey && !isLocalUniversal);

  return {
    mode: isJapaneseMode ? 'japanese' : 'normal',
    provider,
    apiKey,
    baseUrl,
    model,
    voiceId,
    referenceId,
    isFallbackWebSpeech,
    isMissingModel
  };
}
