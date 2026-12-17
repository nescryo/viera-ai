import { useCallback, useEffect, useRef, useState } from 'react';
import type { TtsEngineProvider } from '../types';
import type { ValidationStatus } from '../components/ui/settings/AiSection';
import { canFetchTtsModels, fetchTtsModels } from '../services/tts/ttsModels';

interface UseTtsModelCatalogOptions {
  initialModels?: string[];
}

/**
 * Manages debounced `GET /models` fetching and validation status for a TTS engine slot.
 */
export function useTtsModelCatalog({ initialModels = [] }: UseTtsModelCatalogOptions = {}) {
  const [availableModels, setAvailableModels] = useState<string[]>(initialModels);
  const [validationStatus, setValidationStatus] = useState<ValidationStatus>('idle');
  const [validationError, setValidationError] = useState<string | null>(null);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      requestIdRef.current += 1;
    };
  }, []);

  const fetchNow = useCallback(async (
    url: string,
    apiKey: string,
    provider: TtsEngineProvider
  ) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const requestId = ++requestIdRef.current;
    if (provider !== 'universal' && provider !== 'custom') {
      setValidationStatus('idle');
      setValidationError(null);
      return;
    }

    setValidationStatus('validating');
    setValidationError(null);

    const result = await fetchTtsModels(url, apiKey, provider);
    if (requestId !== requestIdRef.current) return;

    if (result.success) {
      setValidationStatus('valid');
      setValidationError(null);
      setAvailableModels(result.models);
    } else {
      setValidationStatus('invalid');
      setValidationError(result.error || 'Could not load models.');
      setAvailableModels([]);
    }
  }, []);

  const scheduleFetch = useCallback((
    url: string,
    apiKey: string,
    provider: TtsEngineProvider,
    clearModelsFirst = false
  ) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    requestIdRef.current += 1;

    if (clearModelsFirst) {
      setAvailableModels([]);
    }

    if (!canFetchTtsModels(url, apiKey, provider)) {
      setValidationStatus('idle');
      setValidationError(null);
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      void fetchNow(url, apiKey, provider);
    }, 600);
  }, [fetchNow]);

  const reset = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    requestIdRef.current += 1;
    setAvailableModels([]);
    setValidationStatus('idle');
    setValidationError(null);
  }, []);

  return {
    availableModels,
    validationStatus,
    validationError,
    fetchNow,
    scheduleFetch,
    reset
  };
}
