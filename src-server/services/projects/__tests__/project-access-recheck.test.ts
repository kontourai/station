import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FileStorageUnavailableError } from '../../../domain/project-file-transactions.js';
import {
  ProjectAccessUnansweredError,
  recheckProjectAccess,
} from '../project-access-recheck.js';

const unavailable = () =>
  Promise.reject(new FileStorageUnavailableError('Storage is unavailable'));
const open = new AbortController().signal;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('asking again whether a stream may go on', () => {
  test.each([true, false])(
    'a clear answer (%s) is returned at once',
    async (answer) => {
      const check = vi.fn(async () => answer);
      await expect(recheckProjectAccess(check, open)).resolves.toBe(answer);
      expect(check).toHaveBeenCalledOnce();
    },
  );

  test.each([true, false])(
    'an answer that comes late (%s) counts as if nothing happened',
    async (answer) => {
      const check = vi
        .fn<() => Promise<boolean>>()
        .mockImplementationOnce(unavailable)
        .mockImplementationOnce(unavailable)
        .mockResolvedValue(answer);
      const asked = recheckProjectAccess(check, open);
      await vi.advanceTimersByTimeAsync(749);
      expect(check).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      await expect(asked).resolves.toBe(answer);
    },
  );

  test('asks after 250, 500, 1000, 2000 and 4000 ms, then gives up without an answer', async () => {
    const at: number[] = [];
    const started = Date.now();
    const asked = recheckProjectAccess(() => {
      at.push(Date.now() - started);
      return unavailable();
    }, open);
    const outcome = expect(asked).rejects.toBeInstanceOf(
      ProjectAccessUnansweredError,
    );
    await vi.runAllTimersAsync();
    await outcome;
    expect(at).toEqual([0, 250, 750, 1750, 3750, 7750]);
  });

  test('a check that hangs is given up 10 seconds after the first failure', async () => {
    const started = Date.now();
    const check = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(unavailable)
      .mockImplementation(() => new Promise(() => {}));
    const outcome = expect(
      recheckProjectAccess(check, open),
    ).rejects.toBeInstanceOf(ProjectAccessUnansweredError);
    await vi.runAllTimersAsync();
    await outcome;
    expect(Date.now() - started).toBe(10_000);
  });

  test('any other failure is thrown at once, never asked again', async () => {
    const check = vi.fn(() => Promise.reject(new Error('broken')));
    await expect(recheckProjectAccess(check, open)).rejects.toThrow('broken');
    expect(check).toHaveBeenCalledOnce();
  });

  test('stops waiting as soon as the stream it serves ends', async () => {
    const ended = new AbortController();
    const check = vi.fn(unavailable);
    const outcome = expect(
      recheckProjectAccess(check, ended.signal),
    ).rejects.toBeInstanceOf(ProjectAccessUnansweredError);
    await vi.advanceTimersByTimeAsync(100);
    ended.abort();
    await outcome;
    expect(check).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
