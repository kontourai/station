import {
  type ComponentProps,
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
import { IconButton } from '../IconButton';
import { InlineLink } from '../InlineLink';
import { AgentIcon } from '../icons/AgentIcon';
import { ArrowDownGlyph, ExpandGlyph, glyph } from '../icons/Glyph';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import { CallActivity, CallMeter } from './CallActivity';
import { useCallKeys } from './useCallKeys';
import { useCallPosition } from './useCallPosition';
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

export default function ChatVoiceCall(props: CallProps) {
  const { activeSTT, activeTTS } = useVoiceProviderContext();
  const [call, setCall] = useState<{
    input: typeof activeSTT;
    output: typeof activeTTS;
  }>();
  const close = useCallback(() => setCall(undefined), []);
  if (!call || call.input !== activeSTT || call.output !== activeTTS)
    return (
      <Button
        size="sm"
        onClick={() => setCall({ input: activeSTT, output: activeTTS })}
      >
        Talk
      </Button>
    );
  return <CallPanel {...props} close={close} />;
}

function CallPanel({
  agent,
  busy,
  blocked,
  messages,
  send,
  close,
  onActive,
}: CallProps & { close: () => void }) {
  const { activeSTT, activeTTS } = useVoiceProviderContext();
  const token = useRef(Symbol('voice-call')).current;
  const stt = useSTT(token);
  const tts = useTTS(agent.slug, token);
  const [phase, setPhase] = useState<Phase>('setup');
  const [meter] = useState(() => new CallMeter());
  const [auto, setAuto] = useState(false);
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const [turn, setTurn] = useState<AcceptedTurn>();
  const [compact, setCompact] = useState(false);
  const [started, setStarted] = useState<number>();
  const [elapsed, setElapsed] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  const position = useCallPosition(panel);
  useCallKeys(
    started !== undefined,
    () => {
      if (phase === 'paused' && allowed) listen();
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
  const allowed = !busy && !blocked && stt.supported && tts.supported;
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
    cancelInput();
    tts.cancel();
    setNotice(reason);
    setPhase('paused');
  }

  function listen() {
    if (!allowed || document.hidden)
      return pause('Finish the current chat action before speaking.');
    if (started === undefined) {
      if (!claimAudio(token)) return;
      setStarted(Date.now());
      onActive(true);
    }
    tts.cancel();
    setNotice('');
    setText('');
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
      if (unavailable)
        return pause('Chat changed. Resume when the composer is clear.');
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
      if (!reply) return;
      const answer =
        reply.contentParts
          ?.filter((part) => part.type === 'text')
          .map((part) => part.content)
          .join(' ') ?? reply.content;
      if (!answer.trim()) return;
      setTurn(undefined);
      setPhase('speaking');
      startedPlayback.current = false;
      try {
        tts.speak(answer.slice(0, 800));
      } catch {
        pause('Playback failed. Check your voice settings.');
      }
    },
  );
  useEffect(() => {
    if (!busy && phase === 'waiting' && turn) readReply(messages, turn);
  }, [messages, busy, turn, phase]);
  const finishPlayback = useEffectEvent((playing: boolean, error?: string) => {
    if (error) return pause(error);
    if (playing) startedPlayback.current = true;
    else if (startedPlayback.current) {
      startedPlayback.current = false;
      if (auto) listen();
      else pause();
    }
  });
  useEffect(() => {
    if (phase === 'speaking') finishPlayback(tts.speaking, tts.errorMessage);
  }, [phase, tts.speaking, tts.errorMessage]);

  const timeout = useEffectEvent((reason: string) => pause(reason));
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
            ? 30000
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
  }, [phase, busy, tts.speaking]);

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
    waiting: 'Waiting for reply',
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
    <Button variant="primary" disabled={!allowed} onClick={listen}>
      Resume
    </Button>
  );
  const canMute = ['listening', 'speaking', 'waiting'].includes(phase);
  if (compact)
    return (
      // Keep composer button styles on the wrapper, away from the floating call.
      <div>
        <section
          aria-label={title}
          className="chat-voice-call chat-voice-call--compact"
          data-phone={mobile || undefined}
          data-state={state}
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
      </div>
    );
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel={title}
      panelClassName="chat-voice-call"
      panelAttributes={{ 'data-state': state }}
      overlayClassName="chat-voice-overlay"
      panelStyle={mobile ? undefined : position.style}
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
      {phase === 'setup' && (
        <>
          <p>
            {activeSTT?.name ?? 'No input'} → {activeTTS?.name ?? 'No playback'}
          </p>
          <p>
            Speech services may process audio and replies online. Sent messages
            stay in this chat.
          </p>
          <label>
            <input
              type="checkbox"
              checked={auto}
              onChange={(event) => setAuto(event.target.checked)}
            />{' '}
            Send speech automatically and listen after replies
          </label>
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
      {!allowed && ['paused', 'setup', 'review'].includes(phase) && (
        <p>
          {blocked
            ? 'Clear the draft and finish any pending changes.'
            : busy
              ? 'Wait for this turn to finish.'
              : 'Choose available input and playback services in Voice settings.'}
        </p>
      )}
      <div className="chat-voice-call__controls">
        <ActionRow
          overflowLabel="More voice actions"
          primaryFirst
          primary={
            phase === 'setup' ? (
              <Button variant="primary" disabled={!allowed} onClick={listen}>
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
