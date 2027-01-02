// @vitest-environment jsdom
import type { GitInstallPlan } from '@kontourai/station-contracts/acp';
import type { GitHubToolView } from '@kontourai/station-contracts/github-tool';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installationHost } from '../../../__tests__/installation-host-fixture';
import { StationTools } from '../StationTools';

const scope = {
  apiBase: 'https://station-tools.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    hostName: 'Studio Mac',
    deviceClass: 'host',
  }),
}));

const GIT: GitInstallPlan = {
  how: 'run',
  command: 'winget install Git.Git',
  asks: 'windows',
};
const PROVIDERS = '/api/projects/repository-providers/github';

/** The Station's computer, as its routes answer about Git and GitHub. */
function host({
  git = true,
  tool = { found: 'person' },
  login = null as string | null,
  status = 200,
}: {
  git?: boolean;
  tool?: Partial<GitHubToolView>;
  login?: string | null;
  status?: number;
} = {}) {
  const state = {
    git,
    login,
    tool: {
      version: '2.108.0',
      bytes: 14_320_655,
      number: 'fixture.1',
      ...tool,
    } as GitHubToolView,
    installation: installationHost({ names: { git: 'Git' } }),
    sent: [] as string[],
  };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const { pathname } = new URL(String(url));
      const method = init?.method ?? 'GET';
      const reply = (data: unknown) =>
        new Response(
          JSON.stringify(
            status === 200
              ? { success: true, data }
              : { success: false, code: 'operator_only', error: 'refused' },
          ),
          { status, headers: { 'content-type': 'application/json' } },
        );
      if (method !== 'GET') state.sent.push(`${method} ${pathname}`);
      const answered = await state.installation.answer(
        pathname,
        method,
        init?.body,
      );
      if (answered) return answered;
      if (pathname.endsWith('/git/ready'))
        return reply({
          ready: state.git,
          ...(state.git ? {} : { install: GIT }),
        });
      if (pathname === '/api/github-tool') {
        if (method === 'POST')
          state.tool = { ...state.tool, number: 'fixture.2', received: 0 };
        return reply(state.tool);
      }
      if (pathname === `${PROVIDERS}/account`)
        return reply({ login: state.login });
      if (pathname === `${PROVIDERS}/sign-in`)
        return reply({ signIn: null, onlyForStation: true });
      throw new Error(`unmodeled ${method} ${pathname}`);
    },
  }));
  return state;
}
const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StationTools scope={scope} stationName="Studio Mac" />
    </QueryClientProvider>,
  );
const tick = (ms = 100) => act(() => vi.advanceTimersByTimeAsync(ms));
const row = (name: string) =>
  within(screen.getByText(name).closest('.station-tools__tool') as HTMLElement);
/** The buttons of a row itself, without a fold in its words. */
const buttons = (name: string) =>
  row(name)
    .queryAllByRole('button')
    .filter((button) => !button.hasAttribute('aria-expanded'))
    .map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.useRealTimers();
});

test('Git is there: its row is quiet and has no button', async () => {
  host();
  mount();
  await tick();
  expect(
    screen.getByRole('heading', { name: /^Tools on Studio Mac/ }),
  ).toBeTruthy();
  expect(row('Git').getByText('Installed')).toBeTruthy();
  expect(buttons('Git')).toEqual([]);
});

test('Git is missing: one press installs it, Stop ends it, and then the row is quiet', async () => {
  const state = host({ git: false });
  mount();
  await tick();
  expect(row('Git').getByText('Not installed')).toBeTruthy();
  expect(row('Git').getByText(/accepts that source’s terms/)).toBeTruthy();
  fireEvent.click(row('Git').getByRole('button', { name: 'Install Git' }));
  await tick();
  expect(state.installation.launches).toBe(1);
  expect(row('Git').getByRole('button', { name: 'Stop' })).toBeTruthy();
  state.installation.finish({ exitCode: 0 });
  state.git = true;
  await tick(4_000);
  // It has noticed that Git is there, and asks the Station once more.
  await tick();
  expect(row('Git').getByText('Installed')).toBeTruthy();
  expect(buttons('Git')).toEqual([]);
});

