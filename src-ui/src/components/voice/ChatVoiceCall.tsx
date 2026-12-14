import {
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
import { claimAudio, releaseAudio } from '../../providers/voice/voicePlayback';
import type { ChatMessage } from '../../types';
import { sanitizeChatInput } from '../../utils/sanitizeChatInput';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { InlineLink } from '../InlineLink';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import { useCallKeys } from './useCallKeys';
import { useCallPosition } from './useCallPosition';
import './ChatVoiceCall.css';

type AcceptedTurn = { sessionId: string; turnId: string };

interface CallProps {
  agent: string;
  agentSlug?: string;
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
  agentSlug,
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
  const tts = useTTS(agentSlug, token);
  const [phase, setPhase] = useState<Phase>('setup');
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
      stt.startListening({ continuous: false });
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

  const label = {
    setup: 'Voice conversation',
    listening: stt.state === 'transcribing' ? 'Transcribing' : 'Listening',
    review: 'Review message',
    sending: 'Sending',
    waiting: 'Waiting for reply',
    speaking: 'Speaking',
    paused: 'Muted',
  }[phase];
  const title = `Voice with ${agent}`;
  const hangup = (
    <Button onClick={close}>
      {started !== undefined ? 'End call' : 'Cancel'}
    </Button>
  );
  const mute = (
    <Button title="Mute (Ctrl or Command + Shift + M)" onClick={() => pause()}>
      Mute
    </Button>
  );
  const resume = (
    <Button disabled={!allowed} onClick={listen}>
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
          onKeyDown={(event) => dismissOnEscape(event, close)}
        >
          <div className="chat-voice-call__row">
            <strong>{agent}</strong>
            <span role="status">{label}</span>
            <Button onClick={() => setCompact(false)}>Expand</Button>
          </div>
          {notice && <p role="status">{notice}</p>}
          <ActionRow
            overflowLabel="More call controls"
            primary={hangup}
            secondary={canMute ? mute : phase === 'paused' ? resume : null}
          />
        </section>
      </div>
    );
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel={title}
      panelClassName="chat-voice-call"
      overlayClassName="chat-voice-overlay"
      panelStyle={mobile ? undefined : position.style}
      panelRef={panel}
      historyMode="none"
      dismissOnBackdrop={false}
      sheetGesture={false}
      onClose={close}
    >
      <div className="chat-voice-call__row">
        <strong
          className="chat-voice-call__handle"
          {...(mobile ? {} : position.handle)}
        >
          {agent}
        </strong>
        {started !== undefined && phase !== 'review' && (
          <Button
            onClick={() => {
              position.reset();
              setCompact(true);
            }}
          >
            Minimize
          </Button>
        )}
        {hangup}
      </div>
      <div className="chat-voice-call__row">
        <span role="status">{label}</span>
        {started !== undefined && (
          <span>
            {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
          </span>
        )}
      </div>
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
      {phase === 'review' && <p>{text}</p>}
      {phase === 'listening' && !compact && stt.transcript && (
        <p>{stt.transcript}</p>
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
            <Button onClick={listen}>Interrupt</Button>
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
    </ResponsiveDialogSurface>
  );
}
