import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClientContext } from '@tanstack/react-query';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { useOptionalVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { LOCAL_SPEECH_ID } from '../../providers/voice/speechChoice';
import { microphoneNeedsSecureConnection } from './secureConnection';
import { speechRecipient } from './speechRecipient';
import { freshSpeechTools, speechReadiness } from './speechTools';

/**
 * What pressing the microphone does before anything records. A choice still
 * to be made, or a Station known to lack its speech tools, opens setup. Every
 * other press records, including for someone the Station will not show its
 * tools to: only the Station's answer to a recording settles that.
 *
 * A press belongs to the composer and recipient it was made for. While the
 * Station is still being asked, a change to either drops it for good. The
 * owner remounts this for another chat.
 */
export function useDictationEntry(record: () => void, disabled = false) {
  const voice = useOptionalVoiceProviderContext();
  const client = useContext(QueryClientContext);
  const [setupOpen, setSetupOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const provider = voice?.activeSTT ?? null;
  const latest = useRef(record);
  latest.current = record;
  const attempt = useRef<symbol | undefined>(undefined);
  // Off and back leaves the same service, so the choice itself is watched.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these ends the press; none is read here.
  useLayoutEffect(
    () => stopChecking,
    [provider, voice?.dictationChoice, voice?.scope, disabled],
  );

  const needsSetup =
    voice !== null &&
    // No service can record on an insecure page; that has its own way on.
    !microphoneNeedsSecureConnection() &&
    (voice.dictationStatus !== 'ready' ||
      provider?.isSupported === false ||
      (provider !== null &&
        'needsSetup' in provider &&
        provider.needsSetup === true));

  function stopChecking() {
    attempt.current = undefined;
    setChecking(false);
  }

  async function begin() {
    if (needsSetup) return setSetupOpen(true);
    const scope = voice?.scope;
    if (provider?.id !== LOCAL_SPEECH_ID || !client) return record();
    if (!scope) return setSetupOpen(true);
    const mine = Symbol('dictation-check');
    attempt.current = mine;
    setChecking(true);
    let ready = true;
    try {
      const answer = await client.fetchQuery(freshSpeechTools(scope));
      const { status } = speechReadiness(answer);
      ready = status === 'ready' || status === 'restricted';
    } catch (error) {
      // Unreachable now means the recording would be lost after it was made.
      // A Station that answered, even with a failure, may still transcribe.
      ready = error instanceof StationHttpError;
    }
    if (attempt.current !== mine) return;
    stopChecking();
    if (ready) latest.current();
    else setSetupOpen(true);
  }

  return {
    needsSetup,
    off: voice?.dictationStatus === 'off',
    /** Named before recording, wherever the control has room for it. */
    recipient: provider
      ? speechRecipient(provider, voice?.stationName ?? 'this Station').hears
      : undefined,
    checking,
    stopChecking,
    begin: () => void begin(),
    setupOpen,
    closeSetup: () => setSetupOpen(false),
  };
}
