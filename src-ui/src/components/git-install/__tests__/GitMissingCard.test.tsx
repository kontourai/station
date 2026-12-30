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
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  INSTALLER_TERMINAL,
  installationHost,
} from '../../../__tests__/installation-host-fixture';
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

const GIT = { id: 'git', name: 'Git' };

/**
 * A computer without Git, and its one installation. What they say is all a
 * view has to go by.
 */
function host({
  install,
  record,
  status = 200,
  ends,
}: {
  install?: GitInstallPlan;
  /** How the installation stands when the page opens. */
  record?: NonNullable<Parameters<typeof installationHost>[0]>['record'];
  status?: number;
  /** The installer is over at once, with this exit code. */
  ends?: number;
}) {
  const installation = installationHost({ names: { git: 'Git' }, record });
  const state = Object.assign(installation, {
    ready: false,
    install,
    /** The numbers this page's starts and stops carried. */
    starts: () => installation.requested('POST').map(({ body }) => body),
    stops: () =>
      installation.requested('DELETE').map(({ body }) => body?.number),
  });
  state.beforeRead = () => {
    if (ends !== undefined && state.record.state === 'running')
      state.finish({ exitCode: ends });
  };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const { pathname, search } = new URL(String(url));
      const answered = await installation.answer(
        pathname,
        init?.method ?? 'GET',
        init?.body,
      );
      if (answered) return answered;
      if (!pathname.endsWith('/git/ready'))
        throw new Error(`unmodeled ${pathname}`);
      const data = {
        ready: state.ready,
        ...(search && !state.ready ? { install: state.install } : {}),
      };
      return new Response(
        JSON.stringify(
          status === 200
            ? { success: true, data }
            : { success: false, code: 'refused', error: 'refused' },
        ),
        { status, headers: { 'content-type': 'application/json' } },
      );
    },
  }));
  return state;
}

const folderReads = vi.fn(async () => 'read');
function Folder() {
  useQuery({ queryKey: ['git-status', '/work/site'], queryFn: folderReads });
  return null;
}
const mount = (client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <Folder />
      <GitMissingCard fallback={<p>Git isn’t installed on this Station</p>} />
    </QueryClientProvider>,
  );
const tick = async (ms = 50) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  // What reads the folder again is loaded once the page has seen that Git came.
  await act(() => vi.dynamicImportSettled());
};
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

const running = (number = 'fixture.2') =>
  ({
    state: 'running',
    number,
    tool: GIT,
    terminalId: INSTALLER_TERMINAL,
  }) as const;
const button = (name: string) => screen.queryByRole('button', { name });

test('a Mac: says that more than Git comes, and goes on once Apple’s window is done', async () => {
  const state = host({ install: APPLE, ends: 0 });
  mount();
  await tick();
  expect(screen.getByText('Git isn’t installed on Studio Mac')).toBeTruthy();
  expect(screen.getByText(/comes with Apple’s developer tools/)).toBeTruthy();
  await press('Install Git');
  expect(state.starts()).toEqual([
    { id: 'git', command: APPLE.command, number: 'fixture.1' },
  ]);
  await tick(2_000);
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
  state.finish({ exitCode: 0 });
  await tick(5_000);
  expect(wentOn()).toBe(true);
});

test('Stop works also while it is only being prepared, and closing the view changes nothing about it', async () => {
  const state = host({ install: WINDOWS });
  state.staysPreparing = true;
  const view = mount();
  await tick();
  await press('Install Git');
  await press('Stop');
  view.unmount();
  await tick(1_000);
  expect(state.stops()).toEqual(['fixture.2']);
  expect(state.record).toMatchObject({
    state: 'ended',
    result: { stopped: true },
  });
  expect(state.launches).toBe(0);
});

test('Stop is there until Station has ended it, and says so when Station didn’t get it', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  await press('Install Git');
  await tick(1_000);
  state.lose = 'before';
  await press('Stop');
  const lost = 'Station didn’t confirm that, and it still runs. Try again.';
  expect(screen.getByText(lost)).toBeTruthy();
  state.staysEnding = true;
  await press('Stop');
  expect(screen.getByText('Ending the installation')).toBeTruthy();
  expect(button('Install Git')).toBeNull();
  state.finish({ exitCode: null });
  await tick(2_000);
  expect(button('Stop')).toBeNull();
  expect(screen.queryByText('Git wasn’t installed')).toBeNull();
  expect(button('Install Git')).toBeTruthy();
});

test('Station can’t tell whether it has ended: it says so, looks again, and a person can say it', async () => {
  const state = host({
    install: WINDOWS,
    record: { ...running(), state: 'ending', unclear: true },
  });
  mount();
  await tick();
  expect(
    screen.getByText('Station can’t tell whether the installer has ended'),
  ).toBeTruthy();
  expect(button('Stop')).toBeNull();
  await press('Check again');
  expect(state.requested('POST', '/check')).toHaveLength(1);
  await press('It has ended');
  const dialog = screen.getByRole('dialog');
  expect(state.requested('POST', '/clear')).toEqual([]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'It has ended' }));
  await tick();
  expect(state.record).toMatchObject({
    state: 'ended',
    result: { cleared: true },
  });
  // No failure: nobody knows how it went.
  expect(screen.queryByText('Git wasn’t installed')).toBeNull();
  expect(button('Install Git')).toBeTruthy();
});

