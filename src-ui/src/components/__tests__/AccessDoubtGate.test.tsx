/** @vitest-environment jsdom */

import { StationHttpError } from '@kontourai/station-sdk/client';
import { onlineManager } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connection: { id: 'this-station' },
  scope: { apiBase: 'https://station.test', authorityKey: 'viewer' },
  observe: vi.fn(),
  accounts: vi.fn(),
  persistence: {} as {
    namespace: string | null;
    refused?: boolean;
    reobserve?: () => void;
  },
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ activeConnection: mocks.connection }),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => mocks.scope,
}));
vi.mock('../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => mocks.persistence,
}));
vi.mock('@kontourai/station-sdk/account-authentication', () => ({
  getAccountAuthentication: mocks.accounts,
}));
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: mocks.observe,
}));

import {
  accessDoubt,
  raiseAccessDoubt,
  sendingHeld,
  settleAccessDoubt,
  subscribeAccessDoubt,
} from '../../lib/accessDoubt';
import {
  announceAccountChange,
  onAccountChange,
} from '../../lib/accountChange';
import { buildAuthorityNamespace } from '../../lib/authorityNamespace';
import { AccessDoubtGate } from '../AccessDoubtGate';

const person = (id: string) => ({
  schemaVersion: 1 as const,
  environmentId: 'environment',
  principal: { kind: 'human' as const, id },
  grant: { kind: 'operator' as const },
});
const VIEWER = person('viewer') as never;
const ACCOUNT_ENDED = new StationHttpError(401, 'refused', {
  code: 'account_authentication_invalid',
});
const covered = () =>
  document.documentElement.hasAttribute('data-access-doubt');

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  mocks.observe.mockReset();
  mocks.accounts.mockReset().mockRejectedValue(new Error('no accounts'));
  mocks.connection = { id: 'this-station' };
  mocks.persistence = { namespace: buildAuthorityNamespace(VIEWER) };
  document.title = 'Launch plan · Station';
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  settleAccessDoubt('this-station');
  settleAccessDoubt('another-station');
  onlineManager.setOnline(true);
});

/** What asks the Station loads with the cover; no timer drives that. */
const loaded = () => act(() => vi.dynamicImportSettled());
async function doubt(...about: Parameters<typeof raiseAccessDoubt>) {
  act(() => raiseAccessDoubt(...about));
  await loaded();
}

function open() {
  const view = render(
    <AccessDoubtGate>
      <textarea aria-label="Message" defaultValue="" />
    </AccessDoubtGate>,
  );
  const draft = screen.getByRole('textbox', { name: 'Message' });
  (draft as HTMLTextAreaElement).value = 'not sent yet';
  draft.focus();
  return { ...view, draft: draft as HTMLTextAreaElement };
}

test('covers the page while access is checked, then returns it as it was', async () => {
  mocks.observe.mockResolvedValue(VIEWER);
  const { draft } = open();
  expect(covered()).toBe(false);

  act(() => raiseAccessDoubt('this-station'));
  // At once, before what asks the Station has loaded.
  expect(covered()).toBe(true);
  expect(screen.getByText('Checking access')).toBeTruthy();
  await loaded();
  expect(document.title).toBe('Station');
  // Background reads wait, so they do not spend the recheck's attempts.
  expect(onlineManager.isOnline()).toBe(false);
  expect(mocks.observe).not.toHaveBeenCalled();

  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(mocks.observe).toHaveBeenCalledTimes(1);
  expect(accessDoubt('this-station') !== undefined).toBe(false);
  expect(covered()).toBe(false);
  expect(screen.queryByText('Checking access')).toBeNull();
  expect(document.title).toBe('Launch plan · Station');
  expect(onlineManager.isOnline()).toBe(true);
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(draft);
  expect(draft.value).toBe('not sent yet');
  expect(document.activeElement).toBe(draft);
});

test('stays covered and asks less and less often until the Station answers', async () => {
  mocks.observe.mockRejectedValue(new Error('limited or unreachable'));
  open();
  await doubt('this-station');
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  // 1, 3, 7, 15 and 31 seconds.
  expect(mocks.observe).toHaveBeenCalledTimes(5);
  expect(covered()).toBe(true);

  mocks.observe.mockResolvedValue(VIEWER);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(covered()).toBe(false);
});

