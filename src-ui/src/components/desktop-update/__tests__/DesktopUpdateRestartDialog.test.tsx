/** @vitest-environment jsdom */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DesktopUpdateRestartDialog } from '../DesktopUpdateRestartDialog';
import {
  desktopUpdateFixture,
  installFakeNativeUpdater,
} from './fakeNativeUpdater';

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));

const facts = vi.hoisted(() => ({
  supervisesBundledServer: true,
  apiBase: 'http://127.0.0.1:4141',
  bundled: null as null | Record<string, unknown>,
  turnsRead: {
    data: undefined as unknown,
    isError: false,
    isFetching: false,
  },
  runningTurnsQuery: vi.fn(),
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    supervisesBundledServer: facts.supervisesBundledServer,
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: facts.apiBase }),
}));
vi.mock('../../../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => facts.bundled,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useServerUpdateRunningTurnsQuery: (
    apiBase: string,
    options: { enabled: boolean },
  ) => {
    facts.runningTurnsQuery(apiBase, options);
    return facts.turnsRead;
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  installFakeNativeUpdater(native, desktopUpdateFixture('ready'));
  facts.supervisesBundledServer = true;
  facts.apiBase = 'http://127.0.0.1:4141';
  facts.bundled = null;
  facts.turnsRead = {
    data: { turns: [], hiddenCount: 0 },
    isError: false,
    isFetching: false,
  };
});

function open(state = desktopUpdateFixture('ready')) {
  const onClose = vi.fn();
  render(<DesktopUpdateRestartDialog state={state} onClose={onClose} />);
  const dialog = screen.getByRole('dialog');
  return { dialog, onClose };
}

