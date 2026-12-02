/** @vitest-environment jsdom */
/**
 * Home with nothing installed: what the page does with the engine choice. The
 * cards, the composer that waits and the install dialog are the real
 * components; only the host's answers are fixtures (a fake install route, a
 * status with the reviewed recipes). Nothing is installed and no turn is sent.
 */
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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const page = vi.hoisted(() => ({
  nothingInstalled: true,
  recheck: undefined as unknown as ReturnType<typeof vi.fn>,
  /** What the host says to the installer view, per engine. */
  operator: true,
  calls: [] as Array<{ path: string; method: string; body?: string }>,
  navigate: undefined as unknown as ReturnType<typeof vi.fn>,
  composer: undefined as undefined | { chooseEngineFirst?: boolean },
  found: undefined as undefined | { nothingInstalled?: unknown },
  agents: [] as unknown[],
}));
const scope = {
  apiBase: 'https://home-install.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
page.navigate = vi.fn();
page.recheck = vi.fn(async () => undefined);

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: page.navigate }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    deviceClass: 'host',
    hostName: 'Studio Mac',
  }),
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({
    isSuccess: true,
    data: {
      externalEngines: [
        {
          engineId: 'claude',
          name: 'Claude Code',
          detected: false,
          ready: false,
          source: null,
          reason: 'missing_prerequisites',
          install: {
            command: 'irm https://claude.ai/install.ps1 | iex',
            docsUrl: 'https://code.claude.com/docs/en/setup',
          },
        },
        {
          engineId: 'codex',
          name: 'Codex',
          detected: false,
          ready: false,
          source: null,
          reason: 'missing_prerequisites',
          install: { command: 'npm.cmd install -g @openai/codex' },
        },
      ],
    },
  }),
}));
vi.mock('../../../hooks/useProjectNames', () => ({
  useProjectNames: () => new Map(),
}));
vi.mock('../../../hooks/useProjectIcons', () => ({
  useProjectIcons: () => new Map(),
}));
vi.mock('../../../hooks/useProjectAccents', () => ({
  useProjectAccents: () => new Map(),
}));
vi.mock('../../../hooks/useGitLocationByThreadId', () => ({
  useGitLocationByThreadId: () => new Map(),
}));
vi.mock('../../../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
  useShowSurfacePage: () => vi.fn(),
}));
vi.mock('../../../components/coding-layout/TerminalPanel', () => ({
  TerminalPanel: () => <div data-testid="terminal" />,
}));
vi.mock('../../../platform/openExternalLink', () => ({
  openExternalLink: vi.fn(),
}));
vi.mock('../../../components/home/HomeStartComposer', () => ({
  HomeStartComposer: (props: { chooseEngineFirst?: boolean }) => {
    page.composer = props;
    return (
      <form
        aria-label="Start work"
        data-blocked={String(Boolean(props.chooseEngineFirst))}
      />
    );
  },
}));
vi.mock('../../../components/home/HomeCardSlot', () => ({
  HomeCardSlot: () => <section aria-label="Home card" />,
}));
vi.mock('../../../components/home/HomeCoordinatorCard', () => ({
  HomeCoordinatorCard: () => null,
}));
vi.mock('../../../components/home/FoundEngines', () => ({
  useFoundEngines: () => ({
    rows: [],
    hostName: 'Studio Mac',
    loading: false,
    error: false,
    refetch: vi.fn(),
    recheck: page.recheck,
    nothingInstalled: page.nothingInstalled,
    lede: undefined,
  }),
  FoundEngines: (props: { nothingInstalled?: unknown }) => {
    page.found = props;
    return <section aria-label="What Station found" />;
  },
}));

const { HomeSurface } = await import('../HomeSurface');

const clients: QueryClient[] = [];
function serve({
  operator = true,
  exitCode,
}: {
  operator?: boolean;
  exitCode?: number;
} = {}) {
  let terminal: Record<string, unknown> | null = null;
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const path = new URL(String(url)).pathname;
      const method = init?.method ?? 'GET';
      page.calls.push({
        path,
        method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      const engine = path.split('/')[3];
      if (!operator)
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
      if (method === 'POST')
        terminal = {
          projectSlug: '.engine-install',
          projectId: '.engine-install',
          bindingKey: `install:${engine}`,
          terminalId: '51d5b28e-d89a-4aba-99f9-063f854a2958',
          operationId: JSON.parse(String(init?.body)).operationId,
          status: 'running',
          exitCode: null,
        };
      if (method === 'GET' && terminal && exitCode !== undefined)
        terminal = { ...terminal, status: 'exited', exitCode };
      const data =
        method === 'GET'
          ? {
              name: engine === 'claude' ? 'Claude Code' : 'Codex',
              command:
                engine === 'claude'
                  ? 'irm https://claude.ai/install.ps1 | iex'
                  : 'npm.cmd install -g @openai/codex',
              allowed: true,
              canStop: true,
              terminal,
              ...(terminal && exitCode
                ? {
                    failure: { kind: 'missing-tool', tool: 'npm', exitCode },
                  }
                : {}),
            }
          : { terminal };
      return new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  }));
}

