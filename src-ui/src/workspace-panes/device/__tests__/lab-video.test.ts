import { expect, test, vi } from 'vitest';
import { videoPackets } from '../lab-video';

test('decodes split headers, fragmented frames and multiple packets without accepting unbounded allocations', () => {
  const receive = vi.fn();
  const feed = videoPackets(receive);
  feed(Uint8Array.of(0, 0));
  feed(Uint8Array.of(0, 3, 2, 55));
  expect(receive).not.toHaveBeenCalled();
  feed(Uint8Array.of(22, 0, 0, 0, 1, 7));
  expect(receive.mock.calls).toEqual([
    [2, Uint8Array.of(55, 22)],
    [7, new Uint8Array()],
  ]);
  expect(() => feed(Uint8Array.of(127, 255, 255, 255))).toThrow(
    'Invalid video packet',
  );
});
