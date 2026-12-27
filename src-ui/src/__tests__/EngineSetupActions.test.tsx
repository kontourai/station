// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { EngineStationTools } from '../components/acp-connections/EngineStationTools';
import { EngineInstallTerminal } from '../components/engine-install/EngineInstallTerminal';
import { NativeEngineInstall } from '../components/engine-install/NativeEngineInstall';
import { HomeInstallDialog } from '../components/home/HomeInstallDialog';
import {
  INSTALLER_TERMINAL,
  installationHost,
} from './installation-host-fixture';

const owner = {
  apiBase: 'https://engine-setup.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
let scope: typeof owner | undefined = owner;
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ hostName: 'Studio Mac' }),
}));
// Station's own read of whether it finds the engine, and its look for it.
const status = vi.hoisted(() => ({
  data: undefined as unknown,
  refetch: vi.fn(async () => undefined),
  /** The look for the engine again, and what that look saw. */
  recheck:
    vi.fn<
      () => Promise<
        | {
            observed: true;
            engines: Array<{ engineId: string; detected: boolean }>;
          }
        | { observed: false }
      >
    >(),
}));
const sawMissing = async () => ({
  observed: true as const,
  engines: [{ engineId: 'antigravity', detected: false }],
});
status.recheck.mockImplementation(sawMissing);
vi.mock('../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({ data: status.data, refetch: status.refetch }),
  useEngineRecheck: () => status.recheck,
}));
function missingEngine() {
  return {
    externalEngines: [
      {
        engineId: 'antigravity',
        detected: false,
        install: { command: 'reviewed-installer' },
      },
    ],
  };
}
const openExternalLink = vi.fn();
vi.mock('../platform/openExternalLink', () => ({
  openExternalLink: (url: string) => openExternalLink(url),
}));
vi.mock('../components/coding-layout/TerminalPanel', () => ({
  TerminalPanel: (props: Record<string, unknown>) => (
    <div data-testid="terminal" data-props={JSON.stringify(props)} />
  ),
}));
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  status.data = undefined;
  status.refetch.mockClear();
  status.recheck.mockReset();
  status.recheck.mockImplementation(sawMissing);
  openExternalLink.mockClear();
  navigate.mockClear();
  for (const client of clients) client.clear();
  clients.length = 0;
  setClientCredentialResolver(undefined);
  scope = owner;
  vi.unstubAllGlobals();
});
/** Program output is a detail: after a failure it stands behind its heading. */
function openOutput() {
  expect(screen.queryByTestId('terminal')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: /^What the installer printed/ }),
  );
}
function mount(component: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>{component}</QueryClientProvider>,
  );
}
type Ended = {
  exitCode: number;
  failure?: Record<string, unknown>;
  /** The program is there and starts, so it counts as installed. */
  installed?: boolean;
};
type HostRecord = NonNullable<Parameters<typeof installationHost>[0]>['record'];

function serve({
  repairNeeded = false,
  loseInstallResponse = false,
  operatorOnly = false,
  docsUrl,
  output,
  existingTerminal = false,
  completedTerminal = false,
  failedInstaller,
  endsWith,
  startEnds,
  refuseStart = false,
  record,
}: {
  /** Once an install has been started, the installer exits with this code. */
  endsWith?: number;
  /**
   * An install that starts and ends between two reads, in a new terminal that
   * is already over (and says why) by the first read that sees it.
   */
  startEnds?: Ended;
  /** The host refuses to start: nothing runs and the terminal stays as it was. */
  refuseStart?: boolean;
  /** An earlier installer that ended like this. */
  failedInstaller?: Ended;
  repairNeeded?: boolean;
  loseInstallResponse?: boolean;
  /** The host refuses the installer view to anyone but the operator. */
  operatorOnly?: boolean;
  docsUrl?: string;
  output?: string;
  existingTerminal?: boolean;
  completedTerminal?: boolean;
  /** How the host's installation stands when the page opens. */
  record?: HostRecord;
} = {}) {
  const calls: Array<{ path: string; method: string; body?: string }> = [];
  const tool = { id: 'antigravity', name: 'Google Antigravity' };
  const before: Ended | undefined =
    failedInstaller ?? (completedTerminal ? { exitCode: 0 } : undefined);
  const installation = installationHost({
    names: { antigravity: tool.name },
    record:
      record ??
      (existingTerminal
        ? { state: 'running', tool, terminalId: INSTALLER_TERMINAL }
        : undefined),
  });
  let terminal: Record<string, unknown> | null = null;
  let view: Partial<Ended> = before ?? {};
  const terminalOf = (terminalId: string, exitCode?: number | null) => ({
    projectSlug: '.engine-install',
    projectId: '.engine-install',
    bindingKey: 'install:antigravity',
    terminalId,
    operationId: 'fixture.2',
    status: exitCode === undefined ? 'running' : 'exited',
    exitCode: exitCode ?? null,
  });
  if (before || existingTerminal)
    terminal = terminalOf(INSTALLER_TERMINAL, before?.exitCode);
  // The terminal follows the record, as on a real host.
  installation.changed = ({ state, terminalId, result }) => {
    if (!terminalId) return;
    if (state === 'running') {
      view = {};
      terminal = terminalOf(terminalId);
    }
    if (state === 'ended') terminal = terminalOf(terminalId, result?.exitCode);
  };
  installation.beforeRead = () => {
    if (installation.record.state !== 'running' || !installation.launches)
      return;
    const end =
      startEnds ?? (endsWith === undefined ? null : { exitCode: endsWith });
    if (!end) return;
    view = end;
    installation.finish({ exitCode: end.exitCode });
  };
  if (startEnds)
    installation.terminalId = '7c0e4b1a-5f3d-4a86-9d27-3b8e1f6a2c90';
  if (loseInstallResponse) installation.lose = 'after';
  if (refuseStart)
    installation.refuse = {
      code: 'engine-installer-changed',
      error: 'The installer changed. Review its command again.',
    };
  let selected = false;
  setClientCredentialResolver(() => ({
    origin: owner.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const path = new URL(String(url)).pathname;
      const method = init?.method ?? 'GET';
      calls.push({
        path,
        method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      if (
        operatorOnly &&
        (path.endsWith('/install-terminal') || path === '/acp/installation')
      )
        return new Response(
          JSON.stringify({
            success: false,
            error: {
              code: 'operator_only',
              message: 'Only the Station operator can set up engines.',
            },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      const answered = await installation.answer(path, method, init?.body);
      if (answered) return answered;
      let data: unknown;
      if (path.endsWith('/install-terminal') && method === 'GET') {
        data = {
          name: tool.name,
          command: 'reviewed-installer',
          ...(docsUrl ? { docsUrl } : {}),
          ...(output ? { output } : {}),
          allowed: true,
          canStop: true,
          terminal,
          ...(view.failure ? { failure: view.failure } : {}),
          ...(view.installed ? { installed: true } : {}),
        };
      } else if (path.endsWith('/station-tools')) {
        if (method === 'POST') selected = true;
        data = {
          agentSlug: 'antigravity',
          supported: !repairNeeded,
          selected,
          ...(repairNeeded
            ? {
                recommended: {
                  id: 'antigravity',
                  name: 'Antigravity',
                  command: 'agy',
                  args: ['acp', '--process-per-session'],
                },
              }
            : {}),
        };
      } else if (path.endsWith('/recommended-setup')) {
        repairNeeded = false;
        data = { connected: true };
      } else throw new Error(`Unmodeled request ${method} ${path}`);
      return new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  }));
  return Object.assign(calls, { installation });
}
test('installation requires review of the exact command and attaches only to the server-created terminal', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const calls = serve();
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  const install = await screen.findByRole('button', {
    name: 'Install Google Antigravity on Studio Mac',
  });
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(install);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/reviewed-installer/)).toBeTruthy();
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(install);
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', {
      name: /^Install$/,
    }),
  );
  const terminal = await screen.findByTestId('terminal');
  expect(JSON.parse(terminal.getAttribute('data-props') ?? '{}')).toMatchObject(
    {
      attachOnly: true,
      terminalId: '51d5b28e-d89a-4aba-99f9-063f854a2958',
      target: {
        projectId: '.engine-install',
        bindingKey: 'install:antigravity',
      },
    },
  );
  expect(
    JSON.parse(calls.find((call) => call.method === 'POST')?.body ?? '{}'),
  ).toEqual({
    command: 'reviewed-installer',
    id: 'antigravity',
    number: 'fixture.1',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Stop installation' }));
  await waitFor(() =>
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true),
  );
  const stopped = JSON.parse(
    calls.find((call) => call.method === 'DELETE')?.body ?? '{}',
  );
  expect(stopped).toEqual({ number: 'fixture.2' });
  // A person ended it: said as that, not as a failure.
  expect(await screen.findByText('Installation stopped.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Retry installation' }),
  ).toBeTruthy();
});

