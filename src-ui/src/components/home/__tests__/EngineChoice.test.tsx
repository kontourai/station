// @vitest-environment jsdom
/**
 * Home with nothing installed (first-run-05): three engine cards, nothing
 * picked, Claude Code the primary button. The installer's own view is the
 * host's: the operator sees Install, anyone else sees the command to run.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const host = vi.hoisted(() => ({
  /** What the installer view answers for each engine id. */
  installer: {} as Record<
    string,
    { data: unknown; isSuccess: boolean } | undefined
  >,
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
    return { query: host.installer[id] ?? { data: {}, isSuccess: true } };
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
}));
vi.mock('../../../lib/clipboard', () => ({
  copyToClipboard: vi.fn(async () => true),
}));

const { EngineChoice } = await import('../EngineChoice');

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
  const view = render(<EngineChoice {...props} />);
  return {
    ...view,
    onInstall,
    onConnectProvider,
    look,
    /** Render again after the host's answers have changed. */
    again: () => view.rerender(<EngineChoice {...props} />),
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

beforeEach(() => {
  host.installer = {};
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
      screen.getByText(
        /Nothing to install\. Connect a provider you already pay for/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('You’ll paste a key in a secure field'),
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

  test('a person who is not the operator gets the command to run on the computer, not a button', () => {
    host.installer = {
      claude: { data: null, isSuccess: true },
      codex: { data: null, isSuccess: true },
    };
    host.presentation = { deviceClass: 'paired', hostName: 'Studio Mac' };
    mount();
    expect(screen.queryByRole('button', { name: /^Install / })).toBeNull();
    expect(screen.getByText(CLAUDE.command)).toBeTruthy();
    expect(screen.getByText(CODEX.command)).toBeTruthy();
    // The shared host instruction, with the command and Copy, on each card.
    expect(
      screen.getAllByText(
        /Install it on Studio Mac, the computer Station runs on/,
      ),
    ).toHaveLength(2);
    expect(
      screen.getAllByRole('button', { name: 'Copy command' }),
    ).toHaveLength(2);
  });

  test('a viewer’s card names the computer once: the host line and the Node.js line give way to the instruction that carries them', () => {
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
      expect(
        (card.textContent ?? '').match(/Studio Mac/g),
        `${name} names the computer once`,
      ).toHaveLength(1);
      expect(card.textContent).not.toMatch(
        /with one command|Needs Node\.js on/,
      );
      expect(
        within(card).getByText(
          /Install it on Studio Mac, the computer Station runs on/,
        ),
      ).toBeTruthy();
    }
    // With no command to show, the line that says what the install needs stays.
    statusWith([
      ['claude', undefined],
      ['codex', undefined],
    ]);
    cleanup();
    mount();
    expect(
      screen.getByText('Installs on Studio Mac with one command'),
    ).toBeTruthy();
    expect(screen.getByText('Needs Node.js on Studio Mac')).toBeTruthy();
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

  test('once the host answers, the operator’s Install works and a viewer’s copy-only card replaces it', () => {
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
    expect(screen.getByText(CODEX.command)).toBeTruthy();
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
          'Installer finished. Looking for Claude Code on Studio Mac…',
        ),
      ).toBeTruthy();
      expect(within(card).queryByRole('button')).toBeNull();
      expect(
        within(card).queryByText(/The installer finished, but/),
      ).toBeNull();
    });

    test('once it looked and did not find it, the notice replaces Install, with the guide', () => {
      host.installer = { claude: finished };
      mount({
        installCheck: { checks: { claude: 'not-found' }, look: vi.fn() },
      });
      const card = cardFor('Claude Code');
      expect(
        within(card).getByText(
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

    test('Check again looks for that engine again', () => {
      host.installer = { codex: finished };
      const look = vi.fn();
      mount({ installCheck: { checks: { codex: 'not-found' }, look } });
      fireEvent.click(
        within(cardFor('Codex')).getByRole('button', { name: 'Check again' }),
      );
      expect(look).toHaveBeenCalledWith('codex');
    });

    test('Home looks once for each good finish it watched, and not for an attempt that was over before it first read', () => {
      const look = vi.fn();
      host.installer = { claude: finished };
      const { again } = mount({ installCheck: { checks: {}, look } });
      // Already over at the first read: an earlier visit's install.
      expect(look).not.toHaveBeenCalled();
      const second = (status: string, exitCode: number | null) => ({
        isSuccess: true,
        data: {
          terminal: {
            ...TERMINAL,
            terminalId: 'terminal-2',
            status,
            exitCode,
          },
        },
      });
      host.installer = { claude: second('running', null) };
      again();
      expect(look).not.toHaveBeenCalled();
      host.installer = { claude: second('exited', 0) };
      again();
      again();
      expect(look).toHaveBeenCalledTimes(1);
      expect(look).toHaveBeenCalledWith('claude');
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
