// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import * as frames from '../frames';
import { watchView } from '../live-frames';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});
test('limits encoding by paint rate, keeps recent changes, and stops sampling on pause', () => {
  vi.useFakeTimers();
  const canvas = document.body.appendChild(document.createElement('canvas'));
  Object.defineProperties(canvas, {
    clientWidth: { value: 300 },
    clientHeight: { value: 150 },
  });
  let url = 'first';
  const capture = vi
    .spyOn(frames, 'capture')
    .mockImplementation((_canvas, at) => ({ url, at }));
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((_draw: () => void) => unsubscribe);
  const fail = vi.fn();
  const watch = watchView(canvas, subscribe, vi.fn(), fail);
  const draw = subscribe.mock.calls[0]![0];
  for (let i = 0; i < 30; i++) draw();
  vi.advanceTimersByTime(1100);
  expect(capture).toHaveBeenCalledOnce();
  canvas.dispatchEvent(new Event('pointerdown'));
  for (const change of ['a', 'b', 'b', 'c', 'd', 'e']) {
    url = change;
    draw();
    vi.advanceTimersByTime(250);
  }
  expect(watch.sample().map((frame) => frame.url)).toEqual([
    'b',
    'c',
    'd',
    'e',
  ]);
  vi.advanceTimersByTime(15001);
  expect(vi.getTimerCount()).toBe(0);
  expect(watch.sample()).toEqual([{ url: 'e', at: performance.now() }]);
  draw();
  watch.stop();
  capture.mockClear();
  canvas.dispatchEvent(new Event('pointerdown'));
  vi.advanceTimersByTime(16000);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(capture).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
});
