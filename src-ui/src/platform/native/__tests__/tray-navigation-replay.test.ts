import { describe, expect, it, vi } from 'vitest';
import {
  type TauriEventBridge,
  type TauriEventHandler,
  TauriNativePlatformAdapter,
} from '../tauri';
import { completeNativeCapabilityReport } from './completeNativeCapabilityReportFixture';

describe('Tauri tray navigation replay', () => {
  it.each(['android', 'ios'] as const)(
    'does not subscribe to tray IPC on %s',
    async (platform) => {
      const bridge: TauriEventBridge = {
        invoke: vi.fn(
          async () =>
            completeNativeCapabilityReport(platform, {
              'desktop-tray': { state: 'disabled', reason: 'desktop only' },
            }) as never,
        ),
        listen: vi.fn().mockResolvedValue(vi.fn()),
      };
      const adapter = new TauriNativePlatformAdapter(bridge);
      expect((await adapter.getCapabilityReport()).status).toBe('ok');

      const subscription = adapter.subscribeToTrayNavigation(vi.fn());
      await Promise.resolve();
      subscription.dispose();

      expect(bridge.listen).not.toHaveBeenCalled();
      expect(bridge.invoke).toHaveBeenCalledExactlyOnceWith(
        'native_capability_report',
      );
    },
  );

  it('subscribes before draining a destination queued before the renderer mounted', async () => {
    let wake: TauriEventHandler<unknown> | undefined;
    const calls: string[] = [];
    let replay = { id: 1, destination: 'coreUpdates' };
    const bridge: TauriEventBridge = {
      invoke: vi.fn(async (command, args) => {
        calls.push(`invoke:${command}`);
        if (command === 'ack_pending_tray_navigation') {
          expect(args).toEqual({ id: replay.id });
          return true as never;
        }
        return replay as never;
      }),
      listen: vi.fn(async (event, handler) => {
        calls.push(`listen:${event}`);
        wake = handler as TauriEventHandler<unknown>;
        return vi.fn();
      }),
    };
    const listener = vi.fn();
    const adapter = new TauriNativePlatformAdapter(bridge);

    const subscription = adapter.subscribeToTrayNavigation(listener);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledOnce());
    expect(calls).toEqual([
      'listen:station://tray-navigation',
      'invoke:take_pending_tray_navigation',
      'invoke:ack_pending_tray_navigation',
    ]);
    expect(listener).toHaveBeenCalledWith({ destination: 'coreUpdates' });

    replay = { id: 2, destination: 'desktopUpdates' };
    wake?.({ payload: null });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2));
    expect(listener).toHaveBeenLastCalledWith({
      destination: 'desktopUpdates',
    });

    replay = { id: 3, destination: 'serverUpdates' };
    wake?.({ payload: null });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(3));
    expect(listener).toHaveBeenLastCalledWith({ destination: 'serverUpdates' });

    replay = { id: 4, destination: 'connections' };
    wake?.({ payload: null });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(4));
    expect(listener).toHaveBeenLastCalledWith({ destination: 'connections' });
    replay = { id: 5, destination: 'desktopSetup' };
    wake?.({ payload: null });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(5));
    expect(listener).toHaveBeenLastCalledWith({ destination: 'desktopSetup' });
    subscription.dispose();
  });

  it('refuses a replay whose destination is outside the closed set', async () => {
    const bridge: TauriEventBridge = {
      invoke: vi.fn(async (_command, args) => {
        if ((args as { id?: number } | undefined)?.id === 12) {
          return true as never;
        }
        return {
          id: 12,
          destination: '/settings?highlight=desktop-app-updates',
        } as never;
      }),
      listen: vi.fn().mockResolvedValue(vi.fn()),
    };
    const listener = vi.fn();
    const onError = vi.fn();
    const adapter = new TauriNativePlatformAdapter(bridge);

    adapter.subscribeToTrayNavigation(listener, onError);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

    expect(listener).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith({
      code: 'listener-registration-failed',
      message:
        'Station refused a malformed tray navigation replay; the native lease was left for renderer recovery.',
    });
  });

  it.each(['connections', 'desktopUpdates', 'serverUpdates'] as const)(
    'does not acknowledge a %s replay lease when disposal wins the invoke race',
    async (destination) => {
      let resolveReplay: ((value: unknown) => void) | undefined;
      const bridge: TauriEventBridge = {
        invoke: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveReplay = resolve;
            }) as never,
        ),
        listen: vi.fn().mockResolvedValue(vi.fn()),
      };
      const listener = vi.fn();
      const onError = vi.fn();
      const adapter = new TauriNativePlatformAdapter(bridge);

      const subscription = adapter.subscribeToTrayNavigation(listener, onError);
      await vi.waitFor(() =>
        expect(bridge.invoke).toHaveBeenCalledWith(
          'take_pending_tray_navigation',
        ),
      );
      subscription.dispose();
      resolveReplay?.({ id: 7, destination });
      await Promise.resolve();
      await Promise.resolve();

      expect(listener).not.toHaveBeenCalled();
      expect(bridge.invoke).not.toHaveBeenCalledWith(
        'ack_pending_tray_navigation',
        expect.anything(),
      );
      expect(onError).toHaveBeenCalledWith({
        code: 'listener-registration-failed',
        message:
          'Station deferred tray navigation because its renderer subscription was disposed before delivery.',
      });
    },
  );

  it('acknowledges before listener disposal can hand the destination to a successor', async () => {
    const calls: string[] = [];
    const bridge: TauriEventBridge = {
      invoke: vi.fn(async (command) => {
        calls.push(command);
        if (command === 'take_pending_tray_navigation') {
          return { id: 9, destination: 'pairedDevices' } as never;
        }
        return true as never;
      }),
      listen: vi.fn().mockResolvedValue(vi.fn()),
    };
    const adapter = new TauriNativePlatformAdapter(bridge);
    let subscription: ReturnType<typeof adapter.subscribeToTrayNavigation>;
    const listener = vi.fn(() => subscription.dispose());

    subscription = adapter.subscribeToTrayNavigation(listener);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledOnce());

    expect(calls).toEqual([
      'take_pending_tray_navigation',
      'ack_pending_tray_navigation',
    ]);
    expect(bridge.invoke).toHaveBeenCalledWith('ack_pending_tray_navigation', {
      id: 9,
    });
  });

  it('does not deliver a replay after native acknowledgement rejects ownership', async () => {
    const bridge: TauriEventBridge = {
      invoke: vi.fn(async (command) => {
        if (command === 'take_pending_tray_navigation') {
          return { id: 10, destination: 'connections' } as never;
        }
        return false as never;
      }),
      listen: vi.fn().mockResolvedValue(vi.fn()),
    };
    const listener = vi.fn();
    const onError = vi.fn();
    const adapter = new TauriNativePlatformAdapter(bridge);

    adapter.subscribeToTrayNavigation(listener, onError);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

    expect(listener).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith({
      code: 'listener-registration-failed',
      message:
        'Station refused a stale tray navigation replay before delivery.',
    });
  });

  it('reports when disposal wins after acknowledgement consumed the replay', async () => {
    let resolveAcknowledgement: ((value: unknown) => void) | undefined;
    const bridge: TauriEventBridge = {
      invoke: vi.fn((command) => {
        if (command === 'take_pending_tray_navigation') {
          return Promise.resolve({
            id: 11,
            destination: 'pairedDevices',
          }) as never;
        }
        return new Promise((resolve) => {
          resolveAcknowledgement = resolve;
        }) as never;
      }),
      listen: vi.fn().mockResolvedValue(vi.fn()),
    };
    const listener = vi.fn();
    const onError = vi.fn();
    const adapter = new TauriNativePlatformAdapter(bridge);

    const subscription = adapter.subscribeToTrayNavigation(listener, onError);
    await vi.waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith(
        'ack_pending_tray_navigation',
        { id: 11 },
      ),
    );
    subscription.dispose();
    resolveAcknowledgement?.(true);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

    expect(listener).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith({
      code: 'listener-registration-failed',
      message:
        'Station consumed tray navigation but its renderer subscription was disposed before delivery.',
    });
  });

  it('reports a failed pending-destination drain instead of dropping it silently', async () => {
    const bridge: TauriEventBridge = {
      invoke: vi.fn().mockRejectedValue(new Error('IPC unavailable')),
      listen: vi.fn().mockResolvedValue(vi.fn()),
    };
    const onError = vi.fn();
    const adapter = new TauriNativePlatformAdapter(bridge);

    adapter.subscribeToTrayNavigation(vi.fn(), onError);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onError).toHaveBeenCalledWith({
      code: 'listener-registration-failed',
      message: 'Station could not replay tray navigation: IPC unavailable',
    });
  });
});
