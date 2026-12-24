import type { KeepAwakeStatus } from '@kontourai/station-contracts/system-status';
import { expect, test, vi } from 'vitest';
import { createSystemRoutes } from '../system.js';

const STATUS: KeepAwakeStatus = {
  state: 'awake',
  work: { chats: 2, automations: 1, jobs: 0 },
  batteryFloorPercent: 20,
  platform: 'darwin',
};

const read = (deps: Record<string, unknown>) =>
  createSystemRoutes(deps as never, {}).request('/keep-awake');

test('a person’s device reads the status as it is now', async () => {
  const response = await read({
    keepAwake: { status: () => STATUS },
    connectedStation: () => undefined,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ success: true, data: STATUS });
});

test('the read stays with the machine’s owner', async () => {
  for (const sharesMachineLoad of [true, false]) {
    const status = vi.fn(() => STATUS);
    const response = await read({
      keepAwake: { status },
      connectedStation: () => ({ sharesMachineLoad }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      success: false,
      error: 'Forbidden',
    });
    expect(status).not.toHaveBeenCalled();
  }
});

test('a host that keeps nothing awake has no such read', async () => {
  expect((await read({})).status).toBe(404);
});
