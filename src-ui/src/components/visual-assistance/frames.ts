import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { StationUiError } from '../../utils/StationUiError';
export interface Frame {
  url: string;
  at: number;
}

export type Point = { x: number; y: number };

export function capture(
  source: HTMLCanvasElement | HTMLVideoElement | ImageBitmap,
  at: number,
): Frame {
  const [width, height] =
    source instanceof HTMLVideoElement
      ? [source.videoWidth, source.videoHeight]
      : [source.width, source.height];
  if (!width || !height)
    throw new StationUiError('Wait for the first picture and try again.');
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1280 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context)
    throw new StationUiError(
      `${currentDeviceNoun().sentenceStart} cannot capture the picture.`,
    );
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.82, 0.6, 0.4]) {
    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.startsWith('data:image/jpeg;base64,') && url.length <= 700_000)
      return { url, at };
  }
  throw new StationUiError('Picture too large. Try a smaller window.');
}

export function imageFile(frame: Frame, index: number) {
  const bytes = Uint8Array.from(atob(frame.url.split(',')[1]!), (c) =>
    c.charCodeAt(0),
  );
  return new File([bytes], `screen-${index + 1}.jpg`, { type: 'image/jpeg' });
}

export function readGuide(text: string) {
  const target = /\sPOINT (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!target) return { text };
  const answer = text.slice(0, target.index).trim();
  // Some models append the coordinates to the sentence. Don't read them aloud
  // or place a marker unless the directive is on its own line.
  if (!target[0].startsWith('\n')) return { text: answer };
  const x = Number(target[1]);
  const y = Number(target[2]);
  return {
    text: answer,
    point: x <= 100 && y <= 100 ? { x, y } : undefined,
  };
}
