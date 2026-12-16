/**
 * useTTS — React hook for the active TTS provider.
 *
 * Binds to the active TTSProvider via useSyncExternalStore so the component
 * re-renders whenever speaking state changes.
 */

import type { TTSOptions } from '@kontourai/station-sdk';
import { noopSubscribe } from '@kontourai/station-sdk';
import { useSyncExternalStore } from 'react';
import { useVoiceProviderContext } from '../contexts/VoiceProviderContext';
import { ownsAudio, useAudioAvailable } from '../providers/voice/voicePlayback';

export interface UseTTSResult {
  supported: boolean;
  speaking: boolean;
  speak: (text: string, opts?: TTSOptions) => void;
  cancel: () => void;
}

export function useTTS(): UseTTSResult {
  const { activeTTS, providerVoiceSessionAdapter } = useVoiceProviderContext();

  const available = useAudioAvailable();
  const speaking = useSyncExternalStore(
    activeTTS?.subscribe ?? noopSubscribe,
    () => activeTTS?.speaking ?? false,
    () => activeTTS?.speaking ?? false,
  );

  return {
    supported: available && Boolean(activeTTS?.isSupported),
    speaking,
    speak: (text, opts) => {
      if (ownsAudio()) activeTTS?.speak(text, opts);
    },
    cancel: () => {
      if (!ownsAudio()) return;
      if (providerVoiceSessionAdapter) {
        void providerVoiceSessionAdapter.interrupt();
        return;
      }
      activeTTS?.cancel();
    },
  };
}
