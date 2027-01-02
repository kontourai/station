// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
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

const useUp = () =>
  sessionStorage.setItem(
    'station-page-reloads',
    JSON.stringify({ count: 3, last: Date.now() }),
  );
const happens = (type: string) =>
  document.body.dispatchEvent(new Event(type, { bubbles: true }));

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
  // How often, and what holds it: `packages/shared/src/__tests__/page-reload.test.ts`.
  test('asks the one place that decides, and only where a new page helps', async () => {
    expect(await start.reloadForStart(lost())).toBeUndefined();
    expect(await start.reloadForStart(gone(), () => true)).toBe('held');
    expect(reload).not.toHaveBeenCalled();
    expect(await start.reloadForStart(gone())).toBe('reloading');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['somebody has used the page', () => happens('keydown')],
    ['its reloads are used up', () => useUp()],
  ])('hands a gone file on when %s', async (_why, before) => {
    before();
    await expect(start.untilHere(late(gone).load)).rejects.toMatchObject({
      gone: true,
    });
    expect(reload).not.toHaveBeenCalled();
  });

  test('behind the way out, a file is looked for on and on, a reload waits', async () => {
    useUp();
    const { state, load } = late(gone);
    const told = vi.fn();
    const opened = start.lookAgain(load, told);
    await pass(120_000);
    expect(load.mock.calls.length).toBeGreaterThan(3);
    // Asking whether the page is there would cost a request each time.
    expect(online).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    state.up = true;
    await pass(31_000);
    await expect(opened).resolves.toBe('here');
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

  test('a part that is found gone only later says so, and is not asked for again', async () => {
    const { load } = late(gone);
    const part = {
      props: { load: load as never, retry: vi.fn() },
      onNeedsReload: vi.fn(),
    };
    boundary.addFailedPart(
      part,
      Object.assign(new Error('cut'), { lost: true }),
    );
    await pass(boundary.RECOVERY_WAITS_MS[0] + 100);
    await vi.waitFor(
      () => expect(part.onNeedsReload).toHaveBeenCalled(),
      20_000,
    );
    expect(part.onNeedsReload.mock.calls).toEqual([[true]]);
    expect(part.props.retry).not.toHaveBeenCalled();
    expect(boundary.failedLazyBoundaries.size).toBe(0);
  });

  test.each([
    ['nobody has touched the page yet', undefined],
    ['somebody is working in it', 'keydown'],
    ['a file was dropped on it from another window', 'drop'],
  ])('a part the loader keeps refusing, when %s', async (_when, touched) => {
    const stuck = () =>
      Object.assign(new Error('refused'), { lost: true, stuck: true });
    const { load } = late(stuck);
    const retry = vi.fn();
    const part = {
      props: { load: load as never, retry },
      onNeedsReload: vi.fn(),
    };
    if (touched) happens(touched);
    boundary.addFailedPart(part, stuck());
    await pass(boundary.RECOVERY_WAITS_MS[0] + 100);
    // The recovery is loaded late itself, and no simulated clock hurries that.
    await vi.waitFor(() => expect(load).toHaveBeenCalled(), 20_000);
    await pass(100);
    expect(reload).toHaveBeenCalledTimes(touched ? 0 : 1);
    // Its card stays and gets the reload; the file is still asked for.
    expect(retry).not.toHaveBeenCalled();
    expect(part.onNeedsReload.mock.calls).toEqual(touched ? [['stuck']] : []);
    expect(boundary.failedLazyBoundaries.size).toBe(1);
    boundary.failedLazyBoundaries.clear();
  });
});

describe('a page somebody has used', () => {
  test.each([
    ['a press or a touch', ['pointerdown', 'click']],
    ['a key', ['keydown']],
    ['a press by assistive technology, a click alone', ['click']],
    ['dictated or filled in text', ['input']],
    ['something pasted', ['paste']],
    ['a file dropped from another window', ['drop']],
    ['scrolling', ['wheel']],
  ])('never reloads by itself after %s', async (_what, events) => {
    events.forEach(happens);
    expect(await start.reloadForStart(gone())).toBe('held');
    // However long ago: nobody can tell what is still held.
    await pass(24 * 60 * 60_000);
    expect(await start.reloadForStart(gone())).toBe('held');
    expect(online).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  test('is seen even where the app stops the event', async () => {
    const box = document.body.appendChild(document.createElement('textarea'));
    box.addEventListener('keydown', (event) => event.stopPropagation());
    box.dispatchEvent(new Event('keydown', { bubbles: true }));
    expect(await start.reloadForStart(gone())).toBe('held');
  });

  test('is not reloaded either when the use begins while the page is asked for', async () => {
    let answer = (_: Response) => {};
    online.mockReturnValue(
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    );
    const asked = start.reloadForStart(gone());
    happens('pointerdown');
    answer(new Response('page'));
    expect(await asked).toBe('held');
    expect(reload).not.toHaveBeenCalled();
  });
});
