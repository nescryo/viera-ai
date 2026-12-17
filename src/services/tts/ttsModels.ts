import { normalizeBaseUrl, validateApiKeyAndFetchModels } from '../aiService';

/**
 * Returns true if the TTS server URL targets a local machine host.
 */
export function isLocalTtsUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  return trimmed.includes('localhost') || trimmed.includes('127.0.0.1');
}

/**
 * Resolves the OpenAI-compatible base URL (for `GET /models`) from a TTS server address or provider credentials.
 */
export function resolveTtsModelsBaseUrl(
  rawUrl: string,
  provider: 'universal' | 'custom',
  apiKey?: string
): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    if (provider === 'custom') {
      return '';
    }
    const trimmedKey = (apiKey || '').trim();
    if (trimmedKey.startsWith('sk-or-')) {
      return 'https://openrouter.ai/api/v1';
    }
    if (trimmedKey) {
      return 'https://api.openai.com/v1';
    }
    return '';
  }

  const normalized = normalizeBaseUrl(trimmed);
  return normalized.replace(/\/audio\/speech$/i, '').replace(/\/+$/, '');
}

/**
 * Returns true when enough connection details exist to attempt fetching TTS models from `GET /models`.
 */
export function canFetchTtsModels(
  rawUrl: string,
  apiKey: string,
  provider: string
): boolean {
  if (provider !== 'universal' && provider !== 'custom') {
    return false;
  }
  const baseUrl = resolveTtsModelsBaseUrl(rawUrl, provider, apiKey);
  if (!baseUrl) {
    return false;
  }
  return isLocalTtsUrl(rawUrl) || Boolean(apiKey.trim()) || provider === 'custom';
}

/**
 * Fetches available models from an OpenAI-compatible TTS gateway (`GET /models`).
 */
export async function fetchTtsModels(
  rawUrl: string,
  apiKey: string,
  provider: 'universal' | 'custom'
): Promise<{
  success: boolean;
  models: string[];
  error?: string;
}> {
  const modelsBaseUrl = resolveTtsModelsBaseUrl(rawUrl, provider, apiKey);
  if (!modelsBaseUrl) {
    return {
      success: false,
      models: [],
      error: 'Enter a server address or API key first.'
    };
  }

  const result = await validateApiKeyAndFetchModels(modelsBaseUrl, apiKey);
  return {
    success: result.success,
    models: result.models,
    error: result.error
  };
}
