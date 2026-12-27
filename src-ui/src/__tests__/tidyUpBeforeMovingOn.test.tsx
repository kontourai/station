/**
 * The access screen tidies up, and leads somebody who was invited to their own
 * page. Leaving a page ends whatever it still does, so the first has to be
 * finished before the second. Real screen, real row, real browser storage; only
 * the wire and the act of leaving are replaced.
 *
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { clear, keys, set } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const account = vi.hoisted(() => ({
  getAccountAuthentication: vi.fn(),
  getAccountSession: vi.fn(),
}));
vi.mock('@kontourai/station-sdk/account-authentication', async (original) => ({
  ...(await original<object>()),
  ...account,
}));
const leave = vi.hoisted(() => vi.fn());
vi.mock('../components/GuidedConnect', async () => {
  const { InvitedSignIn } = await import('../components/InvitedSignIn');
  return {
    default: () => (
      <ul>
        <InvitedSignIn stay={false} open={leave} />
      </ul>
    ),
  };
});
vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
  restartBundledServer: vi.fn(),
}));

import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
import { ApiBaseProvider } from '../contexts/ApiBaseContext';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { authorityPersistenceKey } from '../lib/authorityNamespace';
import {
  clearAfterRefusal,
  finishTidyingUp,
  isTidyingUp,
  keepSavedData,
  whenTidiedUp,
} from '../lib/clearAfterRefusal';
import { resetLocalUiBootstrapForTests } from '../lib/local-ui-bootstrap';
import {
  allowStationQueries,
  buildPersistOptions,
  queryPersistenceStore,
} from '../lib/queryPersistence';

const OWN = window.location.origin;
const HANDSHAKE = '/.well-known/station/v1';
const cacheOf = (station: string) =>
  authorityPersistenceKey(
    `v1|env=${station}|principal=human:me|grant=operator`,
  );
const saved = async () => (await keys(queryPersistenceStore())).sort();
const handshake = () =>
  Response.json({
    schemaVersion: 1,
    environmentId: 'here',
    authentication: { scheme: 'bearer', protocolVersion: 1 },
    transports: { http: 1, sse: 1, websocket: 1 },
    compatibility: {
      serverVersion: '1.0.0',
      protocolVersion: 1,
      minClientProtocol: 1,
    },
  });

/** Which Station this is, once `answer` is called; until then nobody says. */
function slowIdentity() {
  let answer = (_: Response) => {};
  const said = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return {
    // Each who asks reads an answer of their own.
    get said() {
      return said.then((response) => response.clone());
    },
    answer: () => act(async () => answer(handshake())),
  };
}
let known = false;
let identityReads = 0;
function wire(identity: () => Response | Promise<Response>) {
  identityReads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const { pathname } = new URL(String(input), OWN);
      if (pathname !== HANDSHAKE)
        return Response.json({}, { status: known ? 200 : 401 });
      identityReads += 1;
      return Promise.race([
        identity(),
        // As a browser does: a page that is left gets no answers.
        new Promise<never>((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('left', 'AbortError')),
          );
        }),
      ]);
    }),
  );
}
function openStation() {
  render(
    <ApiBaseProvider>
      <LocalUiSessionGate apiBase={OWN}>
        <p>Workspace</p>
      </LocalUiSessionGate>
    </ApiBaseProvider>,
  );
}
const notes = () => localStorage.getItem('station:unfinished-clean-up:v1');
const row = () => screen.findByRole('link', { name: /Were you invited\?/ });
/** So many seconds, in steps that let the storage keep up. */
async function later(seconds: number) {
  for (let i = 0; i < seconds; i += 1)
    await act(() => vi.advanceTimersByTimeAsync(1_000));
}
/** Long enough to have left, had nothing held it back. */
const quiet = (ms = 150) =>
  act(() => new Promise((done) => setTimeout(done, ms)));

/** A save of this Station's lists that this tab had still waiting. */
const delayedSave = () =>
  buildPersistOptions({
    key: cacheOf('here'),
    throttleTime: 0,
  }).persister.persistClient({
    timestamp: Date.now(),
    buster: '',
    clientState: { mutations: [], queries: [] },
  });
