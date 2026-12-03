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
  hold,
}: {
  operator?: boolean;
  /** The installer exits with this code on the next read after it starts. */
  exitCode?: number;
  /** The installer read waits for this before it answers. */
  hold?: Promise<void>;
} = {}) {
  let terminal: Record<string, unknown> | null = null;
  let endsWith = exitCode;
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
      if (hold && method === 'GET') await hold;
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
      if (method === 'GET' && terminal && endsWith !== undefined)
        terminal = { ...terminal, status: 'exited', exitCode: endsWith };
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
              ...(terminal && endsWith
                ? {
                    failure: {
                      kind: 'missing-tool',
                      tool: 'npm',
                      exitCode: endsWith,
                    },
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
  return {
    /** The running installer exits with this code at the next read. */
    finish: (code: number) => {
      endsWith = code;
    },
  };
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

/** The card's Install, once the host has said this person may use it. */
async function installButton(name: string) {
  const button = (await screen.findByRole('button', {
    name,
  })) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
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
    fireEvent.click(await installButton('Install Claude Code'));
    const dialog = await screen.findByRole('dialog', {
      name: 'Install Claude Code',
    });
    expect(
      within(dialog).getByText(
        'Installs on Studio Mac. You sign in once it’s done.',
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
    fireEvent.click(await installButton('Install Codex'));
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
    fireEvent.click(await installButton('Install Codex'));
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

  test('a good install that ends with the dialog open is looked for once, and the dialog says the engine was not found', async () => {
    const host = serve();
    renderHome();
    fireEvent.click(await installButton('Install Claude Code'));
    const dialog = await screen.findByRole('dialog', {
      name: 'Install Claude Code',
    });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Install' }),
    );
    await within(dialog).findByTestId('terminal');
    host.finish(0);
    expect(
      await within(dialog).findByText(
        'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
        undefined,
        { timeout: 4000 },
      ),
    ).toBeTruthy();
    expect(page.recheck).toHaveBeenCalledTimes(1);
    expect(
      within(dialog).queryByRole('button', { name: 'Retry installation' }),
    ).toBeNull();
    expect(within(dialog).queryByText('Installer finished.')).toBeNull();
  });

  test('closing the dialog during an install does not lose its end: Home looks once, says so, and does not offer Install again', async () => {
    let finishLook: () => void = () => undefined;
    page.recheck.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishLook = resolve;
        }),
    );
    const host = serve();
    renderHome();
    fireEvent.click(await installButton('Install Codex'));
    const dialog = await screen.findByRole('dialog', { name: 'Install Codex' });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Install' }),
    );
    await within(dialog).findByTestId('terminal');
    // Close hides the dialog; the install keeps running and the card says so.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      await screen.findByRole('button', { name: 'Installing Codex…' }),
    ).toBeTruthy();
    expect(page.recheck).not.toHaveBeenCalled();

    host.finish(0);
    // The install ended while nothing was open: Home still looks, once.
    await waitFor(() => expect(page.recheck).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    const card = screen
      .getByRole('heading', { name: 'Codex' })
      .closest('li') as HTMLElement;
    // While it looks, the card says so and offers no Install.
    expect(
      within(card).getByText(
        'Installer finished. Looking for Codex on Studio Mac…',
      ),
    ).toBeTruthy();
    expect(
      within(card).queryByRole('button', { name: 'Install Codex' }),
    ).toBeNull();
    expect(within(card).queryByText(/The installer finished, but/)).toBeNull();
    finishLook();
    // Still not found: the notice, not Install, not Retry.
    expect(
      await within(card).findByText(
        'The installer finished, but Station doesn’t see Codex on Studio Mac yet.',
      ),
    ).toBeTruthy();
    expect(
      within(card).queryByRole('button', { name: /^Install Codex|Installing/ }),
    ).toBeNull();
    expect(
      within(card).getByRole('button', { name: 'Check again' }),
    ).toBeTruthy();
    // Later reads of the same finished attempt do not look again.
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(page.recheck).toHaveBeenCalledTimes(1);
    // Check again looks once more.
    fireEvent.click(within(card).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(page.recheck).toHaveBeenCalledTimes(2));
  });

  test('a good install that Station then finds moves Home on: no dialog and no notice are left behind', async () => {
    const host = serve();
    const view = renderHome();
    fireEvent.click(await installButton('Install Codex'));
    const dialog = await screen.findByRole('dialog', { name: 'Install Codex' });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Install' }),
    );
    await within(dialog).findByTestId('terminal');
    // The look finds it: the page is no longer asking for a choice.
    page.recheck.mockImplementationOnce(async () => {
      page.nothingInstalled = false;
    });
    host.finish(0);
    await waitFor(() => expect(page.recheck).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    view.rerender(
      <QueryClientProvider client={clients[0] as QueryClient}>
        <HomeSurface model={model()} continuation={null} onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByTestId('home-engine-choice')).toBeNull();
    expect(screen.queryByText(/The installer finished, but/)).toBeNull();
  });

  test('while the host has not said whose install this is, Install is inert; then the operator gets the dialog', async () => {
    let answer: () => void = () => undefined;
    serve({
      hold: new Promise<void>((resolve) => {
        answer = resolve;
      }),
    });
    renderHome();
    // The public status is loaded: the recipe is there, the authority is not.
    const install = (await screen.findByRole('button', {
      name: 'Install Claude Code',
    })) as HTMLButtonElement;
    expect(install.disabled).toBe(true);
    fireEvent.click(install);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(page.calls.every((call) => call.method === 'GET')).toBe(true);
    answer();
    await waitFor(() => expect(install.disabled).toBe(false));
    fireEvent.click(install);
    expect(
      await screen.findByRole('dialog', { name: 'Install Claude Code' }),
    ).toBeTruthy();
  });

  test('while the host has not said whose install this is, a viewer is never offered Install, and then gets the copy-only card', async () => {
    let answer: () => void = () => undefined;
    serve({
      operator: false,
      hold: new Promise<void>((resolve) => {
        answer = resolve;
      }),
    });
    renderHome();
    const install = (await screen.findByRole('button', {
      name: 'Install Claude Code',
    })) as HTMLButtonElement;
    expect(install.disabled).toBe(true);
    answer();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Install Claude Code' }),
      ).toBeNull(),
    );
    expect(
      screen.getByText('irm https://claude.ai/install.ps1 | iex'),
    ).toBeTruthy();
    expect(page.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('someone who is not the operator gets the command and no way to start it: no button, no dialog, no start', async () => {
    serve({ operator: false });
    renderHome();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Install Claude Code' }),
      ).toBeNull(),
    );
    // The command and Copy come with the instruction; the card does not say
    // the computer and the Node.js need a second time.
    expect(screen.getAllByText('Install it on this computer:')).toHaveLength(2);
    expect(screen.queryByText(/with one command/)).toBeNull();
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