test('knowledge and docs are an explicit choice, named for what they add, and point to the Agent’s Station tools', async () => {
  const calls = serve();
  mount(<EngineStationTools connectionId="antigravity" />);
  const add = await screen.findByRole('button', {
    name: 'Add knowledge and docs',
  });
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  // #6067: nothing here claims the chat and delegation tools; it says where
  // they are instead.
  expect(screen.queryByText(/Station chats/)).toBeNull();
  expect(
    screen.getByText(/Tools for chats and delegated tasks are/).textContent,
  ).toBe(
    'Tools for chats and delegated tasks are Station tools, on this agent’s Tools tab.',
  );
  fireEvent.click(add);
  expect(
    await screen.findByText('Knowledge and docs added for new chats.'),
  ).toBeTruthy();
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

test('recommended setup is reviewed and fixes the existing connection before knowledge and docs are offered', async () => {
  const calls = serve({ repairNeeded: true });
  mount(<EngineStationTools connectionId="legacy-agy" />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Use recommended setup' }),
  );
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/--process-per-session/)).toBeTruthy();
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Apply setup' }));
  expect(
    await screen.findByRole('button', { name: 'Add knowledge and docs' }),
  ).toBeTruthy();
  const repair = calls.find((call) => call.path.endsWith('/recommended-setup'));
  expect(repair?.path).toBe('/acp/connections/legacy-agy/recommended-setup');
  expect(JSON.parse(repair?.body ?? '{}')).toEqual({
    id: 'antigravity',
    command: 'agy',
    args: ['acp', '--process-per-session'],
  });
});

test('a lost installer response is reconciled by reading status without sending another install', async () => {
  const calls = serve({ loseInstallResponse: true });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  );
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', {
      name: /^Install$/,
    }),
  );
  expect(await screen.findByTestId('terminal')).toBeTruthy();
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  expect(
    await screen.findByRole('button', { name: 'Stop installation' }),
  ).toBeTruthy();
});

test('a fresh pane discovers a running installer and offers Stop', async () => {
  const calls = serve({ existingTerminal: true });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByRole('button', { name: 'Stop installation' }),
  ).toBeTruthy();
  expect(
    calls.some(
      (call) =>
        call.path.endsWith('/install-terminal') && call.method === 'GET',
    ),
  ).toBe(true);
  expect(
    screen.queryByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  ).toBeNull();
  // What happens stands first, then the way to end it, in one row.
  const row = screen
    .getByText('Installing…')
    .closest('.engine-install-running');
  expect(row?.textContent).toBe('Installing…Stop installation');
});

test('a turned-off engine whose registered binary went missing offers no install, and still shows what the last installer printed', async () => {
  const calls = serve();
  mount(
    <EngineInstallTerminal
      id="antigravity"
      engineOn={false}
      onFinished={vi.fn()}
    />,
  );
  await screen.findByText('Turn this engine on to install it on Studio Mac.');
  expect(
    screen.queryByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  ).toBeNull();
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  cleanup();

  // An earlier failed attempt keeps its output but offers no retry.
  serve({
    failedInstaller: {
      exitCode: 3,
      failure: { kind: 'stopped', exitCode: 3 },
    },
  });
  mount(
    <EngineInstallTerminal
      id="antigravity"
      engineOn={false}
      onFinished={vi.fn()}
    />,
  );
  await screen.findByRole('button', { name: /^What the installer printed/ });
  openOutput();
  expect(screen.getByTestId('terminal')).toBeTruthy();
  for (const name of [
    'Retry installation',
    'Try again',
    'Choose another engine',
  ])
    expect(screen.queryByRole('button', { name })).toBeNull();
});

