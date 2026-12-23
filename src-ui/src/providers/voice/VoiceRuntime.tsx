/**
 * VoiceRuntime — registers speech services and resolves which one is in use.
 *
 * Subscribes to voiceRegistry via useSyncExternalStore, so a provider that
 * registers later (e.g. from a plugin) is picked up. The chosen ids persist in
 * the device-settings store (`sttProvider`/`ttsProvider`).
 *
 * `VoiceProviderContext` loads this after the first view and hands what it
 * publishes to the app.
 */
import type { TTSProvider } from '@kontourai/station-sdk';
import { voiceRegistry } from '@kontourai/station-sdk';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import type { VoiceProviderContextValue } from '../../contexts/VoiceProviderContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useServerCapabilities } from '../../hooks/useServerCapabilities';
import './index';
import {
  boundLocalSpeech,
  DICTATION_REASONS,
  LOCAL_SPEECH_ID,
  resolveDictation,
  SPEECH_OFF,
  stationIdentity,
} from './speechChoice';
import { useLocalSpeechProvider } from './useLocalSpeechProvider';
import { cancelDictation } from './voicePlayback';

// Stable snapshot functions for useSyncExternalStore
function getSTTSnapshot() {
  return voiceRegistry.getAvailableSTT();
}
function getTTSSnapshot() {
  return voiceRegistry.getAvailableTTS();
}

export default function VoiceRuntime({
  publish,
}: {
  publish: (value: Partial<VoiceProviderContextValue>) => void;
}) {
  // Fetch server capabilities and register server-backed providers
  useServerCapabilities();
  const session = useRef<(() => void) | undefined>(undefined);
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

  // Off also ends what a plugin is already recording. Where recording starts,
  // `captureRefused` reads the same choice.
  const off = activeSTTId === SPEECH_OFF;
  useLayoutEffect(() => {
    if (!off) return;
    for (const provider of voiceRegistry.getAvailableSTT())
      if (provider.state === 'listening' || provider.state === 'transcribing')
        cancelDictation(provider);
  }, [off]);

  // Plugins can start the selected microphone without mounting a composer.
  // A recording also ends with the choice and the Station it began under, so
  // returning to either cannot revive it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice and Station end a recording even when the provider object is unchanged.
  useEffect(() => {
    if (activeSTT) return () => cancelDictation(activeSTT);
  }, [activeSTT, activeSTTId, identity, scope?.authorityKey]);

  useEffect(() => {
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
    (): VoiceProviderContextValue => ({
      stationVoice,
      connectionId,
      connectSpeech,
      disconnectSpeech,
      availableSTT,
      availableTTS,
      activeSTT,
      activeTTS,
      dictationStatus,
      dictationReason:
        dictationStatus === 'ready'
          ? undefined
          : DICTATION_REASONS[dictationStatus],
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

  // A layout effect re-renders the readers in the same task as the change, so
  // no press and no late answer meets the previous Station or choice.
  useLayoutEffect(() => publish(value), [publish, value]);
  useLayoutEffect(() => () => publish({}), [publish]);
  return null;
}
