// @vitest-environment jsdom
/**
 * Home with nothing installed (first-run-05): three engine cards, nothing
 * picked, Claude Code the primary button. The installer's own view is the
 * host's: the operator sees Install, anyone else sees the command to run.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  const view = render(
    <EngineChoice
      hostName="Studio Mac"
      onInstall={onInstall}
      onConnectProvider={onConnectProvider}
      {...handlers}
    />,
  );
  return { ...view, onInstall, onConnectProvider };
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
    expect(
      screen.getByText('Installs on Studio Mac with one command'),
    ).toBeTruthy();
    expect(screen.getByText('Needs Node.js on Studio Mac')).toBeTruthy();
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
});