/** From here on nothing but the tidying up holds the page back. */
async function knownToBeSignedIn() {
  await waitFor(() => expect(account.getAccountSession).toHaveBeenCalled());
  await quiet();
}

let atLeaving: unknown[] | undefined;
beforeEach(async () => {
  known = false;
  atLeaving = undefined;
  localStorage.clear();
  chatDraftsStore.clear('chat');
  allowStationQueries('here', true);
  await clear(queryPersistenceStore());
  leave.mockReset().mockImplementation(async () => {
    cleanup();
    atLeaving = await saved();
  });
  account.getAccountAuthentication.mockReset().mockResolvedValue({
    version: 1,
  });
  account.getAccountSession
    .mockReset()
    .mockResolvedValue({ principal: { id: 'casey' } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  resetLocalUiBootstrapForTests();
  vi.unstubAllGlobals();
});

describe('somebody signed in arrives while the page tidies up', () => {
  beforeEach(async () => {
    await set(cacheOf('here'), '{}', queryPersistenceStore());
    await set(cacheOf('elsewhere'), '{}', queryPersistenceStore());
  });

  test('it moves on once that has finished, not before', async () => {
    const identity = slowIdentity();
    wire(() => identity.said);
    openStation();
    await knownToBeSignedIn();
    expect(atLeaving, 'left with this still saved').toBeUndefined();
    await row();
    expect(identityReads).toBe(1);
    await identity.answer();
    await waitFor(() => expect(leave).toHaveBeenCalledOnce());
    await waitFor(() => expect(atLeaving).toEqual([cacheOf('elsewhere')]));
  });

  test('it waits just the same when the browser cannot keep a note', async () => {
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key.includes('unfinished-clean-up'))
        throw new DOMException('full', 'QuotaExceededError');
      write.call(this, key, value);
    });
    const identity = slowIdentity();
    wire(() => identity.said);
    openStation();
    await knownToBeSignedIn();
    expect(atLeaving, 'left with this still saved').toBeUndefined();
    await identity.answer();
    await waitFor(() => expect(atLeaving).toEqual([cacheOf('elsewhere')]));
    expect(notes()).toBeNull();
  });

  test('it stays, with the way on in reach, when that cannot finish', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    wire(() => Response.json({}, { status: 503 }));
    openStation();
    // All attempts to learn which Station this is, and long after.
    await later(90);
    expect(identityReads).toBe(4);
    expect(leave).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: /Were you invited/ })).toBeTruthy();
  });

  test('a press waits for it too, and says so when it takes a while', async () => {
    account.getAccountSession.mockResolvedValue(null);
    const identity = slowIdentity();
    wire(() => identity.said);
    openStation();
    const link = await row();
    await waitFor(() => expect(identityReads).toBe(1));
    // `false`: the browser does not follow the link by itself.
    expect(fireEvent.click(link)).toBe(false);
    expect(link.textContent).toContain('Sign in to see what was shared');
    await waitFor(() => expect(link.textContent).toContain('One moment'));
    fireEvent.click(link);
    expect(leave).not.toHaveBeenCalled();
    await identity.answer();
    await waitFor(() => expect(leave).toHaveBeenCalledOnce());
    await waitFor(() => expect(atLeaving).toEqual([cacheOf('elsewhere')]));
  });

  test('a press goes on in the end, and the next page finishes the rest', async () => {
    account.getAccountSession.mockResolvedValue(null);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    wire(() => new Promise(() => {}));
    openStation();
    await act(() => vi.advanceTimersByTimeAsync(200));
    fireEvent.click(screen.getByRole('link', { name: /Were you invited/ }));
    await act(() => vi.advanceTimersByTimeAsync(4_500));
    expect(leave).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(leave).toHaveBeenCalledOnce();
    vi.useRealTimers();
    await waitFor(() =>
      expect(atLeaving).toEqual([cacheOf('elsewhere'), cacheOf('here')]),
    );

    // The page it leads to, which has no access screen.
    wire(handshake);
    finishTidyingUp();
    await waitFor(async () =>
      expect(await saved()).toEqual([cacheOf('elsewhere')]),
    );
    // Once is enough: a page after that asks for nothing.
    wire(handshake);
    await quiet();
    finishTidyingUp();
    await quiet();
    expect(identityReads).toBe(0);
  });

  test('nothing is left to finish once the Station knows this browser again', async () => {
    account.getAccountSession.mockResolvedValue(null);
    wire(() => new Promise(() => {}));
    openStation();
    await waitFor(() => expect(identityReads).toBe(1));
    cleanup();
    resetLocalUiBootstrapForTests();

    known = true;
    openStation();
    await screen.findByText('Workspace');
    cleanup();
    wire(handshake);
    finishTidyingUp();
    await quiet();
    expect(identityReads).toBe(0);
    expect(await saved()).toEqual([cacheOf('elsewhere'), cacheOf('here')]);
  });
});