test('a replacement Git installer needs its own confirmation after a poll', async () => {
  const { installation } = host({ git: false });
  const start = () => {
    expect(
      installation.becomes({ kind: 'start', tool: { id: 'git', name: 'Git' } }),
    ).toBe(true);
    installation.begin();
    expect(installation.becomes({ kind: 'unclear' })).toBe(true);
  };
  const ask = () => {
    fireEvent.click(row('Git').getByRole('button', { name: 'It has ended' }));
    return within(screen.getByRole('dialog'));
  };
  start();
  mount();
  // The row reads the installation once the tools section has loaded.
  await tick();
  await tick();
  ask();
  const reads = installation.requested('GET').length;
  await tick(1_200);
  expect(installation.requested('GET').length).toBeGreaterThan(reads);
  expect(screen.getByRole('dialog')).toBeTruthy();

  // Another device clears the first installer and starts a second one.
  expect(installation.becomes({ kind: 'clear' })).toBe(true);
  start();
  const replacement = installation.record.number;
  await tick(1_200);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(installation.requested('POST', '/clear')).toEqual([]);

  fireEvent.click(ask().getByRole('button', { name: 'Cancel' }));
  await tick();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(installation.requested('POST', '/clear')).toEqual([]);
  expect(installation.record.unclear).toBe(true);

  fireEvent.click(ask().getByRole('button', { name: 'It has ended' }));
  await tick();
  expect(installation.requested('POST', '/clear')).toMatchObject([
    { body: { number: replacement } },
  ]);
  expect(installation.record.result?.cleared).toBe(true);
});

test('GitHub isn’t set up: one press fetches the tool, and the sign-in follows', async () => {
  const state = host({ tool: {} });
  mount();
  await tick();
  expect(row('GitHub').getByText('Not set up')).toBeTruthy();
  fireEvent.click(row('GitHub').getByRole('button', { name: 'Set up GitHub' }));
  await tick();
  expect(state.sent).toEqual(['POST /api/github-tool']);
  expect(row('GitHub').getByText('Getting it…')).toBeTruthy();
  expect(buttons('GitHub')).toEqual(['Stop']);
  const { received: _done, ...rest } = state.tool;
  state.tool = { ...rest, found: 'station' };
  await tick(1_200);
  expect(
    row('GitHub').getByRole('region', { name: 'Sign in to GitHub' }),
  ).toBeTruthy();
});

test('there but signed out: Sign in opens under the row, and nothing opens by itself', async () => {
  host();
  mount();
  await tick();
  expect(row('GitHub').getByText('Signed out')).toBeTruthy();
  expect(buttons('GitHub')).toEqual(['Sign in']);
  expect(row('GitHub').queryByRole('region')).toBeNull();
  fireEvent.click(row('GitHub').getByRole('button', { name: 'Sign in' }));
  await tick();
  expect(
    row('GitHub').getByRole('region', { name: 'Sign in to GitHub' }),
  ).toBeTruthy();
  fireEvent.click(row('GitHub').getByRole('button', { name: 'Close' }));
  expect(row('GitHub').queryByRole('region')).toBeNull();
});

test('signed in: it says as whom, and the one button signs out', async () => {
  host({ login: 'maya' });
  mount();
  await tick();
  expect(row('GitHub').getByText('Signed in as maya')).toBeTruthy();
  expect(buttons('GitHub')).toEqual(['Sign out']);
});

test('a computer GitHub has no build for, without a tool of its own: no GitHub row', async () => {
  host({ tool: { bytes: undefined } });
  mount();
  await tick();
  expect(screen.queryByText('GitHub')).toBeNull();
  expect(row('Git').getByText('Installed')).toBeTruthy();
});

test.each([403, 404])(
  'anyone but the operator, and an older host: no section (%i)',
  async (status) => {
    host({ status });
    const { container } = mount();
    await tick();
    expect(container.textContent).toBe('');
  },
);
