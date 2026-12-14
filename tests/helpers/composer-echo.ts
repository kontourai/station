import { PNG } from 'pngjs';
export type Frame = { time: number; data: string };
type Box = { x: number; y: number; width: number; height: number };

// Frames buffered by CDP can arrive after dispatch with a pre-key timestamp.
// Select by browser time so these frames do not consume the echo window.
export function keyFrames(frames: Frame[], start: number) {
  const first = frames.findIndex((frame) => frame.time >= start);
  if (first < 1) throw new Error('Missing frame on either side of keydown');
  return frames.slice(first - 1, first + 6);
}

// Inspect only the text area. A blinking caret can change one or two columns.
function glyphChanged(before: PNG, after: PNG, box: Box) {
  if (
    before.width !== after.width ||
    before.height !== after.height ||
    box.x < 0 ||
    box.y < 0 ||
    box.x + box.width > before.width ||
    box.y + box.height > before.height
  )
    throw new Error('Composer capture outside frame');
  let columns = 0;
  for (let x = Math.ceil(box.x); x < Math.floor(box.x + box.width); x++) {
    for (let y = Math.ceil(box.y); y < Math.floor(box.y + box.height); y++) {
      const at = (y * before.width + x) * 4;
      if (Math.abs(before.data[at] - after.data[at]) > 40) {
        if (++columns >= 3) return true;
        break;
      }
    }
  }
  return false;
}

export function echoTimes(keys: number[], windows: Frame[][], box: Box) {
  if (windows.length !== keys.length) throw new Error('Missing capture window');
  const image = (frame: Frame) =>
    PNG.sync.read(Buffer.from(frame.data, 'base64'));
  return keys.map((start, index) => {
    const frames = windows[index];
    if (
      frames.some(
        (frame, i) =>
          !Number.isFinite(frame.time) ||
          (i > 0 && frame.time < frames[i - 1].time),
      )
    )
      throw new Error('Invalid frame order');
    const i = frames.findIndex((frame) => frame.time >= start);
    if (i < 1) throw new Error(`Missing frame around key ${index + 1}`);
    const before = image(frames[i - 1]);
    for (
      let j = i;
      j < frames.length &&
      frames[j].time < Math.min(keys[index + 1] ?? Infinity, start + 2000);
      j++
    ) {
      if (glyphChanged(before, image(frames[j]), box))
        return frames[j].time - start;
    }
    throw new Error(`No distinct composer echo for key ${index + 1}`);
  });
}
