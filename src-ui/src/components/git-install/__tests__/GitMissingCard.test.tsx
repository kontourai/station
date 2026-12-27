// @vitest-environment jsdom
import type { GitInstallPlan } from '@kontourai/station-contracts/acp';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GitMissingCard } from '../GitMissingCard';

const scope = {
  apiBase: 'https://git-missing.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
const device = vi.hoisted(() => ({ deviceClass: 'host' }));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ hostName: 'Studio Mac', ...device }),
}));
const clipboard = vi.hoisted(() => ({ works: true }));
vi.mock('../../../lib/clipboard', () => ({
  copyToClipboard: async () => clipboard.works,
}));

const TERMINAL = {
  projectSlug: '__fixture',
  projectId: '__fixture',
  bindingKey: 'install:git',
  terminalId: '7c8f4c0a-6d3f-4a51-9d0e-0d2a5b1c3e4f',
};
const THEIRS = '11111111-1111-4111-8111-111111111111';
type Terminal = typeof TERMINAL & {
  operationId: string;
  status: string;
  exitCode: number | null;
};

/**
 * A host as its routes answer: one installer at a time, one start per number,
 * and what it says of them is all a view has to go by.
 */
function host({
  install,
  slow = 0,
  other = false,
  status = 200,
  ends,
}: {
  install?: GitInstallPlan;
  /** How long the start's answer takes. */
  slow?: number;
  /** Another device's installer runs already. */
  other?: boolean;
  status?: number;
  /** The installer is over at once, with this exit code. */
  ends?: number;
}) {
  const state = {
    ready: false,
    /** Requests that are lost, before or after the host has acted on them. */
    loseStart: undefined as 'before' | 'after' | undefined,
    loseStop: undefined as 'before' | 'after' | undefined,
    /** The host refuses the next starts with this code. */
    refuse: undefined as string | undefined,
    /** It can't end the process: it says so, and the installer runs on. */
    stuck: false,
    /** How many reads of the installer fail from now on. */
    failingReads: 0,
    breaksWithStart: false,
    reads: 0,
    preparing: null as string | null,
    stopped: new Set<string>(),
    /** Starts as they arrive, with the numbers they carry. */
    starts: [] as { command: string; operationId: string }[],
    /** Installers that were really started. */
    launches: 0,
    stops: [] as { operationId: string }[],
    terminal: (other
      ? { ...TERMINAL, operationId: THEIRS, status: 'running', exitCode: null }
      : null) as Terminal | null,
  };
  const reply = (data: unknown, code = 200, reason = 'refused') =>
    new Response(
      JSON.stringify(
        code === 200
          ? { success: true, data }
          : { success: false, code: reason, error: 'refused' },
      ),
      { status: code, headers: { 'content-type': 'application/json' } },
    );
  const lost = () => new TypeError('connection lost');
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const { pathname, search } = new URL(String(url));
      if (pathname.endsWith('/git/ready'))
        return status !== 200
          ? reply(null, status)
          : reply({
              ready: state.ready,
              ...(search && !state.ready ? { install } : {}),
            });
      if (!pathname.endsWith('/registry/git/install-terminal'))
        throw new Error(`unmodeled ${pathname}`);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === 'DELETE') {
        const { loseStop } = state;
        state.loseStop = undefined;
        if (loseStop === 'before') throw lost();
        state.stops.push(body);
        if (state.stuck)
          return reply(null, 409, 'engine-install-still-running');
        state.stopped.add(body.operationId);
        if (
          state.terminal?.operationId === body.operationId &&
          state.terminal?.status === 'running'
        )
          state.terminal = {
            ...state.terminal,
            status: 'exited',
            exitCode: null,
          };
        if (loseStop === 'after') throw lost();
        return reply(null);
      }
      if (install?.how !== 'run') return reply(null, 404);
      if (init?.method === 'POST') {
        const { loseStart } = state;
        state.loseStart = undefined;
        state.starts.push(body);
        if (state.breaksWithStart) state.failingReads = 100;
        if (loseStart === 'before') throw lost();
        if (state.terminal?.operationId === body.operationId)
          return reply({ terminal: state.terminal });
        if (state.refuse === 'engine-install-running')
          state.terminal = {
            ...TERMINAL,
            operationId: THEIRS,
            status: 'running',
            exitCode: null,
          };
        if (state.refuse) return reply(null, 409, state.refuse);
        if (state.terminal?.status === 'running')
          return reply(null, 409, 'engine-install-running');
        if (slow) {
          state.preparing = body.operationId;
          await new Promise((resolve) => setTimeout(resolve, slow));
          state.preparing = null;
        }
        if (state.stopped.has(body.operationId))
          return reply(null, 409, 'engine-install-stopped');
        state.launches += 1;
        state.terminal = {
          ...TERMINAL,
          operationId: body.operationId,
          status: ends === undefined ? 'running' : 'exited',
          exitCode: ends ?? null,
        };
        if (loseStart === 'after') throw lost();
        return reply({ terminal: state.terminal });
      }
      if (state.failingReads > 0) {
        state.failingReads -= 1;
        throw lost();
      }
      state.reads += 1;
      return reply({
        name: 'Git',
        command: install.command,
        allowed: true,
        canStop: true,
        terminal: state.terminal,
        preparing: state.preparing,
        operation: `now.${state.reads}`,
      });
    },
  }));
  return state;
}
type Host = ReturnType<typeof host>;
const end = (state: Host, status: string, exitCode: number | null) => {
  state.terminal = { ...(state.terminal as Terminal), status, exitCode };
};

