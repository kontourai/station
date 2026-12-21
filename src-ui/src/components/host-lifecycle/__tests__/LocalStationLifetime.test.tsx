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
import type { DesktopLifecycleView } from '../../../platform/native/hostLifecycle';
import { DesktopSetup } from '../../first-run/DesktopSetup';
import { LocalStationLifetime } from '../LocalStationLifetime';

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isDesktop: true }),
}));

// Native strings from src-desktop/src/host_lifecycle.rs.
const PREVIEW_OFF =
  'Turn on “Background Station preview on this device” in Settings to choose how long Station runs.';
const UNSUPPORTED =
  'Keeping Station running in the background needs macOS 13 or later.';
// The view `desktop_lifecycle` serializes (`DesktopLifecycleView`).
const off: DesktopLifecycleView = {
  preview: false,
  mode: 'app-only',
  backgroundOffered: false,
  recommended: 'app-only',
  reason: PREVIEW_OFF,
  agent: null,
  agentExplanation: null,
  activeTurns: null,
  recovering: false,
  serviceRunning: null,
};
const offered: DesktopLifecycleView = {
  ...off,
  preview: true,
  backgroundOffered: true,
  recommended: 'background',
  reason: null,
  activeTurns: 0,
};

let lifecycle: (action: string) => unknown;
let setup: (action: string) => unknown;
const listeners = new Set<(event: { payload: unknown }) => void>();
const emit = (payload: unknown) =>
  act(() => {
    for (const listener of listeners) listener({ payload });
  });
const actions = () =>
  native.invoke.mock.calls
    .filter(([command]) => command === 'desktop_lifecycle')
    .map(([, request]) => request.action);

