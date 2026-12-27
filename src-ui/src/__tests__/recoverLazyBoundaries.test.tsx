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
  failedStylesheets,
  LazyBoundary,
} from '../components/LazyBoundary';
import { recoverLazyBoundaries } from '../components/recoverLazyBoundaries';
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
const recover = () => act(() => recoverLazyBoundaries());

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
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
      const remembered = retryableUiChunk('menu', menu.load, () => true);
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

describe('a stylesheet that did not download', () => {
  const HREF = '/assets/inbox-abcd1234.css';
  const sheets = () =>
    document.head.querySelectorAll<HTMLLinkElement>(`link[href="${HREF}"]`);
  /** What the build leaves behind when a surface's stylesheet fails. */
  function failedSheet() {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.setAttribute('href', HREF);
    document.head.append(link);
    link.dispatchEvent(new Event('error'));
    return link;
  }
  afterEach(() => {
    for (const link of sheets()) link.remove();
    failedStylesheets.clear();
  });

  test.each(['a reconnect', 'pressing Retry'])(
    'is fetched again before the surface draws, after %s',
    async (how) => {
      const inbox = chunk('inbox', () => <p>Inbox</p>);
      const first = failedSheet();
      expect(failedStylesheets.has(first)).toBe(true);
      const failing = render(<Failed name="inbox" load={inbox.load} />);
      await failure('inbox');
      expect(inbox.load).toHaveBeenCalledTimes(1);
      inbox.load.mockClear();

      inbox.state.up = true;
      let pass: Promise<void> | undefined;
      if (how === 'a reconnect') pass = recoverLazyBoundaries();
      else fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(sheets()[0]).not.toBe(first));
      expect(sheets()).toHaveLength(1);
      expect(inbox.load).not.toHaveBeenCalled();
      act(() => void sheets()[0]!.dispatchEvent(new Event('load')));
      expect(await screen.findByText('Inbox')).toBeTruthy();
      await act(async () => pass);
      expect(failedStylesheets.size).toBe(0);
      failing.unmount();
    },
  );

  test('redraws a part that already loaded while another lost its styles and Station is away', async () => {
    const settings = chunk('settings', () => <p>Settings</p>);
    settings.state.up = true;
    const first = render(<Failed name="settings" load={settings.load} />);
    expect(await screen.findByText('Settings')).toBeTruthy();
    first.unmount();

    // Another part's stylesheet fails, and nothing can be fetched any more.
    const missing = failedSheet();
    render(<Failed name="settings" load={settings.load} />);
    expect(await screen.findByText('Settings')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    // It did not go and ask for the other part's styles first.
    expect(sheets()[0]).toBe(missing);
  });

  test('leaves stylesheets that are not Station code alone', () => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.setAttribute('href', '/api/plugins/demo/style.css');
    document.head.append(link);
    link.dispatchEvent(new Event('error'));
    expect(failedStylesheets.size).toBe(0);
    link.remove();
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
