// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { type ComponentType, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  failedLazyBoundaries,
  inItsPlace,
  inItsWindow,
  LazyBoundary,
  latePart,
  RECOVERY_WAITS_MS,
} from '../components/LazyBoundary';

type MenuProps = { name: string; onClose: () => void };

const itsWindow = inItsWindow<MenuProps>(({ name, onClose }) => ({
  title: name,
  closeLabel: 'Close models',
  onClose,
}));

type AtProps = { at: HTMLElement; onClose: () => void };

function Picker({ Menu }: { Menu: ComponentType<AtProps> }) {
  const [at, setAt] = useState<HTMLElement | null>(null);
  return (
    <>
      <button type="button" onClick={(event) => setAt(event.currentTarget)}>
        Pick a model
      </button>
      {at && <Menu at={at} onClose={() => setAt(null)} />}
    </>
  );
}

function menu() {
  const state = { up: false };
  const load = vi.fn(async () => {
    if (!state.up) throw new TypeError('Failed to fetch');
    return { default: ({ name }: MenuProps) => <div role="menu">{name}</div> };
  });
  return { state, load };
}

describe('a part inside something people are using', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    cleanup();
    expect(failedLazyBoundaries.size).toBe(0);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  test('leaves the box and what is typed in it alone while it is missing, then is simply there', async () => {
    const { state, load } = menu();
    const Menu = latePart(load);
    render(
      <form>
        <textarea aria-label="Message" />
        <Menu name="Files" onClose={() => {}} />
      </form>,
    );
    const box = screen.getByLabelText<HTMLTextAreaElement>('Message');
    fireEvent.change(box, { target: { value: 'Half a thought' } });
    box.focus();
    await wait(50);
    // Asked for once: a missing part does not start over on its own.
    await wait(2_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Message')).toBe(box);

    state.up = true;
    await wait(RECOVERY_WAITS_MS[0] + 100);
    expect(await screen.findByRole('menu')).toBeTruthy();
    expect(box.value).toBe('Half a thought');
    expect(document.activeElement).toBe(box);
  });

  test('answers a press at once, and opens by itself when it is here', async () => {
    const { state, load } = menu();
    const Menu = latePart(load, itsWindow);
    render(<Menu name="Models" onClose={() => {}} />);
    expect(
      await screen.findByText("Couldn't load this. Trying again."),
    ).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Models' })).toBeTruthy();
    state.up = true;
    await wait(RECOVERY_WAITS_MS[0] + 100);
    expect(await screen.findByRole('menu')).toBeTruthy();
    expect(screen.queryByText("Couldn't load this. Trying again.")).toBeNull();
  });

  test('does not open for somebody who has gone on', async () => {
    const { state, load } = menu();
    const close = vi.fn();
    const Menu = latePart(load, itsWindow);
    const view = render(<Menu name="Models" onClose={close} />);
    await screen.findByText("Couldn't load this. Trying again.");
    fireEvent.click(screen.getByRole('button', { name: 'Close models' }));
    expect(close).toHaveBeenCalledTimes(1);
    view.rerender(<p>Elsewhere</p>);
    state.up = true;
    load.mockClear();
    await wait(120_000);
    expect(load).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('says that Station was updated when the file is gone for good', async () => {
    const load = vi.fn(
      async (): Promise<{ default: (props: MenuProps) => null }> => {
        throw Object.assign(new TypeError('Failed to fetch'), { gone: true });
      },
    );
    const Menu = latePart(load, itsWindow);
    render(<Menu name="Models" onClose={() => {}} />);
    expect(
      await screen.findByText('Station was updated. Reload to go on.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
    await wait(120_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('offers the reload when the browser keeps refusing the file, and goes on asking', async () => {
    let up = false;
    const load = vi.fn(async () => {
      if (!up)
        throw Object.assign(new TypeError('Failed to fetch'), {
          lost: true,
          stuck: true,
        });
      return {
        default: ({ name }: MenuProps) => <div role="menu">{name}</div>,
      };
    });
    const Menu = latePart(load, itsWindow);
    // Somebody opened it, so Station does not reload by itself.
    fireEvent.pointerDown(document.body);
    render(<Menu name="Models" onClose={() => {}} />);
    expect(
      await screen.findByText("Couldn't load this. A reload brings it back."),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
    await wait(RECOVERY_WAITS_MS[0] + 100);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2), 20_000);
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
    up = true;
    await wait(RECOVERY_WAITS_MS[1] + 100);
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  test('gets the reload when the file turns out to be refused only later', async () => {
    let stuck = false;
    const load = vi.fn(
      async (): Promise<{ default: (props: MenuProps) => null }> => {
        throw Object.assign(new TypeError('Failed to fetch'), {
          lost: true,
          stuck,
        });
      },
    );
    const Menu = latePart(load, itsWindow);
    fireEvent.pointerDown(document.body);
    const view = render(<Menu name="Models" onClose={() => {}} />);
    await screen.findByText("Couldn't load this. Trying again.");
    stuck = true;
    await wait(RECOVERY_WAITS_MS[0] + 100);
    expect(
      await screen.findByRole('button', { name: 'Reload Station' }),
    ).toBeTruthy();
    view.unmount();
  });

  test('waits a moment before a window that only says it is loading', async () => {
    const Menu = latePart<(props: MenuProps) => null>(
      () => new Promise(() => {}),
      itsWindow,
    );
    render(<Menu name="Models" onClose={() => {}} />);
    await wait(300);
    expect(screen.queryByRole('dialog')).toBeNull();
    await wait(200);
    expect(screen.getByRole('dialog', { name: 'Models' })).toBeTruthy();
    expect(screen.getByLabelText('Loading')).toBeTruthy();
  });

  test('opens at its button and gives the focus back when closed', async () => {
    const { load } = menu();
    const Menu = latePart(
      load as unknown as () => Promise<{ default: (props: AtProps) => null }>,
      inItsWindow<AtProps>(({ at, onClose }) => ({
        title: 'Model',
        closeLabel: 'Close model list',
        anchor: at,
        onClose,
      })),
    );
    render(<Picker Menu={Menu} />);
    const button = screen.getByRole('button', { name: 'Pick a model' });
    button.focus();
    fireEvent.click(button);
    expect(
      await screen.findByText("Couldn't load this. Trying again."),
    ).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Model' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close model list' }));
    await wait(50);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  test('draws nothing while its window is closed', async () => {
    const { load } = menu();
    const Drafts = latePart(
      load as unknown as () => Promise<{
        default: (props: { open: boolean }) => null;
      }>,
      inItsWindow<{ open: boolean }>(({ open }) =>
        open ? { title: 'Drafts', onClose: () => {} } : null,
      ),
    );
    const view = render(<Drafts open={false} />);
    await wait(1_000);
    expect(view.container.innerHTML).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(<Drafts open />);
    expect(screen.getByRole('dialog', { name: 'Drafts' })).toBeTruthy();
  });

  test('says by name what is missing in its place, and leaves the page around it', async () => {
    const { state, load } = menu();
    const Panel = latePart(load, inItsPlace('Task files', <p>Placeholder</p>));
    render(
      <>
        <h1>Ship it</h1>
        <Panel name="Files" onClose={() => {}} />
      </>,
    );
    expect(screen.getByText('Placeholder')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't load Task files.",
    );
    expect(screen.getByRole('heading', { name: 'Ship it' })).toBeTruthy();
    state.up = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('menu')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('answers a press in the window a boundary opens, closed the way its part closes', async () => {
    const { state, load } = menu();
    const close = vi.fn();
    render(
      <LazyBoundary
        load={load}
        componentProps={{ name: 'Shortcuts', onClose: close }}
        opens={{ title: 'Keyboard shortcuts', closeLabel: 'Close shortcuts' }}
      />,
    );
    expect(
      await screen.findByText("Couldn't load this. Trying again."),
    ).toBeTruthy();
    expect(
      screen.getByRole('dialog', { name: 'Keyboard shortcuts' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close shortcuts' }));
    expect(close).toHaveBeenCalledTimes(1);
    state.up = true;
    await wait(RECOVERY_WAITS_MS[0] + 100);
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  test('shows nothing for a quiet part or a closed window, and brings both back', async () => {
    const { state, load } = menu();
    const other = menu();
    other.state.up = false;
    const view = render(
      <>
        <LazyBoundary
          load={load}
          componentProps={{ name: 'Badge', onClose: () => {} }}
          quiet
        />
        <LazyBoundary
          load={other.load}
          componentProps={{ name: 'Dialog', onClose: () => {} }}
          opens={null}
        />
      </>,
    );
    await wait(1_000);
    expect(view.container.innerHTML).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
    state.up = true;
    other.state.up = true;
    await wait(RECOVERY_WAITS_MS[0] + 100);
    await screen.findByText('Badge');
    expect(screen.getAllByRole('menu')).toHaveLength(2);
  });

  test('offers Retry when the part is here but failed, as nothing asks again', async () => {
    const state = { broken: true };
    const load = vi.fn(async () => ({
      default: ({ name }: MenuProps) => {
        if (state.broken) throw new Error('No models');
        return <div role="menu">{name}</div>;
      },
    }));
    const Menu = latePart(load, itsWindow);
    render(<Menu name="Models" onClose={() => {}} />);
    expect(await screen.findByText("Couldn't open this.")).toBeTruthy();
    expect(screen.queryByText("Couldn't load this. Trying again.")).toBeNull();
    state.broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('menu')).toBeTruthy();
  });
});
