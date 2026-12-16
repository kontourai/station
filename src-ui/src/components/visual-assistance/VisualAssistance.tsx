import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { activeChatsStore } from '../../contexts/active-chats-store';
import {
  navigationStore,
  useNavigationActions,
} from '../../contexts/NavigationContext';
import { useTTS } from '../../hooks/useTTS';
import {
  type FileIntakeScope,
  requestConversationFileIntake,
} from '../../lib/conversation-file-intake';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { ErrorState } from '../state';
import { surfaceDraftTarget } from './draft-target';
import { imageFile, type Point, type readGuide } from './frames';
import { ScreenReview } from './ScreenReview';
import { useNarration } from './useNarration';
import { useVisualCapture } from './useVisualCapture';
import { askAboutFrames } from './visual-request';
import './VisualAssistance.css';

interface Props {
  apiBase: string;
  sessionId?: string;
  projectSlug?: string | null;
  canvas?: RefObject<HTMLCanvasElement | null>;
  label?: string;
  onClose: () => void;
}
type Mode = 'Ask' | 'Guide' | 'Draft';

export default function VisualAssistance(props: Props) {
  const current = useHostRequestAuthorityScope();
  const [scope] = useState(current);
  const valid =
    scope &&
    scope.apiBase === props.apiBase &&
    current?.authorityKey === scope.authorityKey &&
    scope.isCurrent();
  useEffect(() => {
    if (!valid) props.onClose();
  }, [valid, props.onClose]);
  return valid ? <Review {...props} scope={scope} /> : null;
}