test('returning to a completed installer does not restart engine checks', async () => {
  serve({ completedTerminal: true });
  const finished = vi.fn();
  mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      onFinished={finished}
    />,
  );
  await waitFor(() => expect(clients[0].isFetching()).toBe(0));
  expect(finished).not.toHaveBeenCalled();
});

test('an installed engine keeps what its installer printed, folded away and read only', async () => {
  serve({ completedTerminal: true });
  mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      onFinished={vi.fn()}
    />,
  );
  const toggle = await screen.findByRole('button', {
    name: 'What the installer printed',
  });
  expect(screen.queryByTestId('terminal')).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  ).toBeNull();
  fireEvent.click(toggle);
  const props = JSON.parse(
    (await screen.findByTestId('terminal')).getAttribute('data-props') ?? '{}',
  );
  expect(props).toMatchObject({ attachOnly: true, readOnly: true });
});

test('an installed engine with no installer behind it shows nothing', async () => {
  serve();
  const { container } = mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      onFinished={vi.fn()}
    />,
  );
  await waitFor(() => expect(clients[0].isFetching()).toBe(0));
  expect(container.textContent).toBe('');
});

test('the installer view is read only, so the output pane never takes keystrokes', async () => {
  serve({ existingTerminal: true });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  const props = JSON.parse(
    (await screen.findByTestId('terminal')).getAttribute('data-props') ?? '{}',
  );
  expect(props).toMatchObject({ attachOnly: true, readOnly: true });
});

test('a viewer who is not the operator gets nothing: no notice, no Retry, no terminal', async () => {
  serve({ operatorOnly: true, failedInstaller: missingNpm });
  const { container } = mount(
    <EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />,
  );
  await waitFor(() => expect(clients[0].isFetching()).toBe(0));
  expect(container.textContent).toBe('');
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByTestId('terminal')).toBeNull();
});

test('a script PowerShell will not run points at the install guide first and leaves the setting alone', async () => {
  serve({
    docsUrl: 'https://example.test/install-guide',
    failedInstaller: {
      exitCode: 1,
      failure: { kind: 'script-blocked', tool: 'npm', exitCode: 1 },
    },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByText(
      'Google Antigravity wasn’t installed: PowerShell on Studio Mac won’t run npm’s script',
    ),
  ).toBeTruthy();
  const guide = screen.getByRole('button', { name: 'Install guide' });
  expect(guide.className).toContain('button--primary');
  fireEvent.click(guide);
  expect(openExternalLink).toHaveBeenCalledWith(
    'https://example.test/install-guide',
  );
  expect(
    screen.getByRole('button', { name: 'Choose another engine' }),
  ).toBeTruthy();
  // Try again waits in the overflow menu, and nothing suggests loosening the policy.
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More install options' }));
  expect(
    await screen.findByRole('menuitem', { name: 'Try again' }),
  ).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/Set-ExecutionPolicy|Bypass/i);
});

test('a failure kind this client has never heard of reads as the installer stopping', async () => {
  serve({
    failedInstaller: {
      exitCode: 9,
      failure: { kind: 'kind-from-a-newer-host', exitCode: 9 },
    },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByText(
      'Google Antigravity wasn’t installed: the installer stopped (exit 9)',
    ),
  ).toBeTruthy();
  openOutput();
  expect(screen.getByTestId('terminal')).toBeTruthy();
});

test('output Station did not keep in full is said so, and none kept hides the pane', async () => {
  serve({
    output: 'truncated',
    failedInstaller: { exitCode: 3, failure: { kind: 'stopped', exitCode: 3 } },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  await screen.findByRole('alert');
  openOutput();
  expect(screen.getByText('Earlier output wasn’t kept.')).toBeTruthy();
  expect(screen.getByTestId('terminal')).toBeTruthy();
  cleanup();
  serve({
    output: 'unavailable',
    failedInstaller: { exitCode: 3, failure: { kind: 'stopped', exitCode: 3 } },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByText('Station didn’t keep what the installer printed.'),
  ).toBeTruthy();
  expect(screen.queryByTestId('terminal')).toBeNull();
});

test('an engine that installed but will not start says so and offers Check again', async () => {
  serve({ completedTerminal: true, docsUrl: 'https://example.test/guide' });
  const finished = vi.fn();
  mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      installedButFailing
      onFinished={finished}
    />,
  );
  expect(
    await screen.findByText(
      /Station found Google Antigravity on Studio Mac, but it didn’t start/,
    ),
  ).toBeTruthy();
  // The cause is the bold title; the remedy is the quiet body below it.
  const notice = screen.getByRole('status', {
    name: 'Installed but not starting',
  });
  expect(
    within(notice).getByText(
      'Station found Google Antigravity on Studio Mac, but it didn’t start when Station checked it.',
    ),
  ).toBeTruthy();
  expect(
    within(notice).getByText(
      'Check again, or reinstall it from its install guide.',
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  expect(finished).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Install guide' }));
  expect(openExternalLink).toHaveBeenCalledWith('https://example.test/guide');
});

const missingNpm = {
  exitCode: 127,
  failure: { kind: 'missing-node', tool: 'npm', exitCode: 127 },
};

test('an installer that failed says why, offers three ways forward and keeps what it printed', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const calls = serve({ failedInstaller: missingNpm });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByText(
      'Google Antigravity wasn’t installed: Studio Mac doesn’t have npm',
    ),
  ).toBeTruthy();
  expect(screen.getByText(/exit code 127/)).toBeTruthy();
  expect(screen.queryByText(/Installation ended/)).toBeNull();
  // The notice is the shared error callout, and the buttons sit below it, not in it.
  const notice = screen.getByRole('alert', { name: 'Installer failure' });
  expect(notice.className).toContain('page-callout--error');
  expect(within(notice).queryByRole('button')).toBeNull();
  const tryAgain = screen.getByRole('button', { name: 'Try again' });
  expect(tryAgain.className).toContain('button--primary');
  // What the installer printed is one click away, below the reason.
  openOutput();
  expect(screen.getByTestId('terminal')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Get Node.js' }));
  expect(openExternalLink).toHaveBeenCalledWith(
    'https://nodejs.org/en/download',
  );

  fireEvent.click(screen.getByRole('button', { name: 'More install options' }));
  expect(
    await screen.findByRole('menuitem', { name: 'Choose another engine' }),
  ).toBeTruthy();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

  // Try again reviews the same command before anything runs.
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/reviewed-installer/)).toBeTruthy();
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
});

test('an installer that ended well without a download says so, and Station does not look for the engine', async () => {
  const failure = { kind: 'network', exitCode: 0 } as const;
  serve({ startEnds: { exitCode: 0, failure } });
  const finished = vi.fn();
  mount(
    <EngineInstallTerminal
      id="antigravity"
      onFinished={finished}
      lookup={{ looking: true, checkAgain: vi.fn() }}
    />,
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  );
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
  expect(await screen.findByText(/couldn’t reach the download/)).toBeTruthy();
  expect(screen.queryByText(/Looking for|exit code|Installer finished/)).toBe(
    null,
  );
  expect(finished).not.toHaveBeenCalled();
});

test('an installer that ended badly but installed its program counts as installed', async () => {
  serve({
    completedTerminal: true,
    failedInstaller: { exitCode: 1, installed: true },
    docsUrl: 'https://example.test/install',
  });
  mount(
    <EngineInstallTerminal
      id="antigravity"
      onFinished={vi.fn()}
      lookup={{ looking: true, checkAgain: vi.fn() }}
    />,
  );
  // Station looks for the engine, as after any good install.
  expect(
    await screen.findByText(/Looking for Google Antigravity/),
  ).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/exit code/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Retry|Try again/ })).toBeNull();
});

