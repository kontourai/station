import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import type { FileIntakeScope } from '../../lib/conversation-file-intake';
import { describeStationFailure } from '../../utils/stationFailure';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import {
  MicGlyph,
  PauseGlyph,
  PlayGlyph,
  SendGlyph,
  SparkleGlyph,
} from '../icons/Glyph';
import { ErrorState } from '../state';
import { type Point, readGuide } from './frames';
import { sendToChat, useLiveChat } from './LiveChatPort';
import { watchView } from './live-frames';
import { useLiveVoice } from './useLiveVoice';
import VisualAssistance from './VisualAssistance';
import { askAboutFrames } from './visual-request';
import './LiveConversation.css';

interface Props {
  apiBase: string;
  projectSlug?: string | null;
  label: string;
  canvas: RefObject<HTMLCanvasElement | null>;
  subscribe: (fn: () => void) => () => void;
  onPoint: (point?: Point) => void;
  onClose: () => void;
}
type Source = Props & { scope: FileIntakeScope };
type Port = ReturnType<typeof useLiveChat>;
let endPrevious: (() => void) | undefined;

export default function LiveConversation(props: Props) {
  const current = useHostRequestAuthorityScope();
  const [scope] = useState(current);
  const valid =
    scope &&
    current?.authorityKey === scope.authorityKey &&
    scope.apiBase === props.apiBase &&
    scope.isCurrent();
  const { onClose } = props;
  useEffect(() => {
    if (!valid) {
      onClose();
      return;
    }
    endPrevious?.();
    endPrevious = onClose;
    const hide = () => {
      if (document.hidden) onClose();
    };
    window.addEventListener('pagehide', onClose);
    document.addEventListener('visibilitychange', hide);
    return () => {
      if (endPrevious === onClose) endPrevious = undefined;
      window.removeEventListener('pagehide', onClose);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [valid, onClose]);
  return valid ? <Choose {...props} scope={scope} /> : null;
}

function Choose(props: Source) {
  const { scope, projectSlug, label, onClose } = props;
  const chat = useLiveChat(scope, projectSlug);
  const { activeSTT, activeTTS } = useVoiceProviderContext();
  const [session, setSession] = useState<{
    port: Port;
    mic: typeof activeSTT;
    speaker: typeof activeTTS;
  }>();
  const [snapshot, setSnapshot] = useState(false);
  const [selected, select] = useState<Port>();
  const changed =
    session &&
    ((session.port && session.port !== chat) ||
      session.mic !== activeSTT ||
      session.speaker !== activeTTS);
  useEffect(() => {
    if (changed) onClose();
  }, [changed, onClose]);
  if (changed) return null;
  if (snapshot) return <VisualAssistance {...props} />;
  if (session) return <Conversation {...props} port={session.port} />;
  const target = selected === chat ? chat : undefined;
  return (
    <section className="view-talk" aria-label="Share live view">
      <strong className="view-talk__title">
        <SparkleGlyph />
        {label}
      </strong>
      <p>
        {target
          ? 'Chat saves up to 4 pictures per message. Agents can use tools.'
          : 'Station sees up to 4 pictures per question. You stay in control.'}{' '}
        Charges may apply.
      </p>
      {chat && (
        <label>
          <input
            type="checkbox"
            checked={!!target}
            onChange={(event) =>
              select(event.target.checked ? chat : undefined)
            }
          />{' '}
          Use the open chat with {chat.current.agent}
        </label>
      )}
      <ActionRow
        overflowLabel="More ways to ask"
        secondary={<Button onClick={onClose}>Cancel</Button>}
        primary={
          <Button
            variant="primary"
            onClick={() =>
              setSession({ port: target, mic: activeSTT, speaker: activeTTS })
            }
          >
            Share live view
          </Button>
        }
        overflow={[
          {
            key: 'snapshot',
            label: 'Review a snapshot',
            onSelect: () => setSnapshot(true),
          },
        ]}
      />
    </section>
  );
}

interface Exchange {
  question: string;
  answer: string;
}
function Conversation({
  scope,
  canvas,
  subscribe,
  projectSlug,
  port,
  onPoint,
  onClose,
}: Source & { port: Port }) {
  const [paused, setPaused] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<Exchange[]>([]);
  const [stale, setStale] = useState(false);
  const [auto, setAuto] = useState(false);
  const [confirmVoice, setConfirmVoice] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const watch = useRef<ReturnType<typeof watchView> | undefined>(undefined);
  const pending = useRef<AbortController | undefined>(undefined);
  const pointed = useRef(false);
  const voice = useLiveVoice(
    (words, automatic) => {
      if (words.length > 4000) {
        silence();
        setError('Ask a shorter question.');
        return;
      }
      if (automatic) void submit(words, true);
      else setText(words);
    },
    (message) => {
      setAuto(false);
      setError(message);
    },
    () => pause(),
    port?.current.agentSlug,
  );
  function silence() {
    voice.mute();
    setAuto(false);
    setConfirmVoice(false);
  }
  function clearPoint() {
    pointed.current = false;
    onPoint();
  }
  function pause() {
    pending.current?.abort();
    pending.current = undefined;
    silence();
    setBusy(false);
    setPaused(true);
    clearPoint();
    setStale(false);
    setError('');
  }
  const failCapture = useEffectEvent(() => {
    pause();
    setError('Could not read this view. Resume when it is visible.');
  });
  useLayoutEffect(() => {
    if (paused || !canvas.current) return;
    const source = watchView(
      canvas.current,
      subscribe,
      () => {
        if (pointed.current) {
          pointed.current = false;
          onPoint();
          setStale(true);
        }
      },
      failCapture,
    );
    watch.current = source;
    return () => {
      watch.current = undefined;
      source.stop();
      pending.current?.abort();
      onPoint();
    };
  }, [canvas, paused, subscribe, onPoint]);

  async function submit(input: string, spoken = false) {
    const question = input.trim();
    if (
      !question ||
      !watch.current ||
      pending.current ||
      document.hidden ||
      !scope.isCurrent()
    )
      return;
    const request = new AbortController();
    pending.current = request;
    clearPoint();
    setStale(false);
    setExpanded(false);
    setError('');
    setBusy(true);
    setText(question);
    const current = () =>
      !request.signal.aborted && scope.isCurrent() && !document.hidden;
    try {
      const frames = watch.current.sample();
      const last = frames.at(-1)!;
      const result = port
        ? readGuide(
            await sendToChat(
              port,
              scope,
              projectSlug,
              question,
              frames,
              request.signal,
            ),
          )
        : await askAboutFrames(
            scope,
            'Guide',
            [
              ...history.slice(-3).map((item) =>
                JSON.stringify({
                  question: item.question,
                  answer: item.answer.slice(0, 1000),
                }),
              ),
              'Pictures, milliseconds before the latest: ' +
                frames.map((frame) => last.at - frame.at).join(', '),
              question,
            ].join('\n'),
            frames,
            request.signal,
          );
      if (!current()) return;
      if (result.point) {
        if (watch.current?.sample().at(-1)?.url === last.url) {
          pointed.current = true;
          onPoint(result.point);
        } else setStale(true);
      }
      setHistory((items) => [
        ...items.slice(-5),
        { question, answer: result.text },
      ]);
      setText('');
      if (spoken) voice.speak(result.text);
    } catch (cause) {
      if (current()) {
        silence();
        setError(describeStationFailure(cause).body);
      }
    } finally {
      if (pending.current === request) {
        pending.current = undefined;
        setBusy(false);
      }
    }
  }
  const last = history.at(-1);
  const status = paused
    ? 'Paused'
    : voice.listening
      ? voice.transcribing
        ? 'Transcribing'
        : 'Listening'
      : busy
        ? 'Waiting'
        : voice.reading
          ? 'Speaking'
          : 'Sharing';
  const title = port ? port.current.agent : 'Station';
  return (
    <section
      className="view-talk"
      aria-label="Live conversation"
      data-paused={paused || undefined}
    >
      <div className="view-talk__bar">
        <span role="status" title={title}>
          <strong>{status}</strong> · {title}
        </span>
        <ActionRow
          overflowLabel="Conversation options"
          secondary={
            <Button
              size="sm"
              onClick={
                paused
                  ? () => {
                      setError('');
                      setPaused(false);
                    }
                  : pause
              }
            >
              {paused ? <PlayGlyph /> : <PauseGlyph />}
              {paused ? 'Resume' : 'Pause'}
            </Button>
          }
          primary={
            <Button size="sm" onClick={onClose}>
              End
            </Button>
          }
          overflow={
            paused
              ? []
              : [
                  ...(last &&
                  voice.playback &&
                  !voice.reading &&
                  !voice.listening &&
                  !busy
                    ? [
                        {
                          key: 'read',
                          label: 'Read aloud',
                          onSelect: () => voice.speak(last.answer),
                        },
                      ]
                    : []),
                  ...(last
                    ? [
                        {
                          key: 'history',
                          label: expanded ? 'Hide history' : 'Recent questions',
                          onSelect: () => setExpanded(!expanded),
                        },
                      ]
                    : []),
                ]
          }
        />
      </div>
      {!paused && (
        <>
          {last && !confirmVoice && (
            <div className="view-talk__answers" aria-live="polite">
              {(expanded ? history : [last]).map((item, i) => (
                <div key={i}>
                  {expanded && <strong>{item.question}</strong>}
                  <p>{item.answer}</p>
                </div>
              ))}
              {stale && <p>View changed. Ask for a new pointer.</p>}
            </div>
          )}
          {confirmVoice ? (
            <>
              <p>
                Auto-send speech and pictures to {title} after each pause?
                Replies play aloud.
              </p>
              <ActionRow
                overflowLabel="Voice options"
                secondary={<Button onClick={silence}>Cancel</Button>}
                primary={
                  <Button
                    variant="primary"
                    onClick={() => {
                      setError('');
                      setConfirmVoice(false);
                      setAuto(true);
                      voice.listen(true);
                    }}
                  >
                    Start listening
                  </Button>
                }
              />
            </>
          ) : voice.listening || voice.reading ? (
            <div className="view-talk__input">
              <span>
                {voice.reading
                  ? 'Reading reply'
                  : auto
                    ? 'Auto-send on'
                    : 'Speak, then review'}
              </span>
              <Button onClick={silence}>
                {voice.reading ? 'Stop reading' : 'Mute'}
              </Button>
              {voice.listening && !voice.transcribing && (
                <Button variant="primary" onClick={voice.done}>
                  {auto ? 'Send now' : 'Done'}
                </Button>
              )}
            </div>
          ) : (
            <form
              className="view-talk__input"
              onSubmit={(event) => {
                event.preventDefault();
                void submit(text);
              }}
            >
              <input
                className="control control--input"
                aria-label="Question about live view"
                placeholder="Ask a question…"
                maxLength={4000}
                disabled={busy}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              {voice.supported && !text && (
                <Button
                  aria-label="Speak a question"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    voice.listen();
                  }}
                >
                  <MicGlyph />
                </Button>
              )}
              {voice.handsFree && !text ? (
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => setConfirmVoice(true)}
                >
                  Hands-free
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy || !text.trim()}
                >
                  <SendGlyph />
                  {port ? 'Send' : 'Ask'}
                </Button>
              )}
            </form>
          )}
        </>
      )}
      {error && <ErrorState variant="compact" title={error} />}
    </section>
  );
}
