// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RequestsTogether, useWaitsForOthers } from '../requests-together';
import { STILL_MS, useStillBeforeAllow } from '../still-before-allow';

/** jsdom lays nothing out: each button says itself where it stands. */
const place = { allow: 100, deny: 100 };
const allowed = vi.fn();
const denied = vi.fn();

function List({ above }: { above: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useStillBeforeAllow(ref);
  return (
    <div ref={ref}>
      <p>{above}</p>
      <button type="button" data-allows="" data-at="allow" onClick={allowed}>
        Allow once
      </button>
      <button type="button" data-at="deny" onClick={denied}>
        Deny
      </button>
    </div>
  );
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'performance',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ],
  });
  Object.assign(place, { allow: 100, deny: 100 });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      const at = this.dataset.at as keyof typeof place | undefined;
      return new DOMRect(0, at ? place[at] : 0, 80, 32);
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  allowed.mockClear();
  denied.mockClear();
});

const allow = () => screen.getByRole('button', { name: 'Allow once' });
const press = (button: HTMLElement) => {
  fireEvent.pointerDown(button);
  fireEvent.click(button);
};
const settle = () => act(() => vi.advanceTimersByTimeAsync(STILL_MS + 1));

async function moved() {
  const view = render(<List above="one line" />);
  await settle();
  expect(allow().hasAttribute('aria-disabled')).toBe(false);
  Object.assign(place, { allow: 160, deny: 160 });
  view.rerender(<List above="a command of four lines" />);
  return view;
}

test('a press right after a move above allows nothing, and works once it is still', async () => {
  await moved();
  press(allow());
  expect(allowed).not.toHaveBeenCalled();
  expect(allow().getAttribute('aria-disabled')).toBe('true');

  await settle();
  // The early press was not remembered.
  expect(allowed).not.toHaveBeenCalled();
  expect(allow().hasAttribute('aria-disabled')).toBe(false);
  press(allow());
  expect(allowed).toHaveBeenCalledOnce();
});

test('Deny stays open while an allow is shut', async () => {
  await moved();
  press(screen.getByRole('button', { name: 'Deny' }));
  expect(denied).toHaveBeenCalledOnce();
});

test('a press that began too early counts for nothing, however long it is held', async () => {
  await moved();
  fireEvent.pointerDown(allow());
  await settle();
  fireEvent.click(allow());
  expect(allowed).not.toHaveBeenCalled();
});

test('what changes without moving the button shuts nothing', async () => {
  const view = render(<List above="one" />);
  await settle();
  view.rerender(<List above="two" />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  press(allow());
  expect(allowed).toHaveBeenCalledOnce();
});

test('a sheet that slides in is followed to its end, and shuts nothing later', async () => {
  const view = render(<List above="one" />);
  for (const at of [90, 70, 40]) {
    await act(() => vi.advanceTimersByTimeAsync(50));
    // Nothing in the list changes while the whole of it moves.
    place.allow = at;
  }
  await act(() => vi.advanceTimersByTimeAsync(50));
  press(allow());
  expect(allowed).not.toHaveBeenCalled();
  await settle();
  // Something else changes much later: the old move is not found again.
  view.rerender(<List above="two" />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  press(allow());
  expect(allowed).toHaveBeenCalledOnce();
});

function Request({ name, loading }: { name: string; loading: boolean }) {
  const waits = useWaitsForOthers(loading);
  return <p>{loading || waits ? `${name} waits` : name}</p>;
}
const requests = (first: boolean, second: boolean) => (
  <RequestsTogether>
    <Request name="first" loading={first} />
    <Request name="second" loading={second} />
  </RequestsTogether>
);

test('requests of one list appear together, and one that is shown stays', () => {
  const view = render(requests(true, true));
  view.rerender(requests(false, true));
  expect(screen.getByText('first waits')).toBeTruthy();
  view.rerender(requests(false, false));
  expect(screen.getByText('first')).toBeTruthy();
  expect(screen.getByText('second')).toBeTruthy();
  view.rerender(requests(false, true));
  expect(screen.getByText('first')).toBeTruthy();
});

test('a request that takes long holds the others back for a moment only', async () => {
  const view = render(requests(true, true));
  view.rerender(requests(false, true));
  await act(() => vi.advanceTimersByTimeAsync(1_201));
  expect(screen.getByText('first')).toBeTruthy();
  expect(screen.getByText('second waits')).toBeTruthy();
});
