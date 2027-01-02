// @vitest-environment jsdom
/**
 * Home with nothing installed (first-run-05): three engine cards, nothing
 * picked, Claude Code the primary button. The installer's own view is the
 * host's: the operator sees Install, anyone else sees the command to run.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';

const host = vi.hoisted(() => ({
  /** What the installer view answers for each engine id. */
  installer: {} as Record<
    string,
    | {
        data: unknown;
        isSuccess: boolean;
        isError?: boolean;
        isFetching?: boolean;
      }
    | undefined
  >,
  /** Asking the installer view again. */
  refetch: undefined as unknown as ReturnType<typeof vi.fn>,
  asked: [] as string[],
  scope: { apiBase: 'http://station.test', authorityKey: 'a' } as unknown,
  status: {
    data: undefined as unknown,
    isSuccess: true,
  },
  presentation: { deviceClass: 'host', hostName: 'Studio Mac' } as unknown,
}));

vi.mock('@kontourai/station-sdk/engine-setup', () => ({
  useEngineInstallTerminal: (id: string) => {
    host.asked.push(id);
    return {
      isError: false,
      isFetching: false,
      refetch: host.refetch,
      ...(host.installer[id] ?? { data: {}, isSuccess: true }),
    };
  },
  isInstalling: (record?: { state: string }) => record?.state === 'running',
  // One of them runs at most: the card whose terminal says so.
  useInstallation: () => {
    const [id] =
      Object.entries(host.installer).find(
        ([, one]) =>
          (one?.data as { terminal?: { status: string } } | undefined)?.terminal
            ?.status === 'running',
      ) ?? [];
    return {
      query: {
        data: id
          ? { state: 'running', number: 'fixture.2', tool: { id, name: id } }
          : { state: 'none', number: 'fixture.1' },
        isSuccess: true,
        refetch: host.refetch,
      },
      change: { error: null, reset: vi.fn(), mutate: vi.fn() },
    };
  },
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => host.scope,
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => host.status,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => host.presentation,
}));
vi.mock('../../../hooks/useBackgroundStatusReconciliation', () => ({
  useBackgroundStatusReconciliation: () => ({ exhausted: false }),
  useLookAfterLeaving: () => () => {},
}));
vi.mock('../../../lib/clipboard', () => ({
  copyToClipboard: vi.fn(async () => true),
}));

const { EngineChoice } = await import('../EngineChoice');
const { markHomeStartPainted } = await import(
  '../../../app-shell/after-home-paint'
);

const CLAUDE = {
  command: 'irm https://claude.ai/install.ps1 | iex',
  docsUrl: 'https://code.claude.com/docs/en/setup',
};
const CODEX = { command: 'npm.cmd install -g @openai/codex' };

function statusWith(
  rows: Array<[string, Record<string, unknown> | undefined]>,
) {
  host.status = {
    isSuccess: true,
    data: {
      externalEngines: rows.map(([engineId, install]) => ({
        engineId,
        name: engineId,
        detected: false,
        ready: false,
        source: null,
        reason: 'missing_prerequisites',
        ...(install ? { install } : {}),
      })),
    },
  };
}

function mount(
  handlers: Partial<React.ComponentProps<typeof EngineChoice>> = {},
  /** The page's query client: one per page load, kept across a remount. */
  client = new QueryClient(),
) {
  const onInstall = vi.fn();
  const onConnectProvider = vi.fn();
  const look = vi.fn();
  const props = {
    hostName: 'Studio Mac',
    installCheck: { checks: {}, look },
    onInstall,
    onConnectProvider,
    ...handlers,
  };
  const page = () => (
    <QueryClientProvider client={client}>
      <EngineChoice {...props} />
    </QueryClientProvider>
  );
  const view = render(page());
  return {
    ...view,
    client,
    onInstall,
    onConnectProvider,
    look,
    /** Render again after the host's answers have changed. */
    again: () => view.rerender(page()),
  };
}