test('an installer that stopped for no reason Station knows says so with its exit code', async () => {
  serve({
    failedInstaller: {
      exitCode: 3,
      failure: { kind: 'stopped', exitCode: 3 },
    },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByText(
      'Google Antigravity wasn’t installed: the installer stopped (exit 3)',
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Get Node.js' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Choose another engine' }),
  ).toBeTruthy();
});

test('a host that sends no reason keeps the plain line and the retry button', async () => {
  serve({ failedInstaller: { exitCode: 1 } });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByText(
      'Installation ended. Review the terminal before retrying.',
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Retry installation' }),
  ).toBeTruthy();
});

test('a program name outside the closed list never reaches the page', async () => {
  // A host that is newer, or wrong, sends a name this client has no entry
  // for. It is dropped on the way in, so the notice cannot repeat it.
  serve({
    failedInstaller: {
      exitCode: 127,
      failure: {
        kind: 'missing-tool',
        tool: 'ghp_FIXTURETOKEN123456789',
        exitCode: 127,
      },
    },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByText(
      'Google Antigravity wasn’t installed: the installer needs a program Studio Mac doesn’t have',
    ),
  ).toBeTruthy();
  expect(document.body.textContent).not.toContain('ghp_');
});

test('a folded heading is the caption’s size and colour', async () => {
  serve({ completedTerminal: true });
  mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      onFinished={vi.fn()}
    />,
  );
  const toggle = await screen.findByRole('button', {
    name: 'What the installer printed',
  });
  // The class carries the caption's size and colour (EngineInstallTerminal.css).
  expect(toggle.className).toContain('engine-install-output__toggle');
  const css = readFileSync(
    join(
      import.meta.dirname,
      '../components/engine-install/EngineInstallTerminal.css',
    ),
    'utf8',
  );
  // Written with both classes, so it outranks `.disclosure-toggle`'s own
  // `font: inherit` whichever stylesheet loads first.
  expect(css).toMatch(
    /\.disclosure-toggle\.engine-install-output__toggle\s*\{[^}]*font-size:\s*var\(--k-text-sm\);[^}]*color:\s*color-mix\(in srgb, var\(--k-text\) 50%, var\(--k-text-muted\)\);/,
  );
});

test('on an engine page the folded heading is one of the page’s disclosures, and Home’s keeps the caption look', async () => {
  serve({ completedTerminal: true });
  const page = mount(
    <EngineInstallTerminal
      pageLevel
      id="antigravity"
      installNeeded={false}
      onFinished={vi.fn()}
    />,
  );
  const toggle = await screen.findByRole('button', {
    name: 'What the installer printed',
  });
  // The toggle is a direct child of the page disclosure, which is what gives
  // it the page's size and its 44px phone target.
  expect(toggle.parentElement?.classList.contains('page-disclosure')).toBe(
    true,
  );
  expect(
    toggle.parentElement?.classList.contains('engine-install-output'),
  ).toBe(true);
  expect(toggle.className).not.toContain('engine-install-output__toggle');
  page.unmount();

  mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      onFinished={vi.fn()}
    />,
  );
  const home = await screen.findByRole('button', {
    name: 'What the installer printed',
  });
  expect(home.parentElement?.classList.contains('page-disclosure')).toBe(false);
  expect(home.className).toContain('engine-install-output__toggle');
});

test('after a good install, output that was not kept shows nothing at all', async () => {
  serve({ completedTerminal: true, output: 'unavailable' });
  const view = mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      onFinished={vi.fn()}
    />,
  );
  // The page asked the host, and the host answered: only then is "nothing" a
  // result rather than a render that has not happened yet.
  await waitFor(() =>
    expect(view.container.querySelector('.editor-field')).not.toBeNull(),
  );
  expect(
    screen.queryByRole('button', { name: 'What the installer printed' }),
  ).toBeNull();
  expect(
    screen.queryByText(/Station didn’t keep what the installer printed/),
  ).toBeNull();
  expect(screen.queryByTestId('terminal')).toBeNull();
  expect(view.container.querySelector('.engine-install-output')).toBeNull();
});

test('folded output that was cut off says so only while the section is open', async () => {
  serve({ completedTerminal: true, output: 'truncated' });
  mount(
    <EngineInstallTerminal
      id="antigravity"
      installNeeded={false}
      onFinished={vi.fn()}
    />,
  );
  const toggle = await screen.findByRole('button', {
    name: 'What the installer printed',
  });
  expect(screen.queryByText('Earlier output wasn’t kept.')).toBeNull();
  fireEvent.click(toggle);
  expect(await screen.findByText('Earlier output wasn’t kept.')).toBeTruthy();
  expect(screen.getByTestId('terminal')).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.queryByText('Earlier output wasn’t kept.')).toBeNull();
});