beforeEach(() => {
  native.invoke.mockReset();
  native.listen.mockReset();
  listeners.clear();
  lifecycle = () => off;
  setup = (action) => (action === 'install' ? 'ready' : 'welcome');
  native.invoke.mockImplementation(
    async (command: string, { action }: { action: string }) => {
      if (command === 'desktop_lifecycle') return lifecycle(action);
      if (command === 'desktop_setup') return setup(action);
      throw new Error(`unexpected ${command}`);
    },
  );
  native.listen.mockImplementation(
    async (name: string, handler: (event: { payload: unknown }) => void) => {
      expect(name).toBe('station://desktop-lifecycle');
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
  );
});
afterEach(cleanup);

const radios = () => screen.queryAllByRole('radio') as HTMLInputElement[];
const radio = (name: RegExp) =>
  screen.getByRole('radio', { name }) as HTMLInputElement;

test('off by default: Updates shows nothing and Settings offers only the device preview', async () => {
  const updates = render(<LocalStationLifetime variant="updates" />);
  await waitFor(() => expect(actions()).toEqual(['status']));
  expect(updates.container.textContent).toBe('');
  updates.unmount();
  render(<LocalStationLifetime variant="settings" />);
  const preview = await screen.findByRole('switch', {
    name: 'Background Station preview on this device',
  });
  expect(preview.getAttribute('aria-checked')).toBe('false');
  expect(radios()).toEqual([]);
  expect(screen.queryByText(PREVIEW_OFF)).toBeNull();
  // Turning the preview on reveals the choice; it switches nothing.
  lifecycle = (action) => (action === 'enable-preview' ? offered : off);
  fireEvent.click(preview);
  await screen.findByRole('radio', {
    name: /Keep Station running when you close the app \(recommended\)/,
  });
  expect(actions()).toEqual(['status', 'status', 'enable-preview']);
  expect(radio(/Only while/).checked).toBe(true);
});

test('an older shell, an unmanaged app or an unreadable answer leaves every surface unchanged', async () => {
  for (const answer of [
    () => Promise.reject('Unknown command'),
    () => null,
    () => ({ ...offered, mode: 'forever' }),
  ]) {
    lifecycle = answer;
    const settings = render(<LocalStationLifetime variant="settings" />);
    await waitFor(() => expect(actions()).toEqual(['status']));
    await act(async () => {});
    expect(settings.container.textContent).toBe('');
    settings.unmount();
    native.invoke.mockClear();
  }
});

test('native events update the view without another read', async () => {
  lifecycle = () => offered;
  render(<LocalStationLifetime variant="updates" />);
  await screen.findByRole('radio', { name: /Keep Station running/ });
  // `status` itself emits the event: accepting it must not read again.
  for (let i = 0; i < 5; i += 1) emit(offered);
  emit({ ...offered, activeTurns: 2 });
  expect(screen.getByText(/2 agent turns are running/)).toBeTruthy();
  emit({ ...offered, mode: 'background' });
  expect(radio(/Keep Station running/).checked).toBe(true);
  // A malformed payload is ignored rather than replacing the view.
  emit({ preview: 'yes' });
  expect(radio(/Keep Station running/).checked).toBe(true);
  expect(actions()).toEqual(['status']);
});

test('a switch shows only what the native host reported', async () => {
  let answer: () => unknown = () => offered;
  lifecycle = (action) => (action === 'status' ? offered : answer());
  render(<LocalStationLifetime variant="settings" />);
  const background = await screen.findByRole('radio', {
    name: /Keep Station running/,
  });
  // Cancelled at the native confirmation: the mode is unchanged.
  fireEvent.click(background);
  expect(await screen.findByText('Nothing changed.')).toBeTruthy();
  expect(actions().at(-1)).toBe('switch-background');
  expect((background as HTMLInputElement).checked).toBe(false);
  answer = () =>
    Promise.reject(
      'Station could not read its running agent turns, so it did not switch. Try again once Station is connected.',
    );
  fireEvent.click(background);
  expect(
    await screen.findByText(/could not read its running agent turns/),
  ).toBeTruthy();
  expect((background as HTMLInputElement).checked).toBe(false);
  answer = () => ({ ...offered, mode: 'background' });
  fireEvent.click(background);
  expect(
    await screen.findByText('Station is restarting to switch.'),
  ).toBeTruthy();
  expect((background as HTMLInputElement).checked).toBe(true);
  // Turning the preview off is refused while in background mode.
  answer = () =>
    Promise.reject(
      'Switch to “Only while the app is open” before turning off the preview.',
    );
  fireEvent.click(
    screen.getByRole('switch', {
      name: 'Background Station preview on this device',
    }),
  );
  expect(
    await screen.findByText(/before turning off the preview/),
  ).toBeTruthy();
  expect(actions().at(-1)).toBe('disable-preview');
  // The UI never connects to the service or runs any other command.
  expect(
    native.invoke.mock.calls.filter(
      ([command]) => command !== 'desktop_lifecycle',
    ),
  ).toEqual([]);
});

test('without background support the app says why, and a background Station can still switch back', async () => {
  const unsupported = {
    ...offered,
    backgroundOffered: false,
    recommended: 'app-only',
    reason: UNSUPPORTED,
  } as const;
  lifecycle = () => unsupported;
  const first = render(<LocalStationLifetime variant="settings" />);
  expect(await screen.findByText(UNSUPPORTED)).toBeTruthy();
  expect(
    screen.getByText('Station runs only while the app is open.'),
  ).toBeTruthy();
  expect(radios()).toEqual([]);
  first.unmount();
  lifecycle = (action) =>
    action === 'open-login-items'
      ? { ...unsupported, mode: 'background' }
      : {
          ...unsupported,
          mode: 'background',
          agent: 'requires-approval',
          agentExplanation: 'Allow Station in Login Items to keep it running.',
        };
  render(<LocalStationLifetime variant="updates" />);
  const back = await screen.findByRole('radio', { name: /Only while/ });
  expect(radio(/Keep Station/).disabled).toBe(true);
  expect(screen.queryByText(/recommended/)).toBeNull();
  expect((back as HTMLInputElement).disabled).toBe(false);
  expect(screen.getByText(/Allow Station in Login Items/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open Login Items' }));
  await waitFor(() => expect(actions().at(-1)).toBe('open-login-items'));
});

test('a background Station is stopped and started only through the native host', async () => {
  let running = true;
  lifecycle = (action) => {
    if (action === 'stop-station') running = false;
    if (action === 'start-station') running = true;
    return { ...offered, mode: 'background', serviceRunning: running };
  };
  render(<LocalStationLifetime variant="settings" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop Station' }));
  await waitFor(() => expect(actions().at(-1)).toBe('stop-station'));
  fireEvent.click(await screen.findByRole('button', { name: 'Start Station' }));
  await waitFor(() => expect(actions().at(-1)).toBe('start-station'));
  expect(
    await screen.findByRole('button', { name: 'Stop Station' }),
  ).toBeTruthy();
});

test('app-only mode and an unknown service state offer no stop or start', async () => {
  lifecycle = () => ({ ...offered, mode: 'background', serviceRunning: null });
  const first = render(<LocalStationLifetime variant="settings" />);
  await screen.findByRole('group', { name: 'Local Station' });
  expect(
    screen.queryByRole('button', { name: /Stop Station|Start Station/ }),
  ).toBeNull();
  first.unmount();
  lifecycle = () => ({ ...offered, serviceRunning: true });
  render(<LocalStationLifetime variant="settings" />);
  await screen.findByRole('group', { name: 'Local Station' });
  expect(
    screen.queryByRole('button', { name: /Stop Station|Start Station/ }),
  ).toBeNull();
});

test('a pending recovery disables the choice', async () => {
  lifecycle = () => ({ ...offered, recovering: true });
  render(<LocalStationLifetime variant="updates" />);
  expect(
    await screen.findByText('Station is finishing an earlier switch.'),
  ).toBeTruthy();
  const group = screen.getByRole('group', {
    name: 'Local Station',
  }) as HTMLFieldSetElement;
  expect(group.disabled).toBe(true);
  expect(radios().every((input) => input.matches(':disabled'))).toBe(true);
});

function Setup({ firstRun }: { firstRun: boolean }) {
  return (
    <DesktopSetup
      state="welcome"
      firstRun={firstRun}
      onChange={() => {}}
      onClose={() => {}}
      onConnect={() => {}}
    />
  );
}

test('local setup stays app-only and never reads or changes the lifetime', async () => {
  // The native lifetime view exists only for an installed host, so first
  // run and Add Station keep today's app-only setup (#6020).
  lifecycle = () => offered;
  for (const firstRun of [true, false]) {
    native.invoke.mockClear();
    const view = render(<Setup firstRun={firstRun} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Set up on this computer' }),
    );
    await waitFor(() =>
      expect(native.invoke).toHaveBeenCalledWith('desktop_setup', {
        action: 'install',
      }),
    );
    await act(async () => {});
    expect(radios()).toEqual([]);
    expect(
      screen.getByText(/run Station locally while the app is open/),
    ).toBeTruthy();
    expect(actions()).toEqual([]);
    expect(native.listen).not.toHaveBeenCalled();
    view.unmount();
  }
});
