import { describe, expect, test, vi } from 'vitest';
import type { ServiceLifecycleArgs } from '../commands/service.js';
import { runServiceMenu } from '../commands/service-menu.js';

const lifecycle = {
  baseDir: '/tmp/home',
  serverPort: 3141,
  uiPort: 3000,
} as unknown as ServiceLifecycleArgs;

describe('runServiceMenu', () => {
  test('non-TTY delegates to runServiceCommand with no action (the usage fallback)', async () => {
    const runService = vi.fn(async () => undefined);
    await runServiceMenu(lifecycle, {
      isInteractive: false,
      runService,
    });
    // No action word: the real runServiceCommand throws the canonical usage
    // error, so the non-TTY message can never drift from an explicit bad call.
    expect(runService).toHaveBeenCalledWith([], lifecycle);
  });

  test('a TTY selection dispatches that action through runServiceCommand', async () => {
    const runService = vi.fn(async () => undefined);
    await runServiceMenu(lifecycle, {
      isInteractive: true,
      select: async () => 'install',
      runService,
    });
    expect(runService).toHaveBeenCalledWith(['install'], lifecycle);
  });

  test('a cancelled menu dispatches nothing', async () => {
    const runService = vi.fn(async () => undefined);
    await runServiceMenu(lifecycle, {
      isInteractive: true,
      select: async () => null,
      runService,
    });
    expect(runService).not.toHaveBeenCalled();
  });

  test('returns the receipt runServiceCommand returns (rollback contract intact)', async () => {
    const receipt = { compensations: [] };
    const runService = vi.fn(async () => receipt);
    const result = await runServiceMenu(lifecycle, {
      isInteractive: true,
      select: async () => 'install',
      runService,
    });
    expect(result).toBe(receipt);
  });
});

describe('local host actions', () => {
  test('opens the fixed Station page for this home', async () => {
    const open = vi.fn();
    const runService = vi.fn();
    await runServiceMenu(lifecycle, {
      isInteractive: true,
      select: async () => 'manage',
      open,
      runService,
    });
    expect(open).toHaveBeenCalledWith(['--manage', '--home=/tmp/home']);
    expect(runService).not.toHaveBeenCalled();
  });
  test.each([
    ['local', []],
    ['address', ['--advertise-url=https://box.test']],
    ['tailscale', ['--tailscale']],
  ])(
    'invites via %s only after route choice and requires approval',
    async (route, flags) => {
      const runEnvironment = vi.fn();
      await runServiceMenu(lifecycle, {
        isInteractive: true,
        runService: vi.fn(),
        runEnvironment,
        read: async () => 'https://box.test',
        select: vi
          .fn()
          .mockResolvedValueOnce('pair')
          .mockResolvedValueOnce(route),
      });
      expect(runEnvironment).toHaveBeenCalledWith(
        ['offer', '--require-approval', ...flags],
        expect.objectContaining({ projectHome: lifecycle.baseDir }),
      );
    },
  );
  test.each(['stop', 'uninstall', 'pair'])(
    'offers cancellation first for %s',
    async (action) => {
      const runService = vi.fn();
      const runEnvironment = vi.fn();
      const select = vi
        .fn()
        .mockResolvedValueOnce(action)
        .mockResolvedValueOnce('cancel');
      await runServiceMenu(lifecycle, {
        isInteractive: true,
        runService,
        runEnvironment,
        select,
      });
      expect(select.mock.calls[1][1][0].value).toBe('cancel');
      expect(runService).not.toHaveBeenCalled();
      expect(runEnvironment).not.toHaveBeenCalled();
    },
  );
  test('rejects a pasted link with credentials before making an offer', async () => {
    const runEnvironment = vi.fn();
    await expect(
      runServiceMenu(lifecycle, {
        isInteractive: true,
        runService: vi.fn(),
        runEnvironment,
        read: async () => 'https://name:secret@box.test',
        select: vi
          .fn()
          .mockResolvedValueOnce('pair')
          .mockResolvedValueOnce('address'),
      }),
    ).rejects.toThrow('HTTPS origin');
    expect(runEnvironment).not.toHaveBeenCalled();
  });
});

describe('device management', () => {
  const first = { id: 'first', name: 'Phone', scope: 'read' };
  const second = { ...first, id: 'second' };
  test.each(['cancel', 'yes'])(
    'requires confirmation for the exact paired device (%s)',
    async (decision) => {
      const request = vi
        .fn()
        .mockResolvedValueOnce({
          devices: [first, second, { ...first, id: 'revoked', revokedAt: 1 }],
        })
        .mockResolvedValueOnce({ ...second, revokedAt: 2 });
      const select = vi
        .fn()
        .mockResolvedValueOnce('devices')
        .mockResolvedValueOnce('second')
        .mockResolvedValueOnce('revoke')
        .mockResolvedValueOnce(decision);
      const menu = runServiceMenu(lifecycle, {
        isInteractive: true,
        runService: vi.fn(),
        select,
        connect: async () => request,
      });
      if (decision === 'cancel')
        await expect(menu).rejects.toThrow('Nothing was changed');
      else await menu;
      expect(
        select.mock.calls[1][1].map(({ value }: { value: string }) => value),
      ).toEqual(['cancel', 'first', 'second']);
      expect(select.mock.calls[3][0]).toContain('(second)');
      expect(select.mock.calls[3][1][0].value).toBe('cancel');
      expect(request).toHaveBeenCalledTimes(decision === 'yes' ? 2 : 1);
      if (decision === 'yes')
        expect(request).toHaveBeenLastCalledWith(
          '/api/pairing/devices/second',
          { method: 'DELETE' },
        );
    },
  );
});