function Review({
  canvas,
  projectSlug,
  label,
  scope,
  onClose,
  sessionId,
}: Props & { scope: FileIntakeScope }) {
  const navigation = useNavigationActions();
  const hostDraftTarget = () =>
    surfaceDraftTarget(
      activeChatsStore.getSnapshot(),
      navigationStore.getSnapshot().activeChat,
      projectSlug,
    );
  const [target] = useState(() => sessionId ?? hostDraftTarget());
  const targetTitle = target
    ? activeChatsStore.getSnapshot()[target]?.title
    : undefined;
  const [mode, setMode] = useState<Mode>('Ask');
  const [text, setText] = useState('');
  const [point, setPoint] = useState<Point>();
  const [answer, setAnswer] = useState<ReturnType<typeof readGuide>>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const reading = useRef(false);
  const pendingRequest = useRef<AbortController | undefined>(undefined);
  const alive = useRef(true);
  const tts = useTTS();

  const reset = () => {
    setAnswer(undefined);
    setError('');
    if (reading.current) tts.cancel();
    reading.current = false;
  };
  const {
    frames,
    last,
    video,
    sharing,
    choosing,
    sample,
    stopSharing,
    share,
    open,
    remove,
  } = useVisualCapture(
    canvas,
    scope,
    () => {
      setPoint(undefined);
      reset();
    },
    setError,
  );
  const speech = useNarration((words) => {
    if (!words)
      return setError('No speech detected. Try again or type a question.');
    switch (words.toLowerCase().replace(/[.!?]$/, '')) {
      case 'clear point':
        setPoint(undefined);
        return;
      case 'retake':
        sample(true);
        return;
      case 'stop sharing':
        stopSharing();
        return;
      case 'ask mode':
        setMode('Ask');
        return;
      case 'guide mode':
        setMode('Guide');
        return;
      case 'draft mode':
      case 'act mode':
        setMode('Draft');
        return;
      default:
        setText((old) => [old, words].filter(Boolean).join(' ').slice(0, 4000));
    }
  }, sample);
  const dismiss = useEffectEvent(onClose);
  const hide = useEffectEvent(() => {
    if (document.hidden && (last || sharing || speech.recording || pending))
      onClose();
  });
  const silence = useEffectEvent(() => {
    if (reading.current) tts.cancel();
  });
  useEffect(() => {
    alive.current = true;
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', dismiss);
    return () => {
      alive.current = false;
      pendingRequest.current?.abort();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', dismiss);
      silence();
    };
  }, []);
  const locked = choosing || pending || speech.recording;
  async function submit() {
    if (locked || !scope.isCurrent() || !last || !text.trim()) return;
    if (
      mode === 'Draft' &&
      (text.includes('[SYSTEM_EVENT]') || text.includes('@['))
    )
      return setError('Remove system markers and mentions before continuing.');
    stopSharing();
    reset();
    const started = performance.now();
    const controller = new AbortController();
    pendingRequest.current = controller;
    const current = () =>
      alive.current && scope.isCurrent() && !controller.signal.aborted;
    setPending(true);
    const prompt = [
      text.trim(),
      point &&
        `Marked point on last image: ${point.x}% from left, ${point.y}% from top.`,
      frames.length > 1 &&
        `Images in order (ms): ${frames.map((frame) => frame.at - frames[0]!.at).join(', ')}.`,
    ]
      .filter(Boolean)
      .join('\n');
    try {
      if (mode === 'Draft') {
        if (!target) throw new Error('Open a chat before adding work.');
        const isCurrent = () =>
          current() &&
          (sessionId !== undefined || hostDraftTarget() === target);
        await requestConversationFileIntake(
          { ...scope, isCurrent },
          target,
          frames.map(imageFile),
          () => showChatPageOrDock(() => navigation.setDockState(true)),
          { stagingScope: scope, draftText: `Screen request: ${prompt}` },
        );
        if (current()) {
          performance.measure('station.visual.draft', { start: started });
          onClose();
        }
        return;
      }
      const result = await askAboutFrames(
        scope,
        mode,
        prompt,
        frames,
        controller.signal,
      );
      if (!current()) return;
      setAnswer(result);
      performance.measure('station.visual.answer', { start: started });
    } catch (cause) {
      if (current())
        setError(
          mode === 'Draft'
            ? 'Check that this chat accepts pictures and has room for the draft.'
            : describeStationFailure(cause).body,
        );
    } finally {
      if (current()) setPending(false);
    }
  }

  return (
    <Dialog
      open
      title="Ask about a screen"
      closeLabel="Close visual assistance"
      subtitle={answer ? undefined : label}
      onClose={onClose}
      footer={
        answer ? (
          <>
            <Button onClick={reset}>Edit question</Button>
            {target && (
              <Button
                variant="primary"
                onClick={() => {
                  reset();
                  if (answer.point) setPoint(answer.point);
                  setMode('Draft');
                }}
              >
                Draft a request
              </Button>
            )}
          </>
        ) : !last ? undefined : pending ? (
          <Button onClick={onClose}>Cancel</Button>
        ) : (
          <Button
            variant="primary"
            disabled={
              locked || !last || !text.trim() || (mode === 'Draft' && !target)
            }
            onClick={submit}
          >
            {mode === 'Draft'
              ? 'Add to draft'
              : mode === 'Guide'
                ? 'Show me'
                : 'Get answer'}
          </Button>
        )
      }
    >
      <div className="visual-assist content-stack">
        {!last && !canvas && !sharing && (
          <p>
            Choose a picture to ask a question, find a control or draft a
            request.
          </p>
        )}
        {!answer && !canvas && !sharing && (
          <div className="visual-assist__row">
            {typeof navigator.mediaDevices?.getDisplayMedia === 'function' && (
              <Button disabled={locked} onClick={share}>
                Share a window
              </Button>
            )}
            <Button
              disabled={locked}
              variant={last ? 'ghost' : 'primary'}
              onClick={() => filePicker.current?.click()}
            >
              {last ? 'Change picture' : 'Choose picture'}
            </Button>
            <input
              hidden
              aria-label="Open picture"
              ref={filePicker}
              type="file"
              accept="image/jpeg,image/png"
              disabled={locked}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void open(file);
                event.target.value = '';
              }}
            />
          </div>
        )}
        {sharing && (
          <>
            <video
              muted
              autoPlay
              playsInline
              ref={video}
              className="visual-assist__source"
              aria-label="Shared window"
              onPlaying={() => {
                if (!last) sample(true);
              }}
            />
            <Button onClick={stopSharing}>Stop sharing</Button>
          </>
        )}
        {answer && <strong>{text}</strong>}
        <ScreenReview
          frames={frames}
          locked={locked}
          answer={answer}
          point={point}
          setPoint={setPoint}
          remove={remove}
          retake={canvas || sharing ? () => sample(true) : undefined}
        />
        {last && !answer && (
          <>
            <fieldset className="visual-assist__modes" aria-label="How to help">
              {(['Ask', 'Guide', 'Draft'] as const).map((value) => (
                <Button
                  key={value}
                  disabled={locked}
                  aria-pressed={mode === value}
                  onClick={() => {
                    reset();
                    setMode(value);
                  }}
                >
                  {value}
                </Button>
              ))}
            </fieldset>
            <p>
              {mode === 'Draft'
                ? target
                  ? `Review in ${targetTitle || 'the current chat'} before sending.`
                  : 'Open a chat in this Project to create a draft.'
                : mode === 'Guide'
                  ? 'The model sees all pictures and can only point. Charges may apply.'
                  : 'The model receives your question and pictures. Charges may apply.'}
            </p>
            <textarea
              aria-label="Request"
              rows={2}
              disabled={locked}
              value={text}
              maxLength={4000}
              placeholder={
                mode === 'Guide'
                  ? 'Where do I click next?'
                  : mode === 'Draft'
                    ? 'What should the agent change?'
                    : 'What would you like to know?'
              }
              onChange={(event) => {
                reset();
                setText(event.target.value);
              }}
            />
            {speech.stt.supported && (
              <div className="visual-assist__row">
                <Button
                  className="visual-assist__talk"
                  disabled={pending || choosing}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    speech.start();
                  }}
                  onPointerUp={speech.stop}
                  onPointerCancel={speech.stop}
                  onKeyDown={(event) => {
                    if (event.key === ' ' && !event.repeat) {
                      event.preventDefault();
                      speech.start();
                    }
                  }}
                  onKeyUp={(event) => {
                    if (event.key === ' ') {
                      event.preventDefault();
                      speech.stop();
                    }
                  }}
                  onBlur={speech.stop}
                >
                  {speech.recording
                    ? speech.stt.state === 'transcribing'
                      ? 'Transcribing…'
                      : 'Listening…'
                    : 'Hold to talk'}
                </Button>
                {(canvas || sharing) && (
                  <span>Keep up to 4 changed pictures while speaking.</span>
                )}
              </div>
            )}
          </>
        )}
        {answer && (
          <div role="status" className="content-stack">
            <p>{answer.text}</p>
            {tts.supported && (
              <Button
                onClick={() => {
                  reading.current = !tts.speaking;
                  if (tts.speaking) tts.cancel();
                  else tts.speak(answer.text);
                }}
              >
                {tts.speaking ? 'Stop reading' : 'Read aloud'}
              </Button>
            )}
          </div>
        )}
        {pending && (
          <p role="status">
            {mode === 'Draft' ? 'Preparing draft…' : 'Checking pictures…'}
          </p>
        )}
        {(error || speech.stt.errorMessage) && (
          <ErrorState
            variant="compact"
            title={error || speech.stt.errorMessage || 'Speech unavailable'}
          />
        )}
      </div>
    </Dialog>
  );
}
