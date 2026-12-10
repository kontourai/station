import { useCallback, useEffect, useRef, useState } from 'react';
import { hasCameraApi } from '../core/cameraSupport';
import {
  PAIRING_CODE_UNRECOGNIZED_MESSAGE,
  readPairingCode,
} from '../core/pairingDeepLink';

export interface QRScannerProps {
  onScan: (payload: string) => void;
  onCancel: () => void;
  /**
   * Invoked when the user chooses to enter the pairing code by hand instead of
   * scanning. When provided, a camera failure (denied permission, no secure
   * context, no device) offers this path directly from the error state so the
   * user is never dead-ended on a permission wall — the native shell may not
   * grant camera access at all.
   */
  onManualEntry?: () => void;
  /**
   * Invoked instead of showing an error when this browser has no camera to
   * scan with: no camera API, or a capture request the browser refuses as
   * unsupported or finds no device for. A person who only
   * meant to type a code should not meet a camera error. Without a handler
   * the scanner shows the failure like any other.
   */
  onUnavailable?: () => void;
}

// Capture failures that mean "there is no camera to use here", as opposed to
// a camera that exists but was refused or is busy (NotAllowedError,
// NotReadableError, AbortError), which the scanner still reports.
const NO_CAMERA_ERRORS = new Set([
  'InsecureContext',
  'NotFoundError',
  'NotSupportedError',
  'OverconstrainedError',
]);

/**
 * Opens the device camera and scans QR codes using jsqr.
 * Calls onScan(payload) with the raw `station-pairing:v1:` payload, only for a
 * valid, unexpired Station pairing offer. It reads every form a Station host
 * shows (see `readPairingCode`): the raw payload, the app link the host's QR
 * carries by default, and the browser pairing link. Any other code is named
 * on screen while scanning continues, so a fresh code can replace it.
 */
export function QRScanner(props: QRScannerProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <CameraScanner
      key={attempt}
      {...props}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}