test('the installer pane asks for a quiet end, so no "shell has exited" card sits over its output', async () => {
  serve({ existingTerminal: true });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  const props = JSON.parse(
    (await screen.findByTestId('terminal')).getAttribute('data-props') ?? '{}',
  );
  expect(props).toMatchObject({ readOnly: true, quietEnd: true });
});

function homeDialog(
  overrides: Partial<React.ComponentProps<typeof HomeInstallDialog>> = {},
) {
  const onClose = vi.fn();
  const checkAgain = vi.fn();
  const view = mount(
    <HomeInstallDialog
      engine={{ id: 'antigravity', name: 'Google Antigravity' }}
      hostName="Studio Mac"
      onClose={onClose}
      lookup={{ looking: false, checkAgain }}
      {...overrides}
    />,
  );
  return { ...view, onClose, checkAgain };
}

test('an install started from Home opens in a dialog on the same installer, and starts with one press', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const calls = serve();
  homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  // The subtitle says what happens next, and the review line whose installer
  // this is and where it runs: neither repeats the other.
  expect(
    within(dialog).getByText(
      'Installs on Studio Mac. You sign in once it’s done.',
    ),
  ).toBeTruthy();
  expect(
    await within(dialog).findByText(
      'Station will download and run Google Antigravity’s official installer on Studio Mac:',
    ),
  ).toBeTruthy();
  // The exact command is on screen, and nothing has run.
  expect(await within(dialog).findByText('reviewed-installer')).toBeTruthy();
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
  // One press starts it: no second confirmation dialog opens over this one.
  expect(await screen.findByTestId('terminal')).toBeTruthy();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  const started = calls.find((call) => call.method === 'POST');
  expect(started?.path).toBe('/acp/installation');
  expect(JSON.parse(started?.body ?? '{}')).toEqual({
    command: 'reviewed-installer',
    id: 'antigravity',
    number: 'fixture.1',
  });
  expect(navigate).not.toHaveBeenCalled();
});

test('a failed install from Home gives its reason and steps in the dialog, and choosing another engine closes it instead of leaving Home', async () => {
  serve({
    docsUrl: 'https://example.test/guide',
    failedInstaller: {
      exitCode: 127,
      failure: { kind: 'missing-tool', tool: 'npm', exitCode: 127 },
    },
  });
  const { onClose } = homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  expect(await within(dialog).findByRole('alert')).toBeTruthy();
  openOutput();
  expect(within(dialog).getByTestId('terminal')).toBeTruthy();
  // The dialog already says what it is for: no "Review and run" line sits over the notice.
  expect(
    within(dialog).queryByText(/Review and run this installer/),
  ).toBeNull();
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Choose another engine' }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(navigate).not.toHaveBeenCalled();
});

test('through the dialog, the host’s operator-only refusal leaves no installer, no Retry and no dialog', async () => {
  const calls = serve({ operatorOnly: true });
  const { onClose } = homeDialog();
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  // The same two reads the engine page asks, and nothing else.
  expect(new Set(calls.map((call) => call.path))).toEqual(
    new Set([
      '/acp/registry/antigravity/install-terminal',
      '/acp/installation',
    ]),
  );
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
  expect(screen.queryByText("Couldn't load installer")).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
});

test('an install that ends well while Home looks for the program says so in the dialog, with no Retry and no plain "Installer finished."', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  serve({ completedTerminal: true });
  homeDialog({ lookup: { looking: true, checkAgain: vi.fn() } });
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  expect(
    await within(dialog).findByText(
      paragraph(
        'Installer finished. Looking for Google Antigravity on Studio Mac…',
      ),
    ),
  ).toBeTruthy();
  expect(within(dialog).queryByText(/The installer finished, but/)).toBeNull();
  expect(
    within(dialog).queryByRole('button', { name: 'Retry installation' }),
  ).toBeNull();
  expect(within(dialog).queryByText('Installer finished.')).toBeNull();
});

test('once Home has looked and the program is still not found, the dialog says so and offers the guide and Check again, not a retry', async () => {
  serve({ completedTerminal: true, docsUrl: 'https://example.test/guide' });
  const { checkAgain } = homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  expect(
    await within(dialog).findByText(
      'The installer finished, but Station doesn’t see Google Antigravity on Studio Mac yet.',
    ),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(
      'Check again; if it still isn’t found, restart Station.',
    ),
  ).toBeTruthy();
  expect(
    within(dialog).queryByRole('button', { name: 'Retry installation' }),
  ).toBeNull();
  expect(within(dialog).queryByText('Installer finished.')).toBeNull();
  // What the installer printed stays below.
  expect(within(dialog).getByTestId('terminal')).toBeTruthy();
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Install guide' }),
  );
  expect(openExternalLink).toHaveBeenCalledWith('https://example.test/guide');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
  expect(checkAgain).toHaveBeenCalledTimes(1);
});

test('a dialog opened on an install that is already running shows Stop, and Stop reaches the same route', async () => {
  const calls = serve({ existingTerminal: true });
  homeDialog();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Stop installation' }),
  );
  await waitFor(() =>
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true),
  );
  expect(calls.find((call) => call.method === 'DELETE')?.path).toBe(
    '/acp/installation',
  );
});

test('opening the dialog leaves focus off Install, so a double Enter cannot start an install', async () => {
  serve();
  homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  const install = await within(dialog).findByRole('button', {
    name: 'Install',
  });
  expect(document.activeElement).not.toBe(install);
  expect(dialog.contains(document.activeElement)).toBe(true);
});

test('Try again in the dialog returns to the review: the command and Install, one dialog, and Install then starts the install', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const calls = serve({
    failedInstaller: {
      exitCode: 127,
      failure: { kind: 'missing-tool', tool: 'npm', exitCode: 127 },
    },
  });
  homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Try again' }),
  );
  // The review, in the same dialog: no second dialog stacks over it.
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(
    within(dialog).getByText(
      'Station will download and run Google Antigravity’s official installer on Studio Mac:',
    ),
  ).toBeTruthy();
  expect(within(dialog).getByText('reviewed-installer')).toBeTruthy();
  // The failure and the output wait for the new attempt.
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(within(dialog).queryByTestId('terminal')).toBeNull();
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
  await waitFor(() =>
    expect(calls.some((call) => call.method === 'POST')).toBe(true),
  );
  expect(
    JSON.parse(calls.find((c) => c.method === 'POST')?.body ?? '{}'),
  ).toEqual({
    command: 'reviewed-installer',
    id: 'antigravity',
    number: 'fixture.1',
  });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