describe('what an earlier page could not finish', () => {
  const HOME = 'https://home.test';
  const note = (stations: object[], proven?: string) =>
    clearAfterRefusal({ apiBase: OWN, proven, saved: stations as never });
  const connection = (url: string, environmentId: string) => ({
    environmentId,
    url,
    endpoints: [{ url }],
  });
  beforeEach(async () => {
    await set(cacheOf('here'), '{}', queryPersistenceStore());
    wire(() => new Promise(() => {}));
  });
  const finish = async () => {
    wire(handshake);
    finishTidyingUp();
    await quiet();
    return saved();
  };

  test('is dropped when the same Station accepts this browser elsewhere', async () => {
    note([connection(OWN, 'here')])();
    keepSavedData(HOME, 'here');
    expect(await finish()).toEqual([cacheOf('here')]);
  });

  test('is about an address, however it is written', () => {
    note([connection(OWN, 'here')])();
    keepSavedData(`${OWN}/`);
    expect(notes()).toBeNull();
  });

  test('leaves the Station alone that was accepted elsewhere, though nobody knew it had refused', async () => {
    note([])();
    keepSavedData(HOME, 'here');
    const once = notes();
    keepSavedData(HOME, 'here');
    expect(notes()).toBe(once);
    expect(await finish()).toEqual([cacheOf('here')]);
    expect(notes()).toBeNull();
  });

  test('so does a run that is still asking in another tab', async () => {
    const identity = slowIdentity();
    wire(() => identity.said);
    note([]);
    await waitFor(() => expect(identityReads).toBe(1));
    keepSavedData(HOME, 'here');
    await identity.answer();
    await whenTidiedUp();
    expect(await saved()).toEqual([cacheOf('here')]);
  });

  test('is kept when another Station does', async () => {
    note([connection(OWN, 'here'), connection(HOME, 'home')])();
    keepSavedData(HOME, 'home');
    expect(await finish()).toEqual([]);
  });

  test('still knows which Station the page had proved to be there', async () => {
    note([], 'another')();
    expect(await finish()).toEqual([cacheOf('here')]);
  });

  test('stops when another tab was accepted while it was asking', async () => {
    const identity = slowIdentity();
    wire(() => identity.said);
    note([connection(OWN, 'here')]);
    await waitFor(() => expect(identityReads).toBe(1));
    keepSavedData(OWN, 'here');
    await identity.answer();
    expect(await whenTidiedUp()).toBe(false);
    expect(await saved()).toEqual([cacheOf('here')]);
    expect(notes()).toBeNull();
  });

  test('is finished by whichever of two tabs is first, and leaves no note', async () => {
    const identity = slowIdentity();
    wire(() => identity.said);
    note([connection(OWN, 'here')]);
    const other = whenTidiedUp();
    note([connection(OWN, 'here')]);
    await waitFor(() => expect(identityReads).toBe(2));
    await identity.answer();
    expect(await Promise.all([other, whenTidiedUp()])).toEqual([true, true]);
    expect(await saved()).toEqual([]);
    expect(notes()).toBeNull();
  });

  test('leaves each tab its own part, though another one was faster', async () => {
    chatDraftsStore.addQuote('chat', {
      version: 1,
      kind: 'terminal',
      origin: OWN,
      cwd: '/work',
      excerpt: 'output of here',
    });
    const identity = slowIdentity();
    wire(() => identity.said);
    note([connection(OWN, 'here')]);
    await waitFor(() => expect(identityReads).toBe(1));
    // The other tab has finished. The quote is only in this one's memory now.
    await clear(queryPersistenceStore());
    localStorage.clear();
    await identity.answer();
    expect(await whenTidiedUp()).toBe(true);
    expect(chatDraftsStore.getQuotes('chat')).toEqual([]);
    await delayedSave();
    await quiet();
    expect(await saved()).toEqual([]);
  });

  test('keeps this tab from saving again, though another had finished before', async () => {
    await clear(queryPersistenceStore());
    note([connection(OWN, 'here')]);
    expect(await whenTidiedUp()).toBe(true);
    await delayedSave();
    await quiet();
    expect(await saved()).toEqual([]);
    expect(identityReads).toBe(0);
  });

  test.each(['[1]', 'no json', '{"a":null,"b":{},"c":{"saved":[{}]}}'])(
    'stops nobody when it is damaged: %s',
    async (damaged) => {
      localStorage.setItem('station:unfinished-clean-up:v1', damaged);
      expect(() => keepSavedData(OWN, 'here')).not.toThrow();
      localStorage.setItem('station:unfinished-clean-up:v1', damaged);
      expect(await finish()).toEqual([cacheOf('here')]);
      expect(identityReads).toBe(0);
    },
  );

  test('is asked for once a page while the Station is out of reach', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    note([connection(OWN, 'here')])();
    for (let page = 0; page < 2; page += 1) {
      wire(() => {
        throw new TypeError('out of reach');
      });
      finishTidyingUp();
      await later(60);
      expect(identityReads).toBe(1);
      expect(isTidyingUp()).toBe(false);
      expect(notes()).toContain('here');
    }
    vi.useRealTimers();
    expect(await finish()).toEqual([]);
    expect(notes()).toBeNull();
  });

  test('waits for the workspace when it needs a relay', async () => {
    clearAfterRefusal({
      apiBase: OWN,
      saved: [],
      brokerRoute: { brokerOrigin: HOME, scope: {} as never },
    })();
    expect(await finish()).toEqual([cacheOf('here')]);
    expect(identityReads).toBe(0);
  });

  test('names no connection and holds no route', () => {
    clearAfterRefusal({
      apiBase: OWN,
      saved: [{ ...connection(OWN, 'here'), name: 'Casey’s Station' } as never],
      brokerRoute: { brokerOrigin: HOME, scope: {} as never },
    })();
    const kept = JSON.stringify({ ...localStorage });
    expect(kept).toContain('unfinished-clean-up');
    expect(kept).not.toContain('Casey');
    expect(kept).not.toContain(HOME);
  });
});

describe('with nothing to tidy up, all is as before', () => {
  test('somebody signed in moves on at once', async () => {
    wire(() => new Promise(() => {}));
    openStation();
    await waitFor(() => expect(leave).toHaveBeenCalledOnce());
    expect(identityReads).toBe(0);
  });

  test('the row is an ordinary link', async () => {
    account.getAccountSession.mockResolvedValue(null);
    wire(() => new Promise(() => {}));
    openStation();
    const link = await row();
    await quiet();
    const press = new MouseEvent('click', { bubbles: true, cancelable: true });
    let followed: boolean | undefined;
    // Last to hear of it, so jsdom does not try to open the page.
    window.addEventListener(
      'click',
      (event) => {
        followed = !event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    act(() => {
      link.dispatchEvent(press);
    });
    expect(followed).toBe(true);
    expect(link.textContent).toContain('Sign in to see what was shared');
  });
});
