// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

type Start = typeof import('../lib/startup-wait');
let start: Start;
let boundary: typeof import('../components/LazyBoundary');
let surface: typeof import('../components/StationPreparingSurface');

/** Every document starts with fresh modules, and the same session. */
async function nextDocument(): Promise<Start> {
  vi.resetModules();
  boundary = await import('../components/LazyBoundary');
  surface = await import('../components/StationPreparingSurface');
  start = await import('../lib/startup-wait');
  return start;
}

const SENTENCE = 'Waiting for the connection. Station opens by itself.';
const lost = () => Object.assign(new Error('no answer'), { lost: true });
const gone = () => Object.assign(new Error('404'), { gone: true });
const reload = vi.fn();
const online = vi.fn(async () => new Response('page'));

beforeEach(async () => {
  await nextDocument();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  sessionStorage.clear();
  reload.mockClear();
  online.mockReset().mockResolvedValue(new Response('page'));
  vi.stubGlobal('fetch', online);
  vi.stubGlobal('location', { ...window.location, reload });
  document.body.innerHTML = '<div class="station-startup"></div>';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const splash = () => document.querySelector('.station-startup')!.textContent;

/** A file that arrives only once `state.up` is set. */
function late(error: () => Error = lost) {
  const state = { up: false };
  const load = vi.fn(async () => {
    if (!state.up) throw error();
    return 'here';
  });
  return { state, load };
}

describe('a file the start needs', () => {
  const wait = <T,>(load: () => Promise<T>) => start.untilHere(load);

  test('is waited for with one sentence, which goes when it is here', async () => {
    const { state, load } = late();
    const opened = wait(load);
    await pass(600);
    expect(splash()).toBe(SENTENCE);
    await pass(5_000);
    expect(load.mock.calls.length).toBeGreaterThan(1);
    expect(splash()).toBe(SENTENCE);
    state.up = true;
    await pass(60_000);
    await expect(opened).resolves.toBe('here');
    expect(splash()).toBe('');
    expect(reload).not.toHaveBeenCalled();
  });

  test('comes at once when the network is back', async () => {
    const { state, load } = late();
    const opened = wait(load);
    await pass(0);
    state.up = true;
    window.dispatchEvent(new Event('online'));
    await pass(50);
    await expect(opened).resolves.toBe('here');
  });

  test('loads the page anew when it belongs to an older version', async () => {
    void wait(late(gone).load);
    await pass(0);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(splash()).toBe('');
  });

  test('that arrived and failed is reported without a wait', async () => {
    const load = vi.fn(async () => {
      throw new Error('broken code');
    });
    await expect(wait(load)).rejects.toThrow('broken code');
    expect(load).toHaveBeenCalledTimes(1);
    expect(splash()).toBe('');
  });
});

test('the sentence stays until the last missing file is here', () => {
  const home = start.sayWaiting();
  const chat = start.sayWaiting();
  home();
  home();
  expect(splash()).toBe(SENTENCE);
  chat();
  expect(splash()).toBe('');
});

test('the start screen after the splash says it instead of its step', () => {
  const arrived = start.sayWaiting();
  render(
    <surface.StationPreparingSurface
      title="Opening Studio"
      message="Studio answered, but is still loading its data."
    />,
  );
  expect(screen.getByRole('status', { name: SENTENCE })).toBeTruthy();
  expect(screen.queryByText(/still loading its data/)).toBeNull();
  act(arrived);
  expect(screen.getByText(/still loading its data/)).toBeTruthy();
});

describe('a start that needs a new document', () => {
  test('reloads once, however many of its files are gone', async () => {
    const needsReload = start.reloadForStart;
    expect(
      await Promise.all([gone(), gone(), gone()].map(needsReload)),
    ).toEqual([true, true, true]);
    expect(await needsReload(gone())).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('reloads at most three times in two minutes', async () => {
    for (let time = 0; time < 3; time += 1)
      expect(await (await nextDocument()).reloadForStart(gone())).toBe(true);
    const fourth = (await nextDocument()).reloadForStart;
    expect(await fourth(gone())).toBe(false);
    expect(reload).toHaveBeenCalledTimes(3);
    await pass(121_000);
    expect(await fourth(gone())).toBe(true);
  });

  test('never reloads into a page that cannot be fetched', async () => {
    const needsReload = start.reloadForStart;
    online.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await needsReload(gone())).toBeUndefined();
    online.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await needsReload(gone())).toBeUndefined();
    expect(reload).not.toHaveBeenCalled();
  });

  test('waits with a gone file while the page cannot be fetched, then reloads', async () => {
    online.mockRejectedValue(new TypeError('Failed to fetch'));
    void start.untilHere(late(gone).load);
    await pass(3_000);
    expect(splash()).toBe(SENTENCE);
    expect(reload).not.toHaveBeenCalled();
    online.mockResolvedValue(new Response('page'));
    await pass(30_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('without storage to count in, reloads once and then hands the failure on', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem() {
        throw new Error('storage is blocked');
      },
    });
    let visit = 'navigate';
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(
      () => [{ type: visit }] as never,
    );
    expect(await start.reloadForStart(gone())).toBe(true);
    visit = 'reload';
    await nextDocument();
    await expect(start.untilHere(late(gone).load)).rejects.toMatchObject({
      gone: true,
    });
    expect(reload).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  test('tells a missing file from code that arrived and failed', () => {
    const marked = (marks: object) => Object.assign(new Error('x'), marks);
    expect(start.missingFile(marked({ lost: true }))).toBe('lost');
    expect(start.missingFile(marked({ lost: true, stuck: true }))).toBe(
      'stuck',
    );
    expect(start.missingFile(marked({ gone: true }))).toBe('gone');
    for (const other of [new Error('broken'), 'text', null, undefined])
      expect(start.missingFile(other)).toBeUndefined();
  });

  test.each([
    ['nobody has touched the page yet', false],
    ['somebody is working in it', true],
  ])('a part the loader keeps refusing, when %s', async (_when, touched) => {
    const stuck = () =>
      Object.assign(new Error('refused'), { lost: true, stuck: true });
    const { load } = late(stuck);
    const retry = vi.fn();
    const part = { props: { load: load as never, retry } };
    if (touched) fireEvent.keyDown(document.body, { key: 'a' });
    boundary.addFailedPart(part, stuck());
    await pass(boundary.RECOVERY_WAITS_MS[0] + 100);
    expect(load).toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(touched ? 0 : 1);
    // Its card stays, with the reload on it.
    expect(retry).not.toHaveBeenCalled();
    boundary.failedLazyBoundaries.clear();
  });
});