test('a retry that starts and ends between two reads leaves the review and shows the new failure', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const calls = serve({
    failedInstaller: missingNpm,
    // The new attempt is already over, and says why, by the first read of it.
    startEnds: { exitCode: 1, failure: { kind: 'stopped', exitCode: 1 } },
  });
  homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Try again' }),
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
  await waitFor(() =>
    expect(calls.some((call) => call.method === 'POST')).toBe(true),
  );
  // The new attempt's own reason, in place of the review.
  expect(
    await within(dialog).findByText(
      'Google Antigravity wasn’t installed: the installer stopped (exit 1)',
    ),
  ).toBeTruthy();
  expect(
    within(dialog).queryByText(
      'Station will download and run Google Antigravity’s official installer on Studio Mac:',
    ),
  ).toBeNull();
  openOutput();
  expect(within(dialog).getByTestId('terminal')).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'Install' })).toBeNull();
  expect(
    within(dialog).getByRole('button', { name: 'Try again' }),
  ).toBeTruthy();
});

const installIn = async (dialog: HTMLElement) =>
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Install' }),
  );
const openDialog = () =>
  screen.findByRole('dialog', { name: 'Install Google Antigravity' });

test('while its installer is still being prepared the page says so and can stop it, and then it runs', async () => {
  const { installation } = serve();
  installation.staysPreparing = true;
  homeDialog();
  const dialog = await openDialog();
  await installIn(dialog);
  // There is no terminal yet, and it is said all the same.
  expect(
    await within(dialog).findByText('Preparing the installer…'),
  ).toBeTruthy();
  expect(within(dialog).queryByTestId('terminal')).toBeNull();
  expect(
    within(dialog).getByRole('button', { name: 'Stop installation' }),
  ).toBeTruthy();
  installation.begin();
  expect(
    await within(dialog).findByTestId('terminal', undefined, {
      timeout: 5_000,
    }),
  ).toBeTruthy();
  expect(within(dialog).getByText('Installing…')).toBeTruthy();
});

test('something else is being installed: said at the press, and free by itself once that is over', async () => {
  const { installation } = serve({
    record: {
      state: 'running',
      number: 'fixture.7',
      tool: { id: 'goose', name: 'Goose' },
      terminalId: INSTALLER_TERMINAL,
    },
  });
  homeDialog();
  const dialog = await openDialog();
  const says = 'Goose is being installed. Wait for it to finish.';
  await within(dialog).findByRole('button', { name: 'Install' });
  expect(within(dialog).queryByText(says)).toBeNull();
  await installIn(dialog);
  expect(await within(dialog).findByText(says)).toBeTruthy();
  // That one isn't shown as if it were this one.
  expect(
    within(dialog).queryByRole('button', { name: 'Stop installation' }),
  ).toBeNull();
  installation.finish({ exitCode: 0 });
  await waitFor(() => expect(within(dialog).queryByText(says)).toBeNull(), {
    timeout: 5_000,
  });
  expect(installation.launches).toBe(0);
  await installIn(dialog);
  await within(dialog).findByRole('button', { name: 'Stop installation' });
  expect(
    installation.requested('POST').map(({ body }) => body?.number),
  ).toEqual(['fixture.7', 'fixture.7']);
});

test('an old number starts nothing: the page shows how it stands, and only another press sends the present one', async () => {
  const { installation } = serve();
  homeDialog();
  const dialog = await openDialog();
  await within(dialog).findByRole('button', { name: 'Install' });
  // Somebody else has started and stopped one meanwhile.
  installation.record = { ...installation.record, number: 'fixture.5' };
  await installIn(dialog);
  expect(
    await within(dialog).findByText(
      'Something changed meanwhile. Choose Install again.',
    ),
  ).toBeTruthy();
  expect(installation.requested('POST')).toHaveLength(1);
  await installIn(dialog);
  await within(dialog).findByRole('button', { name: 'Stop installation' });
  expect(
    installation.requested('POST').map(({ body }) => body?.number),
  ).toEqual(['fixture.1', 'fixture.5']);
  expect(installation.launches).toBe(1);
});

test('one that another device prepares shows here, says so, and can be stopped', async () => {
  const { installation } = serve({
    record: {
      state: 'preparing',
      number: 'fixture.4',
      tool: { id: 'antigravity', name: 'Google Antigravity' },
    },
  });
  installation.elsewhere = true;
  homeDialog();
  const dialog = await openDialog();
  expect(
    await within(dialog).findByText(
      'Preparing the installer… Started on another device.',
    ),
  ).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'Install' })).toBeNull();
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Stop installation' }),
  );
  expect(
    await within(dialog).findByRole('button', { name: 'Install' }),
  ).toBeTruthy();
  expect(installation.requested('DELETE')).toMatchObject([
    { body: { number: 'fixture.4' } },
  ]);
  expect(installation.launches).toBe(0);
});

test('Station can’t tell whether it has ended: it looks again, or a person says so after confirming', async () => {
  const { installation } = serve({ existingTerminal: true });
  installation.staysEnding = true;
  homeDialog();
  const dialog = await openDialog();
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Stop installation' }),
  );
  expect(
    await within(dialog).findByText('Ending the installation…'),
  ).toBeTruthy();
  installation.becomes({ kind: 'unclear' });
  expect(
    await within(dialog).findByText(
      'Station can’t tell whether the installer has ended.',
      undefined,
      { timeout: 5_000 },
    ),
  ).toBeTruthy();
  expect(
    within(dialog).queryByRole('button', { name: 'Stop installation' }),
  ).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
  await waitFor(() =>
    expect(installation.requested('POST', '/check')).toHaveLength(1),
  );
  const ended = within(dialog).getByRole('button', { name: 'It has ended' });
  await waitFor(() =>
    expect((ended as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(ended);
  const asks = await screen.findByRole('dialog', {
    name: 'Has the installer ended on Studio Mac?',
  });
  expect(installation.requested('POST', '/clear')).toEqual([]);
  fireEvent.click(within(asks).getByRole('button', { name: 'It has ended' }));
  await waitFor(() =>
    expect(installation.record).toMatchObject({
      state: 'ended',
      result: { cleared: true },
    }),
  );
});

test('a Stop that Station didn’t get is said at once, and the installer still has its Stop', async () => {
  const { installation } = serve({ existingTerminal: true });
  installation.lose = 'before';
  homeDialog();
  const dialog = await openDialog();
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Stop installation' }),
  );
  expect(
    await within(dialog).findByText(
      'Station didn’t confirm that, and it still runs. Try again.',
    ),
  ).toBeTruthy();
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Stop installation' }),
  );
  expect(await within(dialog).findByText('Installation stopped.')).toBeTruthy();
});

