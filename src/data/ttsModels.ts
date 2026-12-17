export interface TtsModelOption {
  id: string;
  label: string;
}

export const CUSTOM_TTS_MODEL_VALUE = '__custom__';

export const DEPRECATED_FISH_AUDIO_MODELS = new Set([
  's2.1-pro-free',
  'fish-audio/s2.1-pro-free',
]);

export const FISH_AUDIO_MODELS: readonly TtsModelOption[] = [
  { id: 's3-pro-free', label: 's3-pro-free' },
  { id: 's3-pro', label: 's3-pro' },
  { id: 's2.1-pro', label: 's2.1-pro' },
  { id: 's2-pro', label: 's2-pro' },
  { id: 'drama-3', label: 'drama-3' },
];

/**
 * Returns true if the given model ID is one of the curated Fish Audio model options.
 */
export function isKnownFishAudioModel(modelId: string): boolean {
  const trimmed = modelId.trim();
  return FISH_AUDIO_MODELS.some((option) => option.id === trimmed);
}
