// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { type ComponentType, useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  failedLazyBoundaries,
  LazyBoundary,
  RECOVERY_WAITS_MS,
} from '../components/LazyBoundary';
import { recoverLazyBoundaries } from '../components/recoverLazyBoundaries';
import { toastStore } from '../contexts/ToastContext';
import { retryableUiChunk } from '../lib/retryableUiChunk';

type Module = { default: ComponentType<object> };

/** A chunk that cannot download until the Station is up. */
function chunk(name: string, view: ComponentType<object>) {
  const state = { up: false, active: 0, most: 0 };
  const load = vi.fn(async (): Promise<Module> => {
    state.active += 1;
    state.most = Math.max(state.most, state.active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    state.active -= 1;
    if (!state.up)
      throw new TypeError(
        `Failed to fetch dynamically imported module: /assets/${name}.js`,
      );
    return { default: view };
  });
  return { state, load };
}

function Failed({ name, load }: { name: string; load: () => Promise<Module> }) {
  return (
    <LazyBoundary
      load={load}
      componentProps={{}}
      pending={null}
      surface={{ id: name, label: name }}
    />
  );
}

const failure = (name: string) => screen.findByText(`Couldn't load ${name}.`);
const offered = () =>
  toastStore
    .getSnapshot()
    .filter(({ actions }) => actions?.[0]?.label === 'Reload Station');
const recover = () => act(() => recoverLazyBoundaries());

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  toastStore.clear();
  expect(failedLazyBoundaries.size).toBe(0);
  vi.restoreAllMocks();
});