const TERMINAL = {
  projectSlug: '.engine-install',
  projectId: '.engine-install',
  bindingKey: 'install:claude',
  terminalId: 'terminal-1',
  operationId: 'operation-1',
};
function installerWith(
  terminal: { status: string; exitCode: number | null } | null,
) {
  return {
    isSuccess: true,
    data: { terminal: terminal ? { ...TERMINAL, ...terminal } : null },
  };
}

// What knows the installer loads once, after Home's first view; from then on a card has it at once.
// The moment before is `EngineChoice.loading.test.tsx`.
beforeAll(async () => {
  markHomeStartPainted();
  mount();
  await waitFor(() => expect(host.asked).toContain('codex'));
  cleanup();
});
beforeEach(() => {
  host.installer = {};
  host.refetch = vi.fn();
  host.asked = [];
  host.scope = { apiBase: 'http://station.test', authorityKey: 'a' };
  host.presentation = { deviceClass: 'host', hostName: 'Studio Mac' };
  statusWith([
    ['claude', CLAUDE],
    ['codex', CODEX],
  ]);
});
afterEach(cleanup);

describe('the three engine cards', () => {
  test('are three, named, with Claude Code the one primary button and nothing picked', () => {
    const { container } = mount();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Pick what will do the work',
      }),
    ).toBeTruthy();
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(['Claude Code', 'Codex', 'Station’s own engine']);
    const install = screen.getByRole('button', { name: 'Install Claude Code' });
    expect(install.className).toContain('button--primary');
    for (const name of ['Install Codex', 'Connect a provider'])
      expect(
        screen.getByRole('button', { name }).className,
        `${name} is not the primary choice`,
      ).not.toContain('button--primary');
    // Nothing is chosen for the person: no card, button or option reads as
    // selected, current or pressed, and there is no radio group to start on.
    expect(
      container.querySelectorAll(
        '[aria-pressed="true"], [aria-checked="true"], [aria-selected="true"], [aria-current], [data-selected], input[type="radio"], [role="radio"]',
      ).length,
    ).toBe(0);
  });

  test('Station’s own engine needs nothing installed, and says a key goes in a secure field', () => {
    const { onConnectProvider, onInstall } = mount();
    expect(
      screen.getByText(/Nothing to install\..*local model in Ollama/),
    ).toBeTruthy();
    expect(
      screen.getByText('If a key is needed, enter it in a secure field'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Connect a provider' }));
    expect(onConnectProvider).toHaveBeenCalledTimes(1);
    expect(onInstall).not.toHaveBeenCalled();
    // The installer is never asked about Station's own engine.
    expect(host.asked).not.toContain('station');
  });

  test('the operator’s Install names the engine to install', () => {
    const { onInstall } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Install Codex' }));
    expect(onInstall).toHaveBeenLastCalledWith({ id: 'codex', name: 'Codex' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Install Claude Code' }),
    );
    expect(onInstall).toHaveBeenLastCalledWith({
      id: 'claude',
      name: 'Claude Code',
    });
    expect(
      screen.getByText('Installs with one command in Station’s terminal'),
    ).toBeTruthy();
    expect(screen.getByText('Needs Node.js')).toBeTruthy();
  });

  test('a person who is not the operator gets the command to run on the computer, not a button', async () => {
    host.installer = {
      claude: { data: null, isSuccess: true },
      codex: { data: null, isSuccess: true },
    };
    host.presentation = { deviceClass: 'paired', hostName: 'Studio Mac' };
    mount();
    expect(screen.queryByRole('button', { name: /^Install / })).toBeNull();
    expect(await screen.findByText(CLAUDE.command)).toBeTruthy();
    expect(screen.getByText(CODEX.command)).toBeTruthy();
    // The shared host instruction, with the command and Copy, on each card.
    expect(
      screen.getAllByText(/Install it on Studio Mac\. Engines run there/),
    ).toHaveLength(2);
    expect(
      screen.getAllByRole('button', { name: 'Copy command' }),
    ).toHaveLength(2);
  });

  test('a viewer’s card names the computer once: the host line and the Node.js line give way to the instruction that carries them', async () => {
    host.installer = {
      claude: { data: null, isSuccess: true },
      codex: { data: null, isSuccess: true },
    };
    host.presentation = { deviceClass: 'paired', hostName: 'Studio Mac' };
    mount();
    for (const name of ['Claude Code', 'Codex']) {
      const card = screen
        .getByRole('heading', { name })
        .closest('li') as HTMLElement;
      await within(card).findByText(
        /Install it on Studio Mac\. Engines run there/,
      );
      expect(
        (card.textContent ?? '').match(/Studio Mac/g),
        `${name} names the computer once`,
      ).toHaveLength(1);
      expect(card.textContent).not.toMatch(
        /with one command|Needs Node\.js on/,
      );
      expect(
        within(card).getByText(/Install it on Studio Mac\. Engines run there/),
      ).toBeTruthy();
    }
    statusWith([
      ['claude', undefined],
      ['codex', undefined],
    ]);
    cleanup();
    mount();
    expect(
      screen.getAllByText(
        'Station can’t offer this install on Studio Mac right now.',
      ),
    ).toHaveLength(2);
    expect(screen.queryByText(/with one command|Needs Node.js/)).toBeNull();
  });

  test('before the host says whose install this is, Install is inert: nothing opens, and no command flashes by', () => {
    host.installer = {
      claude: { data: undefined, isSuccess: false },
      codex: { data: undefined, isSuccess: false },
    };
    const { onInstall } = mount();
    for (const name of ['Install Claude Code', 'Install Codex']) {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement;
      expect(button.disabled, `${name} waits for the answer`).toBe(true);
      fireEvent.click(button);
    }
    expect(onInstall).not.toHaveBeenCalled();
    expect(screen.queryByText(CLAUDE.command)).toBeNull();
  });

  test('once the host answers, the operator’s Install works and a viewer’s copy-only card replaces it', async () => {
    host.installer = {
      claude: { data: undefined, isSuccess: false },
      codex: { data: undefined, isSuccess: false },
    };
    const { onInstall, again } = mount();
    host.installer = {
      claude: { data: {}, isSuccess: true },
      codex: { data: null, isSuccess: true },
    };
    again();
    fireEvent.click(
      screen.getByRole('button', { name: 'Install Claude Code' }),
    );
    expect(onInstall).toHaveBeenCalledWith({
      id: 'claude',
      name: 'Claude Code',
    });
    expect(screen.queryByRole('button', { name: 'Install Codex' })).toBeNull();
    expect(await screen.findByText(CODEX.command)).toBeTruthy();
  });

  test('when the installer read failed, each card says it could not check and offers Try again instead of Install', () => {
    host.installer = {
      claude: { data: undefined, isSuccess: false, isError: true },
      codex: { data: undefined, isSuccess: false, isError: true },
    };
    const { onInstall } = mount();
    for (const name of ['Claude Code', 'Codex']) {
      const card = screen
        .getByRole('heading', { name })
        .closest('li') as HTMLElement;
      expect(
        within(card).getByText(
          paragraph('Station couldn’t check this install on Studio Mac.'),
        ),
        `${name} says it could not check`,
      ).toBeTruthy();
      expect(
        within(card).queryByRole('button', { name: /^Install / }),
        `${name} is not offered Install`,
      ).toBeNull();
      const retry = within(card).getByRole('button', { name: 'Try again' });
      // A way to ask again, not the decision: it never takes the primary place.
      expect(retry.className).not.toContain('button--primary');
    }
    expect(host.refetch).not.toHaveBeenCalled();
    fireEvent.click(
      within(
        screen
          .getByRole('heading', { name: 'Codex' })
          .closest('li') as HTMLElement,
      ).getByRole('button', { name: 'Try again' }),
    );
    expect(host.refetch).toHaveBeenCalledTimes(1);
    expect(onInstall).not.toHaveBeenCalled();
  });

  test('a refusal is not a failed read: the viewer’s card has the command and no could-not-check line', async () => {
    host.installer = {
      claude: { data: null, isSuccess: true },
      codex: { data: null, isSuccess: true },
    };
    host.presentation = { deviceClass: 'paired', hostName: 'Studio Mac' };
    mount();
    expect(await screen.findByText(CLAUDE.command)).toBeTruthy();
    expect(screen.queryByText(/couldn’t check this install/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  test('while the read is only loading, Install stays inert and no line shows', () => {
    host.installer = {
      claude: { data: undefined, isSuccess: false, isFetching: true },
      codex: { data: undefined, isSuccess: false, isFetching: true },
    };
    mount();
    expect(screen.queryByText(/couldn’t check this install/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: 'Install Claude Code',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('an install the host does not offer is a disabled button that says why', () => {
    statusWith([
      ['claude', undefined],
      ['codex', CODEX],
    ]);
    mount();
    const claude = screen.getByRole('button', {
      name: 'Install Claude Code',
    }) as HTMLButtonElement;
    expect(claude.disabled).toBe(true);
    expect(screen.queryByText(/Installs with one command/)).toBeNull();
    expect(claude.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      screen.getByText(
        'Station can’t offer this install on Studio Mac right now.',
      ),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Install Codex',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  test('before the status answers nothing is called unavailable', () => {
    host.status = { data: undefined, isSuccess: false };
    mount();
    expect(screen.queryByText(/can’t offer this install/)).toBeNull();
  });

  test('an installer that is running is reopened by the same button', () => {
    host.installer = {
      claude: {
        isSuccess: true,
        data: { terminal: { status: 'running' } },
      },
    };
    // Station's look for the program is not what decides this: the installer is running.
    statusWith([
      ['claude', undefined],
      ['codex', CODEX],
    ]);
    const { onInstall } = mount();
    const button = screen.getByRole('button', {
      name: 'Installing Claude Code…',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onInstall).toHaveBeenCalledWith({
      id: 'claude',
      name: 'Claude Code',
    });
  });

  describe('after a good install', () => {
    const finished = installerWith({ status: 'exited', exitCode: 0 });
    const cardFor = (name: string) =>
      screen.getByRole('heading', { name }).closest('li') as HTMLElement;

    test('while Station looks, the card says so and offers no Install', () => {
      host.installer = { claude: finished };
      mount({
        installCheck: { checks: { claude: 'looking' }, look: vi.fn() },
      });
      const card = cardFor('Claude Code');
      expect(
        within(card).getByText(
          paragraph(
            'Installer finished. Looking for Claude Code on Studio Mac…',
          ),
        ),
      ).toBeTruthy();
      expect(within(card).queryByRole('button')).toBeNull();
      expect(
        within(card).queryByText(/The installer finished, but/),
      ).toBeNull();
    });

    test('once it looked and did not find it, the notice replaces Install, with the guide', async () => {
      host.installer = { claude: finished };
      mount({
        installCheck: { checks: { claude: 'not-found' }, look: vi.fn() },
      });
      const card = cardFor('Claude Code');
      // It loads only now, so the card goes on saying that it looks until then.
      expect(within(card).getByText(/Looking for/)).toBeTruthy();
      expect(
        await within(card).findByText(
          'The installer finished, but Station doesn’t see Claude Code on Studio Mac yet.',
        ),
      ).toBeTruthy();
      expect(
        within(card).getByText(
          'Check again; if it still isn’t found, restart Station.',
        ),
      ).toBeTruthy();
      expect(
        within(card).queryByRole('button', { name: 'Install Claude Code' }),
      ).toBeNull();
      fireEvent.click(
        within(card).getByRole('button', { name: 'Install guide' }),
      );
    });

    test('Check again looks for that engine again', async () => {
      host.installer = { codex: finished };
      const look = vi.fn();
      mount({ installCheck: { checks: { codex: 'not-found' }, look } });
      fireEvent.click(
        await within(cardFor('Codex')).findByRole('button', {
          name: 'Check again',
        }),
      );
      expect(look).toHaveBeenCalledWith('codex');
    });

    const attempt = (
      terminalId: string,
      status: string,
      exitCode: number | null,
    ) => ({
      isSuccess: true,
      data: { terminal: { ...TERMINAL, terminalId, status, exitCode } },
    });

    test('Home looks once for each good finish: one that ends while it watches, and each repeated read of it is the same finish', () => {
      const look = vi.fn();
      host.installer = { claude: attempt('terminal-1', 'running', null) };
      const { again } = mount({ installCheck: { checks: {}, look } });
      expect(look).not.toHaveBeenCalled();
      host.installer = { claude: attempt('terminal-1', 'exited', 0) };
      again();
      again();
      expect(look).toHaveBeenCalledTimes(1);
      expect(look).toHaveBeenCalledWith('claude');
      // A second attempt that also ends well is a second finish.
      host.installer = { claude: attempt('terminal-2', 'running', null) };
      again();
      host.installer = { claude: attempt('terminal-2', 'exited', 0) };
      again();
      expect(look).toHaveBeenCalledTimes(2);
    });

    test('an install that already ended well when Home first read it is looked for once, and a card that mounts again does not look a second time', () => {
      const look = vi.fn();
      host.installer = { claude: finished };
      const first = mount({ installCheck: { checks: {}, look } });
      // Nothing watched it end, and no one has looked since: Home looks now.
      expect(look).toHaveBeenCalledTimes(1);
      expect(look).toHaveBeenCalledWith('claude');
      // The same page again (Home left and reopened): that attempt was looked for.
      first.unmount();
      mount({ installCheck: { checks: {}, look } }, first.client);
      expect(look).toHaveBeenCalledTimes(1);
      // A page load starts over, so the install is looked for once more.
      cleanup();
      mount({ installCheck: { checks: {}, look } });
      expect(look).toHaveBeenCalledTimes(2);
    });

    test('an attempt that was over and failed when Home first read it is not looked for', () => {
      const look = vi.fn();
      host.installer = { claude: attempt('terminal-1', 'exited', 1) };
      mount({ installCheck: { checks: {}, look } });
      expect(look).not.toHaveBeenCalled();
    });

    test('the not-found notice stands at the card’s foot, level with the other cards’ buttons', () => {
      const css = readFileSync(
        join(import.meta.dirname, '../EngineChoice.css'),
        'utf8',
      );
      // `.engine-install-failure` carries a block margin of its own
      // (EngineInstallTerminal.css); in a card the notice takes the Install
      // button's place, which is `margin-top: auto` with nothing below it.
      expect(css).toMatch(
        /\.engine-choice__card > \.engine-install-failure\s*\{[^}]*margin-block:\s*auto 0;/,
      );
    });

    test('a newer attempt that failed is the card’s subject, not the last look: Install is offered', () => {
      host.installer = {
        claude: installerWith({ status: 'exited', exitCode: 1 }),
      };
      mount({
        installCheck: { checks: { claude: 'not-found' }, look: vi.fn() },
      });
      expect(
        screen.getByRole('button', { name: 'Install Claude Code' }),
      ).toBeTruthy();
      expect(screen.queryByText(/The installer finished, but/)).toBeNull();
    });
  });
});

/** A paragraph by its whole text, though the computer's name sits in a span of its own. */
function paragraph(text: string) {
  return (_content: string, element: Element | null) =>
    element?.tagName === 'P' && element.textContent === text;
}
