import React, { useEffect, useId, useState } from 'react';
import {
  AlertCircle,
  CheckCircle,
  ExternalLink,
  Play,
  RefreshCw,
  Search,
  Square
} from 'lucide-react';
import type { TtsEngineProvider } from '../../../types';
import {
  CUSTOM_TTS_MODEL_VALUE,
  DEPRECATED_FISH_AUDIO_MODELS,
  FISH_AUDIO_MODELS,
  isKnownFishAudioModel
} from '../../../data/ttsModels';
import { Select, type SelectOption } from '../forms/Select';
import { Tooltip } from '../Tooltip';
import type { ValidationStatus } from './AiSection';

type VoiceVariant = 'normal' | 'jp';

const ENGINE_OPTIONS: Record<VoiceVariant, SelectOption<TtsEngineProvider>[]> = {
  normal: [
    { id: 'edge', label: 'Free voice', tag: 'No setup needed' },
    { id: 'fish-audio', label: 'Fish Audio', tag: 'Character voices' },
    { id: 'universal', label: 'OpenAI / OpenRouter', tag: 'Uses your own key' },
    { id: 'custom', label: 'Your own server', tag: 'Local or other services' },
  ],
  jp: [
    { id: 'edge', label: 'Free voice', tag: 'No setup needed' },
    { id: 'fish-audio', label: 'Fish Audio', tag: 'Anime character voices' },
    { id: 'universal', label: 'OpenAI / OpenRouter', tag: 'Uses your own key' },
    { id: 'custom', label: 'Your own server', tag: 'Local voice server' },
  ],
};

const URL_PLACEHOLDER: Record<VoiceVariant, string> = {
  normal: 'https://api.openai.com/v1/audio/speech',
  jp: 'https://openrouter.ai/api/v1/audio/speech',
};

interface VoiceEngineFieldsProps {
  variant: VoiceVariant;
  provider: TtsEngineProvider;
  onSelectProvider: (id: TtsEngineProvider) => void;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  referenceId: string;
  onReferenceIdChange: (value: string) => void;
  url: string;
  onUrlChange: (value: string) => void;
  voice: string;
  onVoiceChange: (value: string) => void;
  model: string;
  onModelChange: (value: string) => void;
  availableModels: string[];
  validationStatus: ValidationStatus;
  validationError: string | null;
  onRefreshModels: () => void;
  canRefreshModels: boolean;
  isTesting: boolean;
  onTest: () => void;
  disabled?: boolean;
}

/**
 * Voice engine picker plus the fields for the chosen engine.
 * Used for both the chat-language voice and the Japanese voice.
 */
