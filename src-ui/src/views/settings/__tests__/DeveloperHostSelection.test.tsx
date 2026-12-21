/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { DeveloperHostState } from '../../../platform/native/developerHost';
import { DeveloperFeatures } from '../DeveloperFeatures';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/native/tauriInvoke', () => ({
  invokeTauri: invoke,
}));

const local: DeveloperHostState = {
  enabled: true,
  selection: { source: 'local-checkout', checkout: '/work/station' },
  running: {
    source: 'local-checkout',
    channel: 'nightly',
    version: '0.14.0-nightly.2',
    verified: false,
    launcherProtocol: null,
    minClientProtocol: null,
  },
  label: 'Developer host · Local checkout 0.14.0-nightly.2 (unverified)',
  appChannel: 'stable',
  supervisor: 'app',
  appLauncherProtocol: 1,
  appClientProtocol: 4,
  restartRequired: false,
};

beforeEach(() => {
  invoke.mockReset();
  deviceSettingsStore.resetMany(['developerToolsEnabled']);
});
afterEach(() => {
  cleanup();
  deviceSettingsStore.resetMany(['developerToolsEnabled']);
});

test('with Developer tools off, no developer host control or diagnostic appears and the shell is never asked', async () => {
  invoke.mockResolvedValue(local);
  render(<DeveloperFeatures />);
  await act(async () => {});
  expect(screen.queryByRole('heading', { name: 'Developer host' })).toBeNull();
  expect(screen.queryByText(/Local checkout/)).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

test('Developer tools shows the running host, its source, supervisor and both protocols, labelling a local checkout', async () => {
  invoke.mockResolvedValue(local);
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  render(<DeveloperFeatures />);
  await screen.findByRole('heading', { name: 'Developer host' });
  expect(invoke).toHaveBeenCalledWith('desktop_developer_host', {
    action: 'status',
    channel: null,
    version: null,
  });
  expect(screen.getByRole('status').textContent).toBe(local.label);
  expect(screen.getByText('Local checkout (unverified)')).toBeTruthy();
  expect(screen.getByText('This app (only while it is open)')).toBeTruthy();
  expect(
    screen.getByText(/Host needs not reported · App speaks 4/),
  ).toBeTruthy();
  act(() => deviceSettingsStore.set('developerToolsEnabled', false));
  expect(screen.queryByRole('heading', { name: 'Developer host' })).toBeNull();
});

test('a version request sends only a channel and version, never a path', async () => {
  invoke.mockResolvedValueOnce({
    ...local,
    selection: null,
    running: null,
    label: null,
  });
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  render(<DeveloperFeatures />);
  fireEvent.change(await screen.findByLabelText('Host channel'), {
    target: { value: 'stable' },
  });
  fireEvent.change(screen.getByLabelText(/Host version/), {
    target: { value: '0.12.1' },
  });
  invoke.mockResolvedValueOnce({ ...local, restartRequired: true });
  fireEvent.click(screen.getByRole('button', { name: 'Use this host' }));
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith('desktop_developer_host', {
      action: 'version',
      channel: 'stable',
      version: '0.12.1',
    }),
  );
  expect(
    await screen.findByRole('button', { name: 'Restart to apply' }),
  ).toBeTruthy();
});

test('builds without the managed host show nothing', async () => {
  invoke.mockRejectedValue(new Error('unknown command'));
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  render(<DeveloperFeatures />);
  await act(async () => {});
  expect(screen.queryByRole('heading', { name: 'Developer host' })).toBeNull();
});