function CameraScanner({
  onScan,
  onCancel,
  onManualEntry,
  onUnavailable,
  onRetry,
}: QRScannerProps & { onRetry: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number>(0);
  const streamRef = useRef<MediaStream | null>(null);
  const completedRef = useRef(false);
  const onScanRef = useRef(onScan);
  const onCancelRef = useRef(onCancel);
  const onUnavailableRef = useRef(onUnavailable);
  const [error, setError] = useState<string | null>(null);
  // Why the last code seen was not used; scanning goes on regardless.
  const [notice, setNotice] = useState<string | null>(null);
  const [scanning, setScanning] = useState(true);
  // `scanning` flips true before getUserMedia resolves and the first frame
  // decodes. A <video> with no frames paints the platform's default poster —
  // on Android that is a large play glyph, which flashed up every time the
  // scanner opened and read as a broken video rather than a starting camera.
  const [videoReady, setVideoReady] = useState(false);

  onScanRef.current = onScan;
  onCancelRef.current = onCancel;
  onUnavailableRef.current = onUnavailable;

  const stopStream = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const handleCancel = useCallback(() => {
    completedRef.current = true;
    stopStream();
    onCancelRef.current();
  }, [stopStream]);

  useEffect(() => {
    let cancelled = false;
    completedRef.current = false;

    const fail = (err: any, mayBeMissingCamera: boolean) => {
      if (cancelled) return;
      stopStream();
      if (
        mayBeMissingCamera &&
        onUnavailableRef.current &&
        NO_CAMERA_ERRORS.has(err?.name)
      ) {
        completedRef.current = true;
        onUnavailableRef.current();
        return;
      }
      setError(
        err?.name === 'NotAllowedError'
          ? 'Camera permission denied. Please allow camera access.'
          : `Camera error: ${err?.message}`,
      );
      setScanning(false);
      setVideoReady(false);
    };

    const startCamera = async () => {
      let stream: MediaStream;
      try {
        if (!hasCameraApi()) {
          throw Object.assign(
            new Error('Camera requires a secure context (HTTPS or localhost).'),
            { name: 'InsecureContext' },
          );
        }
        // The device list is not consulted: before a grant some engines list
        // no camera even when one exists, so only a capture attempt decides.
        stream = await navigator.mediaDevices.getUserMedia({
          // Keep facingMode an ideal, never `exact`: with `exact`, a working
          // front-only camera rejects with OverconstrainedError, which reads
          // as "no camera" and would hide the scanner.
          video: { facingMode: 'environment' },
        });
      } catch (err) {
        // Only the capture request itself can say there is no camera.
        fail(err, true);
        return;
      }
      try {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        scan();
      } catch (err) {
        // A granted camera that fails to play is a real failure, not a
        // missing camera, whatever its error name.
        fail(err, false);
      }
    };

    const scan = () => {
      if (cancelled || completedRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2) {
        rafRef.current = requestAnimationFrame(scan);
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

      import('jsqr').then(({ default: jsQR }) => {
        if (cancelled || completedRef.current) return;
        const result = jsQR(imageData.data, imageData.width, imageData.height);
        if (result?.data) {
          const reading = readPairingCode(result.data);
          if (reading.status === 'ok') {
            completedRef.current = true;
            setScanning(false);
            setVideoReady(false);
            stopStream();
            onScanRef.current(reading.payload);
            return;
          }
          setNotice(
            reading.status === 'unusable'
              ? reading.message
              : PAIRING_CODE_UNRECOGNIZED_MESSAGE,
          );
        }
        if (!cancelled && !completedRef.current) {
          rafRef.current = requestAnimationFrame(scan);
        }
      });
    };

    startCamera();
    return () => {
      cancelled = true;
      completedRef.current = true;
      stopStream();
    };
  }, [stopStream]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 16,
        padding: 16,
      }}
    >
      {error ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div
            role="alert"
            style={{
              color: 'var(--error-text, #ef4444)',
              fontSize: 13,
              textAlign: 'center',
            }}
          >
            {error}
          </div>
          <button
            type="button"
            onClick={onRetry}
            style={{ minHeight: 44, padding: '8px 20px', cursor: 'pointer' }}
          >
            Try camera again
          </button>
          {onManualEntry && (
            <button
              type="button"
              onClick={onManualEntry}
              style={{
                minHeight: 44,
                padding: '8px 20px',
                fontSize: 13,
                borderRadius: 6,
                border: '1px solid var(--accent-primary, #3b82f6)',
                background: 'var(--accent-primary, #3b82f6)',
                color: '#fff',
                cursor: 'pointer',
              }}
            >
              Enter the pairing code manually
            </button>
          )}
        </div>
      ) : (
        <>
          <div style={{ position: 'relative', width: '100%', maxWidth: 320 }}>
            <video
              ref={videoRef}
              style={{
                width: '100%',
                borderRadius: 8,
                background: '#000',
                display: scanning && videoReady ? 'block' : 'none',
              }}
              playsInline
              muted
              // `playing` is the first moment there is actually something to
              // show; `loadedmetadata` still precedes the first painted frame.
              onPlaying={() => setVideoReady(true)}
            />
            {scanning && !videoReady && (
              <div
                aria-live="polite"
                style={{
                  width: '100%',
                  aspectRatio: '4 / 3',
                  borderRadius: 8,
                  background: '#000',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--text-muted, #9ca3af)',
                  fontSize: 13,
                }}
              >
                Starting camera…
              </div>
            )}
            <canvas ref={canvasRef} style={{ display: 'none' }} />
            {scanning && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  border: '2px solid var(--accent-primary, #3b82f6)',
                  borderRadius: 8,
                  pointerEvents: 'none',
                }}
              />
            )}
          </div>
          {scanning && (
            <p
              role="status"
              aria-live="polite"
              style={{
                margin: 0,
                fontSize: 13,
                color: notice
                  ? 'var(--warning-text, #f59e0b)'
                  : 'var(--text-secondary, #999)',
                textAlign: 'center',
              }}
            >
              {notice ?? 'Point the camera at a Station pairing code'}
            </p>
          )}
        </>
      )}
      <button
        type="button"
        onClick={handleCancel}
        style={{
          minHeight: 44,
          padding: '8px 20px',
          fontSize: 13,
          borderRadius: 6,
          border: '1px solid var(--border-primary, #333)',
          background: 'transparent',
          color: 'var(--text-primary, #e5e5e5)',
          cursor: 'pointer',
        }}
      >
        Cancel
      </button>
    </div>
  );
}
