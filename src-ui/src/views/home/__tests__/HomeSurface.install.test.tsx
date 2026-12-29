/** @vitest-environment jsdom */
/**
 * Home with nothing installed: what the page does with the engine choice. The
 * cards and install dialog are real. The mock signals when the form mounts,
 * and a fake host answers with the reviewed recipes and installer state.
 * Nothing is installed and no turn is sent.
 */
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { installationHost } from '../../../__tests__/installation-host-fixture';
import { markHomeStartPainted } from '../../../app-shell/after-home-paint';
import { readCardSizes, writeCardSizes } from '../home-card-sizes';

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
/** A look that saw both programs missing: the one answer that says "not found". */
const sawBothMissing = async () => ({
  observed: true as const,
  engines: [
    { engineId: 'claude', detected: false },
    { engineId: 'codex', detected: false },
  ],
});
page.recheck = vi.fn<() => Promise<unknown>>(sawBothMissing);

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
  HomeStartComposer: function HomeStartComposer(props: {
    chooseEngineFirst?: boolean;
  }) {
    // The installer loads after the real composer signals its first paint.
    useEffect(markHomeStartPainted, []);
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
const TERMINAL_ID = '51d5b28e-d89a-4aba-99f9-063f854a2958';
function serve({
  operator = true,
  exitCode,
  hold,
  before,
  failReads = 0,
}: {
  operator?: boolean;
  /** The installer exits with this code on the next read after it starts. */
  exitCode?: number;
  /** The installer read waits for this before it answers. */
  hold?: Promise<void>;
  /** An attempt on this engine that was already over before Home loaded. */
  before?: { engine: string; exitCode: number };
  /** This many installer reads fail with a server error before one answers. */
  failReads?: number;
} = {}) {
  let terminal: Record<string, unknown> | null = null;
  let endsWith = exitCode;
  const installation = installationHost({
    names: { claude: 'Claude Code', codex: 'Codex' },
  });
  installation.terminalId = TERMINAL_ID;
  installation.changed = ({ state, tool, result }) => {
    if (state !== 'running' && state !== 'ended') return;
    terminal = {
      projectSlug: '.engine-install',
      projectId: '.engine-install',
      bindingKey: `install:${tool?.id}`,
      terminalId: TERMINAL_ID,
      operationId: 'fixture.2',
      status: state === 'running' ? 'running' : 'exited',
      exitCode: result?.exitCode ?? null,
    };
  };
  installation.beforeRead = () => {
    if (installation.record.state === 'running' && endsWith !== undefined)
      installation.finish({ exitCode: endsWith });
  };
  let failing = failReads;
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
      if (path.endsWith('/install-terminal') && failing > 0) {
        failing -= 1;
        return new Response(
          JSON.stringify({
            success: false,
            error: { code: 'internal', message: 'The host could not answer.' },
          }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        );
      }
      const answered = await installation.answer(path, method, init?.body);
      if (answered) return answered;
      const shown =
        (terminal?.bindingKey === `install:${engine}` ? terminal : null) ??
        (before && before.engine === engine
          ? {
              projectSlug: '.engine-install',
              projectId: '.engine-install',
              bindingKey: `install:${engine}`,
              terminalId: TERMINAL_ID,
              operationId: '00000000-0000-4000-8000-000000000001',
              status: 'exited',
              exitCode: before.exitCode,
            }
          : null);
      const data = {
        name: engine === 'claude' ? 'Claude Code' : 'Codex',
        command:
          engine === 'claude'
            ? 'irm https://claude.ai/install.ps1 | iex'
            : 'npm.cmd install -g @openai/codex',
        allowed: true,
        canStop: true,
        terminal: shown,
        ...(shown === terminal && terminal?.status === 'exited' && endsWith
          ? {
              failure: {
                kind: 'missing-tool',
                tool: 'npm',
                exitCode: endsWith,
              },
            }
          : {}),
      };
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
  // Looked up each time: the card is another one once the host is asked.
  return waitFor(() => {
    const button = screen.getByRole<HTMLButtonElement>('button', { name });
    expect(button.disabled).toBe(false);
    return button;
  });
}

function renderHome(overrides: Record<string, unknown> = {}) {
  const onNavigate = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const view = render(
    <QueryClientProvider client={client}>
      <HomeSurface model={model(overrides)} onNavigate={onNavigate} />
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
  page.recheck.mockReset();
  page.recheck.mockImplementation(sawBothMissing);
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
    expect(started?.path).toBe('/acp/installation');
    expect(JSON.parse(started?.body ?? '{}')).toEqual({
      command: 'npm.cmd install -g @openai/codex',
      id: 'codex',
      number: 'fixture.1',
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
        new Promise((resolve) => {
          finishLook = () => resolve(sawBothMissing());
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
        paragraph('Installer finished. Looking for Codex on Studio Mac…'),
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

  test('an install that already ended well when the page loaded is looked for once: the card says so, then that it is not found, and the page shown again does not look a second time', async () => {
    let finishLook: () => void = () => undefined;
    page.recheck.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLook = () => resolve(sawBothMissing());
        }),
    );
    serve({ before: { engine: 'claude', exitCode: 0 } });
    const view = renderHome();
    await waitFor(() => expect(page.recheck).toHaveBeenCalledTimes(1));
    const claude = () =>
      screen
        .getByRole('heading', { name: 'Claude Code' })
        .closest('li') as HTMLElement;
    expect(
      within(claude()).getByText(
        paragraph('Installer finished. Looking for Claude Code on Studio Mac…'),
      ),
    ).toBeTruthy();
    expect(
      within(claude()).queryByRole('button', { name: 'Install Claude Code' }),
    ).toBeNull();
    finishLook();
    expect(
      await within(claude()).findByText(
        'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
      ),
    ).toBeTruthy();
    expect(
      within(claude()).queryByRole('button', { name: 'Install Claude Code' }),
    ).toBeNull();
    // Codex had no install: it still offers one, and nothing looked for it.
    expect(screen.getByRole('button', { name: 'Install Codex' })).toBeTruthy();
    expect(page.recheck).toHaveBeenCalledTimes(1);

    // Home left and opened again in the same page: the finished attempt was
    // looked for, so it is not looked for again, and the card still says what
    // the look found.
    view.unmount();
    render(
      <QueryClientProvider client={clients[0] as QueryClient}>
        <HomeSurface model={model()} onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(
      await within(claude()).findByText(
        'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
      ),
    ).toBeTruthy();
    expect(page.recheck).toHaveBeenCalledTimes(1);
  });

  test('leaving Home and coming back while the look runs: the card Home shows again gets the answer when it arrives, and the page looks once', async () => {
    let finishLook: () => void = () => undefined;
    page.recheck.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLook = () => resolve(sawBothMissing());
        }),
    );
    serve({ before: { engine: 'claude', exitCode: 0 } });
    const view = renderHome();
    await waitFor(() => expect(page.recheck).toHaveBeenCalledTimes(1));
    const claude = () =>
      screen
        .getByRole('heading', { name: 'Claude Code' })
        .closest('li') as HTMLElement;
    expect(
      within(claude()).getByText(
        paragraph('Installer finished. Looking for Claude Code on Studio Mac…'),
      ),
    ).toBeTruthy();

    // Away from Home, and back, with the look still running.
    view.unmount();
    render(
      <QueryClientProvider client={clients[0] as QueryClient}>
        <HomeSurface model={model()} onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(
      await within(claude()).findByText(
        paragraph('Installer finished. Looking for Claude Code on Studio Mac…'),
      ),
    ).toBeTruthy();

    // The look ends while only the new Home is on screen.
    finishLook();
    expect(
      await within(claude()).findByText(
        'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
      ),
    ).toBeTruthy();
    expect(within(claude()).queryByText(/Looking for Claude Code/)).toBeNull();
    expect(
      within(claude()).getByRole('button', { name: 'Check again' }),
    ).toBeTruthy();
    // One look in all: the card that mounted again did not start a second.
    expect(page.recheck).toHaveBeenCalledTimes(1);
  });

  describe.each([
    [
      'the host could not make the look (a 503, a timeout, or a look that kept an earlier answer)',
      { observed: false },
    ],
    [
      'a look that completed other engines but not this one',
      { observed: true, engines: [{ engineId: 'codex', detected: false }] },
    ],
  ])('%s', (_name, result) => {
    test('is a check Station could not make, never a program it did not find: the card says so and Try again looks once more', async () => {
      page.recheck.mockResolvedValueOnce(result);
      serve({ before: { engine: 'claude', exitCode: 0 } });
      renderHome();
      const claude = () =>
        screen
          .getByRole('heading', { name: 'Claude Code' })
          .closest('li') as HTMLElement;
      // The installer replaces the initial card when its code arrives.
      await waitFor(() =>
        expect(
          within(claude()).getByText(
            paragraph('Station couldn’t check this install on Studio Mac.'),
          ),
        ).toBeTruthy(),
      );
      expect(within(claude()).queryByText(/doesn’t see/)).toBeNull();
      expect(
        within(claude()).queryByRole('button', { name: 'Install Claude Code' }),
      ).toBeNull();
      expect(page.recheck).toHaveBeenCalledTimes(1);
      // The next look sees the program missing: now the card may say so.
      fireEvent.click(
        within(claude()).getByRole('button', { name: 'Try again' }),
      );
      expect(
        await within(claude()).findByText(
          'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
        ),
      ).toBeTruthy();
      expect(page.recheck).toHaveBeenCalledTimes(2);
    });
  });

  test('a host that cannot read its own settings says so, never that the program is missing: the card says to restart, and Try again looks once more', async () => {
    page.recheck.mockResolvedValueOnce({
      observed: false,
      settingsUnreadable: true,
    });
    serve({ before: { engine: 'claude', exitCode: 0 } });
    renderHome();
    const claude = () =>
      screen
        .getByRole('heading', { name: 'Claude Code' })
        .closest('li') as HTMLElement;
    await waitFor(() =>
      expect(
        within(claude()).getByText(
          'Station couldn’t read its engine settings. Restart Station if this keeps happening.',
        ),
      ).toBeTruthy(),
    );
    expect(
      within(claude()).queryByText(/couldn’t check this install/),
    ).toBeNull();
    expect(within(claude()).queryByText(/doesn’t see/)).toBeNull();
    expect(
      within(claude()).queryByRole('button', { name: 'Install Claude Code' }),
    ).toBeNull();
    fireEvent.click(
      within(claude()).getByRole('button', { name: 'Try again' }),
    );
    expect(
      await within(claude()).findByText(
        'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
      ),
    ).toBeTruthy();
    expect(page.recheck).toHaveBeenCalledTimes(2);
  });

  test('a look that is refused or fails outright is a check Station could not make, in the dialog as on the card', async () => {
    page.recheck.mockRejectedValueOnce(new Error('503'));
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
        paragraph('Station couldn’t check this install on Studio Mac.'),
        undefined,
        { timeout: 4000 },
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/doesn’t see/)).toBeNull();
    expect(
      within(dialog).queryByRole('button', { name: 'Retry installation' }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(
      await within(dialog).findByText(
        'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
      ),
    ).toBeTruthy();
  });

  test('a failed install that was over when the page loaded is not looked for: the card offers Install', async () => {
    serve({ before: { engine: 'claude', exitCode: 1 } });
    renderHome();
    await installButton('Install Claude Code');
    expect(page.recheck).not.toHaveBeenCalled();
  });

  test('when the installer read fails, both cards say Station could not check and offer Try again, and the retry that answers brings Install back', async () => {
    serve({ failReads: 2 });
    renderHome();
    // The public status is loaded, so the cards are there; the host's own
    // read failed, so whose install this is stays unknown.
    await waitFor(() =>
      expect(
        screen.getAllByText(
          paragraph('Station couldn’t check this install on Studio Mac.'),
        ),
      ).toHaveLength(2),
    );
    expect(screen.queryByRole('button', { name: /^Install / })).toBeNull();
    const reads = () =>
      page.calls.filter((call) => call.path.endsWith('/install-terminal'));
    expect(reads()).toHaveLength(2);
    const claude = screen
      .getByRole('heading', { name: 'Claude Code' })
      .closest('li') as HTMLElement;
    fireEvent.click(within(claude).getByRole('button', { name: 'Try again' }));
    // A second read of that card's installer, which now answers.
    const install = await within(claude).findByRole('button', {
      name: 'Install Claude Code',
    });
    expect(reads()).toHaveLength(3);
    await waitFor(() =>
      expect((install as HTMLButtonElement).disabled).toBe(false),
    );
    expect(
      within(claude).queryByText(/couldn’t check this install/),
    ).toBeNull();
    // Codex's read still failed: its card keeps saying so, and still has no Install.
    const codex = screen
      .getByRole('heading', { name: 'Codex' })
      .closest('li') as HTMLElement;
    expect(
      within(codex).getByText(
        paragraph('Station couldn’t check this install on Studio Mac.'),
      ),
    ).toBeTruthy();
    expect(
      within(codex).queryByRole('button', { name: /^Install / }),
    ).toBeNull();
    expect(page.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('a refusal is not a failed read: the viewer’s card gets the command, and no could-not-check line', async () => {
    serve({ operator: false });
    renderHome();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Install Claude Code' }),
      ).toBeNull(),
    );
    expect(screen.queryByText(/couldn’t check this install/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(
      await screen.findByText('irm https://claude.ai/install.ps1 | iex'),
    ).toBeTruthy();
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
      return {
        observed: true,
        engines: [{ engineId: 'codex', detected: true }],
      };
    });
    host.finish(0);
    await waitFor(() => expect(page.recheck).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    view.rerender(
      <QueryClientProvider client={clients[0] as QueryClient}>
        <HomeSurface model={model()} onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByTestId('home-engine-choice')).toBeNull();
    expect(screen.queryByText(/The installer finished, but/)).toBeNull();
  });

  test('Install stays disabled until the host responds and then opens the dialog for the operator', async () => {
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
    fireEvent.click(await installButton('Install Claude Code'));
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
      await screen.findByText('irm https://claude.ai/install.ps1 | iex'),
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
    await waitFor(() =>
      expect(screen.getAllByText('Install it on this computer:')).toHaveLength(
        2,
      ),
    );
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

/** A paragraph by its whole text, though the computer's name sits in a span of its own. */
function paragraph(text: string) {
  return (_content: string, element: Element | null) =>
    element?.tagName === 'P' && element.textContent === text;
}

describe('a first Home that cannot yet tell whether this is a first run', () => {
  beforeEach(() => localStorage.clear());
  function renderAsking(overrides: Record<string, unknown>) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    const surface = (next: Record<string, unknown>) => (
      <QueryClientProvider client={client}>
        <HomeSurface model={model(next)} onNavigate={vi.fn()} />
      </QueryClientProvider>
    );
    const view = render(surface(overrides));
    return (next: Record<string, unknown>) => view.rerender(surface(next));
  }
  const asking = {
    firstSession: false,
    workLoading: true,
    actionsLoading: true,
  };

  test('shows one placeholder, then the engine choice, never the ordinary Home between', async () => {
    const answer = renderAsking(asking);
    expect(
      screen.getByRole('status', { name: 'Loading your Home' }),
    ).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
    expect(page.composer).toBeUndefined();

    answer({});

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Pick what will do the work',
      }),
    ).toBeTruthy();
    expect(page.composer?.chooseEngineFirst).toBe(true);
    expect(
      screen.queryByRole('status', { name: 'Loading your Home' }),
    ).toBeNull();
  });

  test('keeps a Home it has shown, composer and all, when a first read runs again', () => {
    const answer = renderAsking({ firstSession: false });
    const form = screen.getByRole('form', { name: 'Start work' });

    answer(asking);

    expect(screen.getByRole('form', { name: 'Start work' })).toBe(form);
    expect(
      screen.queryByRole('status', { name: 'Loading your Home' }),
    ).toBeNull();
  });

  test('somebody who had work here gets the message box at once, and keeps it', () => {
    writeCardSizes('http://station.test', { projects: 2 });
    const answer = renderAsking({ ...asking, apiBase: 'http://station.test' });
    const form = screen.getByRole('form', { name: 'Start work' });
    expect(
      screen.queryByRole('status', { name: 'Loading your Home' }),
    ).toBeNull();

    answer({
      apiBase: 'http://station.test',
      firstSession: false,
      projects: [{ slug: 'web', name: 'Web' }],
    });

    expect(screen.getByRole('form', { name: 'Start work' })).toBe(form);
    expect(readCardSizes('http://station.test').projects).toBe(2);
  });

  test('a Station that was emptied, or another one, is not taken for one with work', async () => {
    const emptied = { apiBase: 'http://station.test' };
    writeCardSizes(emptied.apiBase, { projects: 2, finished: 1 });
    const answer = renderAsking({ ...asking, ...emptied });
    answer(emptied);
    await screen.findByRole('heading', { name: 'Pick what will do the work' });
    cleanup();

    renderAsking({ ...asking, ...emptied });
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
    cleanup();

    writeCardSizes(emptied.apiBase, { projects: 2 });
    renderAsking({ ...asking, apiBase: 'http://other.test' });
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
  });

  test('shows the ordinary Home after a short wait when the answer does not come', () => {
    vi.useFakeTimers();
    try {
      renderAsking(asking);
      act(() => vi.advanceTimersByTime(2_999));
      expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole('form', { name: 'Start work' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