test('a press while Station doesn’t answer says so, and sends nothing later', async () => {
  const { installation } = serve();
  installation.failingReads = 1;
  homeDialog();
  const dialog = await openDialog();
  const says = 'Station didn’t answer, and nothing has started. Try again.';
  await installIn(dialog);
  expect(await within(dialog).findByText(says)).toBeTruthy();
  // It is asked again by itself, and only that.
  await waitFor(() => expect(within(dialog).queryByText(says)).toBeNull(), {
    timeout: 6_000,
  });
  expect(installation.requested('POST')).toEqual([]);
}, 10_000);

test.each([
  ['a good end', { exitCode: 0 }, 'Retry installation'],
  [
    'a failure',
    { exitCode: 3, failure: { kind: 'stopped', exitCode: 3 } },
    'Try again',
  ],
])(
  'after %s, a retry that can’t begin says why, isn’t taken for that one, and can be pressed again',
  async (_what, failedInstaller, again) => {
    const { installation } = serve({ failedInstaller });
    installation.staysPreparing = true;
    const finished = vi.fn();
    mount(<EngineInstallTerminal id="antigravity" onFinished={finished} />);
    fireEvent.click(await screen.findByRole('button', { name: again }));
    fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
    await screen.findByText('Preparing the installer…');
    installation.becomes({ kind: 'not-begun', reason: 'No App Installer.' });
    expect(
      await screen.findByText('No App Installer.', undefined, {
        timeout: 5_000,
      }),
    ).toBeTruthy();
    expect(finished).not.toHaveBeenCalled();
    expect(screen.queryByText('Installer finished.')).toBeNull();
    expect(
      await screen.findByRole('button', {
        name: 'Install Google Antigravity on Studio Mac',
      }),
    ).toBeTruthy();
  },
);

test('an installer that stopped to ask something still says why, though Station ended it', async () => {
  serve({
    failedInstaller: {
      exitCode: 0,
      failure: { kind: 'stopped', exitCode: null },
    },
    record: {
      state: 'ended',
      number: 'fixture.2',
      tool: { id: 'antigravity', name: 'Google Antigravity' },
      terminalId: INSTALLER_TERMINAL,
      result: {
        exitCode: null,
        stopped: true,
        failure: { kind: 'needs-answer', exitCode: null },
      },
    },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(
    await screen.findByRole('alert', { name: 'Installer failure' }),
  ).toBeTruthy();
});

test('a computer without the installer’s program says so in place of the installer, with the guide', async () => {
  const docsUrl = 'https://example.test/guide';
  const { installation } = serve({ docsUrl });
  installation.staysPreparing = true;
  homeDialog();
  const dialog = await openDialog();
  await installIn(dialog);
  await within(dialog).findByText('Preparing the installer…');
  installation.becomes({
    kind: 'not-begun',
    reason: 'Station couldn’t find App Installer.',
  });
  await within(dialog).findByText('Installer not started', undefined, {
    timeout: 5_000,
  });
  expect(
    within(dialog).getByText('Station couldn’t find App Installer.'),
  ).toBeTruthy();
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Install guide' }),
  );
  expect(openExternalLink).toHaveBeenCalledWith(docsUrl);
  expect(installation.requested('POST')).toHaveLength(1);
});

test('a start the host refuses leaves the review standing: no new attempt exists to move to', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const calls = serve({ failedInstaller: missingNpm, refuseStart: true });
  homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Try again' }),
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
  expect(
    await within(dialog).findByText(
      'The installer changed. Review its command again.',
    ),
  ).toBeTruthy();
  // The host read again after the refusal and still shows the old attempt.
  await waitFor(() =>
    expect(
      calls.filter((call) => call.method === 'GET').length,
    ).toBeGreaterThan(1),
  );
  expect(
    within(dialog).getByText(
      'Station will download and run Google Antigravity’s official installer on Studio Mac:',
    ),
  ).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Install' })).toBeTruthy();
  expect(
    within(dialog).queryByRole('alert', { name: 'Installer failure' }),
  ).toBeNull();
});

test('Retry installation in the dialog also returns to the review, and the engine page keeps its confirm', async () => {
  serve({ failedInstaller: { exitCode: 1 } });
  homeDialog();
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Retry installation' }),
  );
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(within(dialog).getByText('reviewed-installer')).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Install' })).toBeTruthy();
  cleanup();

  // On the engine page the same button opens the confirm dialog.
  serve({ failedInstaller: { exitCode: 1 } });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Retry installation' }),
  );
  expect(
    await screen.findByRole('dialog', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  ).toBeTruthy();
});

test('the install confirm names the engine and the computer, and shows the command as code, not in its sentence', async () => {
  serve();
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity on Studio Mac',
  });
  // The sentence says what happens and where; it carries no command text.
  const message = within(dialog).getByText(
    'Station downloads and runs this installer on Studio Mac.',
  );
  expect(message.textContent).not.toContain('reviewed-installer');
  // The command, on its own, in a monospace code element.
  const command = within(dialog).getByText('reviewed-installer');
  expect(command.tagName).toBe('CODE');
  expect(command.className).toContain('provider-detail__code');
  expect(within(dialog).getByRole('button', { name: 'Install' })).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
});

test('under a title that names the engine, the offer is the primary "Install on {host}" with no line repeating it', async () => {
  serve();
  mount(<EngineInstallTerminal id="antigravity" named onFinished={vi.fn()} />);
  const install = await screen.findByRole('button', {
    name: 'Install on Studio Mac',
  });
  expect(install.className).toContain('button--primary');
  expect(screen.queryByText(/Review and run this installer/)).toBeNull();
});