const folderReads = vi.fn(async () => 'read');
function Folder() {
  useQuery({ queryKey: ['coding-repos'], queryFn: folderReads });
  return null;
}
const mount = (client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <Folder />
      <GitMissingCard fallback={<p>Git isn’t installed on this Station</p>} />
    </QueryClientProvider>,
  );
const tick = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await tick();
};
/** The folder is read again: the view goes on without another press. */
const wentOn = () => folderReads.mock.calls.length > 1;

beforeEach(() => {
  vi.useFakeTimers();
  // Each test is another host: a window remembers what it started on one.
  scope.authorityKey = `owner-${Math.random()}`;
  device.deviceClass = 'host';
  clipboard.works = true;
  folderReads.mockClear();
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.useRealTimers();
});

const APPLE: GitInstallPlan = {
  how: 'run',
  command: 'xcode-select --install',
  asks: 'apple',
};
const WINDOWS: GitInstallPlan = {
  how: 'run',
  command: 'winget install Git.Git',
  asks: 'windows',
};

test('a Mac: says that more than Git comes, and goes on once Apple’s window is done', async () => {
  const state = host({ install: APPLE, ends: 0 });
  mount();
  await tick();
  expect(screen.getByText('Git isn’t installed on Studio Mac')).toBeTruthy();
  expect(screen.getByText(/comes with Apple’s developer tools/)).toBeTruthy();
  await press('Install Git');
  expect(state.starts).toMatchObject([{ command: APPLE.command }]);
  expect(screen.getByText('Continue in Apple’s window')).toBeTruthy();
  await tick(10_000);
  expect(wentOn()).toBe(false);
  state.ready = true;
  await tick(3_000);
  expect(wentOn()).toBe(true);
});

test('Windows: names the terms before the press, and waits until the installer is done', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  expect(screen.getByText(/accepts that source’s terms/)).toBeTruthy();
  await press('Install Git');
  // Its file is there already, but the installer still works on it.
  state.ready = true;
  await tick(10_000);
  expect(wentOn()).toBe(false);
  state.terminal = {
    ...(state.terminal as Terminal),
    status: 'exited',
    exitCode: 0,
  };
  await tick(5_000);
  expect(wentOn()).toBe(true);
});

test('Stop goes by the number, also before Station has answered the start', async () => {
  const state = host({ install: WINDOWS, slow: 60_000 });
  const view = mount();
  await tick();
  await press('Install Git');
  await press('Stop');
  // Closing the view right after changes nothing about it.
  view.unmount();
  await tick(61_000);
  expect(state.stops).toEqual([{ operationId: state.starts[0]?.operationId }]);
  expect(state.launches).toBe(0);
});

test('Stop is there until Station has confirmed the end', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  await press('Install Git');
  await tick(1_000);
  // Lost on the way there, then on the way back.
  state.loseStop = 'before';
  await press('Stop');
  expect(screen.getByText('The installer couldn’t be stopped')).toBeTruthy();
  // Station can't end it: it isn't called stopped either.
  state.stuck = true;
  await press('Stop');
  await tick(3_000);
  expect(screen.getByText('The installer couldn’t be stopped')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  state.stuck = false;
  await press('Stop');
  await tick(2_000);
  expect(state.terminal?.status).toBe('exited');
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  expect(screen.queryByText('Git wasn’t installed')).toBeNull();
  expect(screen.getByRole('button', { name: 'Install Git' })).toBeTruthy();
});

