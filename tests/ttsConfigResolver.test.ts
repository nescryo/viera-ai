import { describe, it, expect } from 'vitest';
import {
  resolveTtsSettings,
  isTtsEnabled,
  resolveInitialTtsEnabled,
  requiresTtsModel,
} from '../src/services/tts/ttsConfigResolver';
import type { ApiConfig } from '../src/types';

describe('ttsConfigResolver', () => {
  it('returns safe fallback settings with empty model when apiConfig is undefined', () => {
    const settings = resolveTtsSettings(undefined, 'Hello world');
    expect(settings.mode).toBe('normal');
    expect(settings.provider).toBe('fish-audio');
    expect(settings.apiKey).toBe('');
    expect(settings.model).toBe('');
    expect(settings.isMissingModel).toBe(true);
    expect(settings.isFallbackWebSpeech).toBe(true);
  });

  it('routes to Japanese settings when ttsMode is japanese-dub', () => {
    const config: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      ttsMode: 'japanese-dub',
      jpTtsProvider: 'fish-audio',
      jpTtsApiKey: 'fish-jp-key',
      jpTtsReferenceId: 'jp-ref-123',
      jpTtsModel: 's3-pro-free',
      normalTtsProvider: 'universal',
      normalTtsApiKey: 'norm-key'
    };

    const settings = resolveTtsSettings(config, 'English chat text');
    expect(settings.mode).toBe('japanese');
    expect(settings.provider).toBe('fish-audio');
    expect(settings.apiKey).toBe('fish-jp-key');
    expect(settings.referenceId).toBe('jp-ref-123');
    expect(settings.model).toBe('s3-pro-free');
    expect(settings.isMissingModel).toBe(false);
    expect(settings.isFallbackWebSpeech).toBe(false);
  });

  it('routes to Japanese settings automatically when text contains Japanese characters', () => {
    const config: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      ttsMode: 'follow-chat',
      jpTtsProvider: 'fish-audio',
      jpTtsApiKey: 'fish-jp-key',
      normalTtsProvider: 'universal',
      normalTtsApiKey: 'norm-key'
    };

    const settings = resolveTtsSettings(config, 'こんにちは！元気ですか？');
    expect(settings.mode).toBe('japanese');
    expect(settings.provider).toBe('fish-audio');
    expect(settings.apiKey).toBe('fish-jp-key');
  });

  it('routes to normal TTS settings for standard chat text in follow-chat mode', () => {
    const config: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      ttsMode: 'follow-chat',
      normalTtsProvider: 'universal',
      normalTtsUrl: 'https://api.custom.com/v1',
      normalTtsApiKey: 'norm-key-456',
      normalTtsModel: 'tts-1-hd',
      normalTtsVoice: 'shimmer',
      jpTtsProvider: 'fish-audio',
      jpTtsApiKey: 'fish-key'
    };

    const settings = resolveTtsSettings(config, 'How are you today?');
    expect(settings.mode).toBe('normal');
    expect(settings.provider).toBe('universal');
    expect(settings.baseUrl).toBe('https://api.custom.com/v1');
    expect(settings.apiKey).toBe('norm-key-456');
    expect(settings.model).toBe('tts-1-hd');
    expect(settings.voiceId).toBe('shimmer');
    expect(settings.isFallbackWebSpeech).toBe(false);
  });

  it('falls back to legacy ApiConfig fields when modern split fields are absent', () => {
    const legacyConfig: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-legacy',
      model: 'gpt-4o',
      ttsProvider: 'fish-audio',
      fishAudioApiKey: 'fish-legacy-key',
      fishAudioReferenceId: 'ref-legacy-999',
      fishAudioModel: 'custom-model'
    };

    const settings = resolveTtsSettings(legacyConfig, 'Testing legacy fallback');
    expect(settings.provider).toBe('fish-audio');
    expect(settings.apiKey).toBe('fish-legacy-key');
    expect(settings.referenceId).toBe('ref-legacy-999');
    expect(settings.model).toBe('custom-model');
    expect(settings.isFallbackWebSpeech).toBe(false);
  });

  it('supports local edge and local universal servers without API keys', () => {
    const edgeConfig: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      normalTtsProvider: 'edge'
    };
    const edgeSettings = resolveTtsSettings(edgeConfig, 'Edge test');
    expect(edgeSettings.provider).toBe('edge');
    expect(edgeSettings.isFallbackWebSpeech).toBe(false);
    expect(edgeSettings.isMissingModel).toBe(false);

    const localUniversalWithoutModel: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      normalTtsProvider: 'universal',
      normalTtsUrl: 'http://localhost:8880/v1'
    };
    const localMissingModel = resolveTtsSettings(localUniversalWithoutModel, 'Local universal test');
    expect(localMissingModel.provider).toBe('universal');
    expect(localMissingModel.isFallbackWebSpeech).toBe(false);
    expect(localMissingModel.isMissingModel).toBe(true);

    const localUniversalWithModel: ApiConfig = {
      ...localUniversalWithoutModel,
      normalTtsModel: 'kokoro'
    };
    const localSettings = resolveTtsSettings(localUniversalWithModel, 'Local universal test');
    expect(localSettings.provider).toBe('universal');
    expect(localSettings.isFallbackWebSpeech).toBe(false);
    expect(localSettings.isMissingModel).toBe(false);
  });

  it('flags isFallbackWebSpeech when explicit webspeech provider is selected', () => {
    const config: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      ttsProvider: 'webspeech'
    };
    const settings = resolveTtsSettings(config, 'Web speech test');
    expect(settings.provider).toBe('webspeech');
    expect(settings.isFallbackWebSpeech).toBe(true);
    expect(settings.isMissingModel).toBe(false);
  });

  it('does not fall back to legacy fishAudioModel when normalTtsModel is explicitly empty', () => {
    const config: ApiConfig = {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      normalTtsProvider: 'fish-audio',
      normalTtsApiKey: 'fish-key',
      normalTtsModel: '',
      fishAudioModel: 's3-pro-free'
    };
    const settings = resolveTtsSettings(config, 'Hello');
    expect(settings.model).toBe('');
    expect(settings.isMissingModel).toBe(true);
  });

  describe('requiresTtsModel', () => {
    it('requires a model for fish-audio, universal, and custom, and not for edge or webspeech', () => {
      expect(requiresTtsModel('fish-audio')).toBe(true);
      expect(requiresTtsModel('universal')).toBe(true);
      expect(requiresTtsModel('custom')).toBe(true);
      expect(requiresTtsModel('edge')).toBe(false);
      expect(requiresTtsModel('webspeech')).toBe(false);
    });
  });

  describe('isTtsEnabled', () => {
    it('returns false when apiConfig is undefined, empty, or ttsEnabled is false', () => {
      expect(isTtsEnabled(undefined)).toBe(false);
      expect(isTtsEnabled({})).toBe(false);
      expect(isTtsEnabled({ ttsEnabled: false })).toBe(false);
    });

    it('returns true only when ttsEnabled is explicitly true', () => {
      expect(isTtsEnabled({ ttsEnabled: true })).toBe(true);
    });
  });

  describe('resolveInitialTtsEnabled', () => {
    it('respects explicit ttsEnabled boolean even if TTS keys are present or absent', () => {
      expect(resolveInitialTtsEnabled({ ttsEnabled: false, fishAudioApiKey: 'fish-key' })).toBe(false);
      expect(resolveInitialTtsEnabled({ ttsEnabled: true })).toBe(true);
    });

    it('defaults to false for empty or legacy configs with only an LLM key', () => {
      expect(resolveInitialTtsEnabled(undefined)).toBe(false);
      expect(resolveInitialTtsEnabled({})).toBe(false);
      expect(
        resolveInitialTtsEnabled({
          apiKey: 'sk-llm-only',
          ttsProvider: 'fish-audio',
        })
      ).toBe(false);
    });

    it('returns true for legacy configs without ttsEnabled when dedicated TTS credentials, URLs, or edge are set', () => {
      expect(resolveInitialTtsEnabled({ fishAudioApiKey: 'fish-key' })).toBe(true);
      expect(resolveInitialTtsEnabled({ normalTtsApiKey: 'norm-key' })).toBe(true);
      expect(resolveInitialTtsEnabled({ jpTtsApiKey: 'jp-key' })).toBe(true);
      expect(resolveInitialTtsEnabled({ customTtsApiKey: 'custom-key' })).toBe(true);
      expect(resolveInitialTtsEnabled({ normalTtsUrl: 'http://localhost:8880/v1' })).toBe(true);
      expect(resolveInitialTtsEnabled({ jpTtsUrl: 'http://localhost:8880/v1' })).toBe(true);
      expect(resolveInitialTtsEnabled({ customTtsUrl: 'http://localhost:8880/v1' })).toBe(true);
      expect(resolveInitialTtsEnabled({ normalTtsProvider: 'edge' })).toBe(true);
      expect(resolveInitialTtsEnabled({ jpTtsProvider: 'edge' })).toBe(true);
      expect(resolveInitialTtsEnabled({ ttsProvider: 'edge' })).toBe(true);
    });
  });
});
