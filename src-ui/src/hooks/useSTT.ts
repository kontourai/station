/**
 * useSTT — React hook for the active STT provider.
 *
 * Binds to the active STTProvider via useSyncExternalStore so the component
 * re-renders whenever the provider's state changes.
 *
 * Returns a stable API surface regardless of which provider is active.
 *
 * The provider is one per app, but several composers can offer a mic at once
 * (a start composer over the dock's chat). Each hook instance is a dictation
 * owner: the instance that last started listening is the only one that sees
 * the provider's state and transcript. Without that, one dictation landed in
 * every mounted composer's draft.
 */

import type { STTOptions, STTState } from '@kontourai/station-sdk';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  useOptionalVoiceProviderContext,
  useVoiceProviderContext,
} from '../contexts/VoiceProviderContext';
import { cancelDictation, dictationOwners } from '../providers/voice/dictation';
import {
  DICTATION_REASONS,
  type SpeechStatus,
} from '../providers/voice/speechChoice';
import { ownsAudio, useAudioAvailable } from '../providers/voice/voicePlayback';

export interface UseSTTResult {
  supported: boolean;
  unsupportedReason?: string;
  errorMessage?: string;
  state: STTState;
  transcript: string;
  startListening: (opts?: STTOptions) => void;
  stopListening: () => void;
  cancelListening: () => void;
}

// No provider: nothing to subscribe to. Local rather than the SDK's export so
// a start surface that offers a mic does not need the SDK's runtime module.
const noopSubscribe = () => () => {};

export function useSTT(token?: symbol): UseSTTResult {
  const { activeSTT, dictationStatus } = useVoiceProviderContext();
  return useSTTFor(activeSTT, dictationStatus, token);
}

/** `useSTT` for a surface that may render outside the voice provider. */
export function useOptionalSTT(): UseSTTResult | null {
  const context = useOptionalVoiceProviderContext();
  const result = useSTTFor(
    context?.activeSTT ?? null,
    context?.dictationStatus ?? 'unavailable',
  );
  return context ? result : null;
}

type ActiveSTT = ReturnType<typeof useVoiceProviderContext>['activeSTT'];

function captureInProgress(state: STTState) {
  return state === 'listening' || state === 'transcribing';
}

function useDictationCapture(activeSTT: ActiveSTT) {
  const owner = useRef<symbol>(Symbol('stt-owner')).current;

  const capture = useRef<ActiveSTT>(null);
  useEffect(
    () => () => {
      const provider = capture.current;
      if (provider && dictationOwners.get(provider) === owner)
        cancelDictation(provider);
    },
    [owner],
  );

  const ownsCapture = () =>
    activeSTT !== null && dictationOwners.get(activeSTT) === owner;
  const providerState = useSyncExternalStore(
    activeSTT?.subscribe ?? noopSubscribe,
    () => activeSTT?.state ?? 'idle',
    () => 'idle' as const,
  );
  const state =
    ownsCapture() ||
    (providerState === 'error' && activeSTT && !dictationOwners.has(activeSTT))
      ? providerState
      : 'idle';

  const transcript = useSyncExternalStore(
    activeSTT?.subscribe ?? noopSubscribe,
    () => (ownsCapture() ? (activeSTT?.transcript ?? '') : ''),
    () => '',
  );

  // A plugin can reuse the same provider for the next utterance.
  useEffect(() => {
    if (
      activeSTT &&
      state === 'idle' &&
      activeSTT.state === 'idle' &&
      activeSTT.transcript === transcript &&
      dictationOwners.get(activeSTT) === owner
    ) {
      dictationOwners.set(activeSTT, null);
      capture.current = null;
    }
  }, [activeSTT, owner, state, transcript]);

  function start(opts?: STTOptions) {
    if (!activeSTT || captureInProgress(activeSTT.state)) return;
    dictationOwners.set(activeSTT, owner);
    capture.current = activeSTT;
    activeSTT.startListening(opts);
  }

  function cancel() {
    if (activeSTT && ownsCapture()) cancelDictation(activeSTT);
  }

  function stop() {
    if (!activeSTT || !ownsCapture()) return;
    if (activeSTT.state === 'transcribing' && activeSTT.cancelListening)
      cancelDictation(activeSTT);
    else activeSTT.stopListening();
  }

  const busy = !ownsCapture() && captureInProgress(providerState);
  return { state, transcript, busy, start, stop, cancel };
}

function useSTTFor(
  activeSTT: ActiveSTT,
  status: SpeechStatus,
  token?: symbol,
): UseSTTResult {
  const available = useAudioAvailable(token);
  const { state, transcript, busy, start, stop, cancel } =
    useDictationCapture(activeSTT);
  return {
    supported: available && !busy && Boolean(activeSTT?.isSupported),
    unsupportedReason: !available
      ? 'End the active call before dictating.'
      : busy
        ? 'Finish the current dictation first.'
        : activeSTT || status === 'ready'
          ? activeSTT?.unsupportedReason
          : DICTATION_REASONS[status],
    errorMessage: state === 'error' ? activeSTT?.errorMessage : undefined,
    state,
    transcript,
    startListening: (opts) => {
      if (ownsAudio(token)) start(opts);
    },
    cancelListening: cancel,
    stopListening: stop,
  };
}