test('Stop is there too while nobody knows whether the start arrived', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  // The connection breaks with the start: no answer, and no read after it.
  state.loseStart = 'after';
  state.breaksWithStart = true;
  await press('Install Git');
  state.loseStop = 'before';
  await press('Stop');
  await tick(3_000);
  expect(screen.getByText('The installer couldn’t be stopped')).toBeTruthy();
  await press('Stop');
  expect(state.stops).toEqual([{ operationId: state.starts[0]?.operationId }]);
  expect(state.terminal?.status).toBe('exited');
});

test('an installer from another device shows here without a press, and can be stopped here', async () => {
  const state = host({ install: WINDOWS, other: true });
  mount();
  await tick();
  expect(screen.getByRole('button', { name: 'Installing Git…' })).toBeTruthy();
  await press('Stop');
  expect(state.stops).toEqual([{ operationId: THEIRS }]);
  expect(state.starts).toEqual([]);
});

test('two devices, and the first stops: the second starts nothing, however often it is opened', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  // The other one is quicker by a moment.
  state.refuse = 'engine-install-running';
  await press('Install Git');
  state.refuse = undefined;
  await tick(4_000);
  expect(screen.getByRole('button', { name: 'Installing Git…' })).toBeTruthy();
  cleanup();
  end(state, 'exited', null);
  for (const _ of [1, 2]) {
    mount();
    await tick(30_000);
    expect(screen.getByRole('button', { name: 'Install Git' })).toBeTruthy();
    cleanup();
  }
  expect(state.starts).toHaveLength(1);
  expect(state.launches).toBe(0);
});

test('a refused start is over: opened again, nothing is sent', async () => {
  const state = host({ install: WINDOWS });
  state.refuse = 'engine-installer-changed';
  mount();
  await tick();
  await press('Install Git');
  expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
  cleanup();
  state.refuse = undefined;
  mount();
  await tick();
  // Not waited for either: it can be pressed at once.
  expect(screen.getByRole('button', { name: 'Install Git' })).toBeTruthy();
  await tick(40_000);
  expect(state.starts).toHaveLength(1);
  expect(state.launches).toBe(0);
});

test('the start’s answer is lost after it began: Station says that it runs', async () => {
  const state = host({ install: WINDOWS });
  state.loseStart = 'after';
  mount();
  await tick();
  await press('Install Git');
  await tick(15_000);
  expect(screen.queryByText('Git wasn’t installed')).toBeNull();
  expect(state.starts).toHaveLength(1);
  await press('Stop');
  expect(state.stops).toEqual([{ operationId: state.terminal?.operationId }]);
});

test('a start that never arrived is not sent again: it is called off, and then the person decides', async () => {
  const state = host({ install: WINDOWS });
  state.loseStart = 'before';
  mount();
  await tick();
  await press('Install Git');
  await tick(5_000);
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  await tick(15_000);
  expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
  const [first] = state.starts;
  expect(state.starts).toHaveLength(1);
  // Should it still come, it starts nothing.
  expect(state.stopped).toContain(first?.operationId);
  await press('Install Git');
  expect(state.launches).toBe(1);
  expect(state.starts[1]?.operationId).not.toBe(first?.operationId);
});

test('Station doesn’t answer at all: nothing is started and it says so', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  state.failingReads = 3;
  await press('Install Git');
  expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
  expect(screen.getByText(/didn’t answer/)).toBeTruthy();
  expect(state.starts).toEqual([]);
});

test('a failed read of the installer is no news: it is read again, and its end is seen', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  await press('Install Git');
  state.failingReads = 2;
  await tick(1_500);
  expect(state.failingReads).toBeLessThan(2);
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  end(state, 'exited', 0);
  state.ready = true;
  await tick(12_000);
  expect(wentOn()).toBe(true);
});

test.each([
  ['failed', null],
  ['exited', 1],
] as const)(
  'an installer that ends as “%s” is not waited for',
  async (status, exitCode) => {
    const state = host({ install: WINDOWS });
    mount();
    await tick();
    await press('Install Git');
    end(state, status, exitCode);
    await tick(3_000);
    expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
  },
);

test('closed and opened again, the view follows the installer and can stop it', async () => {
  const state = host({ install: WINDOWS });
  const view = mount();
  await tick();
  await press('Install Git');
  view.unmount();
  mount();
  await tick();
  await press('Stop');
  expect(state.starts).toHaveLength(1);
  expect(state.stops).toEqual([{ operationId: state.starts[0]?.operationId }]);
});

