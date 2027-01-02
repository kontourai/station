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
  expect(screen.getByText(local.label!)).toBeTruthy();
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
  await screen.findByRole('button', { name: 'Host channel, Stable' });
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

const verified: DeveloperHostState = {
  ...local,
  selection: null,
  running: {
    source: 'verified-pointer',
    channel: 'stable',
    version: '0.13.0',
    verified: true,
    launcherProtocol: { min: 1, max: 1 },
    minClientProtocol: 4,
  },
  label: null,
  appChannel: 'stable',
};

async function openWith(state: DeveloperHostState) {
  invoke.mockResolvedValueOnce(state);
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  render(<DeveloperFeatures />);
  return {
    channel: await screen.findByRole('button', { name: /^Host channel,/ }),
    version: screen.getByLabelText(/Host version/) as HTMLInputElement,
  };
}

test.each([
  ['no saved choice follows the app channel', null, 'stable', ''],
  [
    'a saved channel',
    { source: 'channel', channel: 'nightly' } as const,
    'nightly',
    '',
  ],
  [
    'a saved pinned version',
    {
      source: 'pinned-version',
      channel: 'stable',
      version: '0.12.1',
    } as const,
    'stable',
    '0.12.1',
  ],
])('the form opens on %s', async (_, selection, channel, version) => {
  const form = await openWith({ ...verified, selection });
  expect(form.channel.textContent?.trim().toLowerCase()).toBe(channel);
  expect(form.version.value).toBe(version);
});

test('a confirmed change moves the form; a cancelled one or an error keeps the edits', async () => {
  const form = await openWith(verified);
  fireEvent.click(form.channel);
  fireEvent.click(
    await screen.findByRole('menuitemradio', { name: 'Nightly' }),
  );
  fireEvent.change(form.version, { target: { value: '0.14.0-nightly.2' } });
  // Cancelled in the native dialog: the same saved choice comes back.
  invoke.mockResolvedValueOnce(verified);
  fireEvent.click(screen.getByRole('button', { name: 'Use this host' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(form.channel.textContent?.trim().toLowerCase()).toBe('nightly');
  expect(form.version.value).toBe('0.14.0-nightly.2');
  // Refused: the reason shows and the edits stay.
  invoke.mockRejectedValueOnce('That host version is unavailable.');
  fireEvent.click(screen.getByRole('button', { name: 'Use this host' }));
  expect(
    await screen.findByText('That host version is unavailable.'),
  ).toBeTruthy();
  expect(form.version.value).toBe('0.14.0-nightly.2');
  // Confirmed elsewhere (a reset): the form shows the new saved choice.
  invoke.mockResolvedValueOnce({
    ...verified,
    selection: { source: 'channel', channel: 'stable' },
    restartRequired: false,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Use this host' }));
  await waitFor(() =>
    expect(form.channel.textContent?.trim().toLowerCase()).toBe('stable'),
  );
  expect(form.version.value).toBe('');
});

test('diagnostics pair each label with its own value', async () => {
  await openWith(verified);
  const list = screen.getByText('Running host').closest('dl')!;
  const pairs = [...list.querySelectorAll(':scope > div')].map((group) => [
    group.querySelector('dt')?.textContent,
    group.querySelector('dd')?.textContent,
  ]);
  expect(pairs).toEqual([
    ['Running host', '0.13.0'],
    ['Host channel', 'stable'],
    ['App channel', 'stable'],
    ['Source', 'Verified channel pointer'],
    ['Supervisor', 'This app (only while it is open)'],
    ['Launcher protocol', 'Host 1–1 · App 1'],
    ['Client protocol', 'Host needs 4 · App speaks 4'],
  ]);
});
