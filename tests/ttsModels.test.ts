import { afterEach, describe, expect, it, vi } from 'vitest';
import { FISH_AUDIO_MODELS, isKnownFishAudioModel } from '../src/data/ttsModels';
import { canFetchTtsModels, resolveTtsModelsBaseUrl } from '../src/services/tts/ttsModels';
import { synthesizeFishAudio, synthesizeOpenAiCompatible } from '../src/services/tts/universalTtsEngine';

describe('ttsModels', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('FISH_AUDIO_MODELS & isKnownFishAudioModel', () => {
    it('includes s3-pro-free and excludes deprecated or OpenRouter-prefixed options', () => {
      expect(FISH_AUDIO_MODELS.some((m) => m.id === 's3-pro-free')).toBe(true);
      expect(FISH_AUDIO_MODELS.some((m) => m.id === 'fish-audio/s3-pro-free')).toBe(false);
      expect(isKnownFishAudioModel('s3-pro-free')).toBe(true);
      expect(isKnownFishAudioModel('s2.1-pro-free')).toBe(false);
      expect(isKnownFishAudioModel('fish-audio/s3-pro-free')).toBe(false);
      expect(isKnownFishAudioModel('  s3-pro  ')).toBe(true);
    });
  });

  describe('resolveTtsModelsBaseUrl', () => {
    it('strips /audio/speech and trailing slashes and normalizes protocol', () => {
      expect(resolveTtsModelsBaseUrl('https://api.openai.com/v1/audio/speech', 'universal')).toBe('https://api.openai.com/v1');
      expect(resolveTtsModelsBaseUrl('https://api.openai.com/v1/audio/speech/', 'universal')).toBe('https://api.openai.com/v1');
      expect(resolveTtsModelsBaseUrl('https://api.openai.com/v1', 'universal')).toBe('https://api.openai.com/v1');
      expect(resolveTtsModelsBaseUrl('api.example.com/v1/audio/speech', 'custom')).toBe('https://api.example.com/v1');
      expect(resolveTtsModelsBaseUrl('http://localhost:8880/v1/audio/speech', 'custom')).toBe('http://localhost:8880/v1');
    });

    it('infers OpenRouter or OpenAI base URL for universal when URL is empty', () => {
      expect(resolveTtsModelsBaseUrl('', 'universal', 'sk-or-v1-abc')).toBe('https://openrouter.ai/api/v1');
      expect(resolveTtsModelsBaseUrl('', 'universal', 'sk-proj-abc')).toBe('https://api.openai.com/v1');
      expect(resolveTtsModelsBaseUrl('', 'universal', '')).toBe('');
      expect(resolveTtsModelsBaseUrl('', 'custom', 'sk-custom')).toBe('');
    });
  });

  describe('canFetchTtsModels', () => {
    it('validates when fetching /models is possible', () => {
      expect(canFetchTtsModels('', 'fish-key', 'fish-audio')).toBe(false);
      expect(canFetchTtsModels('', '', 'edge')).toBe(false);
      expect(canFetchTtsModels('', '', 'universal')).toBe(false);
      expect(canFetchTtsModels('', 'sk-proj-abc', 'universal')).toBe(true);
      expect(canFetchTtsModels('http://localhost:8880/v1/audio/speech', '', 'universal')).toBe(true);
      expect(canFetchTtsModels('', 'sk-key', 'custom')).toBe(false);
      expect(canFetchTtsModels('http://localhost:8880/v1', '', 'custom')).toBe(true);
    });
  });

  describe('runtime empty-model guards', () => {
    it('rejects Fish Audio synthesis without making a fetch call when model is empty', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      await expect(
        synthesizeFishAudio({
          text: 'Hello',
          apiKey: 'fish-key',
          model: '   '
        })
      ).rejects.toThrow(/requires a selected TTS model/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('rejects OpenAI-compatible synthesis without making a fetch call when model is empty', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      await expect(
        synthesizeOpenAiCompatible({
          text: 'Hello',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test',
          model: ''
        })
      ).rejects.toThrow(/requires a selected model/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
