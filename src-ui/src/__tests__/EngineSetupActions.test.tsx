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
import { HomeInstallDialog } from '../components/home/HomeInstallDialog';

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
  openExternalLink.mockClear();
  navigate.mockClear();
  for (const client of clients) client.clear();
  clients.length = 0;
  setClientCredentialResolver(undefined);
  scope = owner;
  vi.unstubAllGlobals();
});
function mount(component: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>{component}</QueryClientProvider>,
  );
}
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
}: {
  /** Once an install has been started, the installer exits with this code. */
  endsWith?: number;
  failedInstaller?: { exitCode: number; failure?: Record<string, unknown> };
  repairNeeded?: boolean;
  loseInstallResponse?: boolean;
  /** The host refuses the installer view to anyone but the operator. */
  operatorOnly?: boolean;
  docsUrl?: string;
  output?: string;
  existingTerminal?: boolean;
  completedTerminal?: boolean;
} = {}) {
  const calls: Array<{ path: string; method: string; body?: string }> = [];
  let terminal: Record<string, unknown> | null =
    existingTerminal || completedTerminal || failedInstaller
      ? {
          projectSlug: '.engine-install',
          projectId: '.engine-install',
          bindingKey: 'install:antigravity',
          terminalId: '51d5b28e-d89a-4aba-99f9-063f854a2958',
          operationId: '00000000-0000-4000-8000-000000000001',
          status: completedTerminal || failedInstaller ? 'exited' : 'running',
          exitCode: failedInstaller
            ? failedInstaller.exitCode
            : completedTerminal
              ? 0
              : null,
        }
      : null;
  let selected = false;
  let started = false;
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
      let data: unknown;
      if (path.endsWith('/install-terminal') && operatorOnly)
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
      if (path.endsWith('/install-terminal')) {
        if (method === 'POST') started = true;
        if (method === 'GET' && started && endsWith !== undefined && terminal)
          terminal = { ...terminal, status: 'exited', exitCode: endsWith };
        if (method === 'POST')
          terminal = {
            projectSlug: '.engine-install',
            projectId: '.engine-install',
            bindingKey: 'install:antigravity',
            terminalId: '51d5b28e-d89a-4aba-99f9-063f854a2958',
            operationId: JSON.parse(String(init?.body)).operationId,
            status: 'running',
            exitCode: null,
          };
        if (method === 'POST' && loseInstallResponse)
          throw new Error('Install response was lost');
        if (method === 'DELETE' && terminal)
          terminal = { ...terminal, status: 'exited', exitCode: 143 };
        data =
          method === 'GET'
            ? {
                name: 'Google Antigravity',
                command: 'reviewed-installer',
                ...(docsUrl ? { docsUrl } : {}),
                ...(output ? { output } : {}),
                allowed: true,
                canStop: true,
                terminal,
                ...(failedInstaller?.failure
                  ? { failure: failedInstaller.failure }
                  : {}),
              }
            : { terminal };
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
  return calls;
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
  ).toMatchObject({
    command: 'reviewed-installer',
    operationId: expect.any(String),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Stop installation' }));
  await waitFor(() =>
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true),
  );
  const stopped = JSON.parse(
    calls.find((call) => call.method === 'DELETE')?.body ?? '{}',
  );
  expect(stopped).toEqual({
    terminalId: '51d5b28e-d89a-4aba-99f9-063f854a2958',
    operationId: expect.any(String),
  });
});

test('Station tools are an explicit choice and remain separate from engine readiness', async () => {
  const calls = serve();
  mount(<EngineStationTools connectionId="antigravity" />);
  const add = await screen.findByRole('button', { name: 'Add Station tools' });
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(add);
  expect(
    await screen.findByText('Station tools selected for new chats.'),
  ).toBeTruthy();
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

test('recommended setup is reviewed and fixes the existing connection before Station tools are offered', async () => {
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
    await screen.findByRole('button', { name: 'Add Station tools' }),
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
  await screen.findByTestId('terminal');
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
  expect(screen.getByTestId('terminal')).toBeTruthy();
});

test('output Station did not keep in full is said so, and none kept hides the pane', async () => {
  serve({
    output: 'truncated',
    failedInstaller: { exitCode: 3, failure: { kind: 'stopped', exitCode: 3 } },
  });
  mount(<EngineInstallTerminal id="antigravity" onFinished={vi.fn()} />);
  expect(await screen.findByText('Earlier output wasn’t kept.')).toBeTruthy();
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
  // What the installer printed stays in the terminal below the reason.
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
  const onFinished = vi.fn();
  const view = mount(
    <HomeInstallDialog
      engine={{ id: 'antigravity', name: 'Google Antigravity' }}
      hostName="Studio Mac"
      onClose={onClose}
      onFinished={onFinished}
      {...overrides}
    />,
  );
  return { ...view, onClose, onFinished };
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
  expect(
    within(dialog).getByText(
      'Runs the official install command on Studio Mac.',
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
  expect(started?.path).toBe('/acp/registry/antigravity/install-terminal');
  expect(JSON.parse(started?.body ?? '{}')).toEqual({
    command: 'reviewed-installer',
    operationId: expect.any(String),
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
  // The same installer route the engine page asks, and nothing else.
  expect(
    calls.every(
      (call) => call.path === '/acp/registry/antigravity/install-terminal',
    ),
  ).toBe(true);
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
  expect(screen.queryByText("Couldn't load installer")).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
});

test('an install started in the dialog that ends well tells Home to look for the program again', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  serve({ endsWith: 0 });
  const { onFinished } = homeDialog();
  expect(onFinished).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
  await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
});

test('a dialog opened on an install that is already running shows Stop, and Stop reaches the same route', async () => {
  const calls = serve({ existingTerminal: true });
  const { onFinished } = homeDialog();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Stop installation' }),
  );
  await waitFor(() =>
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true),
  );
  expect(calls.find((call) => call.method === 'DELETE')?.path).toBe(
    '/acp/registry/antigravity/install-terminal',
  );
  expect(onFinished).not.toHaveBeenCalled();
});
