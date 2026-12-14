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
import { useFeatureSettings } from './useFeatureSettings';

export interface UseTTSResult {
  supported: boolean;
  speaking: boolean;
  errorMessage?: string;
  speak: (text: string, opts?: TTSOptions) => void;
  cancel: () => void;
}

export function agentVoiceKey(connectionId?: string, agent?: string) {
  return connectionId && agent
    ? JSON.stringify([connectionId, agent])
    : undefined;
}

export function useTTS(agent?: string, token?: symbol): UseTTSResult {
  const { activeTTS, stationVoice, connectionId } = useVoiceProviderContext();
  const { settings } = useFeatureSettings();

  const available = useAudioAvailable(token);
  const key = agentVoiceKey(connectionId, agent);
  const speaking = useSyncExternalStore(
    activeTTS?.subscribe ?? noopSubscribe,
    () => activeTTS?.speaking ?? false,
    () => activeTTS?.speaking ?? false,
  );

  const readError = () =>
    activeTTS &&
    'errorMessage' in activeTTS &&
    typeof activeTTS.errorMessage === 'string'
      ? activeTTS.errorMessage
      : undefined;
  const errorMessage = useSyncExternalStore(
    activeTTS?.subscribe ?? noopSubscribe,
    readError,
    readError,
  );
  return {
    errorMessage,
    supported: available && Boolean(activeTTS?.isSupported),
    speaking,
    speak: (text, opts) => {
      if (!ownsAudio(token) || !activeTTS?.isSupported) return;
      const playback =
        stationVoice && activeTTS.id === 'webspeech'
          ? {
              voiceURI:
                (key && settings.agentVoices?.[key]) || settings.speechVoice,
              rate: settings.speechRate,
              ...opts,
            }
          : opts;
      activeTTS.speak(text, playback);
    },
    cancel: () => {
      if (ownsAudio(token)) activeTTS?.cancel();
    },
  };
}
