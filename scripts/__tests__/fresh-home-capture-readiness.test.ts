import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  countVisibleLoadingMarkers,
  enablePreviews,
  settlePageReason,
} from '../../tests/live/helpers/station-instance.mjs';

function pageFixture({ text = 'Content', dialog = false, pending = [0] } = {}) {
  let index = 0;
  const observation = () => pending[Math.min(index, pending.length - 1)];
  return {
    locator: (selector: string) => ({
      first: () => ({ waitFor: async () => {} }),
      filter: () => ({
        count: async () => (selector === '.route-pending' ? observation() : 0),
        allTextContents: async () => {
          index++;
          return [text];
        },
      }),
    }),
    getByText: () => ({ count: async () => 0 }),
    getByRole: () => ({
      filter: () => ({ count: async () => (dialog ? 1 : 0) }),
    }),
  };
}
afterEach(() => vi.useRealTimers());
describe('fresh-home capture readiness', () => {
  test('an empty main with no dialog is not a ready route', async () => {
    expect(await countVisibleLoadingMarkers(pageFixture({ text: '' }))).toBe(1);
    expect(
      await countVisibleLoadingMarkers(pageFixture({ text: '', dialog: true })),
    ).toBe(0);
  });
  test('a transient clear frame before a loading remount does not pass', async () => {
    vi.useFakeTimers();
    let settled = false;
    const result = settlePageReason(
      pageFixture({ pending: [0, 1, 0, 0, 0] }),
      5000,
    ).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBeNull();
  });
  test('persistent loading produces a failure reason', async () => {
    vi.useFakeTimers();
    const result = settlePageReason(pageFixture({ pending: [1] }), 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toContain('still visible');
  });
});

describe('fresh-home release previews', () => {
  const station = (
    previews: { id: string; enabled: boolean; transitional?: boolean }[],
    put = { status: 200, payload: { success: true } },
  ) =>
    vi.fn(async (method: string, _path: string, _body?: unknown) =>
      method === 'GET'
        ? { status: 200, payload: { success: true, data: previews } }
        : put,
    );
  test('switches an offered preview on', async () => {
    const call = station([{ id: 'chat-workspace', enabled: false }]);
    expect(await enablePreviews(call, ['chat-workspace'])).toEqual([
      'chat-workspace',
    ]);
    expect(call).toHaveBeenLastCalledWith(
      'PUT',
      '/api/feature-previews/chat-workspace',
      { enabled: true },
    );
  });
  test('leaves alone what is on already, has ended, or is not offered', async () => {
    const call = station([
      { id: 'on', enabled: true },
      { id: 'ended', enabled: false, transitional: true },
    ]);
    expect(await enablePreviews(call, ['on', 'ended', 'gone'])).toEqual([]);
    expect(call).toHaveBeenCalledTimes(1);
  });
  test('a refused switch or an unreadable list fails the walkthrough', async () => {
    const refused = station([{ id: 'chat-workspace', enabled: false }], {
      status: 403,
      payload: { success: false },
    });
    await expect(enablePreviews(refused, ['chat-workspace'])).rejects.toThrow(
      'could not be switched on: HTTP 403',
    );
    const unreadable = vi.fn(async () => ({ status: 500, payload: null }));
    await expect(enablePreviews(unreadable)).rejects.toThrow(
      'could not be read: HTTP 500',
    );
  });
});
