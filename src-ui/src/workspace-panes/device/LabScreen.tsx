import type { DeviceLabView } from '@kontourai/station-contracts/mobile-device';
import { mutateJson } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import { playVideo } from './lab-video';

type Point = { x: number; y: number };
export default function LabScreen({
  slot,
  scope,
  url,
  onClose,
}: {
  slot: DeviceLabView['slots'][number];
  scope: ApiRequestScope;
  url: string;
  onClose: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tap = useRef<((point: Point) => void) | null>(null);
  const [image, setImage] = useState('');
  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const [failed, setFailed] = useState(false);
  const [fallback, setFallback] = useState(typeof VideoDecoder === 'undefined');
  const { provider, id, platform } = slot;
  const reservation = slot.reservation?.id;
  const expires = slot.reservation?.expiresAt ?? 0;
  const video =
    provider === 'simlock' ||
    (provider === 'expo' && platform === 'ios' && !fallback);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  useEffect(() => {
    if (!reservation || hidden || failed || expires <= Date.now()) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    let queued: Point | undefined;
    const close = () => {
      controller.abort();
      clearTimeout(timer);
      tap.current = null;
    };
    const expire = setTimeout(() => {
      close();
      setFailed(true);
    }, expires - Date.now());
    const screen = async (point?: Point) => {
      if (signal.aborted) return;
      if (loading) {
        if (point) queued ??= point;
        return;
      }
      clearTimeout(timer);
      loading = true;
      try {
        const response = await mutateJson(
          url,
          'POST',
          {
            requestScope: scope,
            signal,
            maxResponseBytes: 9 * 1024 * 1024,
            timeoutMs: 20000,
          },
          { kind: 'screen', slot: id, reservation, tap: point },
        );
        if (!response.ok) throw new Error('Screen unavailable');
        const { data } = await response.json();
        if (signal.aborted) return;
        if (data.image) {
          setImage(data.image);
          setReady(true);
        } else if (!point) throw new Error('Missing screenshot');
        loading = false;
        if (queued) {
          const next = queued;
          queued = undefined;
          void screen(next);
        } else if (!video)
          timer = setTimeout(() => void screen(), point ? 200 : 1200);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    };
    tap.current = screen;
    async function play() {
      try {
        const response = await mutateJson(
          url,
          'POST',
          { requestScope: scope, signal, timeoutMs: null },
          { kind: 'stream', slot: id, reservation },
        );
        if (!response.ok || !response.body || !canvas.current)
          throw new Error('Video unavailable');
        await playVideo(response.body, canvas.current, signal, () =>
          setReady(true),
        );
      } catch {
        /* Expo can also serve screenshots. */
      }
      if (signal.aborted) return;
      if (provider === 'expo') setFallback(true);
      else setFailed(true);
    }
    if (video) void play();
    else void screen();
    return () => {
      clearTimeout(expire);
      close();
      setImage('');
      setReady(false);
    };
  }, [scope, url, id, reservation, video, provider, hidden, failed, expires]);
  return (
    <>
      <div className="device-lab__row">
        <small role="status">
          {hidden
            ? 'Paused'
            : failed
              ? 'Disconnected'
              : !ready
                ? 'Connecting…'
                : video
                  ? 'Live video · Tap to control'
                  : 'Auto-refresh · Tap to control'}
        </small>
        <Button onClick={onClose}>Close screen</Button>
      </div>
      {failed ? (
        <ErrorState
          variant="compact"
          title="Screen unavailable"
          description={
            provider === 'simlock'
              ? 'Check your reservation and use a browser with H.264 video support.'
              : 'Check the device and reservation. Taps are never retried.'
          }
          action={
            <Button
              onClick={() => {
                setFailed(false);
              }}
            >
              Retry
            </Button>
          }
        />
      ) : (
        <button
          className="device-lab__screen"
          type="button"
          aria-label="Tap remote screen"
          disabled={!ready}
          hidden={!ready}
          onClick={(e) => {
            const rect =
              e.currentTarget.firstElementChild?.getBoundingClientRect();
            if (!rect || !e.detail || !rect.width || !rect.height) return;
            const x = (e.clientX - rect.left) / rect.width,
              y = (e.clientY - rect.top) / rect.height;
            if (x >= 0 && x < 1 && y >= 0 && y < 1) tap.current?.({ x, y });
          }}
        >
          {video ? (
            <canvas ref={canvas} />
          ) : image ? (
            <img
              alt="Remote device screenshot"
              src={`data:image/png;base64,${image}`}
            />
          ) : null}
        </button>
      )}
    </>
  );
}
