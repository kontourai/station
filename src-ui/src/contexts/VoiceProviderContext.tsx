/**
 * VoiceProviderContext — app-level context for active STT/TTS provider selection.
 *
 * Subscribes to voiceRegistry via useSyncExternalStore so the component tree
 * re-renders when new providers are registered (e.g. after plugin load).
 *
 * Active provider IDs are persisted via the device-settings store
 * (`sttProvider`/`ttsProvider`, archive#settings-revamp — previously
 * their own raw localStorage keys).
 */

import type { STTProvider, TTSProvider } from '@kontourai/station-sdk';
import { voiceRegistry } from '@kontourai/station-sdk';
import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { useServerCapabilities } from '../hooks/useServerCapabilities';
import { cancelDictation } from '../providers/voice/dictation';
import { useLocalSpeechProvider } from '../providers/voice/useLocalSpeechProvider';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from './DeviceSettingsContext';

interface VoiceProviderContextValue {
  stationVoice: boolean;
  connectionId?: string;
  connectSpeech: (dispose: () => void) => void;
  disconnectSpeech: () => void;
  availableSTT: STTProvider[];
  availableTTS: TTSProvider[];
  activeSTT: STTProvider | null;
  activeTTS: TTSProvider | null;
  setSTTProvider: (id: string) => void;
  setTTSProvider: (id: string) => void;
}

const VoiceProviderCtx = createContext<VoiceProviderContextValue | null>(null);

// Stable snapshot functions for useSyncExternalStore
function getSTTSnapshot() {
  return voiceRegistry.getAvailableSTT();
}
function getTTSSnapshot() {
  return voiceRegistry.getAvailableTTS();
}

export function VoiceProviderContext({
  children,
}: {
  children: React.ReactNode;
}) {
  // Fetch server capabilities and register server-backed providers
  useServerCapabilities();
  const session = React.useRef<(() => void) | undefined>(undefined);
  const disconnectSpeech = useCallback(() => {
    session.current?.();
    session.current = undefined;
  }, []);
  const connectSpeech = useCallback(
    (dispose: () => void) => {
      disconnectSpeech();
      session.current = dispose;
    },
    [disconnectSpeech],
  );
  const { stationVoice, connectionId } =
    useLocalSpeechProvider(disconnectSpeech);

  // Subscribe to registry changes — re-renders when providers are added/removed
  const availableSTT = useSyncExternalStore(
    voiceRegistry.subscribe,
    getSTTSnapshot,
    getSTTSnapshot,
  );
  const availableTTS = useSyncExternalStore(
    voiceRegistry.subscribe,
    getTTSSnapshot,
    getTTSSnapshot,
  );

  const { sttProvider: activeSTTId, ttsProvider: activeTTSId } =
    useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();

  const setSTTProvider = useCallback(
    (id: string) => setDeviceSetting('sttProvider', id),
    [setDeviceSetting],
  );

  const setTTSProvider = useCallback(
    (id: string) => setDeviceSetting('ttsProvider', id),
    [setDeviceSetting],
  );

  const activeSTT = useMemo(
    () =>
      availableSTT.find((p: STTProvider) => p.id === activeSTTId) ??
      (activeSTTId ? null : availableSTT[0]) ??
      null,
    [availableSTT, activeSTTId],
  );
  const activeTTS = useMemo(
    () =>
      availableTTS.find((p: TTSProvider) => p.id === activeTTSId) ??
      (activeTTSId ? null : availableTTS[0]) ??
      null,
    [availableTTS, activeTTSId],
  );

  // Plugins can start the selected microphone without mounting a composer.
  React.useEffect(() => {
    if (activeSTT) return () => cancelDictation(activeSTT);
  }, [activeSTT]);

  React.useEffect(() => {
    if (!activeTTS) return;
    return () => {
      try {
        activeTTS.cancel();
      } catch {
        console.warn('The previous speech provider could not stop playback.');
      }
    };
  }, [activeTTS]);

  const value = useMemo(
    () => ({
      stationVoice,
      connectionId,
      connectSpeech,
      disconnectSpeech,
      availableSTT,
      availableTTS,
      activeSTT,
      activeTTS,
      setSTTProvider,
      setTTSProvider,
    }),
    [
      stationVoice,
      connectionId,
      connectSpeech,
      disconnectSpeech,
      availableSTT,
      availableTTS,
      activeSTT,
      activeTTS,
      setSTTProvider,
      setTTSProvider,
    ],
  );

  return (
    <VoiceProviderCtx.Provider value={value}>
      {children}
    </VoiceProviderCtx.Provider>
  );
}

/** The context, or `null` outside a provider (a surface then offers no mic). */
export function useOptionalVoiceProviderContext(): VoiceProviderContextValue | null {
  return useContext(VoiceProviderCtx);
}

export function useVoiceProviderContext(): VoiceProviderContextValue {
  const ctx = useContext(VoiceProviderCtx);
  if (!ctx)
    throw new Error(
      'useVoiceProviderContext must be used within VoiceProviderContext',
    );
  return ctx;
}