export const VoiceEngineFields: React.FC<VoiceEngineFieldsProps> = ({
  variant,
  provider,
  onSelectProvider,
  apiKey,
  onApiKeyChange,
  referenceId,
  onReferenceIdChange,
  url,
  onUrlChange,
  voice,
  onVoiceChange,
  model,
  onModelChange,
  availableModels,
  validationStatus,
  validationError,
  onRefreshModels,
  canRefreshModels,
  isTesting,
  onTest,
  disabled = false
}) => {
  const idPrefix = useId();
  const fieldId = (name: string) => `${idPrefix}-${name}`;
  const usesGateway = provider === 'universal' || provider === 'custom';
  const isLocalUrl = url.includes('localhost') || url.includes('127.0.0.1');

  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [isCustomModel, setIsCustomModel] = useState(false);

  useEffect(() => {
    setIsCustomModel(false);
    setModelSearchQuery('');
  }, [provider]);

  const trimmedModel = model.trim();
  const isMissingModel = provider !== 'edge' && !trimmedModel;

  // Fish Audio model selector state
  const isUnknownFishModel = Boolean(trimmedModel && !isKnownFishAudioModel(trimmedModel));
  const showFishCustomInput = isCustomModel || isUnknownFishModel;
  const fishSelectValue = showFishCustomInput ? CUSTOM_TTS_MODEL_VALUE : trimmedModel;

  // Gateway (OpenAI / OpenRouter / Custom) model selector state
  const filteredGatewayModels = availableModels.filter((m) =>
    m.toLowerCase().includes(modelSearchQuery.toLowerCase())
  );
  const visibleGatewayOptions =
    trimmedModel && availableModels.includes(trimmedModel) && !filteredGatewayModels.includes(trimmedModel)
      ? [trimmedModel, ...filteredGatewayModels]
      : filteredGatewayModels;
  const isUnknownGatewayModel = Boolean(trimmedModel && !availableModels.includes(trimmedModel));
  const showGatewayCustomInput = isCustomModel || isUnknownGatewayModel;
  const gatewaySelectValue = showGatewayCustomInput ? CUSTOM_TTS_MODEL_VALUE : trimmedModel;

  return (
    <div className={`settings-panel voice-panel voice-panel--${variant} fade-in`}>
      <Select
        label="Voice engine"
        options={ENGINE_OPTIONS[variant]}
        value={provider}
        onChange={onSelectProvider}
        disabled={disabled}
      />

      {provider === 'fish-audio' && (
        <div className="settings-fields fade-in">
          <div className="form-group">
            <label className="form-label" htmlFor={fieldId('key')}>Fish Audio key</label>
            <input
              id={fieldId('key')}
              type="password"
              value={apiKey}
              onChange={(e) => onApiKeyChange(e.target.value)}
              placeholder="Paste your Fish Audio key"
              className="form-input"
            />
            {!disabled && !apiKey.trim() && (
              <p className="field-hint">
                No API key set — will fall back to your browser&apos;s built-in voice until you add one.
              </p>
            )}
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor={fieldId('fish-model')}>Model</label>
            <select
              id={fieldId('fish-model')}
              value={fishSelectValue}
              onChange={(e) => {
                const value = e.target.value;
                if (value === CUSTOM_TTS_MODEL_VALUE) {
                  setIsCustomModel(true);
                  if (isKnownFishAudioModel(trimmedModel)) {
                    onModelChange('');
                  }
                } else {
                  setIsCustomModel(false);
                  onModelChange(value);
                }
              }}
              className="form-input"
            >
              <option value="">Select a model...</option>
              {FISH_AUDIO_MODELS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
              <option value={CUSTOM_TTS_MODEL_VALUE}>Custom model…</option>
            </select>

            {showFishCustomInput && (
              <input
                id={fieldId('fish-custom-model')}
                type="text"
                value={model}
                onChange={(e) => onModelChange(e.target.value)}
                placeholder="Type model ID (e.g. s3-pro-free)"
                className="form-input"
                aria-label="Custom Fish Audio model ID"
              />
            )}

            {DEPRECATED_FISH_AUDIO_MODELS.has(trimmedModel) && (
              <p className="field-hint">
                <code>{trimmedModel}</code> has been deprecated by Fish Audio. Switch to <code>s3-pro-free</code> for free tier access.
              </p>
            )}

            {!disabled && !trimmedModel && (
              <p className="field-hint">Select a model to enable voice playback.</p>
            )}
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor={fieldId('ref')}>Voice ID</label>
            <input
              id={fieldId('ref')}
              type="text"
              value={referenceId}
              onChange={(e) => onReferenceIdChange(e.target.value)}
              placeholder="Leave empty for the default voice"
              className="form-input"
            />
            <a className="field-link field-link--accent" href="https://fish.audio/models" target="_blank" rel="noreferrer">
              Find voices on fish.audio <ExternalLink size={12} />
            </a>
          </div>
        </div>
      )}

      {usesGateway && (
        <div className="settings-fields fade-in">
          <div className="form-group">
            <label className="form-label" htmlFor={fieldId('url')}>Server address</label>
            <input
              id={fieldId('url')}
              type="text"
              value={url}
              onChange={(e) => onUrlChange(e.target.value)}
              placeholder={URL_PLACEHOLDER[variant]}
              className="form-input"
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor={fieldId('key')}>API key</label>
            <input
              id={fieldId('key')}
              type="password"
              value={apiKey}
              onChange={(e) => onApiKeyChange(e.target.value)}
              placeholder="Paste your key"
              className={`form-input validation-${validationStatus}`}
              aria-invalid={validationStatus === 'invalid'}
            />
            {validationStatus === 'valid' && (
              <div className="field-status is-valid">
                <CheckCircle size={14} />
                <span>Connected</span>
              </div>
            )}
            {validationStatus === 'invalid' && (
              <div className="field-status is-invalid" role="alert">
                <AlertCircle size={14} />
                <span>{validationError || "Couldn't load models. Check the address or key."}</span>
              </div>
            )}
            {validationStatus === 'validating' && (
              <div className="field-status is-validating">
                <RefreshCw size={14} className="spin" />
                <span>Checking…</span>
              </div>
            )}
            {!disabled && provider === 'universal' && !apiKey.trim() && !isLocalUrl && (
              <p className="field-hint">
                No API key set — will fall back to your browser&apos;s built-in voice until you add one.
              </p>
            )}
          </div>

          <div className="form-group">
            <div className="form-label-row">
              <label className="form-label" htmlFor={fieldId('model')}>Model</label>
              {canRefreshModels && (
                <button
                  type="button"
                  className="field-action-btn"
                  onClick={onRefreshModels}
                  disabled={disabled || validationStatus === 'validating'}
                >
                  <RefreshCw size={12} className={validationStatus === 'validating' ? 'spin' : ''} />
                  <span>Refresh models</span>
                </button>
              )}
            </div>

            {availableModels.length > 0 ? (
              <>
                {availableModels.length > 8 && (
                  <div className="settings-search">
                    <Search size={14} className="settings-search-icon" />
                    <input
                      type="text"
                      value={modelSearchQuery}
                      onChange={(e) => setModelSearchQuery(e.target.value)}
                      placeholder="Search models"
                      className="form-input"
                      aria-label="Search TTS models"
                    />
                  </div>
                )}
                <select
                  id={fieldId('model')}
                  value={gatewaySelectValue}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === CUSTOM_TTS_MODEL_VALUE) {
                      setIsCustomModel(true);
                      if (availableModels.includes(trimmedModel)) {
                        onModelChange('');
                      }
                    } else {
                      setIsCustomModel(false);
                      onModelChange(value);
                    }
                  }}
                  className="form-input"
                >
                  <option value="">Select a model...</option>
                  {visibleGatewayOptions.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                  {filteredGatewayModels.length === 0 && (
                    <option value="__no_match__" disabled>No matching models</option>
                  )}
                  <option value={CUSTOM_TTS_MODEL_VALUE}>Custom model…</option>
                </select>

                {showGatewayCustomInput && (
                  <input
                    id={fieldId('custom-model')}
                    type="text"
                    value={model}
                    onChange={(e) => onModelChange(e.target.value)}
                    placeholder="Type model ID (e.g. tts-1)"
                    className="form-input"
                    aria-label="Custom TTS model ID"
                  />
                )}
              </>
            ) : (
              <input
                id={fieldId('model')}
                type="text"
                value={model}
                onChange={(e) => onModelChange(e.target.value)}
                placeholder="Connect above to load models, or type a model ID"
                className="form-input"
              />
            )}

            {!disabled && !trimmedModel && (
              <p className="field-hint">Select or enter a model to enable voice playback.</p>
            )}
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor={fieldId('voice')}>Voice</label>
            <input
              id={fieldId('voice')}
              type="text"
              value={voice}
              onChange={(e) => onVoiceChange(e.target.value)}
              placeholder={variant === 'normal' ? 'e.g. nova' : 'Voice name or ID'}
              className="form-input"
            />
          </div>
        </div>
      )}

      <div className="tts-test-preview-bar">
        <Tooltip label={!isTesting && isMissingModel ? 'Select a model first' : undefined} placement="top">
          <button
            type="button"
            className={`tts-test-btn ${isTesting ? 'testing' : ''}`}
            onClick={onTest}
            disabled={disabled || (!isTesting && isMissingModel)}
          >
            {isTesting ? <Square size={14} /> : <Play size={14} />}
            <span>{isTesting ? 'Stop' : 'Play sample'}</span>
          </button>
        </Tooltip>
      </div>
    </div>
  );
};
