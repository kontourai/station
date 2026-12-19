import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import { afterEach, expect, test, vi } from 'vitest';
import { createActivityPorts } from '../audioActivity';
import { TauriNativePlatformAdapter } from '../tauri';
import { invokeTauri } from '../tauriInvoke';
import { completeNativeCapabilityReport } from './completeNativeCapabilityReportFixture';

vi.mock('../tauriInvoke', () => ({
  invokeTauri: vi.fn(async () => null),
  listenTauriPlugin: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));
const invoke = vi.mocked(invokeTauri);
const token = crypto.randomUUID();
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

test('only an explicit capability report offers the preview, including after a host change', async () => {
  const payload = completeNativeCapabilityReport('macos', {
    'audio-input-activity': { state: 'permission-required' },
  });
  const adapter = new TauriNativePlatformAdapter({
    invoke: async () => payload as never,
    listen: async () => () => {},
  });
  expect(adapter.capability('audio-input-activity').state).toBe('disabled');
  expect((await adapter.getCapabilityReport()).status).toBe('ok');
  expect(adapter.capability('audio-input-activity').state).toBe(
    'permission-required',
  );
  payload.capabilities = payload.capabilities.filter(
    (x) => x.id !== 'audio-input-activity',
  );
  expect((await adapter.getCapabilityReport()).status).toBe('ok');
  expect(adapter.capability('audio-input-activity').state).toBe('disabled');
});
test('desktop activation adds device ports only after the host reports them', async () => {
  const payload = completeNativeCapabilityReport('macos', {
    'audio-input-activity': { state: 'permission-required' },
  });
  const adapter = new TauriNativePlatformAdapter({
    invoke: async () => payload as never,
    listen: async () => () => {},
  });
  const activate = vi.fn();
  const { signal } = new AbortController();
  adapter.activatePlugin({ activate }, 'http://127.0.0.1:1', signal);
  expect(activate).toHaveBeenLastCalledWith({ apiBase: 'http://127.0.0.1:1' });
  await adapter.getCapabilityReport();
  const dispose = vi.fn();
  activate.mockReturnValueOnce(dispose);
  const release = adapter.activatePlugin(
    { activate },
    'http://127.0.0.1:1',
    signal,
  );
  const context = activate.mock.lastCall?.[0];
  expect(Object.keys(context).sort()).toEqual([
    'apiBase',
    'audioActivity',
    'deviceNotifications',
  ]);
  release?.();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(await context.audioActivity.watch(signal, vi.fn())).toBe('stopped');
  expect(invoke).not.toHaveBeenCalled();
});
test('consent precedes polling, only two booleans cross the SDK, cancellation releases the grant', async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const { audioActivity } = createActivityPorts(owner.signal);
  const receive = vi.fn();
  invoke
    .mockResolvedValueOnce(token)
    .mockResolvedValueOnce({
      browser: true,
      communication: false,
      name: 'private',
    })
    .mockResolvedValueOnce({ browser: false, communication: true });
  expect(invoke).not.toHaveBeenCalled();
  const done = audioActivity.watch(new AbortController().signal, receive);
  await vi.advanceTimersByTimeAsync(2000);
  expect(receive.mock.calls).toEqual([
    [{ browser: true, communication: false }],
    [{ browser: false, communication: true }],
  ]);
  owner.abort();
  expect(await done).toBe('stopped');
  expect(invoke.mock.calls).toEqual(
    ['start', 'sample', 'sample', 'stop'].map((action) => [
      'station_audio_activity',
      { request: action === 'start' ? { action } : { action, token } },
    ]),
  );
  expect(vi.getTimerCount()).toBe(0);
});
test('denial and malformed results never become activity or an idle sample', async () => {
  const { audioActivity } = createActivityPorts(new AbortController().signal);
  const receive = vi.fn();
  const { signal } = new AbortController();
  invoke.mockResolvedValueOnce(null);
  expect(await audioActivity.watch(signal, receive)).toBe('denied');
  expect(invoke).toHaveBeenCalledTimes(1);
  invoke.mockResolvedValueOnce(token).mockResolvedValueOnce({ browser: 1 });
  expect(await audioActivity.watch(signal, receive)).toBe('unavailable');
  expect(receive).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith('station_audio_activity', {
    request: { action: 'stop', token },
  });
});
test('a late native approval after closing the watcher is released without sampling', async () => {
  const { audioActivity } = createActivityPorts(new AbortController().signal);
  const owner = new AbortController();
  invoke.mockResolvedValueOnce(token);
  const done = audioActivity.watch(owner.signal, vi.fn());
  owner.abort();
  expect(await done).toBe('stopped');
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith('station_audio_activity', {
    request: { action: 'stop', token },
  });
});
test('device banners need their own approval and expire with the installation', async () => {
  const owner = new AbortController();
  const { deviceNotifications } = createActivityPorts(owner.signal);
  const message = { title: 'Example', body: 'Open app' };
  expect(await deviceNotifications.send(message)).toBe(false);
  expect(requestPermission).not.toHaveBeenCalled();
  vi.mocked(isPermissionGranted).mockResolvedValue(false);
  vi.mocked(requestPermission).mockResolvedValue('denied');
  expect(await deviceNotifications.requestPermission()).toBe(false);
  expect(await deviceNotifications.send(message)).toBe(false);
  vi.mocked(requestPermission).mockResolvedValue('granted');
  expect(await deviceNotifications.requestPermission()).toBe(true);
  expect(await deviceNotifications.send(message)).toBe(true);
  expect(sendNotification).toHaveBeenCalledWith(message);
  owner.abort();
  expect(await deviceNotifications.send(message)).toBe(false);
  expect(sendNotification).toHaveBeenCalledTimes(1);
});
test('a refused OS post reports false, and the next post can succeed', async () => {
  const { deviceNotifications } = createActivityPorts(
    new AbortController().signal,
  );
  const message = { title: 'Example', body: 'Open app' };
  vi.mocked(isPermissionGranted).mockResolvedValue(true);
  expect(await deviceNotifications.requestPermission()).toBe(true);
  vi.mocked(sendNotification).mockImplementationOnce(() => {
    throw new Error('OS refused');
  });
  expect(await deviceNotifications.send(message)).toBe(false);
  expect(await deviceNotifications.send(message)).toBe(true);
  expect(sendNotification).toHaveBeenCalledTimes(2);
});
