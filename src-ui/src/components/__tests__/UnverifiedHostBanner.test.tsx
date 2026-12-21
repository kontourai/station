// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BANNER_IDS, bannerStore } from '../../contexts/banner-store';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { BundledServiceBanner } from '../BundledServiceBanner';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../platform/native/tauriInvoke', () => ({ invokeTauri: invoke }));

const running = {
  phase: 'running' as const,
  attempt: 0,
  maxAttempts: 3,
  apiBase: null,
  port: 38141,
  lastExitCode: null,
  nextRetryInMs: null,
  logPath: null,
  desktopLogPath: null,
  ownership: 'sidecar' as const,
  canRunInBackground: false,
  failClosed: false,
  message: '',
};

function mount() {
  return render(
    <BundledServiceBanner
      status={running}
      onRestart={() => {}}
      onOpenConnections={() => {}}
    />,
  );
}

const shown = () =>
  bannerStore
    .getSnapshot()
    .find((item) => item.id === BANNER_IDS.unverifiedHost);

beforeEach(() => {
  invoke.mockReset();
  bannerStore.reset();
  deviceSettingsStore.resetMany(['developerToolsEnabled']);
});
afterEach(() => {
  cleanup();
  bannerStore.reset();
});

test('a running local checkout is labelled with Developer tools hidden, as a label only', async () => {
  invoke.mockResolvedValue('Local checkout (unverified)');
  expect(deviceSettingsStore.get('developerToolsEnabled')).toBe(false);
  const view = mount();
  await waitFor(() => expect(shown()).toBeTruthy());
  const item = shown()!;
  expect(item.badge).toBe('Local checkout (unverified)');
  expect(item.tone).toBe('warning');
  // No control, dismissal or diagnostic rides along.
  expect(item.actions ?? []).toEqual([]);
  expect(item.dismissible).toBeFalsy();
  expect(item.detail).toBeUndefined();
  // Only the indicator was asked for, never the developer host status.
  expect(invoke.mock.calls).toEqual([['desktop_unverified_host']]);
  view.unmount();
  expect(shown()).toBeUndefined();
});

test.each([
  ['a verified host', null],
  ['any other answer', 'Local checkout'],
])('%s shows no label', async (_, answer) => {
  invoke.mockResolvedValue(answer);
  mount();
  await act(async () => {});
  expect(shown()).toBeUndefined();
});

test('a build without the command shows no label', async () => {
  invoke.mockRejectedValue(new Error('unknown command'));
  mount();
  await act(async () => {});
  expect(shown()).toBeUndefined();
});