test('Add engine offers one recovery action after install, including when the next check fails', async () => {
  serve({ endsWith: 0 });
  status.data = missingEngine();
  mount(
    <NativeEngineInstall addStep engineId="antigravity" onChecked={vi.fn()} />,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Install on Studio Mac' }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
  await screen.findByText(/The installer finished, but/);
  expect(screen.queryByText(/Installed it another way/)).toBeNull();
  status.recheck.mockResolvedValueOnce({ observed: false });
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  expect(status.recheck).toHaveBeenCalledTimes(2);
});

test('on the engine page, an install that ends well says Station is looking, then that it did not find the engine; Check again looks once more', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  serve({ endsWith: 0, docsUrl: 'https://example.test/guide' });
  status.data = missingEngine();
  let release: () => void = () => undefined;
  status.recheck.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(sawMissing());
      }),
  );
  const onChecked = vi.fn();
  mount(<NativeEngineInstall engineId="antigravity" onChecked={onChecked} />);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
  expect(
    await screen.findByText(
      paragraph(
        'Installer finished. Looking for Google Antigravity on Studio Mac…',
      ),
    ),
  ).toBeTruthy();
  expect(status.recheck).toHaveBeenCalledTimes(1);
  // While the look runs the notice does not show, and neither does Retry.
  expect(screen.queryByText(/The installer finished, but/)).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Retry installation' }),
  ).toBeNull();
  release();
  expect(
    await screen.findByText(
      'The installer finished, but Station doesn’t see Google Antigravity on Studio Mac yet.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText('Installer finished.')).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Retry installation' }),
  ).toBeNull();
  expect(onChecked).toHaveBeenCalledTimes(1);
  // What it says is what the look itself saw, not a second read of the host's
  // kept status, which can predate the install.
  expect(status.refetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(status.recheck).toHaveBeenCalledTimes(2));
});

test('on the engine page, a look that could not be made never says the engine was not found: it says Station could not check, and Try again looks once more', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  serve({ endsWith: 0, docsUrl: 'https://example.test/guide' });
  status.data = missingEngine();
  status.recheck.mockResolvedValueOnce({ observed: false });
  mount(<NativeEngineInstall engineId="antigravity" onChecked={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Install Google Antigravity on Studio Mac',
    }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
  expect(
    await screen.findByText(
      paragraph('Station couldn’t check this install on Studio Mac.'),
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/The installer finished, but/)).toBeNull();
  expect(screen.queryByText(/doesn’t see/)).toBeNull();
  // Install is not offered over a program that may be there.
  expect(
    screen.queryByRole('button', { name: 'Retry installation' }),
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: /^Install Google Antigravity/ }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  // The second look saw the program missing: now, and only now, it says so.
  expect(await screen.findByText(/The installer finished, but/)).toBeTruthy();
  expect(status.recheck).toHaveBeenCalledTimes(2);
  expect(
    screen.queryByText(
      paragraph('Station couldn’t check this install on Studio Mac.'),
    ),
  ).toBeNull();
});

test('in the dialog, a look that could not be made says Station could not check, with Try again and no Install or Check again', async () => {
  serve({ completedTerminal: true, docsUrl: 'https://example.test/guide' });
  const { checkAgain } = homeDialog({
    lookup: { looking: false, couldNotCheck: true, checkAgain: vi.fn() },
  });
  void checkAgain;
  const dialog = await screen.findByRole('dialog', {
    name: 'Install Google Antigravity',
  });
  expect(
    await within(dialog).findByText(
      paragraph('Station couldn’t check this install on Studio Mac.'),
    ),
  ).toBeTruthy();
  expect(within(dialog).queryByText(/The installer finished, but/)).toBeNull();
  expect(
    within(dialog).queryByRole('button', { name: 'Retry installation' }),
  ).toBeNull();
  expect(
    within(dialog).queryByRole('button', { name: 'Check again' }),
  ).toBeNull();
  expect(
    within(dialog).getByRole('button', { name: 'Try again' }),
  ).toBeTruthy();
  // The line and the button share the same column and row as the sibling
  // 'not found' state, so the line is not flush on the button, and the
  // computer's name does not break across lines.
  const line = within(dialog).getByText(
    paragraph('Station couldn’t check this install on Studio Mac.'),
  );
  const column = line.closest('.engine-install-failure');
  expect(column).not.toBeNull();
  const tryAgain = within(dialog).getByRole('button', { name: 'Try again' });
  expect(column?.contains(tryAgain)).toBe(true);
  expect(tryAgain.closest('.action-row')).not.toBeNull();
  expect(line.querySelector('.engine-install__host')?.textContent).toBe(
    'Studio Mac',
  );
});

test('once the engine is found the notice is gone: nothing says it was not found', async () => {
  serve({ completedTerminal: true });
  status.data = missingEngine();
  const view = mount(
    <NativeEngineInstall engineId="antigravity" onChecked={vi.fn()} />,
  );
  expect(await screen.findByText(/The installer finished, but/)).toBeTruthy();
  status.data = {
    externalEngines: [{ engineId: 'antigravity', detected: true }],
  };
  view.rerender(
    <QueryClientProvider client={clients[0] as QueryClient}>
      <NativeEngineInstall engineId="antigravity" onChecked={vi.fn()} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(screen.queryByText(/The installer finished, but/)).toBeNull(),
  );
});

test('the dialog’s command box does not stretch into a tall empty terminal, and the install guide link has the action colour', () => {
  const root = join(import.meta.dirname, '../components/engine-install');
  const terminalCss = readFileSync(
    join(root, 'EngineInstallTerminal.css'),
    'utf8',
  );
  // `.engine-install-hint__command` is `flex: 1 1 12rem`: a width in the
  // hint's row, a height in the dialog's column.
  expect(terminalCss).toMatch(
    /\.engine-install--dialog > \.engine-install-hint__command\s*\{[^}]*flex:\s*none;/,
  );
  const hintCss = readFileSync(join(root, 'EngineInstallHint.css'), 'utf8');
  expect(hintCss).toMatch(
    /\.engine-install-hint__docs\s*\{[^}]*color:\s*var\(--k-action\);[^}]*text-decoration:\s*underline;/,
  );
});

/** A paragraph by its whole text, though the computer's name sits in a span of its own. */
function paragraph(text: string) {
  return (_content: string, element: Element | null) =>
    element?.tagName === 'P' && element.textContent === text;
}
