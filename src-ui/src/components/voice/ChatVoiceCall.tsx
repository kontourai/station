import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  type ComponentProps,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { dismissOnEscape } from '../../hooks/useMenuFocus';
import { useSTT } from '../../hooks/useSTT';
import { useTTS } from '../../hooks/useTTS';
import type { CallInputOptions } from '../../providers/voice/voiceActivity';
import { claimAudio, releaseAudio } from '../../providers/voice/voicePlayback';
import type { ChatMessage } from '../../types';
import { sanitizeChatInput } from '../../utils/sanitizeChatInput';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { IconButton } from '../IconButton';
import { InlineLink } from '../InlineLink';
import { AgentIcon } from '../icons/AgentIcon';
import { ArrowDownGlyph, ExpandGlyph, glyph, TalkGlyph } from '../icons/Glyph';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import { ErrorState } from '../state/ErrorState';
import { CallActivity, CallMeter } from './CallActivity';
import {
  microphoneNeedsSecureConnection,
  SecureConnectionGate,
} from './secureConnection';
import { speechRecipient } from './speechRecipient';
import { useCallKeys } from './useCallKeys';
import { useCallPosition, useComposerClearance } from './useCallPosition';
import { useVoiceCallFold } from './voiceCallEntry';
import './ChatVoiceCall.css';

type AcceptedTurn = { sessionId: string; turnId: string };

interface CallProps {
  agent: ComponentProps<typeof AgentIcon>['agent'];
  busy: boolean;
  blocked: boolean;
  messages: readonly ChatMessage[];
  send: (
    text: string,
    signal: AbortSignal,
  ) => Promise<AcceptedTurn | undefined>;
  onActive: (active: boolean) => void;
}

type Phase =
  | 'setup'
  | 'listening'
  | 'review'
  | 'sending'
  | 'waiting'
  | 'speaking'
  | 'paused';
const HangUpGlyph = glyph(
  'M1 9C4 5 12 5 15 9v2l-3.5.5L11 9a10 10 0 0 0-6 0l-.5 2.5L1 11Z',
);
let endPrevious: (() => void) | undefined;

type Speech = ReturnType<typeof useVoiceProviderContext>;

/**
 * What this device still needs before any call can start, in one sentence.
 * A draft or a running turn is not here: those clear without leaving the chat.
 */
function callNeeds(
  input: Speech['activeSTT'],
  output: Speech['activeTTS'],
): string | undefined {
  if (!input || !output)
    return 'Choose available input and playback services in Voice settings.';
  if (!input.isSupported)
    return (
      input.unsupportedReason ?? `${input.name} cannot use this microphone.`
    );
  if (!output.isSupported)
    return `${output.name} cannot play replies ${currentDeviceNoun().location}.`;
  return undefined;
}

export default function ChatVoiceCall(props: CallProps) {
  const { activeSTT, activeTTS } = useVoiceProviderContext();
  const [call, setCall] = useState<{
    input: typeof activeSTT;
    output: typeof activeTTS;
  }>();
  const close = useCallback(() => setCall(undefined), []);
  const open = useCallback(
    () => setCall({ input: activeSTT, output: activeTTS }),
    [activeSTT, activeTTS],
  );
  // The composer Talk was pressed in: the call stands clear of it.
  const composer = useRef<HTMLElement | null>(null);
  const active =
    call !== undefined && call.input === activeSTT && call.output === activeTTS;
  // A phone composer lists Talk under its microphone instead of drawing it.
  const offer = useVoiceCallFold();
  const agentName = props.agent.name;
  const needs = callNeeds(activeSTT, activeTTS);
  useEffect(() => {
    if (!offer || active) return;
    offer({ agentName, needs, open });
    return () => offer(null);
  }, [offer, active, agentName, needs, open]);
  if (active) return <CallPanel {...props} close={close} composer={composer} />;
  if (offer) return null;
  // A composer tool like the ones beside it: the row draws its 44px square.
  return (
    <button
      type="button"
      className="chat-voice-call-open"
      aria-label={`Talk with ${agentName}`}
      title={`Speak with ${agentName} and hear replies`}
      onClick={(event) => {
        composer.current = event.currentTarget.closest<HTMLElement>(
          '[data-surface="composer"]',
        );
        open();
      }}
    >
      <TalkGlyph />
    </button>
  );
}

