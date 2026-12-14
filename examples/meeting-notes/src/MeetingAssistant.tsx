import { useEffect, useRef, useState } from 'react';
import { useCallDetection } from './detection';
import { ReviewAudio } from './ReviewAudio';
import {
  type Clip,
  clock,
  type Line,
  type Recording,
  recognize,
  recordMeeting,
} from './recording';

type Phase = 'ready' | 'requesting' | 'recording' | 'paused' | 'finished';

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function MeetingAssistant({
  apiBase,
  onAppend,
  prepareAutomaticSave,
}: {
  prepareAutomaticSave?: () => (text: string) => boolean;
  apiBase: string;
  onAppend: (text: string) => void;
}) {
  const [automatic, setAutomatic] = useState(false);
  const autoSave = useRef<((text: string) => boolean) | undefined>(undefined);
  const [watch, setWatch] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  const { call, connected, native } = useCallDetection(watch);
  const [shared, setShared] = useState(true);
  const [rolling, setRolling] = useState(false);
  const [phase, setPhase] = useState<Phase>('ready');
  const [elapsed, setElapsed] = useState(0);
  const [clips, setClips] = useState<Clip[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [pending, setPending] = useState(0);
  const [failures, setFailures] = useState(new Map<Clip, string>());
  const [notice, setNotice] = useState('');
  const [tracked, setTracked] = useState<string>();
  const recording = useRef<Recording | undefined>(undefined);
  const operation = useRef<AbortController | undefined>(undefined);
  const queue = useRef(Promise.resolve());
  const active = phase === 'recording' || phase === 'paused';
  const available =
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined';
  const canShare = !!navigator.mediaDevices?.getDisplayMedia;

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!active && !pending) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active, pending]);
  useEffect(() => {
    if (phase !== 'recording') return;
    let previous = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const delta = now - previous;
      previous = now;
      setElapsed((value) => value + delta);
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (!tracked || call?.id === tracked || !active) return;
    const grace = setTimeout(() => recording.current?.stop(), 12_000);
    return () => clearTimeout(grace);
  }, [tracked, call?.id, active]);

  function reset() {
    operation.current?.abort();
    recording.current = undefined;
    queue.current = Promise.resolve();
    setPhase('ready');
    setElapsed(0);
    setAutomatic(false);
    autoSave.current = undefined;
    setPending(0);
    setFailures(new Map());
    setNotice('');
    setTracked(undefined);
    setLines([]);
    setClips([]);
  }

  function enqueue(clip: Clip, signal: AbortSignal) {
    setPending((n) => n + 1);
    queue.current = queue.current.then(async () => {
      if (signal.aborted) return;
      try {
        const result = await recognize(apiBase, clip, signal);
        if (!signal.aborted) setLines((old) => [...old, ...result]);
      } catch (error) {
        if (!signal.aborted) {
          autoSave.current = undefined;
          setFailures((old) => new Map(old).set(clip, message(error)));
        }
      } finally {
        if (!signal.aborted) setPending((n) => n - 1);
      }
    });
  }

  async function start(id?: string) {
    autoSave.current = automatic ? prepareAutomaticSave?.() : undefined;
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    setNotice('');
    setPhase('requesting');
    setTracked(id);
    if (id) setDismissed(id);
    try {
      const session = await recordMeeting({
        shared: shared && canShare,
        rolling,
        signal,
        onClip(clip) {
          setClips((old) => [...old, clip]);
          enqueue(clip, signal);
        },
        onEnd(reason) {
          if (reason && !reason.endsWith('sharing ended.'))
            autoSave.current = undefined;
          setPhase('finished');
          setNotice(reason ?? '');
        },
      });
      if (!signal.aborted) {
        recording.current = session;
        setPhase('recording');
      }
    } catch (error) {
      if (!signal.aborted) {
        reset();
        setNotice(`Could not record. ${message(error)}`);
      }
    }
  }

  const prompt = call && call.id !== dismissed ? call : undefined;
  return (
    <section
      className="mn-live-capture"
      aria-label="Meeting assistant"
      data-station-meetings={watch ? 'watch' : undefined}
    >
      <div className="mn-actions">
        <strong>Meeting assistant</strong>
        <label>
          <input
            type="checkbox"
            checked={watch}
            disabled={active || phase === 'requesting'}
            onChange={(e) => {
              setWatch(e.target.checked);
              setDismissed(undefined);
              if (
                e.target.checked &&
                window.Notification?.permission === 'default'
              )
                void Notification.requestPermission().catch(() => {});
            }}
          />{' '}
          Watch for meetings
        </label>
      </div>
      {watch && (
        <small>
          {connected
            ? `Watching browser calls${native ? ' and desktop apps' : ''} while Capture stays open.`
            : 'Click the Meeting Notes companion extension on this tab to connect.'}
        </small>
      )}
      {phase === 'ready' && (
        <>
          <small>
            Get everyone’s permission first. English audio goes to this Station
            ({apiBase}) for transcription. Keep Capture open through review.
            Mute in the call does not mute this mic.
          </small>
          {available && (
            <>
              <div className="mn-actions">
                <label>
                  <input
                    type="checkbox"
                    checked={canShare && shared}
                    disabled={!canShare}
                    onChange={(e) => setShared(e.target.checked)}
                  />{' '}
                  Include tab or system audio
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={rolling}
                    onChange={(e) => setRolling(e.target.checked)}
                  />{' '}
                  Rolling transcript every 30 seconds
                </label>
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={!!prepareAutomaticSave && automatic}
                  disabled={!prepareAutomaticSave}
                  onChange={(event) => setAutomatic(event.target.checked)}
                />{' '}
                Save and compile automatically after this recording
              </label>
              <small>
                {prepareAutomaticSave
                  ? 'Uses the selected root and template at start. The model may be remote.'
                  : 'Select a writable root with an empty draft for automatic notes.'}
              </small>
              {shared && canShare && (
                <small>
                  Choose the meeting and enable audio sharing. Only audio is
                  recorded. Use headphones to avoid echo.
                </small>
              )}
              {prompt ? (
                <div className="mn-actions" role="status">
                  <strong>{prompt.service} call detected</strong>
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={() => void start(prompt.id)}
                  >
                    Record until I leave
                  </button>
                  <button
                    type="button"
                    className="button button--secondary"
                    onClick={() => setDismissed(prompt.id)}
                  >
                    Dismiss
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => void start()}
                >
                  Record meeting
                </button>
              )}
            </>
          )}
          {!available && (
            <small>
              Recording requires a secure browser with microphone access.
            </small>
          )}
          <label className="mn-field">
            Transcribe a recording · up to 32 MiB and 60 minutes
            <input
              type="file"
              accept=".webm,.mp4,.m4a,.mov,.mkv,.wav,.ogg"
              onChange={(e) => {
                const audio = e.target.files?.[0];
                e.target.value = '';
                if (!audio) return;
                if (!audio.size || audio.size > 32 * 1024 * 1024) {
                  setNotice('Select a nonempty recording up to 32 MiB.');
                  return;
                }
                setNotice('');
                const clip = { source: 'Recording', audio, offset: 0 };
                operation.current = new AbortController();
                setClips([clip]);
                setPhase('finished');
                enqueue(clip, operation.current.signal);
              }}
            />
          </label>
        </>
      )}
      {phase === 'requesting' && (
        <button type="button" onClick={reset}>
          Cancel recording request
        </button>
      )}
      {active && (
        <>
          <div className="mn-actions">
            <strong role="status">
              {phase === 'paused' ? 'Paused' : 'Recording'} · {clock(elapsed)}
            </strong>
            <button
              type="button"
              className="button button--secondary"
              onClick={() => {
                recording.current?.pause(phase === 'recording');
                setPhase(phase === 'recording' ? 'paused' : 'recording');
              }}
            >
              {phase === 'paused' ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              className="button button--primary"
              onClick={() => recording.current?.stop()}
            >
              Stop recording
            </button>
          </div>
          {tracked && call?.id !== tracked && (
            <div role="status">
              Call ended or detection lost. Stopping shortly.{' '}
              <button type="button" onClick={() => setTracked(undefined)}>
                Keep recording
              </button>
            </div>
          )}
          {rolling && (
            <div className="mn-lines">
              {lines.slice(-4).map((line) => (
                <p
                  key={`${line.clip.source}-${line.clip.offset}-${line.start}`}
                >
                  {line.clip.source} · {line.text}
                </p>
              ))}
            </div>
          )}
        </>
      )}
      {notice && <div role="alert">{notice}</div>}
      {pending > 0 && (
        <div role="status">
          Transcribing {pending} audio {pending === 1 ? 'clip' : 'clips'}…
        </div>
      )}
      {failures.size > 0 && (
        <div role="alert">
          {failures.size} failed. {Array.from(failures.values())[0]}
          {phase === 'finished' && !pending && (
            <button
              type="button"
              onClick={() => {
                const signal = operation.current?.signal;
                if (!signal) return;
                for (const clip of failures.keys()) enqueue(clip, signal);
                setFailures(new Map());
              }}
            >
              Retry failed audio
            </button>
          )}
        </div>
      )}
      {phase === 'finished' && !pending && clips.length > 0 && (
        <>
          {!lines.length && !failures.size && (
            <p role="status">
              No speech detected. Check the audio before retrying.
            </p>
          )}
          <ReviewAudio
            clips={clips}
            lines={lines}
            onAppend={onAppend}
            finish={(text) => {
              const save = autoSave.current;
              autoSave.current = undefined;
              if (!save || !text) return false;
              if (save(text)) return true;
              setNotice(
                'The root or transcript changed. Review the recording and append it manually.',
              );
              return false;
            }}
          />
        </>
      )}
      {phase === 'finished' && (
        <button
          type="button"
          className="button button--secondary"
          onClick={reset}
        >
          {pending ? 'Cancel and discard audio' : 'Clear audio and review'}
        </button>
      )}
    </section>
  );
}