test('after a reload of the whole page Stop is there too', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  await press('Install Git');
  cleanup();
  // Nothing in this window remembers the press any more.
  scope.authorityKey = `${scope.authorityKey}-reloaded`;
  mount();
  await tick();
  await press('Stop');
  expect(state.stops).toEqual([{ operationId: state.starts[0]?.operationId }]);
});

test('an installer that ended badly while the view was closed says so', async () => {
  const state = host({ install: WINDOWS });
  const view = mount();
  await tick();
  await press('Install Git');
  view.unmount();
  end(state, 'exited', 1);
  mount();
  await tick(3_000);
  expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
  expect(state.starts).toHaveLength(1);
});

test('Git came while the view was closed: the first answer says so, and the old memory gives way', async () => {
  const state = host({ install: WINDOWS });
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 600_000 } },
  });
  const view = mount(client);
  await tick();
  await press('Install Git');
  view.unmount();
  end(state, 'exited', 0);
  state.ready = true;
  folderReads.mockClear();
  mount(client);
  await tick(500);
  expect(folderReads).toHaveBeenCalledOnce();
  expect(screen.queryByText('Git isn’t installed on this Station')).toBeNull();
  expect(state.starts).toHaveLength(1);
});

test('Git answers, but nobody knows whether its installer is done: that is asked first', async () => {
  const state = host({ install: WINDOWS, other: true });
  state.ready = true;
  state.failingReads = 2;
  mount();
  await tick(4_000);
  expect(wentOn()).toBe(false);
  // Known now, and still at work.
  await tick(10_000);
  expect(wentOn()).toBe(false);
  end(state, 'exited', 0);
  await tick(5_000);
  expect(wentOn()).toBe(true);
});

test('an installer that ended badly says so, and the button is there again', async () => {
  host({ install: WINDOWS, ends: 1 });
  mount();
  await tick();
  await press('Install Git');
  await tick(3_000);
  expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Install Git' })).toBeTruthy();
});

test('Apple’s window was closed: the wait ends, and nothing more is started', async () => {
  const state = host({ install: APPLE, ends: 0 });
  mount();
  await tick();
  await press('Install Git');
  expect(screen.getByRole('button', { name: 'Stop waiting' })).toBeTruthy();
  await tick(31 * 60_000);
  expect(screen.getByText('Git still isn’t there')).toBeTruthy();
  // It may come much later, from anywhere: then the view goes on.
  state.ready = true;
  await tick(5_000);
  expect(wentOn()).toBe(true);
  expect(state.starts).toHaveLength(1);
});

test('away from a Linux desktop it shows the command to copy, and starts nothing there', async () => {
  device.deviceClass = 'paired';
  const byHand = 'sudo apt-get install -y git';
  const state = host({
    install: { how: 'run', command: 'pkexec …', asks: 'linux', byHand },
  });
  mount();
  await tick();
  await press('What will run');
  expect(screen.queryByText('pkexec …')).toBeNull();
  await press('Install Git');
  expect(screen.getByText('Run this on Studio Mac')).toBeTruthy();
  expect(screen.getAllByText(byHand)).toHaveLength(2);
  expect(state.starts).toEqual([]);
  state.ready = true;
  await tick(3_000);
  expect(wentOn()).toBe(true);
});

test('“Copied” only when it was', async () => {
  clipboard.works = false;
  host({ install: { how: 'copy', command: 'sudo dnf install -y git' } });
  mount();
  await tick();
  await press('What will run');
  await press('Copy');
  expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Select and copy it' }),
  ).toBeTruthy();
});

test('with Apple’s licence not accepted it asks for that, not for an installation', async () => {
  const command = 'sudo xcodebuild -license accept';
  host({ install: { how: 'copy', command, why: 'apple-licence' } });
  mount();
  await tick();
  expect(
    screen.getByText('Apple’s licence isn’t accepted on Studio Mac'),
  ).toBeTruthy();
  await press('Accept licence');
  expect(screen.getByText('Accept Apple’s licence on Studio Mac')).toBeTruthy();
  expect(screen.getByText(command)).toBeTruthy();
});

test.each([403, 404])(
  'anyone but the operator, and an older host, keep the plain line: %i',
  async (status) => {
    host({ status });
    mount();
    await tick();
    expect(
      screen.getByText('Git isn’t installed on this Station'),
    ).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  },
);