function model(overrides: Record<string, unknown> = {}) {
  return {
    projects: [],
    agents: page.agents,
    firstSession: true,
    workItems: [],
    workLoading: false,
    workDegraded: false,
    workError: false,
    retryWork: vi.fn(),
    remoteUnavailable: [],
    remoteAuthenticationRequired: [],
    primaryWorkItem: undefined,
    continueWork: vi.fn(),
    actionsLoading: false,
    ...overrides,
  } as unknown as Parameters<typeof HomeSurface>[0]['model'];
}

function renderHome(overrides: Record<string, unknown> = {}) {
  const onNavigate = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const view = render(
    <QueryClientProvider client={client}>
      <HomeSurface
        model={model(overrides)}
        continuation={null}
        onNavigate={onNavigate}
      />
    </QueryClientProvider>,
  );
  return { ...view, onNavigate };
}

beforeEach(() => {
  page.nothingInstalled = true;
  page.calls = [];
  page.agents = [];
  page.composer = undefined;
  page.found = undefined;
  page.navigate.mockClear();
  page.recheck.mockClear();
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  serve();
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

describe('Home with nothing installed', () => {
  test('asks for the engine first: the cards stand above a composer that waits, with its links changed', async () => {
    renderHome();
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Pick what will do the work',
      }),
    ).toBeTruthy();
    expect(page.composer?.chooseEngineFirst).toBe(true);
    // The cards come before the start form on the page.
    const cards = screen.getByTestId('home-engine-choice');
    const form = screen.getByRole('form', { name: 'Start work' });
    expect(
      cards.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(page.found?.nothingInstalled).toMatchObject({ checking: false });
  });

  test('keeps the ordinary first Home when something is installed or can already run chats', async () => {
    page.nothingInstalled = false;
    const view = renderHome();
    expect(screen.queryByTestId('home-engine-choice')).toBeNull();
    expect(page.composer?.chooseEngineFirst).toBeFalsy();
    view.unmount();

    // Nothing was found, but Station's own engine already runs: no choice to make.
    page.nothingInstalled = true;
    page.agents = [
      { slug: 'station', name: 'Station Assistant', available: true },
    ];
    renderHome();
    expect(screen.queryByTestId('home-engine-choice')).toBeNull();
    expect(page.composer?.chooseEngineFirst).toBeFalsy();
  });

  test('a Home with work never asks, whatever it finds', () => {
    renderHome({ firstSession: false });
    expect(screen.queryByTestId('home-engine-choice')).toBeNull();
  });

  test('Install opens the dialog on Home: the reviewed command is shown, the page stays, and nothing navigates', async () => {
    const { onNavigate } = renderHome();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Install Claude Code' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Install Claude Code',
    });
    expect(
      within(dialog).getByText(
        'Runs the official install command on Studio Mac.',
      ),
    ).toBeTruthy();
    expect(
      await within(dialog).findByText(
        'irm https://claude.ai/install.ps1 | iex',
      ),
    ).toBeTruthy();
    // Opening it ran nothing, and Home is still there behind it.
    expect(page.calls.some((call) => call.method === 'POST')).toBe(false);
    expect(screen.getByTestId('home-engine-choice')).toBeTruthy();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(page.navigate).not.toHaveBeenCalled();
  });

  test('Install in the dialog reaches the operator-only route with the command shown, for either engine', async () => {
    renderHome();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Install Codex' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Install Codex' });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Install' }),
    );
    await within(dialog).findByTestId('terminal');
    const started = page.calls.find((call) => call.method === 'POST');
    expect(started?.path).toBe('/acp/registry/codex/install-terminal');
    expect(JSON.parse(started?.body ?? '{}')).toEqual({
      command: 'npm.cmd install -g @openai/codex',
      operationId: expect.any(String),
    });
  });

  test('a failed install says why in the dialog, and "Choose another engine" closes it back to the cards', async () => {
    serve({ exitCode: 127 });
    const { onNavigate } = renderHome();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Install Codex' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Install Codex' });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Install' }),
    );
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Choose another engine' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('home-engine-choice')).toBeTruthy();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(page.navigate).not.toHaveBeenCalled();
  });

  test('a good install tells Home to look for the engine again', async () => {
    serve({ exitCode: 0 });
    renderHome();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Install Claude Code' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Install Claude Code',
    });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Install' }),
    );
    await waitFor(() => expect(page.recheck).toHaveBeenCalled());
  });

  test('someone who is not the operator gets the command and no way to start it: no button, no dialog, no start', async () => {
    serve({ operator: false });
    renderHome();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Install Claude Code' }),
      ).toBeNull(),
    );
    expect(
      screen.getByText('Installs on Studio Mac with one command'),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(page.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(screen.queryByText("Couldn't load installer")).toBeNull();
  });

  test('Connect a provider goes to adding a provider, and Station’s own engine is never asked about as an installer', async () => {
    const { onNavigate } = renderHome();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect a provider' }),
    );
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'connections-model-edit',
      id: 'new',
    });
    expect(page.calls.some((call) => call.path.includes('/station/'))).toBe(
      false,
    );
  });
});
