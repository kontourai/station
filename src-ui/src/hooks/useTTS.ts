import type { TTSOptions } from '@kontourai/station-sdk';
import { useCallback } from 'react';
import { useVoiceProviderContext } from '../contexts/VoiceProviderContext';

export function useTTS() {
  const { activeTTS } = useVoiceProviderContext();
  const speak = useCallback(
    (text: string, opts?: TTSOptions) => activeTTS?.speak(text, opts),
    [activeTTS],
  );
  return { speak };
}
