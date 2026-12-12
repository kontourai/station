import { describe, expect, test, vi } from 'vitest';
import { manageServiceUpdates } from '../commands/service-updates.js';

const serverIdentity = { instanceId: 'studio', bootId: 'bootA', sha: 'abc' };
const available = {
  serverIdentity,
  stagedUpdates: true,
  installKind: 'archive-service',
  applyMethod: 'service-update',
  releaseCheck: 'verified',
  selfUpdateUnavailableReason: null,
  currentVersion: '1.0.0',
  latestVersion: '1.1.0',
  updateAvailable: true,
  serviceUpdate: { state: 'idle' },
};
const staged = {
  ...available,
  serviceUpdate: { state: 'staged', version: '1.0.1' },
};

function harness(status: unknown, current = serverIdentity) {
  const first = vi
    .fn()
    .mockResolvedValueOnce(status)
    .mockResolvedValue({ supported: true, applyWhenIdle: null });
  const checked = vi
    .fn()
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({
      success: true,
      serviceUpdate: { intent: 'stage', requestId: 'req' },
    });
  const connect = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(checked);
  const write = vi.fn();
  const confirm = vi.fn().mockResolvedValue(true);
  return {
    first,
    checked,
    connect,
    confirm,
    write,
    run: () => manageServiceUpdates(connect, confirm, write),
  };
}

describe('terminal server updates', () => {
  test('downloads only on a verified staged service and repeats the proof', async () => {
    const h = harness(available);
    await h.run();
    expect(h.first).toHaveBeenCalledWith('/api/system/core-update?staged=1');
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(h.confirm).toHaveBeenCalledWith(expect.stringContaining('studio'));
    expect(h.checked).toHaveBeenNthCalledWith(1, '/api/system/identity');
    expect(h.checked).toHaveBeenNthCalledWith(
      2,
      '/api/system/core-update',
      expect.objectContaining({ method: 'POST', body: '{"action":"stage"}' }),
    );
  });
  test('schedules only the exact staged version even if a newer release is available', async () => {
    const h = harness(staged);
    await h.run();
    expect(h.confirm).toHaveBeenCalledWith(expect.stringContaining('1.0.1'));
    expect(h.checked).toHaveBeenLastCalledWith(
      '/api/system/core-update/apply-when-idle',
      expect.objectContaining({ method: 'PUT', body: '{"version":"1.0.1"}' }),
    );
  });
  test.each([
    { releaseCheck: 'unverified' },
    { installKind: 'source-checkout' },
    { stagedUpdates: false },
    { applyMethod: 'station-upgrade' },
    { selfUpdateUnavailableReason: 'Locked' },
    { serviceUpdate: { state: 'staging' } },
    { serviceUpdate: { state: 'staged', version: 'bad\nvalue' } },
  ])('no write for %j', async (patch) => {
    const h = harness({ ...available, ...patch });
    await h.run();
    expect(h.write).toHaveBeenCalled();
    expect(h.first).toHaveBeenCalledTimes(1);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.checked).not.toHaveBeenCalled();
  });
  test.each([
    { releaseCheck: 'unreachable' },
    { releaseCheck: 'unverified' },
    { selfUpdateUnavailableReason: 'No archive for this platform' },
  ])('can cancel a pending restart even with %j', async (patch) => {
    const h = harness({ ...staged, ...patch });
    const state = {
      supported: true,
      applyWhenIdle: { version: '1.0.1', requestedAt: 'original' },
    };
    h.first.mockResolvedValueOnce(state);
    h.checked
      .mockReset()
      .mockResolvedValueOnce(serverIdentity)
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({ success: true, state: { applyWhenIdle: null } });
    await h.run();
    expect(h.confirm).toHaveBeenCalledWith(expect.stringContaining('Cancel'));
    expect(h.checked.mock.calls).toEqual([
      ['/api/system/identity'],
      ['/api/system/core-update/state'],
      ['/api/system/core-update/apply-when-idle', { method: 'DELETE' }],
    ]);
  });
  test.each([
    { releaseCheck: 'unreachable' },
    { releaseCheck: 'unverified' },
    { selfUpdateUnavailableReason: 'No archive for this platform' },
  ])('cannot schedule a new restart with %j', async (patch) => {
    const h = harness({ ...staged, ...patch });
    await h.run();
    expect(h.first).toHaveBeenLastCalledWith('/api/system/core-update/state');
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.checked).not.toHaveBeenCalled();
  });
  test.each([true, false])(
    'cancels only the original scheduled restart (same intent %s)',
    async (same) => {
      const h = harness(staged);
      const state = {
        supported: true,
        applyWhenIdle: { version: '1.0.1', requestedAt: 'then' },
      };
      h.first.mockResolvedValueOnce(state);
      h.checked
        .mockReset()
        .mockResolvedValueOnce(serverIdentity)
        .mockResolvedValueOnce(same ? state : { ...state, applyWhenIdle: null })
        .mockResolvedValueOnce({
          success: true,
          state: { applyWhenIdle: null },
        });
      if (same) {
        await h.run();
        expect(h.checked).toHaveBeenLastCalledWith(
          '/api/system/core-update/apply-when-idle',
          { method: 'DELETE' },
        );
      } else {
        await expect(h.run()).rejects.toThrow('scheduled restart changed');
        expect(h.checked).toHaveBeenCalledTimes(2);
      }
      expect(h.confirm).toHaveBeenCalledWith(expect.stringContaining('Cancel'));
    },
  );
  test('rejects a legacy response without the stage receipt', async () => {
    const h = harness(available);
    h.checked
      .mockReset()
      .mockResolvedValueOnce(serverIdentity)
      .mockResolvedValueOnce({ success: true });
    await expect(h.run()).rejects.toThrow('not confirmed');
    expect(h.write).toHaveBeenCalledTimes(1);
  });
  test('cancels before any mutation', async () => {
    const h = harness(staged);
    h.confirm.mockResolvedValue(false);
    await h.run();
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(h.first).toHaveBeenLastCalledWith('/api/system/core-update/state');
    expect(h.checked).not.toHaveBeenCalled();
  });
  test('rejects a replacement server before dispatch', async () => {
    const h = harness(available, { ...serverIdentity, bootId: 'bootB' });
    await expect(h.run()).rejects.toThrow('server changed');
    expect(h.checked).toHaveBeenCalledTimes(1);
  });
});
