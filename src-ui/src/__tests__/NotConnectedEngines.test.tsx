/**
 * @vitest-environment jsdom
 *
 * A failed first add leaves a saved connection whose engine never
 * registered. GET /acp/connections does not list it (it is not an installed
 * engine, station#1548); the Engines page lists it beside the engines and its
 * page offers the repairs it needs, never the controls of an engine Station
 * has.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openOverflow, overflowItems } from './helpers/overflow-menu';

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  remove: vi.fn(),
  update: vi.fn(),
  startChat: vi.fn(),
}));

/** What GET /acp/connections/unregistered answers after two failed adds. */
const unregistered = [
  {
    id: 'stub',
    name: 'Stub Engine',
    command: 'stub-acp',
    argsConfigured: true as const,
    icon: '🔌',
    enabled: true,
    status: 'unavailable',
    modes: [],
    sessionId: null,
    mcpServers: [],
    currentModel: null,
    lastError: { phase: 'spawn', message: 'spawn stub-acp ENOENT' },
  },
  {
    id: 'kiro',
    name: 'Kiro CLI',
    command: 'kiro-cli',
    argsConfigured: true as const,
    icon: '🔌',
    enabled: true,
    status: 'unavailable',
    modes: [],
    sessionId: null,
    mcpServers: [],
    currentModel: null,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    command: 'cursor-agent',
    argsConfigured: true as const,
    icon: '🔌',
    enabled: true,
    status: 'unavailable',
    modes: [],
    sessionId: null,
    mcpServers: [],
    currentModel: null,
    lastError: {
      phase: 'session creation',
      message: 'Authentication required',
      code: 'engine-sign-in-required',
    },
  },
];

let accessCurrent = true;
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'setup',
    isCurrent: () => accessCurrent,
  }),
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));

