import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { useSTT } from '../../hooks/useSTT';
import {
  claimAudio,
  releaseAudio,
  useAudioAvailable,
} from '../../providers/voice/voicePlayback';
import { Button } from '../Button';
import { PageRow } from '../PageRow';
import { SkeletonBlock } from '../state';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';
import { CallActivity, CallMeter } from './CallActivity';
import {
  MICROPHONE_TEST_MS,
  type MicrophoneTestState,
  startMicrophoneTest,
} from './microphoneTest';
import {
  microphoneNeedsSecureConnection,
  SecureConnectionGate,
} from './secureConnection';
import { speechRecipient } from './speechRecipient';
import { useDictationEntry } from './useDictationEntry';
import './VoiceDiagnostics.css';

const SAMPLE_MS = 15_000;
const BUSY = 'Finish the active call, dictation or test first.';

/** Ends a test when the page is no longer in front of the person running it. */
function useEndWhenHidden(end: () => void) {
  const onHidden = useEffectEvent(end);
  useEffect(() => {
    const check = () => {
      if (document.hidden) onHidden();
    };
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);
}

/** Each step of the test, in the place of the line that explains it. */
function microphoneNotice(
  state: MicrophoneTestState,
): AttachedNoticeMessage | null {
  switch (state.status) {
    case 'idle':
      return null;
    case 'starting':
      return { tone: 'info', text: 'Waiting for microphone permission…' };
    case 'recording':
      return {
        tone: 'info',
        text: 'Say something. The bars follow your voice.',
      };
    case 'error':
      return { tone: 'warning', text: state.message, attempt: 1 };
    case 'done':
      if (state.heard === false)
        return {
          tone: 'warning',
          text: 'No sound reached the microphone. Check that it isn’t muted, or choose another input.',
          attempt: 1,
        };
      return state.heard
        ? { tone: 'success', text: 'Your microphone works.' }
        : {
            tone: 'info',
            text: 'Sound level isn’t available here. Play the recording to check it.',
          };
  }
}

function MicrophoneCheck() {
  const { availableSTT, dictationStatus } = useVoiceProviderContext();
  const [token] = useState(() => Symbol('microphone-test'));
  const [meter, setMeter] = useState(() => new CallMeter());
  const available = useAudioAvailable(token);
  // The choice and Station arrive with the services. A test started before
  // them would end when they do.
  const loading = dictationStatus === 'checking' && !availableSTT.length;
  const [state, setState] = useState<MicrophoneTestState>({ status: 'idle' });
  const test = useRef<ReturnType<typeof startMicrophoneTest>>(undefined);

  function end() {
    test.current?.dispose();
    test.current = undefined;
    releaseAudio(token);
  }
  const endOnLeave = useEffectEvent(end);
  useLayoutEffect(() => () => endOnLeave(), []);

  const running = state.status === 'starting' || state.status === 'recording';
  useEndWhenHidden(() => {
    if (!running) return;
    end();
    setState({ status: 'idle' });
  });

  function start() {
    end();
    // A composer's dictation takes no claim, so it is asked for directly.
    const dictating = availableSTT.some(
      ({ state }) => state === 'listening' || state === 'transcribing',
    );
    if (dictating || !claimAudio(token)) {
      setState({ status: 'error', message: BUSY });
      return;
    }
    const levels = new CallMeter();
    setMeter(levels);
    test.current = startMicrophoneTest((next) => {
      if (next.status === 'done' || next.status === 'error')
        releaseAudio(token);
      setState(next);
    }, levels.report);
  }

  function stop() {
    if (state.status === 'recording') return test.current?.stop();
    end();
    setState({ status: 'idle' });
  }

  return (
    <div className="voice-check content-stack">
      <PageRow
        label="Microphone"
        description={
          available
            ? `Records up to ${MICROPHONE_TEST_MS / 1000} seconds to play back here. Nothing is sent or saved.`
            : BUSY
        }
        notice={microphoneNotice(state)}
        control={
          <Button
            disabled={!available || loading}
            onClick={running ? stop : start}
          >
            {running ? 'Stop test' : 'Test microphone'}
          </Button>
        }
      />
      {state.status === 'recording' && (
        <CallActivity state="listening" meter={meter} compact={false} />
      )}
      {state.status === 'done' && state.clip && (
        // biome-ignore lint/a11y/useMediaCaption: this is the person's own few seconds of speech, which nothing has transcribed.
        <audio controls src={state.clip} aria-label="Your microphone test" />
      )}
    </div>
  );
}

function TranscriptionCheck() {
  const { activeSTT, stationName } = useVoiceProviderContext();
  const [token] = useState(() => Symbol('transcription-test'));
  const available = useAudioAvailable(token);
  const dictation = useSTT(token);
  // Set while a sample is wanted. Cancelling clears it, so a late or empty
  // answer to a cancelled sample is never shown as a result.
  const wanted = useRef(false);
  const [result, setResult] = useState<string>();
  const entry = useDictationEntry(record, !available);

  const { state, transcript } = dictation;
  const active = state === 'listening' || state === 'transcribing';
  const checking = entry.checking && !active;

  function record() {
    if (!activeSTT || !claimAudio(token)) return;
    wanted.current = true;
    dictation.startListening();
    // A provider that refuses at once never becomes active.
    if (activeSTT.state !== 'listening') releaseAudio(token);
  }
  function cancel() {
    wanted.current = false;
    entry.stopChecking();
    dictation.cancelListening();
  }

  useLayoutEffect(() => {
    if (active) return () => releaseAudio(token);
  }, [active, token]);
  const stopAtLimit = useEffectEvent(() => dictation.stopListening());
  useEffect(() => {
    if (state !== 'listening') return;
    const limit = setTimeout(stopAtLimit, SAMPLE_MS);
    return () => clearTimeout(limit);
  }, [state]);
  useEffect(() => {
    if (state === 'error') wanted.current = false;
    if (state !== 'idle' || !wanted.current) return;
    wanted.current = false;
    setResult(transcript);
  }, [state, transcript]);
  useEndWhenHidden(() => {
    if (active || checking) cancel();
  });

  function press() {
    if (state === 'listening') return dictation.stopListening();
    if (active || checking) return cancel();
    setResult(undefined);
    entry.closeSetup();
    entry.begin();
  }

  const recipient = activeSTT && speechRecipient(activeSTT, stationName);
  const problem =
    entry.setupOpen || (state === 'error' && entry.needsSetup)
      ? 'Speech isn’t ready. Finish setup above, then test again.'
      : dictation.errorMessage;
  return (
    <div className="voice-check content-stack">
      <PageRow
        label="Transcription"
        description={
          !available
            ? BUSY
            : !dictation.supported && !active
              ? dictation.unsupportedReason
              : `${recipient?.hears} Records up to ${SAMPLE_MS / 1000} seconds.`
        }
        notice={problem ? { tone: 'warning', text: problem, attempt: 1 } : null}
        control={
          <Button
            disabled={!active && !checking && !dictation.supported}
            onClick={press}
          >
            {state === 'listening'
              ? 'Stop and transcribe'
              : active || checking
                ? 'Cancel test'
                : 'Test transcription'}
          </Button>
        }
      />
      <div role="status">
        {state === 'listening' && 'Say a short sentence, then stop.'}
        {result !== undefined &&
          (result ? (
            <PageRow
              label="Recognized words"
              description={<span dir="auto">{result}</span>}
            />
          ) : (
            'No speech was recognized. Test the microphone, then speak again.'
          ))}
      </div>
      {(state === 'transcribing' || checking) && (
        <SkeletonBlock
          count={1}
          label={
            checking
              ? `Checking speech on ${stationName}`
              : `Transcribing with ${recipient?.name}`
          }
        />
      )}
    </div>
  );
}

/**
 * Two separate checks, so a silent microphone is told apart from a speech
 * service that cannot answer. Neither starts on its own, and neither reaches
 * a chat. A new service or Station remounts both, which ends what is running.
 */
export function VoiceDiagnostics() {
  const { dictationChoice, activeSTT, scope } = useVoiceProviderContext();
  if (microphoneNeedsSecureConnection())
    return (
      <SecureConnectionGate when>
        {(recovery) => (
          <PageRow
            label="Microphone tests need HTTPS"
            description={
              recovery?.description ??
              'Open Station over HTTPS, or on the computer that runs it.'
            }
            control={recovery?.action}
          />
        )}
      </SecureConnectionGate>
    );
  const choice = [dictationChoice, scope?.authorityKey].join('\n');
  return (
    <div>
      <MicrophoneCheck key={choice} />
      <TranscriptionCheck key={`${choice}\n${activeSTT?.id}`} />
    </div>
  );
}
