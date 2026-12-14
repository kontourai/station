import { useEffect, useRef, useState } from 'react';
import { useCallAlerts, useCallDetection } from './detection';
import { Icon, InputMeters, Soundmark } from './MeetingVisuals';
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
  const [system, setSystem] = useState(false);
  const [alertError, setAlertError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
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
  useCallAlerts(
    phase === 'ready' && available ? prompt : undefined,
    system,
    heading,
  );

  async function changeAlerts(enabled: boolean) {
    setSystem(enabled);
    setAlertError('');
    if (!enabled) return;
    try {
      const permission =
        Notification.permission === 'default'
          ? await Notification.requestPermission()
          : Notification.permission;
      if (permission === 'granted') return;
      setAlertError(
        'Allow notifications in site settings for system alerts. Station prompts still work.',
      );
    } catch {
      setAlertError(
        'System alerts are unavailable here. Station prompts still work.',
      );
    }
    setSystem(false);
  }

  return (
    <section
      className="mn-live-capture"
      aria-label="Meeting assistant"
      data-station-meetings={watch ? 'watch' : undefined}
    >
      <header className="mn-heading">
        <h2>
          <Icon name="wave" />
          Meeting assistant
        </h2>
        <label className="mn-switch">
          <input
            type="checkbox"
            checked={watch}
            disabled={active || phase === 'requesting'}
            onChange={(e) => {
              setWatch(e.target.checked);
              setDismissed(undefined);
              setSystem(false);
              setAlertError('');
            }}
          />{' '}
          Watch for meetings
        </label>
      </header>
      {watch && (
        <div className="mn-heading">
          <div className="mn-connection" data-connected={connected}>
            {connected
              ? `Watching browser calls${native ? ' and desktop apps' : ''} while Capture stays open.`
              : 'Click the Meeting Notes companion extension on this tab to connect.'}
          </div>
          {window.Notification && available && (
            <label
              className="mn-switch"
              title="Show a private reminder when Station is in the background"
            >
              <input
                type="checkbox"
                checked={system}
                onChange={(e) => void changeAlerts(e.target.checked)}
              />
              System notifications
            </label>
          )}
          {alertError && <small role="status">{alertError}</small>}
        </div>
      )}
      {phase === 'ready' && (
        <>
          <div className="mn-hero">
            <div>
              <h3 ref={heading} tabIndex={-1} aria-live="polite">
                {prompt
                  ? `${prompt.service} call detected`
                  : 'Capture a meeting'}
              </h3>
              <p>
                {prompt
                  ? 'Start with everyone’s permission. Recording stops when you leave.'
                  : 'Record with everyone’s permission or import audio to create a transcript.'}
              </p>
              <div className="mn-actions">
                {available && (
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={() => void start(prompt?.id)}
                  >
                    <Icon name="record" />
                    {prompt ? 'Record until I leave' : 'Record meeting'}
                  </button>
                )}
                {prompt && (
                  <button
                    type="button"
                    className="button button--secondary"
                    onClick={() => setDismissed(prompt.id)}
                  >
                    Dismiss
                  </button>
                )}
                <label className="mn-file">
                  <Icon name="upload" />
                  Import audio
                  <input
                    type="file"
                    aria-label="Import audio · Transcribe a recording"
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
              </div>
              <small>English audio · Files up to 32 MiB and 60 minutes</small>
            </div>
            <Soundmark detected={!!prompt} />
          </div>
          {available ? (
            <div className="mn-options">
              <div className="mn-option">
                <Icon name="call" />
                <div>
                  <label className="mn-switch">
                    <input
                      type="checkbox"
                      checked={canShare && shared}
                      disabled={!canShare}
                      onChange={(e) => setShared(e.target.checked)}
                    />
                    Include tab or system audio
                  </label>
                  <small>
                    {shared && canShare
                      ? 'Share the call tab with audio on. Use headphones to avoid echo.'
                      : 'Microphone only. Use this for in-person meetings.'}
                  </small>
                </div>
              </div>
              <div className="mn-option">
                <Icon name="transcript" />
                <div>
                  <label className="mn-switch">
                    <input
                      type="checkbox"
                      checked={rolling}
                      onChange={(e) => setRolling(e.target.checked)}
                    />
                    Rolling transcript
                  </label>
                  <small>
                    {rolling
                      ? 'Transcribe every 30 seconds while you record.'
                      : 'Transcribe at pause, stop or every 15 minutes.'}
                  </small>
                </div>
              </div>
              <div className="mn-option">
                <Icon name="spark" />
                <div>
                  <label className="mn-switch">
                    <input
                      type="checkbox"
                      checked={!!prepareAutomaticSave && automatic}
                      disabled={!prepareAutomaticSave}
                      onChange={(e) => setAutomatic(e.target.checked)}
                    />
                    Save and compile automatically
                  </label>
                  <small>
                    {prepareAutomaticSave
                      ? 'For this recording only. Uses the selected template and model, which may be remote.'
                      : 'Select a writable root with an empty draft to enable.'}
                  </small>
                </div>
              </div>
            </div>
          ) : (
            <small>
              Recording requires a secure browser with microphone access.
            </small>
          )}
          <div className="mn-privacy">
            <Icon name="lock" />
            <small>
              Only audio goes to this Station ({apiBase}) for transcription.
              Keep Capture open. Muting the call does not mute this microphone.
            </small>
          </div>
        </>
      )}
      {phase === 'requesting' && (
        <button
          type="button"
          className="button button--secondary"
          onClick={reset}
        >
          Cancel recording request
        </button>
      )}
      {active && (
        <>
          <div className="mn-transport">
            <strong role="status" data-paused={phase === 'paused'}>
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
              <Icon name={phase === 'paused' ? 'play' : 'pause'} />
              {phase === 'paused' ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              className="button button--primary"
              onClick={() => recording.current?.stop()}
            >
              <Icon name="stop" />
              Stop recording
            </button>
          </div>
          {recording.current && (
            <InputMeters
              inputs={recording.current.inputs}
              paused={phase === 'paused'}
            />
          )}
          <small>
            Keep Capture open. Pause here to exclude audio from both sources.
          </small>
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
        <div role="status" className="mn-processing">
          <Icon name="wave" />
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