// The page names itself in the Customize frame's header, and its actions go to
// the frame's action slot. There is no frame here: the header is captured and
// drawn as the frame draws it, and the actions are drawn in place.
const published = vi.hoisted(() => ({
  last: null as { title: unknown; subtitle?: unknown } | null,
}));
vi.mock('../views/CustomizeSectionFrame', () => ({
  useCustomizeDetailHeader: (detail: {
    title: unknown;
    subtitle?: unknown;
  }) => {
    published.last = detail;
  },
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../components/engine-sign-in/useMayNotSignIn', () => ({
  useMayNotSignIn: () => false,
}));
vi.mock('../components/engine-sign-in/ChatSignIn', () => ({
  ChatSignIn: ({ engineId }: { engineId: string }) => (
    <div role="dialog" aria-label={`Signing in to ${engineId}`} />
  ),
}));
vi.mock('../components/page-frame', () => ({
  PageFrameActions: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
/** The frame's one h1, drawn from what the page published. */
function frameTitle() {
  render(<h1>{published.last?.title as ReactNode}</h1>);
  return screen.getByRole('heading', { level: 1 });
}

vi.mock('../hooks/useACPConnections', () => ({
  useACPConnections: () => ({
    data: [],
    error: null,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useACPConnectionRegistry: () => ({ data: [] }),
  useACPConnectionProbeStatuses: () => ({ data: undefined }),
}));

vi.mock('../components/acp-connections/useStartChatWithEngine', () => ({
  useStartChatWithEngine: () => ({
    start: mocks.startChat,
    pending: false,
    notice: null,
  }),
}));

vi.mock('@kontourai/station-sdk/engine-setup', () => ({
  useEngineStationTools: () => ({
    query: { data: { selected: false, supported: true } },
    enable: {},
    repair: {},
  }),
}));

vi.mock('@kontourai/station-sdk', async (importActual) => ({
  ...(await (async () => {
    const actual =
      await importActual<typeof import('@kontourai/station-sdk')>();
    return {
      splitACPArgs: actual.splitACPArgs,
      joinACPArgs: actual.joinACPArgs,
      useQueryClient: () => ({ invalidateQueries: vi.fn() }),
    };
  })()),
  useCreateACPConnectionMutation: () => ({ mutateAsync: vi.fn() }),
  useDeleteACPConnectionMutation: () => ({ mutateAsync: mocks.remove }),
  useInstallACPConnectionRegistryEntryMutation: () => ({
    mutateAsync: vi.fn(),
  }),
  useCheckACPConnectionMutation: () => ({ mutateAsync: mocks.check }),
  useUpdateACPConnectionMutation: () => ({ mutateAsync: mocks.update }),
}));

import { captureTroubleshootSeeds } from '../components/troubleshoot/__tests__/captureTroubleshootSeeds';
import { NotConnectedEngineDetail } from '../views/NotConnectedEngineDetail';

afterEach(() => {
  accessCurrent = true;
  for (const mock of Object.values(mocks)) mock.mockReset();
});

/** The owner's half, as `AgentConnectionView` keeps it. */
function Page({ index, custom }: { index: number; custom: boolean }) {
  const [repairing, setRepairing] = useState<'recheck' | 'edit' | null>(null);
  return (
    <NotConnectedEngineDetail
      engine={{ connection: unregistered[index], custom }}
      repairing={repairing}
      onRepairingChange={setRepairing}
      onRemoved={vi.fn()}
    />
  );
}

describe('a saved engine that never connected', () => {
  test('that only wants a sign-in offers it, and no check that cannot help', async () => {
    render(<Page index={2} custom={false} />);
    expect(frameTitle().textContent).toMatch(/Sign in required$/);
    expect(screen.queryByRole('button', { name: 'Connect again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Cursor' }));
    await screen.findByRole('dialog', { name: 'Signing in to cursor' });
  });

  test('reads as Not connected yet with safe recovery when launch fails', () => {
    render(<Page index={0} custom />);

    // One title, the frame's: the engine's name with its state as a pill. The
    // page draws no heading of its own for the engine.
    const title = frameTitle();
    expect(title.textContent).toMatch(/Stub EngineNot connected$/);
    expect(title.querySelector('.status-pill--negative')?.textContent).toBe(
      'Not connected',
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryAllByRole('heading', { name: /Stub Engine/ })).toEqual([
      title,
    ]);
    // Its repairs are the frame's actions: Connect again, and Remove engine.
    expect(screen.getByRole('button', { name: 'Connect again' })).toBeTruthy();
    expect(
      screen.getByText(
        "Station saved this engine but couldn't connect. Its agent appears once it connects.",
      ),
    ).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Check connection' }),
    ).toBeNull();
  });

  test('the body is the page’s filled error callout, then titled sections: no untitled card, no outlined notice', () => {
    const { container } = render(<Page index={0} custom />);
    const main = container.querySelector('.page-columns__main') as HTMLElement;
    const callout = main.firstElementChild as HTMLElement;
    expect(callout.classList.contains('page-callout')).toBe(true);
    expect(callout.classList.contains('page-callout--error')).toBe(true);
    expect(callout.classList.contains('page-callout--filled')).toBe(true);
    // The title matches the header's pill; the words say why, then the cause.
    expect(
      within(callout).getByRole('heading', {
        level: 2,
        name: 'Not connected',
      }),
    ).toBeTruthy();
    expect(callout.textContent).toContain(
      "Station saved this engine but couldn't connect.",
    );
    expect(callout.textContent).toContain('Try again in a moment.');
    // Connect again is the header's: the callout offers only Troubleshoot.
    expect(
      within(callout).queryByRole('button', { name: 'Connect again' }),
    ).toBeNull();
    expect(
      within(callout).getByRole('button', { name: 'Troubleshoot' }),
    ).toBeTruthy();
    expect(container.querySelector('.acp-add-dialog__result')).toBeNull();
    // Every section on the page is titled; the sign-in one says so.
    const sections = Array.from(container.querySelectorAll('.page-section'));
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections)
      expect(section.querySelector('.page-section__title')).not.toBeNull();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Sign-in' }),
    ).toBeTruthy();
  });

  test('Sign in is a page-level action at the default size, like Install (#5882)', () => {
    render(<Page index={0} custom />);
    const signIn = screen.getByRole('button', {
      name: 'Sign in to Stub Engine',
    });
    expect(signIn.className).toContain('button');
    expect(signIn.className).not.toContain('button--small');
  });

  test('an engine that is slow to connect is a warning callout under its own title', () => {
    const original = unregistered[0];
    unregistered[0] = { ...unregistered[0], status: 'slow' } as never;
    try {
      const { container } = render(<Page index={0} custom />);
      const callout = container.querySelector('.page-columns__main')
        ?.firstElementChild as HTMLElement;
      expect(callout.classList.contains('page-callout--warning')).toBe(true);
      expect(callout.classList.contains('page-callout--error')).toBe(false);
      expect(
        within(callout).getByRole('heading', { level: 2 }).textContent,
      ).toBe(frameTitle().querySelector('.status-pill')?.textContent);
    } finally {
      unregistered[0] = original!;
    }
  });

  test('a saved registry engine shows its own mark in the header, not initials', () => {
    const original = unregistered[1];
    unregistered[1] = {
      ...unregistered[1],
      id: 'goose-2',
      name: 'Goose',
      icon: '',
      registryId: 'goose',
    } as never;
    try {
      render(<Page index={1} custom={false} />);
      const title = frameTitle();
      expect(title.querySelector('[data-brand-key="goose"]')).not.toBeNull();
      expect(title.querySelector('.brand-icon__initials')).toBeNull();
    } finally {
      unregistered[1] = original!;
    }
  });

  test('an engine install older than Station supports says which version and how to update', () => {
    const original = unregistered[0];
    const message =
      'Google Antigravity 1.4.4 is installed, and Station needs 1.5.0 or later. Run agy update on the computer Station runs on, then check again.';
    unregistered[0] = {
      ...unregistered[0],
      name: 'Google Antigravity',
      lastError: {
        phase: 'initialize',
        code: 'engine-update-required',
        message,
      },
    } as never;
    try {
      render(<Page index={0} custom={false} />);
      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByText('Try again in a moment.')).toBeNull();
    } finally {
      unregistered[0] = original!;
    }
  });

  test('a managed engine that is not installed says so, rather than "try again"', () => {
    const original = unregistered[0];
    unregistered[0] = {
      ...unregistered[0],
      name: 'Kiro (KAS, no CLI)',
      lastError: {
        phase: 'spawn',
        code: 'managed-runtime-not-installed',
        message:
          "Kiro (KAS, no CLI) isn't installed yet. Install it from the engine's sign-in panel in Customize › Engines.",
      },
    } as never;
    try {
      render(<Page index={0} custom={false} />);
      expect(
        screen.getByText(
          "Kiro (KAS, no CLI) isn't installed yet. Install it from its sign-in panel.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText('Try again in a moment.')).toBeNull();
    } finally {
      unregistered[0] = original!;
    }
  });

  // #4470.
  test('offers Troubleshoot seeded with the engine’s last failure', () => {
    window.history.pushState({}, '', '/connections/engines/stub');
    const capture = captureTroubleshootSeeds();
    try {
      render(<Page index={0} custom />);
      fireEvent.click(screen.getByRole('button', { name: 'Troubleshoot' }));
      expect(capture.seeds).toEqual([
        {
          route: '/connections/engines/stub',
          errorSummary: 'engine-spawn: Stub Engine: spawn stub-acp ENOENT',
        },
      ]);
    } finally {
      capture.stop();
      window.history.pushState({}, '', '/');
    }
  });

  test('Connect again re-checks the saved connection in place and shows its result', async () => {
    mocks.check.mockResolvedValue({
      ...unregistered[0],
      status: 'unavailable',
      lastError: { phase: 'spawn', message: 'still missing' },
    });
    render(<Page index={0} custom />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));

    await vi.waitFor(() => expect(mocks.check).toHaveBeenCalledWith('stub'));
    await vi.waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Setup required',
      ),
    );
    expect(screen.getByRole('status').textContent).toContain('still missing');
    expect(mocks.update).not.toHaveBeenCalled();
  });

  test('a re-check that connects offers a chat with the engine', async () => {
    mocks.check.mockResolvedValue({
      ...unregistered[0],
      status: 'available',
      lastError: undefined,
    });
    render(<Page index={0} custom />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));
    const start = await screen.findByRole('button', {
      name: 'Start a chat with Stub Engine',
    });
    fireEvent.click(start);

    expect(mocks.startChat).toHaveBeenCalledWith('stub', 'Stub Engine');
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
  });

  test('a custom engine can be edited or removed; a built-in one only checked or removed', async () => {
    mocks.remove.mockResolvedValue(undefined);
    const { unmount } = render(<Page index={1} custom={false} />);
    expect(screen.queryByRole('button', { name: 'Edit setup' })).toBeNull();
    expect(overflowItems(openOverflow('Manage Kiro CLI'))).toEqual([
      { name: 'Remove engine', danger: true },
    ]);
    unmount();

    render(<Page index={0} custom />);
    expect(screen.getByRole('button', { name: 'Edit setup' })).toBeTruthy();
    fireEvent.click(
      within(openOverflow('Manage Stub Engine')).getByRole('menuitem', {
        name: 'Remove engine',
      }),
    );
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Remove',
      }),
    );
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('stub'));
  });

  test('a queued Remove confirmation cannot delete the other account’s saved command', () => {
    render(<Page index={0} custom />);
    fireEvent.click(
      within(openOverflow('Manage Stub Engine')).getByRole('menuitem', {
        name: 'Remove engine',
      }),
    );
    const confirmation = screen.getByRole('alertdialog');
    accessCurrent = false;
    fireEvent.click(
      within(confirmation).getByRole('button', { name: 'Remove' }),
    );
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('Edit setup shows saved arguments as set and leaves them and environment settings out of a rename', async () => {
    mocks.update.mockResolvedValue({
      ...unregistered[0],
      name: 'Renamed Engine',
      status: 'available',
      lastError: undefined,
    });
    render(<Page index={0} custom />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit setup' }));
    const edit = frameTitle();
    expect(edit.textContent).toMatch(/Stub Engine$/);
    expect((published.last?.subtitle as string) ?? '').toBe(
      "Change this engine's setup, then check it.",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    const args = screen.getByLabelText<HTMLInputElement>('Arguments');
    expect(args.value).toBe('');
    expect(args.placeholder).toBe('Set');
    expect(
      screen.getByRole('button', { name: 'Clear saved arguments' }),
    ).toBeTruthy();
    fireEvent.change(args, { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Renamed Engine' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check engine' }));

    await vi.waitFor(() =>
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
        id: 'stub',
        updates: {
          name: 'Renamed Engine',
          command: 'stub-acp',
          icon: '🔌',
          // Sent even when empty, so an edit can clear the folder.
          cwd: '',
        },
      }),
    );
  });

  // Saving Edit setup with nothing changed must still re-check the engine:
  // the update would change nothing and probe nothing. The check route
  // re-probes the saved config and answers its status.
  test('an unchanged Edit setup re-checks the saved engine and shows its result', async () => {
    mocks.check.mockResolvedValue({
      ...unregistered[0],
      status: 'unavailable',
      lastError: { phase: 'spawn', message: 'spawn stub-acp ENOENT' },
    });
    render(<Page index={0} custom />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit setup' }));

    fireEvent.click(screen.getByRole('button', { name: 'Check engine' }));

    await vi.waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Setup required',
      ),
    );
    expect(mocks.check).toHaveBeenCalledWith('stub');
    expect(mocks.update).not.toHaveBeenCalled();

    // Connect again re-checks the saved engine too, not a re-sent update.
    fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));
    await vi.waitFor(() => expect(mocks.check).toHaveBeenCalledTimes(2));
    expect(mocks.update).not.toHaveBeenCalled();
  });

  // After an edit is saved, Connect again must re-check what was saved, not
  // re-send the same update (an unchanged update probes nothing).
  test('Connect again after a saved edit re-checks rather than re-sending the edit', async () => {
    mocks.update.mockResolvedValue({
      ...unregistered[0],
      command: 'stub-acp-fixed',
      status: 'unavailable',
      lastError: { phase: 'initialize', message: 'exited with code 1' },
    });
    mocks.check.mockResolvedValue({
      ...unregistered[0],
      command: 'stub-acp-fixed',
      status: 'available',
      lastError: undefined,
    });
    render(<Page index={0} custom />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit setup' }));
    fireEvent.change(screen.getByLabelText('Command'), {
      target: { value: 'stub-acp-fixed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.change(screen.getByLabelText('Arguments'), {
      target: { value: '--acp' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check engine' }));
    await vi.waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Setup required',
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));

    await vi.waitFor(() => expect(mocks.check).toHaveBeenCalledWith('stub'));
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });
});