test('waits as long as the Station asked before checking again', async () => {
  mocks.observe.mockRejectedValueOnce(
    new StationHttpError(429, 'limited', { retryAfterMs: 20_000 }),
  );
  mocks.observe.mockResolvedValue(VIEWER);
  open();
  await doubt('this-station');
  await act(() => vi.advanceTimersByTimeAsync(20_900));
  expect(mocks.observe).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(mocks.observe).toHaveBeenCalledTimes(2);
  expect(covered()).toBe(false);
});

test('covers the Station it shows when no connection is named', async () => {
  mocks.observe.mockReturnValue(new Promise(() => {}));
  open();
  await doubt();
  expect(covered()).toBe(true);
});

test('ignores doubt about another Station', async () => {
  open();
  await doubt('another-station');
  expect(covered()).toBe(false);
  expect(mocks.observe).not.toHaveBeenCalled();

  // Nor does it uncover this one.
  mocks.observe.mockReturnValue(new Promise(() => {}));
  await doubt('this-station');
  expect(covered()).toBe(true);
  await doubt('another-station');
  act(() => settleAccessDoubt('another-station'));
  expect(covered()).toBe(true);
});

test('leaves nothing behind when a refusal replaces the workspace', async () => {
  const signals: AbortSignal[] = [];
  mocks.observe.mockImplementation((_base, options) => {
    signals.push(options.signal);
    return new Promise(() => {});
  });
  const { unmount } = open();
  await doubt('this-station');
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  unmount();
  expect(signals[0]!.aborted).toBe(true);
  expect(accessDoubt('this-station') !== undefined).toBe(false);
  expect(covered()).toBe(false);
  expect(onlineManager.isOnline()).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(mocks.observe).toHaveBeenCalledTimes(1);
});

test('an ended account session leads to sign-in, and the page returns afterwards', async () => {
  mocks.observe.mockRejectedValue(ACCOUNT_ENDED);
  const { draft } = open();
  await doubt('this-station');
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByRole('heading', { name: 'Sign in again' })).toBeTruthy();
  const link = screen.getByRole('link', { name: /^Sign in/ });
  expect(link.getAttribute('href')).toBe('https://station.test/account');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(covered()).toBe(true);

  // Coming back from the sign-in tab asks at once.
  mocks.observe.mockClear();
  mocks.observe.mockResolvedValue(VIEWER);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(mocks.observe).toHaveBeenCalledTimes(1);
  expect(covered()).toBe(false);
  expect(draft.value).toBe('not sent yet');
});

test('a limited answer still says to sign in once the account is known to have ended', async () => {
  mocks.observe.mockRejectedValue(
    new StationHttpError(429, 'limited', { retryAfterMs: 60_000 }),
  );
  open();
  await doubt('this-station', 'account');
  expect(screen.getByRole('heading', { name: 'Sign in again' })).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await doubt('this-station');
  expect(screen.getByRole('heading', { name: 'Sign in again' })).toBeTruthy();

  // Signing in on another tab does not wait for the limit to pass.
  vi.useRealTimers();
  mocks.observe.mockResolvedValue(VIEWER);
  announceAccountChange();
  await waitFor(() => expect(covered()).toBe(false));
});

