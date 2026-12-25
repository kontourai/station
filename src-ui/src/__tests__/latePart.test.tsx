// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  failedLazyBoundaries,
  RECOVERY_WAITS_MS,
} from '../components/LazyBoundary';
import { latePart, PressedPartMissing } from '../components/latePart';

type MenuProps = { name: string; onClose: () => void };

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
        <Suspense fallback={null}>
          <Menu name="Files" onClose={() => {}} />
        </Suspense>
      </form>,
    );
    const box = screen.getByLabelText<HTMLTextAreaElement>('Message');
    fireEvent.change(box, { target: { value: 'Half a thought' } });
    box.focus();
    await wait(50);
    expect(load).toHaveBeenCalled();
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
    const Menu = latePart(load, ({ onClose }) => (
      <PressedPartMissing onClose={onClose} />
    ));
    render(
      <Suspense fallback={null}>
        <Menu name="Models" onClose={() => {}} />
      </Suspense>,
    );
    expect(
      await screen.findByText("Couldn't load this. Trying again."),
    ).toBeTruthy();
    state.up = true;
    await wait(RECOVERY_WAITS_MS[0] + 100);
    expect(await screen.findByRole('menu')).toBeTruthy();
    expect(screen.queryByText("Couldn't load this. Trying again.")).toBeNull();
  });

  test('does not open for somebody who has gone on', async () => {
    const { state, load } = menu();
    const close = vi.fn();
    const Menu = latePart(load, ({ onClose }) => (
      <PressedPartMissing onClose={onClose} />
    ));
    const view = render(
      <Suspense fallback={null}>
        <Menu name="Models" onClose={close} />
      </Suspense>,
    );
    await screen.findByText("Couldn't load this. Trying again.");
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(close).toHaveBeenCalledTimes(1);
    view.rerender(<p>Elsewhere</p>);
    state.up = true;
    load.mockClear();
    await wait(120_000);
    expect(load).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
