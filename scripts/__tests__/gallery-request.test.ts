import type { APIRequestContext } from '@playwright/test';
import { afterEach, expect, test, vi } from 'vitest';
import { createAuthenticatedE2ERequest } from '../../tests/helpers/gallery-request';

const env = {
  PW_BASE_URL: 'http://127.0.0.1:4000',
  STATION_E2E_HOST_CREDENTIAL: Buffer.alloc(32, 7).toString('base64url'),
};
const refused = {
  status: () => 429,
  headers: () => ({ 'retry-after': '3' }),
  json: async () => ({ error: { code: 'rate_limited' } }),
};
const accepted = { status: () => 200, headers: () => ({}) };

afterEach(() => {
  vi.useRealTimers();
});

test.each(['delete', 'patch', 'post', 'put'] as const)(
  'a Gallery %s refused by the write budget waits as asked and runs once more',
  async (method) => {
    vi.useFakeTimers();
    const send = vi
      .fn()
      .mockResolvedValueOnce(refused)
      .mockResolvedValue(accepted);
    const request = createAuthenticatedE2ERequest(
      { [method]: send } as unknown as APIRequestContext,
      env,
    );
    const result = request[method]('/api/projects/fixture');
    await vi.advanceTimersByTimeAsync(2999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(accepted);
    expect(send).toHaveBeenCalledTimes(2);
  },
);