test('an installer from another device shows here without a press, says so, and can be stopped here', async () => {
  const state = host({ install: WINDOWS, record: running('fixture.6') });
  state.elsewhere = true;
  mount();
  await tick();
  expect(button('Installing Git…')).toBeTruthy();
  expect(screen.getByText('Started on another device.')).toBeTruthy();
  await press('Stop');
  expect(state.stops()).toEqual(['fixture.6']);
  expect(state.starts()).toEqual([]);
});

test.each<[string, GitInstallPlan | undefined]>([
  ['a command to copy', { how: 'copy', command: 'sudo apt-get install git' }],
  ['only a guide', { how: 'guide' }],
  ['none, because Git answers already', undefined],
])(
  'an installer that runs is shown first, though the plan is by now: %s',
  async (_what, install) => {
    const state = host({ install, record: running('fixture.6') });
    state.ready = !install;
    mount();
    await tick();
    expect(button('Installing Git…')).toBeTruthy();
    expect(wentOn()).toBe(false);
    await press('Stop');
    expect(state.stops()).toEqual(['fixture.6']);
  },
);

test('two devices press at the same moment: the second follows that one, and starts none of its own later', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  // The other one is quicker by a moment.
  state.becomes({ kind: 'start', tool: GIT });
  state.begin();
  state.elsewhere = true;
  await press('Install Git');
  await tick(1_000);
  expect(button('Installing Git…')).toBeTruthy();
  expect(screen.getByText('Started on another device.')).toBeTruthy();
  cleanup();
  state.becomes({ kind: 'stop' });
  state.finish({ exitCode: null });
  for (const _ of [1, 2]) {
    mount();
    await tick(30_000);
    expect(button('Install Git')).toBeTruthy();
    cleanup();
  }
  expect(state.starts()).toHaveLength(1);
  expect(state.launches).toBe(1);
});

test('another tool is being installed: said at the press, and free again by itself', async () => {
  const state = host({
    install: WINDOWS,
    record: { ...running(), tool: { id: 'goose', name: 'Goose' } },
  });
  mount();
  await tick();
  const says = 'Goose is being installed. Wait for it to finish.';
  expect(screen.queryByText(says)).toBeNull();
  await press('Install Git');
  expect(screen.getByText(says)).toBeTruthy();
  expect(button('Stop')).toBeNull();
  state.finish({ exitCode: 0 });
  await tick(2_000);
  expect(screen.queryByText(says)).toBeNull();
  await press('Install Git');
  expect(state.launches).toBe(1);
});

test('Git would be installed another way by now: that is read again, and the next press sends it', async () => {
  const state = host({ install: WINDOWS });
  state.refuse = {
    code: 'engine-installer-changed',
    error: 'The installer changed. Review its command again.',
  };
  mount();
  await tick();
  state.install = { ...WINDOWS, command: 'another one' };
  await press('Install Git');
  expect(
    screen.getByText('The installer changed. Review its command again.'),
  ).toBeTruthy();
  await tick(40_000);
  expect(state.starts()).toHaveLength(1);
  await press('Install Git');
  expect(state.starts()[1]).toMatchObject({ command: 'another one' });
  expect(state.launches).toBe(1);
});

test('the start’s answer is lost after it was accepted: Station says that it runs', async () => {
  const state = host({ install: WINDOWS });
  state.lose = 'after';
  mount();
  await tick();
  await press('Install Git');
  await tick(1_000);
  expect(button('Installing Git…')).toBeTruthy();
  expect(state.starts()).toHaveLength(1);
  await press('Stop');
  expect(state.stops()).toEqual(['fixture.2']);
});

test('a start that never arrived is said, and not sent again by itself: the person decides', async () => {
  const state = host({ install: WINDOWS });
  state.lose = 'before';
  mount();
  await tick();
  await press('Install Git');
  const says = 'Station didn’t answer, and nothing has started. Try again.';
  expect(screen.getByText(says)).toBeTruthy();
  await tick(90_000);
  expect(state.starts()).toHaveLength(1);
  await press('Install Git');
  expect(state.launches).toBe(1);
});

test('a start that arrives late, after its connection was given up, is found', async () => {
  const state = host({ install: WINDOWS });
  state.lose = 'before';
  mount();
  await tick();
  await press('Install Git');
  await tick(5_000);
  state.becomes({ kind: 'start', tool: GIT });
  state.begin();
  await tick(4_000);
  expect(button('Installing Git…')).toBeTruthy();
  expect(screen.queryByText(/nothing has started/)).toBeNull();
});