test('never uncovers the page for someone else', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  try {
    mocks.observe.mockResolvedValue(person('someone-else'));
    open();
    await doubt('this-station');
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(covered()).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('asks who this is again when the page never knew', async () => {
  const online: boolean[] = [];
  const reobserve = vi.fn(() => online.push(onlineManager.isOnline()));
  mocks.persistence = { namespace: null, reobserve };
  mocks.observe.mockResolvedValue(VIEWER);
  const { unmount } = open();
  await doubt('this-station');
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  // Paused reads would leave the new observation waiting forever.
  expect(online).toEqual([true]);
  expect(covered()).toBe(true);
  unmount();
  expect(covered()).toBe(false);
});

test.each([
  ['with accounts', true],
  ['without accounts', false],
])(
  'offers a way out when the answer takes long, on a Station %s',
  async (_name, accounts) => {
    if (accounts) mocks.accounts.mockResolvedValue({});
    mocks.observe.mockRejectedValue(
      new StationHttpError(429, 'limited', { retryAfterMs: 60_000 }),
    );
    open();
    await doubt('this-station');
    await act(() => vi.advanceTimersByTimeAsync(4_900));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    const retry = screen.getByRole('button', { name: 'Try again' });
    await act(async () => {});
    expect(screen.queryByRole('link', { name: /^Sign in/ }) !== null).toBe(
      accounts,
    );
    expect(
      screen.getByText(
        'Station has not confirmed this browser yet. Still checking.',
      ),
    ).toBeTruthy();

    mocks.observe.mockResolvedValue(VIEWER);
    await act(async () => retry.click());
    expect(covered()).toBe(false);
  },
);

test.each([
  // An old server with no such check: uncover in place.
  [404, undefined, false],
  // Someone else's account in this browser: never a reason to uncover.
  [403, 'account_identity_conflict', true],
])(
  'an answer of %i %s leaves the cover up: %s',
  async (status, code, stays) => {
    mocks.observe.mockRejectedValue(
      new StationHttpError(status, 'no', { code }),
    );
    open();
    await doubt('this-station');
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(covered()).toBe(stays);
  },
);

test('reduced read access (403 insufficient_scope) reloads a known page, never uncovers it', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  try {
    // The page knows who it is, so it reloads into what it may read now.
    mocks.observe.mockRejectedValue(
      new StationHttpError(403, 'no', { code: 'insufficient_scope' }),
    );
    open();
    await doubt('this-station');
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(covered()).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('reduced access on a page that never knew its identity uncovers in place', async () => {
  mocks.persistence = { namespace: null, reobserve: vi.fn() };
  mocks.observe.mockRejectedValue(
    new StationHttpError(403, 'no', { code: 'insufficient_scope' }),
  );
  open();
  await doubt('this-station');
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(covered()).toBe(false);
});

test('covering the page blurs whatever had focus', async () => {
  const { draft } = open();
  draft.focus();
  expect(document.activeElement).toBe(draft);
  mocks.observe.mockReturnValue(new Promise(() => {}));
  await doubt('this-station');
  expect(covered()).toBe(true);
  // Focus is dropped so typing cannot reach an embedded frame behind the cover.
  expect(document.activeElement).not.toBe(draft);
});

test('no shortcut runs behind the cover', async () => {
  const shortcut = vi.fn();
  window.addEventListener('keydown', shortcut, true);
  window.addEventListener('station:desktop-close-tab', shortcut);
  const press = () => {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }),
    );
    window.dispatchEvent(new KeyboardEvent('station:desktop-close-tab'));
  };
  try {
    mocks.observe.mockReturnValue(new Promise(() => {}));
    const { unmount } = open();
    press();
    expect(shortcut).toHaveBeenCalledTimes(2);
    await doubt('this-station');
    press();
    expect(shortcut).toHaveBeenCalledTimes(2);
    unmount();
    press();
    expect(shortcut).toHaveBeenCalledTimes(4);
  } finally {
    window.removeEventListener('keydown', shortcut, true);
    window.removeEventListener('station:desktop-close-tab', shortcut);
  }
});

/** Every time the page was covered, however briefly. */
function watchCover() {
  const seen: boolean[] = [];
  const observer = new MutationObserver(() => seen.push(covered()));
  observer.observe(document.documentElement, {
    attributeFilter: ['data-access-doubt'],
  });
  return seen;
}

describe('when somebody signs in or out on another tab', () => {
  const reload = vi.fn();
  beforeEach(() => {
    // The news arrives over a real channel, which no fake timer drives.
    vi.useRealTimers();
    reload.mockReset();
    vi.stubGlobal('location', { ...window.location, reload });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('the same person notices nothing, however often they sign in', async () => {
    mocks.observe.mockResolvedValue(VIEWER);
    const seen = watchCover();
    const { draft } = open();
    for (const renewal of [1, 2, 3]) {
      announceAccountChange();
      await waitFor(() => expect(mocks.observe).toHaveBeenCalledTimes(renewal));
    }
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(seen).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(draft);
    expect(draft.value).toBe('not sent yet');
    expect(onlineManager.isOnline()).toBe(true);
  });

  test.each([
    ['the same person', () => VIEWER, false],
    ['somebody else', () => person('someone-else'), true],
  ])(
    'nothing goes out by itself before the page is covered: %s',
    async (_, here, held) => {
      let answer: (value: unknown) => void = () => {};
      mocks.observe.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      open();
      expect(sendingHeld()).toBe(false);
      announceAccountChange();
      await waitFor(() => expect(mocks.observe).toHaveBeenCalled());
      expect(covered()).toBe(false);
      expect(sendingHeld()).toBe(true);
      const seen: boolean[] = [];
      const stop = subscribeAccessDoubt(() => seen.push(sendingHeld()));
      await act(async () => answer(here()));
      await waitFor(() => expect(seen.length).toBeGreaterThan(0));
      stop();
      expect(new Set(seen)).toEqual(new Set([held]));
      expect(sendingHeld()).toBe(held);
    },
  );

  test('somebody else gets a page of their own', async () => {
    mocks.observe.mockResolvedValue(person('someone-else'));
    open();
    announceAccountChange();
    await waitFor(() => expect(covered()).toBe(true));
    await waitFor(() => expect(reload).toHaveBeenCalled(), { timeout: 3_000 });
    expect(covered()).toBe(true);
  });

  test('a page the Station cannot confirm is covered until it can', async () => {
    mocks.observe.mockRejectedValueOnce(ACCOUNT_ENDED);
    mocks.observe.mockResolvedValue(VIEWER);
    const { draft } = open();
    announceAccountChange();
    await waitFor(() => expect(covered()).toBe(true));
    await waitFor(() => expect(covered()).toBe(false), { timeout: 3_000 });
    expect(reload).not.toHaveBeenCalled();
    expect(draft.value).toBe('not sent yet');
  });

  test('a page that moved to another Station meanwhile is left alone', async () => {
    let answer: (value: unknown) => void = () => {};
    mocks.observe.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { rerender } = open();
    announceAccountChange();
    await waitFor(() => expect(mocks.observe).toHaveBeenCalled());
    mocks.persistence = { namespace: 'another' };
    rerender(<AccessDoubtGate>{null}</AccessDoubtGate>);
    await act(async () => answer(person('someone-else')));
    expect(covered()).toBe(false);
  });

  test('a question nobody answers ends in the cover, and is given up', async () => {
    mocks.observe.mockReturnValue(new Promise(() => {}));
    open();
    announceAccountChange();
    await waitFor(() => expect(mocks.observe).toHaveBeenCalled());
    const { signal } = mocks.observe.mock.calls[0]![1];
    await act(() => new Promise((resolve) => setTimeout(resolve, 2_500)));
    expect(covered()).toBe(false);
    await waitFor(() => expect(covered()).toBe(true));
    expect(signal.aborted).toBe(true);
  });

  test('a page the Station refused stays uncovered, so it can connect again', async () => {
    mocks.persistence = { namespace: null, refused: true };
    const seen = watchCover();
    open();
    const heard = vi.fn();
    const stop = onAccountChange(heard);
    announceAccountChange();
    await waitFor(() => expect(heard).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    stop();
    expect(seen).toEqual([]);
    expect(mocks.observe).not.toHaveBeenCalled();
  });

  test('a page that has nobody confirmed is covered at once', async () => {
    const reobserve = vi.fn();
    mocks.persistence = { namespace: null, reobserve };
    mocks.observe.mockResolvedValue(VIEWER);
    open();
    announceAccountChange();
    await waitFor(() => expect(covered()).toBe(true));
    expect(mocks.observe).not.toHaveBeenCalled();
    await waitFor(() => expect(reobserve).toHaveBeenCalled(), {
      timeout: 3_000,
    });
  });
});