/** A reply the call may read aloud, by the turn that produced it. */
function answerKey(message: ChatMessage): string | undefined {
  return message.role === 'assistant' &&
    message.answerEligible === true &&
    !message.ephemeral &&
    message.turnId
    ? `${message.sessionId ?? ''}:${message.turnId}`
    : undefined;
}

function CallPanel({
  agent,
  busy,
  blocked,
  messages,
  send,
  close,
  onActive,
  composer,
}: CallProps & {
  close: () => void;
  composer: RefObject<HTMLElement | null>;
}) {
  const {
    activeSTT,
    activeTTS,
    stationName = 'this Station',
  } = useVoiceProviderContext();
  const token = useRef(Symbol('voice-call')).current;
  const stt = useSTT(token);
  const tts = useTTS(agent.slug, token);
  const [phase, setPhase] = useState<Phase>('setup');
  const [meter] = useState(() => new CallMeter());
  const [auto, setAuto] = useState(false);
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const [turn, setTurn] = useState<AcceptedTurn>();
  // Set while the call waits on a turn it did not send: the answers that
  // already existed, so only the one that turn produces is read aloud.
  const [heard, setHeard] = useState<ReadonlySet<string>>();
  const [compact, setCompact] = useState(false);
  const [started, setStarted] = useState<number>();
  const [elapsed, setElapsed] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  const position = useCallPosition(panel);
  const lift = useComposerClearance(composer, !mobile);
  useCallKeys(
    started !== undefined,
    () => {
      if (phase === 'paused' && ready) begin();
      else if (
        phase === 'listening' ||
        phase === 'speaking' ||
        phase === 'waiting'
      )
        pause();
    },
    close,
  );
  const seenListening = useRef(false);
  const startedPlayback = useRef(false);
  const listenAfterPlayback = useRef(false);
  const needs = callNeeds(activeSTT, activeTTS);
  const microphoneMissing = activeSTT?.isSupported === false;
  // A call may start or resume during a running turn: it waits for that
  // reply. Listening and sending need the turn over, because a message sent
  // into a running turn is steered or queued and comes back with no turn of
  // its own to read the reply from.
  const ready = !blocked && stt.supported && tts.supported;
  const allowed = ready && !busy;
  const cancelInput = stt.cancelListening;
  const release = useEffectEvent(() => {
    pending.current?.abort();
    releaseAudio(token);
    if (started !== undefined) {
      cancelInput();
      tts.cancel();
      onActive(false);
    }
  });
  useEffect(() => {
    endPrevious?.();
    endPrevious = close;
    const hide = () => {
      if (document.hidden) close();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', close);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', close);
      if (endPrevious === close) endPrevious = undefined;
      release();
    };
  }, [close]);
  useEffect(() => {
    if (started === undefined) return;
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [started]);

  function pause(reason = '') {
    position.reset();
    seenListening.current = false;
    startedPlayback.current = false;
    listenAfterPlayback.current = false;
    setHeard(undefined);
    cancelInput();
    tts.cancel();
    setNotice(reason);
    setPhase('paused');
  }

  /** Take the one audio owner's place. False when another call holds it. */
  function claim() {
    if (started !== undefined) return true;
    if (!claimAudio(token)) return false;
    setStarted(Date.now());
    onActive(true);
    return true;
  }

  function begin() {
    if (busy) join();
    else listen();
  }

  /** Wait for the running turn's reply, read it, then listen. */
  function join() {
    if (!ready || document.hidden)
      return pause('Finish the current chat action before speaking.');
    if (!claim()) return;
    tts.cancel();
    setNotice('');
    setText('');
    setTurn(undefined);
    setHeard(new Set(messages.flatMap((message) => answerKey(message) ?? [])));
    setPhase('waiting');
  }

  function listen() {
    if (!allowed || document.hidden)
      return pause('Finish the current chat action before speaking.');
    if (!claim()) return;
    tts.cancel();
    setNotice('');
    setText('');
    setHeard(undefined);
    seenListening.current = false;
    setPhase('listening');
    try {
      meter.report(false);
      const options: CallInputOptions = {
        continuous: false,
        onActivity: meter.report,
      };
      stt.startListening(options);
    } catch {
      pause('The microphone could not start. Check the input service.');
    }
  }

  async function submit(words: string) {
    if (pending.current || !allowed || document.hidden) return;
    const controller = new AbortController();
    pending.current = controller;
    setPhase('sending');
    let id: AcceptedTurn | undefined;
    try {
      id = await send(words, controller.signal);
    } catch {
      // The chat owns refusal, retry and uncertain delivery.
    } finally {
      pending.current = null;
    }
    if (controller.signal.aborted) return;
    if (!id)
      return pause(
        'Send not confirmed. Check the chat before repeating yourself.',
      );
    setTurn(id);
    setPhase('waiting');
  }

  const receive = useEffectEvent(
    (state: typeof stt.state, transcript: string, unavailable: boolean) => {
      if (unavailable) return pause('The chat changed. Resume to continue.');
      if (state === 'error')
        return pause(stt.errorMessage ?? 'Couldn’t hear you. Try again.');
      if (state !== 'idle') {
        seenListening.current = true;
        return;
      }
      if (!seenListening.current) return;
      seenListening.current = false;
      const words = transcript.trim();
      if (!words) return pause('No speech detected.');
      if (
        sanitizeChatInput(words) !== words ||
        words.startsWith('/') ||
        words.includes('@[')
      )
        return pause('Use the composer for commands and mentions.');
      if (auto) {
        void submit(words);
        return;
      }
      position.reset();
      setCompact(false);
      setText(words);
      setPhase('review');
    },
  );
  useEffect(() => {
    if (phase === 'listening')
      receive(stt.state, stt.transcript, blocked || busy);
  }, [phase, stt.state, stt.transcript, blocked, busy]);

  /** False when the message has no words to read. */
  function readAloud(reply: ChatMessage) {
    const answer =
      reply.contentParts
        ?.filter((part) => part.type === 'text')
        .map((part) => part.content)
        .join(' ') ?? reply.content;
    if (!answer.trim()) return false;
    setTurn(undefined);
    setPhase('speaking');
    startedPlayback.current = false;
    try {
      tts.speak(answer.slice(0, 800));
    } catch {
      pause('Playback failed. Check your voice settings.');
    }
    return true;
  }

  const readReply = useEffectEvent(
    (items: readonly ChatMessage[], id: AcceptedTurn) => {
      const reply = [...items]
        .reverse()
        .find(
          (message) =>
            message.turnId === id.turnId &&
            message.sessionId === id.sessionId &&
            message.answerEligible === true &&
            message.role === 'assistant' &&
            !message.ephemeral,
        );
      if (reply) readAloud(reply);
    },
  );
  useEffect(() => {
    if (!busy && phase === 'waiting' && turn) readReply(messages, turn);
  }, [messages, busy, turn, phase]);
  // The turn the call joined has ended: read the answer it produced. One
  // that ended without an answer is left to the short wait below.
  const readJoined = useEffectEvent(
    (items: readonly ChatMessage[], known: ReadonlySet<string>) => {
      const reply = [...items].reverse().find((message) => {
        const key = answerKey(message);
        return key !== undefined && !known.has(key);
      });
      if (!reply) return;
      listenAfterPlayback.current = true;
      if (readAloud(reply)) setHeard(undefined);
      else listenAfterPlayback.current = false;
    },
  );
  useEffect(() => {
    if (!busy && phase === 'waiting' && heard) readJoined(messages, heard);
  }, [messages, busy, heard, phase]);
  const finishPlayback = useEffectEvent((playing: boolean, error?: string) => {
    if (error) return pause(error);
    if (playing) startedPlayback.current = true;
    else if (startedPlayback.current) {
      startedPlayback.current = false;
      // A call that joined a running turn was started to talk: it listens
      // once that reply has been read.
      if (auto || listenAfterPlayback.current) {
        listenAfterPlayback.current = false;
        listen();
      } else pause();
    }
  });
  useEffect(() => {
    if (phase === 'speaking') finishPlayback(tts.speaking, tts.errorMessage);
  }, [phase, tts.speaking, tts.errorMessage]);

  const timeout = useEffectEvent((reason: string) => {
    // The joined turn ended with nothing to read (stopped, or it failed):
    // the call was started to talk, so it listens.
    if (phase === 'waiting' && heard) listen();
    else pause(reason);
  });
  useEffect(() => {
    if (phase === 'waiting' && busy) return;
    const limit =
      phase === 'speaking'
        ? tts.speaking
          ? 180000
          : 5000
        : phase === 'listening'
          ? 120000
          : phase === 'waiting'
            ? heard
              ? 3000
              : 30000
            : 0;
    if (!limit) return;
    const timer = setTimeout(
      () =>
        timeout(
          phase === 'speaking'
            ? 'Playback did not finish. Check your voice settings.'
            : phase === 'waiting'
              ? 'No reply available. Check the chat.'
              : 'Microphone paused after two minutes.',
        ),
      limit,
    );
    return () => clearTimeout(timer);
  }, [phase, busy, heard, tts.speaking]);

  const state =
    phase === 'listening' && stt.state === 'transcribing'
      ? 'transcribing'
      : phase;
  const label = {
    setup: 'Voice conversation',
    listening: 'Listening',
    transcribing: 'Transcribing',
    review: 'Review message',
    sending: 'Sending',
    waiting: heard ? 'Waiting for this reply' : 'Waiting for reply',
    speaking: 'Speaking',
    paused: 'Muted',
  }[state];
  const title = `Voice with ${agent.name}`;
  const hangup = (
    <IconButton
      aria-label="End call"
      className="chat-voice-call__end"
      onClick={close}
    >
      <HangUpGlyph />
    </IconButton>
  );
  const signal = <CallActivity state={state} meter={meter} compact={compact} />;
  const identity = (
    <div
      className="chat-voice-call__identity"
      {...(mobile || compact ? {} : position.handle)}
    >
      <AgentIcon agent={agent} size={compact ? 28 : 40} />
      <div className="chat-voice-call__name">
        <strong title={agent.name}>{agent.name}</strong>
        <div className="chat-voice-call__status">
          <TalkGlyph />
          <span role="status">{label}</span>
          {compact && signal}
        </div>
      </div>
    </div>
  );
  const mute = (
    <Button title="Mute (Ctrl or Command + Shift + M)" onClick={() => pause()}>
      Mute
    </Button>
  );
  const resume = (
    <Button variant="primary" disabled={!ready} onClick={begin}>
      Resume
    </Button>
  );
  const canMute = ['listening', 'speaking', 'waiting'].includes(phase);
  if (compact)
    return (
      // Outside the composer, like the full call: its button reset stripped
      // the strip's padding and borders, and a wrapper left here held an
      // empty 44px place in the composer row.
      <ResponsiveDialogSurface anchored>
        <section
          aria-label={title}
          className="chat-voice-call chat-voice-call--compact"
          data-phone={mobile || undefined}
          data-state={state}
          style={lift}
          onKeyDown={(event) => dismissOnEscape(event, close)}
        >
          <div className="chat-voice-call__row">
            {identity}
            <IconButton aria-label="Expand" onClick={() => setCompact(false)}>
              <ExpandGlyph />
            </IconButton>
            <ActionRow
              overflowLabel="More call controls"
              primary={hangup}
              secondary={canMute ? mute : phase === 'paused' ? resume : null}
            />
          </div>
          {notice && <p role="status">{notice}</p>}
        </section>
      </ResponsiveDialogSurface>
    );
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel={title}
      panelClassName="chat-voice-call"
      panelAttributes={{ 'data-state': state }}
      overlayClassName="chat-voice-overlay"
      panelStyle={mobile ? undefined : { ...lift, ...position.style }}
      panelRef={panel}
      historyMode="none"
      dismissOnBackdrop={false}
      sheetGesture={false}
      onClose={close}
    >
      <div className="chat-voice-call__row">
        {identity}
        {started === undefined ? (
          <Button onClick={close}>Cancel</Button>
        ) : (
          <>
            <span className="chat-voice-call__time">
              {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
            </span>
            {phase !== 'review' && (
              <IconButton
                aria-label="Minimize"
                onClick={() => {
                  position.reset();
                  setCompact(true);
                }}
              >
                <ArrowDownGlyph />
              </IconButton>
            )}
          </>
        )}
      </div>
      {signal}
      {phase === 'setup' && !needs && (
        <>
          <p>
            {activeSTT && speechRecipient(activeSTT, stationName).hears}{' '}
            {activeTTS && speechRecipient(activeTTS, stationName).reads}
          </p>
          <p>Sent messages stay in this chat.</p>
          <Checkbox checked={auto} onChange={setAuto}>
            Send speech automatically and listen after replies
          </Checkbox>
          <InlineLink to="/settings?view=voice&highlight=speech-to-text">
            Voice settings
          </InlineLink>
        </>
      )}
      {phase === 'review' && (
        <section
          className="chat-voice-call__words"
          aria-label="Transcript"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users must be able to scroll the full transcript before sending.
          tabIndex={0}
        >
          {text}
        </section>
      )}
      {phase === 'listening' && stt.transcript && (
        <p className="chat-voice-call__words">{stt.transcript}</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {needs && ['paused', 'setup', 'review'].includes(phase) ? (
        // Asked before the chat's own state: nothing there can supply it.
        <SecureConnectionGate when={microphoneMissing} onNavigate={close}>
          {(recovery) => (
            <ErrorState
              className="chat-voice-call__needs"
              variant="compact"
              title="Talk can't start"
              description={recovery?.description ?? needs}
              action={
                // Voice settings cannot change how this page was reached.
                recovery?.action ??
                (microphoneMissing &&
                microphoneNeedsSecureConnection() ? undefined : (
                  <InlineLink to="/settings?view=voice&highlight=speech-to-text">
                    Voice settings
                  </InlineLink>
                ))
              }
            />
          )}
        </SecureConnectionGate>
      ) : (
        ['paused', 'setup', 'review'].includes(phase) &&
        (blocked ? (
          <p>Finish the pending approval or change in this chat first.</p>
        ) : busy ? (
          <p>
            {phase === 'review'
              ? 'Wait for this turn to finish.'
              : 'A reply is on its way. The call reads it, then listens.'}
          </p>
        ) : (
          !ready && (
            <p>{stt.unsupportedReason ?? 'Finish the other call first.'}</p>
          )
        ))
      )}
      <div className="chat-voice-call__controls">
        <ActionRow
          overflowLabel="More voice actions"
          primaryFirst
          primary={
            phase === 'setup' ? (
              <Button variant="primary" disabled={!ready} onClick={begin}>
                Start call
              </Button>
            ) : phase === 'listening' && stt.state === 'listening' ? (
              <Button variant="primary" onClick={() => stt.stopListening()}>
                Done speaking
              </Button>
            ) : phase === 'review' ? (
              <Button
                variant="primary"
                disabled={!allowed}
                onClick={() => void submit(text)}
              >
                Send message
              </Button>
            ) : phase === 'paused' ? (
              resume
            ) : phase === 'speaking' ? (
              <Button variant="primary" onClick={listen}>
                Interrupt
              </Button>
            ) : null
          }
          secondary={
            phase === 'review' ? (
              <Button disabled={!allowed} onClick={listen}>
                Try again
              </Button>
            ) : canMute ? (
              mute
            ) : null
          }
        />
        {started !== undefined && hangup}
      </div>
    </ResponsiveDialogSurface>
  );
}
