import { afterEach, expect, test, vi } from 'vitest';
import { writePreviewFixture } from '../../tests/helpers/preview-write';

function reply(status: number, delay = '1', code = 'rate_limited') {
  return {
    status: () => status,
    headers: () => ({ 'retry-after': delay }),
    json: async () => ({ error: { code } }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

test('the preview fixture waits the full server delay and returns a repeated refusal', async () => {
  vi.useFakeTimers();
  const second = reply(429);
  const onWindowReset = vi.fn();
  const write = vi
    .fn()
    .mockResolvedValueOnce(reply(429, '2'))
    .mockResolvedValue(second);
  const result = writePreviewFixture(write, { onWindowReset });
  await vi.advanceTimersByTimeAsync(1999);
  expect(write).toHaveBeenCalledTimes(1);
  expect(onWindowReset).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(onWindowReset).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(2);
  await expect(result).resolves.toBe(second);
});

test.each([
  [200, '1', 'ok'],
  [503, '1', 'rate_limited'],
  [429, '1', 'refused'],
  [429, '', 'rate_limited'],
  [429, '0', 'rate_limited'],
  [429, '61', 'rate_limited'],
  [429, '2.5', 'rate_limited'],
] as const)(
  'does not replay HTTP %i with delay "%s" and code %s',
  async (status, delay, code) => {
    const response = reply(status, delay, code);
    const write = vi.fn(async () => response);
    await expect(writePreviewFixture(write)).resolves.toBe(response);
    expect(write).toHaveBeenCalledTimes(1);
  },
);

test('a dropped connection leaves the write outcome unknown', async () => {
  const write = vi.fn().mockRejectedValue(new Error('socket closed'));
  await expect(writePreviewFixture(write)).rejects.toThrow('socket closed');
  expect(write).toHaveBeenCalledTimes(1);
});