describe('DesktopUpdateRestartDialog', () => {
  test('a desktop-owned server lists the running agent turns it interrupts', () => {
    facts.bundled = {
      ownership: 'sidecar',
      apiBase: 'http://127.0.0.1:4141/',
    };
    facts.turnsRead.data = {
      turns: [
        { sessionId: 't-1', title: 'Refactor the importer' },
        { sessionId: 't-3', title: 'Write release notes' },
      ],
      hiddenCount: 2,
    };
    const { dialog } = open();
    const body = within(dialog);
    expect(
      body.getByText(/built-in server restarts with the app/),
    ).not.toBeNull();
    expect(
      body.getByText('Restarting will interrupt 4 running agent turns.'),
    ).not.toBeNull();
    const items = body.getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual(['Refactor the importer', 'Write release notes']);
    expect(body.queryByText(/resume/i)).toBeNull();
    expect(body.getByText('2 running turns are private.')).not.toBeNull();
    expect(facts.runningTurnsQuery).toHaveBeenCalledWith(facts.apiBase, {
      enabled: true,
    });
    expect(body.getByText('Installed version 0.1.11')).not.toBeNull();
    expect(body.getByText('Update version 0.1.12')).not.toBeNull();
  });

  test('an installed service keeps running, and no turns are listed', () => {
    facts.bundled = { ownership: 'service', apiBase: 'http://127.0.0.1:4141' };
    const { dialog } = open();
    const body = within(dialog);
    expect(
      body.getByText(/Station service and its agents keep running/),
    ).not.toBeNull();
    expect(body.queryByRole('listitem')).toBeNull();
    expect(body.queryByText(/interrupted/)).toBeNull();
    expect(facts.runningTurnsQuery).toHaveBeenCalledWith(facts.apiBase, {
      enabled: false,
    });
  });

  test('a server outside the app keeps running', () => {
    // The desktop's own sidecar serves a different address than this window.
    facts.bundled = { ownership: 'sidecar', apiBase: 'http://127.0.0.1:5151' };
    facts.apiBase = 'https://station.example.ts.net';
    const { dialog } = open();
    expect(
      within(dialog).getByText(
        /connected Station server and its agents keep running/,
      ),
    ).not.toBeNull();
    expect(within(dialog).queryByRole('listitem')).toBeNull();
  });

  test('an unreported server is unknown, not assumed safe', () => {
    facts.bundled = null;
    const { dialog } = open();
    const body = within(dialog);
    expect(
      body.getByText(/could not confirm whether its server restarts/),
    ).not.toBeNull();
    expect(body.queryByText('Nothing is running right now.')).toBeNull();
    expect(facts.runningTurnsQuery).toHaveBeenCalledWith(facts.apiBase, {
      enabled: false,
    });
  });

  test('an unanswered session list is disclosed', () => {
    facts.bundled = { ownership: 'sidecar', apiBase: 'http://127.0.0.1:4141' };
    facts.turnsRead = { data: undefined, isError: true, isFetching: false };
    const { dialog } = open();
    expect(within(dialog).getByRole('alert').textContent).toMatch(
      /could not list running agent turns/,
    );
  });

  /** Lets any invoke that a click started (behind a dynamic import) land. */
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }

  test('Later closes without installing; Restart now installs', async () => {
    const { onClose } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(onClose).toHaveBeenCalledOnce();
    await settle();
    expect(native.invoke).not.toHaveBeenCalledWith(
      'desktop_update_install',
      undefined,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    await waitFor(() =>
      expect(native.invoke).toHaveBeenCalledWith(
        'desktop_update_install',
        undefined,
      ),
    );
  });

  test('Restart now waits until the running turns are known', async () => {
    facts.bundled = { ownership: 'sidecar', apiBase: 'http://127.0.0.1:4141' };
    facts.turnsRead = { data: undefined, isError: false, isFetching: true };
    open();
    const restart = screen.getByRole('button', {
      name: 'Restart now',
    }) as HTMLButtonElement;
    expect(restart.disabled).toBe(true);
    fireEvent.click(restart);
    await settle();
    expect(native.invoke).not.toHaveBeenCalledWith(
      'desktop_update_install',
      undefined,
    );
  });

  test('a refused install does not leave the dialog installing', async () => {
    // The native side answers with a state that is not installing (here:
    // nothing ready any more), so the request is over.
    installFakeNativeUpdater(native, desktopUpdateFixture('ready'), {
      desktop_update_install: async () => desktopUpdateFixture('available'),
    });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(
      (await screen.findByRole('button', {
        name: /Installing/,
      })) as HTMLElement,
    ).not.toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Restart now' }),
      ).not.toBeNull(),
    );
    expect(
      (screen.getByRole('button', { name: 'Later' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  test.each([
    ['http://localhost:4141', 'http://127.0.0.1:4141/'],
    ['http://[::1]:4141', 'http://localhost:4141'],
    ['http://0.0.0.0:4141', 'http://[::ffff:127.0.0.1]:4141'],
    ['http://station.localhost:4141', 'http://127.0.0.1:4141'],
  ])('loopback names compare equal (%s vs %s)', (sidecar, window) => {
    facts.bundled = { ownership: 'sidecar', apiBase: sidecar };
    facts.apiBase = window;
    const { dialog } = open();
    expect(
      within(dialog).getByText(/built-in server restarts with the app/),
    ).not.toBeNull();
  });

  test.each([
    'http://0.0.0.0:9999',
    'http://[::ffff:127.0.0.1]:9999',
    'http://station.localhost:9999',
  ])('a mismatch on another loopback name (%s) is unknown', (window) => {
    facts.bundled = { ownership: 'sidecar', apiBase: 'http://127.0.0.1:4141' };
    facts.apiBase = window;
    const { dialog } = open();
    expect(
      within(dialog).getByText(/could not confirm whether its server restarts/),
    ).not.toBeNull();
  });

  test('another loopback server while a sidecar runs is unknown, not safe', () => {
    facts.bundled = { ownership: 'sidecar', apiBase: 'http://127.0.0.1:4141' };
    facts.apiBase = 'http://localhost:9999';
    const { dialog } = open();
    expect(
      within(dialog).getByText(/could not confirm whether its server restarts/),
    ).not.toBeNull();
    expect(within(dialog).queryByText(/keeps running/)).toBeNull();
  });

  test('a failed install says nothing restarted and offers Try again', () => {
    const { dialog } = open(desktopUpdateFixture('installFailed'));
    const body = within(dialog);
    expect(body.getByRole('alert').textContent).toBe(
      'The update could not install. Station is still running.',
    );
    expect(
      body.getByText('failed to move the new app into place'),
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Retry install' }),
    ).not.toBeNull();
  });

  test('an observed full disk gives a recovery step and copies its full diagnostic', async () => {
    const state = desktopUpdateFixture('installFailed');
    const diagnostic =
      'failed to unpack Station Nightly.app/Contents/Resources/library: No space left on device';
    state.error = {
      context: 'install',
      reason: 'disk-full',
      message: diagnostic,
      version: '0.1.12',
    };
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previousClipboard = navigator.clipboard;
    Object.assign(navigator, { clipboard: { writeText } });
    try {
      const { dialog } = open(state);
      const body = within(dialog);
      expect(body.getByRole('alert').textContent).toBe(
        'Free up disk space, then retry the update.',
      );
      fireEvent.click(body.getByText('Technical details'));
      fireEvent.click(body.getByRole('button', { name: 'Copy details' }));
      expect(await body.findByText('Copied to clipboard')).toBeTruthy();
      expect(writeText).toHaveBeenCalledWith(diagnostic);
    } finally {
      Object.assign(navigator, { clipboard: previousClipboard });
    }
  });

  test('a folder that others can change is named, with what to do about it', () => {
    const state = desktopUpdateFixture('installFailed');
    const message =
      "Station can't update safely: PC\\guest can change C:\\Users\\sam\\AppData\\Local. Nothing was changed. To fix it, then try again:\n1. Open File Explorer, paste C:\\Users\\sam\\AppData\\Local into the address bar and press Enter.\n2. Right-click an empty spot and choose Properties, then Security, then Edit.\n3. Choose PC\\guest, then Remove, then OK.";
    state.error = {
      context: 'install',
      reason: 'folder-not-private',
      message,
      version: '0.1.12',
    };
    const { dialog } = open(state);
    expect(within(dialog).getByRole('alert').textContent).toBe(message);
  });

  test('while installing it cannot be dismissed', () => {
    open(desktopUpdateFixture('installing'));
    const later = screen.getByRole('button', {
      name: 'Later',
    }) as HTMLButtonElement;
    expect(later.disabled).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Close update dialog' }),
    ).toBeNull();
  });
});
