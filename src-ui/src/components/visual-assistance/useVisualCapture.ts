import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import type { FileIntakeScope } from '../../lib/conversation-file-intake';
import { describeStationFailure } from '../../utils/stationFailure';
import { capture, type Frame } from './frames';

export function useVisualCapture(
  canvas: RefObject<HTMLCanvasElement | null> | undefined,
  scope: FileIntakeScope,
  reset: () => void,
  setError: (error: string) => void,
) {
  const alive = useRef(true);
  const [frames, setFrames] = useState<Frame[]>([]);
  const last = frames.at(-1);
  function update(next: Frame[]) {
    setFrames(next);
    reset();
  }
  const [sharing, setSharing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [opened] = useState(() => performance.now());
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | undefined>(undefined);
  function sample(replace = false) {
    const picture = canvas?.current ?? video.current;
    const captureStart = performance.now();
    if (!picture || !scope.isCurrent()) return;
    try {
      const frame = capture(picture, Math.round(captureStart - opened));
      performance.measure('station.visual.capture', { start: captureStart });
      if (!replace && frame.url === last?.url) return;
      update(replace ? [frame] : [...frames.slice(0, 3), frame]);
    } catch (cause) {
      setError(describeStationFailure(cause).body);
    }
  }
  const stopSharing = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = undefined;
    setSharing(false);
  }, []);
  const firstFrame = useEffectEvent(() => {
    if (canvas) sample(true);
  });

  useEffect(() => {
    alive.current = true;
    firstFrame();
    return () => {
      alive.current = false;
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  async function share() {
    setError('');
    try {
      setChoosing(true);
      const next = await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: true,
      });
      if (!alive.current || !scope.isCurrent() || document.hidden) {
        next.getTracks().forEach((track) => track.stop());
        return;
      }
      update([]);
      stream.current = next;
      setSharing(true);
      next.getVideoTracks()[0]!.onended = stopSharing;
    } catch {
      setError('No window shared. Choose a window or open a picture.');
    } finally {
      setChoosing(false);
    }
  }
  useEffect(() => {
    if (!sharing || !video.current) return;
    video.current.srcObject = stream.current ?? null;
    const limit = setTimeout(stopSharing, 30000);
    return () => clearTimeout(limit);
  }, [sharing, stopSharing]);
  async function open(file: File) {
    setError('');
    try {
      setChoosing(true);
      if (
        !['image/png', 'image/jpeg'].includes(file.type) ||
        file.size > 16 * 1024 * 1024
      )
        throw new Error('Unsupported image');
      const image = await createImageBitmap(file);
      try {
        if (alive.current && scope.isCurrent()) update([capture(image, 0)]);
      } finally {
        image.close();
      }
    } catch {
      setError('Choose a JPEG or PNG up to 16 MiB.');
    } finally {
      setChoosing(false);
    }
  }

  return {
    frames,
    last,
    video,
    sharing,
    choosing,
    sample,
    stopSharing,
    share,
    open,
    remove: (frame: Frame) => update(frames.filter((f) => f !== frame)),
  };
}
