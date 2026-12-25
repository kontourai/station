import { fetchVoicePort } from '@kontourai/station-sdk';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useVoiceSession } from '../../hooks/useVoiceSession';
import {
  claimAudio,
  releaseAudio,
  useAudioAvailable,
} from '../../providers/voice/voicePlayback';
import { CloseGlyph } from '../icons/Glyph';
import './VoicePill.css';

function MicIcon() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="currentColor"
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path
        d="M5 11a7 7 0 0 0 14 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <line
        x1="12"
        y1="18"
        x2="12"
        y2="22"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SpeakerIcon() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19" fill="currentColor" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path
        d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"
        strokeLinecap="round"
      />
    </svg>
  );
}

function getIcon(state: string) {
  switch (state) {
    case 'speaking':
      return <SpeakerIcon />;
    case 'thinking':
    case 'connecting':
      return <SpinnerIcon />;
    default:
      return <MicIcon />;
  }
}

interface VoiceClosed {
  message: string;
  /** The Station keeps trying to open its port, so this can end by itself. */
  mayEnd: boolean;
}

/** How often a control that is closed for now asks whether it still is. */
const RECHECK_MS = 15_000;

/**
 * Why voice is closed from this page, when it is: a page on an address the
 * Station only has on its list of allowed addresses, or a Station whose voice
 * port another program uses. The Station says which, so the control never
 * fails without saying why. `check` asks again and answers whether it is open.
 */
function useVoiceClosed(): {
  closed: VoiceClosed | null;
  check: () => Promise<boolean>;
} {
  const { apiBase } = useApiBase();
  const [closed, setClosed] = useState<VoiceClosed | null>(null);
  const latest = useRef(0);
  const check = useCallback(async () => {
    latest.current += 1;
    const asked = latest.current;
    const settle = (next: VoiceClosed | null) => {
      if (asked === latest.current) setClosed(next);
      return next === null;
    };
    try {
      await fetchVoicePort(apiBase);
      return settle(null);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const { message } = error as Error;
      if (code === 'voice_unavailable_from_address')
        return settle({ message, mayEnd: false });
      if (code === 'voice_port_unavailable')
        return settle({ message, mayEnd: true });
      // No answer says nothing about voice; starting it will.
      return true;
    }
  }, [apiBase]);
  useEffect(() => {
    void check();
    return () => {
      latest.current += 1;
    };
  }, [check]);
  const mayEnd = closed?.mayEnd === true;
  useEffect(() => {
    if (!mayEnd) return;
    const timer = setInterval(() => void check(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [mayEnd, check]);
  return { closed, check };
}

/** How long the reason stays up after a tap, unless it is dismissed first. */
const REASON_SHOWN_MS = 6000;

export function VoicePill() {
  const { closed, check } = useVoiceClosed();
  const closedReason = closed?.message;
  const reasonId = useId();
  // A hover title never appears on a touch screen, so the reason is also shown
  // when the closed control is activated: in the pill's own bubble, until
  // Escape, blur or a few seconds.
  const [reasonShown, setReasonShown] = useState(false);
  useEffect(() => {
    if (!reasonShown) return;
    const timer = setTimeout(() => setReasonShown(false), REASON_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [reasonShown]);
  const {
    state,
    transcript,
    connect,
    disconnect,
    isMuted,
    toggleMute,
    error,
    audioLevel,
  } = useVoiceSession();
  const isActive = state !== 'idle';
  const [token] = useState(() => Symbol('realtime-session'));
  const available = useAudioAvailable(token);
  useEffect(() => {
    if (!isActive) return;
    if (!claimAudio(token)) disconnect();
    return () => releaseAudio(token);
  }, [isActive, token, disconnect]);

  if (closedReason)
    return (
      <>
        <button
          type="button"
          data-testid="voice-pill"
          className="voice-pill"
          aria-disabled="true"
          aria-describedby={reasonId}
          title={closedReason}
          onClick={() => {
            if (!closed?.mayEnd) {
              setReasonShown(true);
              return;
            }
            void check().then((open) => {
              if (open) connect();
              else setReasonShown(true);
            });
          }}
          onBlur={() => setReasonShown(false)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setReasonShown(false);
          }}
        >
          <span className="voice-pill__icon">
            <MicIcon />
          </span>
          <span className="sr-only">Start voice session</span>
          {reasonShown && (
            <span
              role="status"
              className="voice-pill__transcript voice-pill__transcript--visible voice-pill__transcript--reason"
            >
              {closedReason}
            </span>
          )}
        </button>
        <span id={reasonId} className="sr-only">
          {closedReason}
        </span>
      </>
    );

  return (
    <>
      <button
        type="button"
        aria-label={isActive ? 'End voice session' : 'Start voice session'}
        data-testid="voice-pill"
        className={`voice-pill${isActive ? ` voice-pill--${state}` : ''}`}
        style={
          state === 'listening'
            ? ({
                '--audio-scale': 1 + audioLevel * 0.3,
                '--audio-glow': audioLevel,
              } as React.CSSProperties)
            : undefined
        }
        disabled={!isActive && !available}
        onClick={isActive ? disconnect : connect}
        title={
          error ?? (isActive ? 'End voice session' : 'Start voice session')
        }
      >
        {state === 'listening' && <span className="voice-pill__ring" />}
        <span className="voice-pill__icon">{getIcon(state)}</span>
        {isActive && transcript && (
          <span className="voice-pill__transcript voice-pill__transcript--visible">
            {transcript}
          </span>
        )}
      </button>
      {isActive && (
        <button
          type="button"
          className="voice-pill__mute"
          onClick={(e) => {
            e.stopPropagation();
            toggleMute();
          }}
          title={isMuted ? 'Unmute' : 'Mute'}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
          aria-pressed={isMuted}
        >
          {isMuted ? <CloseGlyph /> : <MicIcon />}
        </button>
      )}
    </>
  );
}
