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
import { useActiveStationName } from '../hooks/useActiveStationName';
import { useServerCapabilities } from '../hooks/useServerCapabilities';
import { cancelDictation } from '../providers/voice/dictation';
import {
  boundLocalSpeech,
  LOCAL_SPEECH_ID,
  refuseCapture,
  resolveDictation,
  SPEECH_OFF,
  type SpeechStatus,
  stationIdentity,
} from '../providers/voice/speechChoice';
import { useLocalSpeechProvider } from '../providers/voice/useLocalSpeechProvider';
import { useAuthorityPersistence } from './AuthorityPersistenceContext';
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
  /** Whether the saved dictation choice may record now, or why not. */
  dictationStatus: SpeechStatus;
  /** The saved choices as stored; see `speechChoice.ts`. */
  dictationChoice: string;
  playbackChoice: string;
  localSpeech: 'on' | 'off' | 'checking';
  /** What people call the Station that would receive recordings. */
  stationName: string;
  /** The verified Station a new Station transcription choice binds to. */
  identity?: string;
  scope?: ReturnType<typeof useLocalSpeechProvider>['scope'];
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
  const { stationVoice, localSpeech, connectionId, scope } =
    useLocalSpeechProvider(disconnectSpeech);
  const stationName = useActiveStationName() ?? 'this Station';
  const { observation } = useAuthorityPersistence();
  // Knowing which Station it is does not allow sending to it.
  const identity = scope
    ? stationIdentity(connectionId, observation?.environmentId)
    : undefined;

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

  const setTTSProvider = useCallback(
    (id: string) => setDeviceSetting('ttsProvider', id),
    [setDeviceSetting],
  );

  const { status: dictationStatus, provider: activeSTT } = useMemo(
    () =>
      resolveDictation(activeSTTId, availableSTT, { identity, localSpeech }),
    [availableSTT, activeSTTId, identity, localSpeech],
  );
  const setSTTProvider = useCallback(
    (id: string) => {
      // The same service chosen again is still a new choice: what was being
      // recorded under the old one is discarded, not delivered.
      if (activeSTT) cancelDictation(activeSTT);
      if (id !== LOCAL_SPEECH_ID) setDeviceSetting('sttProvider', id);
      else if (identity)
        setDeviceSetting('sttProvider', boundLocalSpeech(identity));
    },
    [activeSTT, identity, setDeviceSetting],
  );
  const activeTTS = useMemo(
    () =>
      activeTTSId === SPEECH_OFF
        ? null
        : (availableTTS.find(
            (p: TTSProvider) => p.id === (activeTTSId || 'webspeech'),
          ) ?? null),
    [availableTTS, activeTTSId],
  );

  // Off holds for everything that can reach a provider, a plugin included,
  // and ends what one is already recording.
  const off = activeSTTId === SPEECH_OFF;
  React.useLayoutEffect(() => {
    if (!off) return;
    for (const provider of voiceRegistry.getAvailableSTT())
      if (provider.state === 'listening' || provider.state === 'transcribing')
        cancelDictation(provider);
    return refuseCapture();
  }, [off]);

  // Plugins can start the selected microphone without mounting a composer.
  // A recording also ends with the choice and the Station it began under, so
  // returning to either cannot revive it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice and Station end a recording even when the provider object is unchanged.
  React.useEffect(() => {
    if (activeSTT) return () => cancelDictation(activeSTT);
  }, [activeSTT, activeSTTId, identity, scope?.authorityKey]);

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
      dictationStatus,
      dictationChoice: activeSTTId,
      playbackChoice: activeTTSId,
      localSpeech,
      stationName,
      identity,
      scope,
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
      dictationStatus,
      activeSTTId,
      activeTTSId,
      localSpeech,
      stationName,
      identity,
      scope,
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