describe('recoverLazyBoundaries', () => {
  test('fills in every part that failed, one import at a time', async () => {
    const state = { active: 0, most: 0, up: false };
    // A browser keeps a module it has loaded, so count only the downloads.
    const arrived = new Set<string>();
    const loads = ['inbox', 'notices', 'help'].map((name) =>
      vi.fn(async (): Promise<Module> => {
        if (!state.up) throw new TypeError('offline');
        if (arrived.has(name)) return { default: () => <p>{name} is here</p> };
        state.active += 1;
        state.most = Math.max(state.most, state.active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.active -= 1;
        arrived.add(name);
        return { default: () => <p>{name} is here</p> };
      }),
    );
    render(
      <>
        <Failed name="inbox" load={loads[0]!} />
        <Failed name="notices" load={loads[1]!} />
        <Failed name="help" load={loads[2]!} />
      </>,
    );
    for (const name of ['inbox', 'notices', 'help']) await failure(name);

    state.up = true;
    await recover();
    for (const name of ['inbox', 'notices', 'help'])
      expect(await screen.findByText(`${name} is here`)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(state.most).toBe(1);
  });

  test('tries a part that fails again once, and leaves its message and Retry as they were', async () => {
    const inbox = chunk('inbox', () => <p>Inbox</p>);
    render(<Failed name="inbox" load={inbox.load} />);
    await failure('inbox');
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    inbox.load.mockClear();

    await recover();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(inbox.load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Retry' })).toBe(retry);
    expect(document.activeElement).toBe(retry);

    inbox.state.up = true;
    fireEvent.click(retry);
    expect(await screen.findByText('Inbox')).toBeTruthy();
  });

  test.each([
    ['resets its failure on every load', true],
    ['leaves that to its own Retry', false],
  ])(
    'recovers a remembered chunk whose owner %s, with one import',
    async (_name, resets) => {
      const menu = chunk('menu', () => <p>Menu</p>);
      const remembered = retryableUiChunk(menu.load, () => true);
      const load = () => {
        if (resets) remembered.resetFailure();
        return remembered.load();
      };
      render(<Failed name="menu" load={load} />);
      await failure('menu');
      menu.state.up = true;
      menu.load.mockClear();
      await recover();
      expect(await screen.findByText('Menu')).toBeTruthy();
      expect(menu.load).toHaveBeenCalledTimes(1);
    },
  );

  test('asks once for a chunk that several failed parts share', async () => {
    const icon = chunk('icon', () => <p>Icon</p>);
    render(
      <>
        <Failed name="first" load={icon.load} />
        <Failed name="second" load={icon.load} />
      </>,
    );
    await failure('first');
    await failure('second');
    icon.load.mockClear();
    await recover();
    expect(icon.load).toHaveBeenCalledTimes(1);
  });

  test('leaves a part alone when its code arrived and drawing it failed', async () => {
    const load = vi.fn(
      async (): Promise<Module> => ({
        default: () => {
          throw new Error('broken view');
        },
      }),
    );
    render(<Failed name="board" load={load} />);
    await failure('board');
    load.mockClear();
    await recover();
    expect(load).not.toHaveBeenCalled();
  });

  test('a quiet part retries a missing file but asks for help if rendering fails', async () => {
    let broken = true;
    const checks = chunk('checks', () => {
      if (broken) throw new Error('broken check');
      return <p>Checks ready</p>;
    });
    render(<LazyBoundary quiet load={checks.load} componentProps={{}} />);
    await waitFor(() => expect(failedLazyBoundaries.size).toBe(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(offered()).toEqual([]);

    checks.state.up = true;
    await recover();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();

    broken = false;
    checks.load.mockClear();
    await recover();
    expect(checks.load).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(await screen.findByText('Checks ready')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('skips a part that closed while it was loading', async () => {
    const inbox = chunk('inbox', () => <p>Inbox</p>);
    const view = render(<Failed name="inbox" load={inbox.load} />);
    await failure('inbox');
    inbox.state.up = true;
    await act(async () => {
      const pass = recoverLazyBoundaries();
      view.unmount();
      await pass;
    });
    expect(screen.queryByText('Inbox')).toBeNull();
  });

  test('a newer reconnect takes over from a pass that is still waiting', async () => {
    let settle: (() => void) | undefined;
    const slow = vi
      .fn<() => Promise<Module>>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settle = () => resolve({ default: () => <p>Late</p> });
          }),
      )
      .mockResolvedValue({ default: () => <p>Slow</p> });
    const next = chunk('next', () => <p>Next</p>);
    render(
      <>
        <Failed name="slow" load={slow} />
        <Failed name="next" load={next.load} />
      </>,
    );
    await failure('slow');
    await failure('next');
    next.state.up = true;
    next.load.mockClear();
    const first = recoverLazyBoundaries();
    await recover();
    expect(await screen.findByText('Slow')).toBeTruthy();
    expect(await screen.findByText('Next')).toBeTruthy();
    const calls = next.load.mock.calls.length;
    await act(async () => {
      settle?.();
      await first;
    });
    expect(next.load).toHaveBeenCalledTimes(calls);
  });
});

describe('parts that nobody announces are back', () => {
  let visible: 'visible' | 'hidden' = 'visible';
  beforeEach(() => {
    visible = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visible,
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  test('one lost file comes back by itself, without a reconnect or a press', async () => {
    const inbox = chunk('inbox', () => <p>Inbox</p>);
    render(<Failed name="inbox" load={inbox.load} />);
    await failure('inbox');
    inbox.state.up = true;
    await pass(RECOVERY_WAITS_MS[0] + 100);
    expect(await screen.findByText('Inbox')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('many missing parts share one clock, and an outage costs a few requests, not one per part', async () => {
    const parts = Array.from({ length: 30 }, (_, index) =>
      chunk(`part-${index}`, () => <p>{`Part ${index}`}</p>),
    );
    render(
      parts.map((part, index) => (
        <Failed key={index} name={`part-${index}`} load={part.load} />
      )),
    );
    await failure('part-29');
    const asked = () =>
      parts.reduce((sum, part) => sum + part.load.mock.calls.length, 0);
    const atFirst = asked();
    expect(atFirst).toBe(30);
    // Two minutes away: the waits grow, and each round gives up early.
    await pass(120_000);
    expect(asked() - atFirst).toBeLessThanOrEqual(10);
    for (const part of parts) part.state.up = true;
    await pass(RECOVERY_WAITS_MS.at(-1)! + 2_000);
    for (const [index] of parts.entries())
      expect(await screen.findByText(`Part ${index}`)).toBeTruthy();
  });

  test('asks at once when the browser has its network back', async () => {
    const inbox = chunk('inbox', () => <p>Inbox</p>);
    render(<Failed name="inbox" load={inbox.load} />);
    await failure('inbox');
    inbox.state.up = true;
    window.dispatchEvent(new Event('online'));
    await pass(50);
    expect(await screen.findByText('Inbox')).toBeTruthy();
  });

  test('rests while the window is hidden and asks when it is seen again', async () => {
    const inbox = chunk('inbox', () => <p>Inbox</p>);
    render(<Failed name="inbox" load={inbox.load} />);
    await failure('inbox');
    inbox.load.mockClear();
    visible = 'hidden';
    await pass(600_000);
    expect(inbox.load).not.toHaveBeenCalled();
    inbox.state.up = true;
    visible = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await pass(50);
    expect(await screen.findByText('Inbox')).toBeTruthy();
  });

  test('a file that is gone after an update is not asked for again', async () => {
    const load = vi.fn(async (): Promise<Module> => {
      throw Object.assign(new TypeError('Failed to fetch'), { gone: true });
    });
    render(<Failed name="inbox" load={load} />);
    const card = await screen.findByRole('alert');
    expect(card.textContent).toContain(
      "Couldn't load inbox. Station was updated. Reload to go on.",
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
    load.mockClear();
    await pass(300_000);
    expect(load).not.toHaveBeenCalled();
  });

  test('one notice for the page says that Station was updated, however many parts are gone', async () => {
    let updated = false;
    const load = vi.fn(async (): Promise<Module> => {
      throw Object.assign(new TypeError('Failed to fetch'), {
        [updated ? 'gone' : 'lost']: true,
      });
    });
    const Search = ({ from }: { from: () => Promise<Module> }) => (
      <LazyBoundary
        load={from}
        componentProps={{}}
        unavailable={(action) => (
          <button type="button" onClick={action.onClick}>
            {action.label} search
          </button>
        )}
      />
    );
    render(
      <>
        <Search from={load} />
        <Search from={() => load()} />
      </>,
    );
    expect(await screen.findAllByText('Retry search')).toHaveLength(2);
    expect(offered()).toEqual([]);
    // It was only away, and comes back as another version.
    updated = true;
    await pass(60_000);
    expect(offered()).toHaveLength(1);
    expect(screen.getAllByText('Reload Station search')).toHaveLength(2);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    offered()[0]?.actions?.[0]?.onClick();
    expect(reload).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});

describe('what the person is doing while a part comes back', () => {
  function Greedy({ modal = false }: { modal?: boolean }) {
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => field.current?.focus(), []);
    const input = <input ref={field} aria-label="Search the inbox" />;
    return modal ? (
      <div role="dialog" aria-modal="true">
        {input}
      </div>
    ) : (
      input
    );
  }

  async function typeThenRecover(view: ComponentType<object>) {
    const inbox = chunk('inbox', view);
    render(
      <>
        <textarea aria-label="Message" />
        <Failed name="inbox" load={inbox.load} />
      </>,
    );
    await failure('inbox');
    const message = screen.getByLabelText<HTMLTextAreaElement>('Message');
    message.focus();
    fireEvent.change(message, { target: { value: 'Half a thought' } });
    message.setSelectionRange(4, 4);
    inbox.state.up = true;
    await recover();
    const search = await screen.findByLabelText('Search the inbox');
    return { message, search };
  }

  test('keeps the cursor and the text when the part focuses itself', async () => {
    const { message } = await typeThenRecover(Greedy);
    expect(document.activeElement).toBe(message);
    expect(message.value).toBe('Half a thought');
    expect(message.selectionStart).toBe(4);
  });

  test('lets a modal take the focus it needs', async () => {
    const { search } = await typeThenRecover(() => <Greedy modal />);
    expect(document.activeElement).toBe(search);
  });

  test('never holds focus against the person', async () => {
    const { message, search } = await typeThenRecover(() => (
      <input aria-label="Search the inbox" />
    ));
    expect(document.activeElement).toBe(message);
    fireEvent.pointerDown(search);
    search.focus();
    expect(document.activeElement).toBe(search);
  });
});