test('called off here, and arriving late: it starts nothing', async () => {
  const state = host({ install: WINDOWS });
  const { number } = state.record;
  // Another page has stopped what it took for running.
  expect(state.becomes({ kind: 'stop' })).toBe(true);
  expect(state.becomes({ kind: 'start', number, tool: GIT })).toBe(false);
  mount();
  await tick(10_000);
  expect(button('Install Git')).toBeTruthy();
  expect(state.launches).toBe(0);
});

test('Station doesn’t answer at all: the page says that, claims nothing, and shows it once it does', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  state.lose = 'after';
  state.failingReads = 2;
  await press('Install Git');
  expect(screen.getByText(/^Station doesn’t answer/)).toBeTruthy();
  expect(screen.queryByText(/nothing has started/)).toBeNull();
  await tick(8_000);
  expect(button('Installing Git…')).toBeTruthy();
  expect(state.starts()).toHaveLength(1);
});

test('a failed read is no news: it is read again, and the end is seen', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  await press('Install Git');
  state.failingReads = 2;
  await tick(1_500);
  expect(state.failingReads).toBeLessThan(2);
  expect(button('Stop')).toBeTruthy();
  state.finish({ exitCode: 0 });
  state.ready = true;
  await tick(12_000);
  expect(wentOn()).toBe(true);
});

test.each([
  ['a bad exit code', { exitCode: 1 }],
  ['no exit code', { exitCode: null }],
  [
    'a question nobody could answer',
    {
      exitCode: null,
      stopped: true,
      failure: { kind: 'needs-answer', exitCode: null },
    },
  ],
] as const)(
  'an installer that ends with %s is not waited for, also seen by a page opened later',
  async (_what, result) => {
    host({
      install: WINDOWS,
      record: { ...running(), state: 'ended', result },
    });
    mount();
    await tick(3_000);
    expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
    expect(button('Install Git')).toBeTruthy();
  },
);

test('it never began: the reason is the host’s', async () => {
  const state = host({ install: WINDOWS });
  state.staysPreparing = true;
  mount();
  await tick();
  await press('Install Git');
  const reason = 'Station couldn’t find Microsoft’s App Installer.';
  state.becomes({ kind: 'not-begun', reason });
  await tick(2_000);
  expect(screen.getByText('Git wasn’t installed')).toBeTruthy();
  expect(screen.getByText(reason)).toBeTruthy();
});

test('closed and opened again, or loaded anew, the view follows the installer and can stop it', async () => {
  const state = host({ install: WINDOWS });
  mount();
  await tick();
  await press('Install Git');
  cleanup();
  // Another window, which remembers nothing of the press.
  scope.authorityKey = `${scope.authorityKey}-reloaded`;
  mount();
  await tick();
  await press('Stop');
  expect(state.starts()).toHaveLength(1);
  expect(state.stops()).toEqual(['fixture.2']);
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
  state.finish({ exitCode: 0 });
  state.ready = true;
  folderReads.mockClear();
  mount(client);
  await tick(500);
  expect(folderReads).toHaveBeenCalledOnce();
  expect(screen.queryByText('Git isn’t installed on this Station')).toBeNull();
  expect(state.starts()).toHaveLength(1);
});

test('Git answers, but nobody knows whether its installer is done: that is asked first', async () => {
  const state = host({ install: WINDOWS, record: running() });
  state.ready = true;
  state.failingReads = 2;
  mount();
  await tick(4_000);
  expect(wentOn()).toBe(false);
  // Known now, and still at work.
  await tick(10_000);
  expect(wentOn()).toBe(false);
  state.finish({ exitCode: 0 });
  await tick(5_000);
  expect(wentOn()).toBe(true);
});

test('Apple’s window was closed: the wait ends, and nothing more is started', async () => {
  const state = host({ install: APPLE, ends: 0 });
  mount();
  await tick();
  await press('Install Git');
  await tick(2_000);
  expect(button('Stop waiting')).toBeTruthy();
  for (let minute = 0; minute < 31; minute += 1) await tick(60_000);
  expect(screen.getByText('Git still isn’t there')).toBeTruthy();
  // Pressed again it is asked for again, with the present number.
  await press('Install Git');
  await tick(2_000);
  expect(state.starts().map((start) => start?.number)).toEqual([
    'fixture.1',
    'fixture.2',
  ]);
  // It comes at last, from anywhere: then the view goes on.
  state.ready = true;
  await tick(5_000);
  expect(wentOn()).toBe(true);
});

test('“Stop waiting” holds: Station has nothing to end, and nobody waits any more', async () => {
  const state = host({ install: APPLE, ends: 0 });
  mount();
  await tick();
  await press('Install Git');
  await tick(2_000);
  await press('Stop waiting');
  await tick(5_000);
  expect(button('Install Git')).toBeTruthy();
  expect(screen.queryByText('Git wasn’t installed')).toBeNull();
  expect(state.stops()).toEqual([]);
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
  expect(state.starts()).toEqual([]);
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
