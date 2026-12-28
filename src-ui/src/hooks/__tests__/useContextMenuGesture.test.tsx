// @vitest-environment jsdom

/**
 * What the finger that completed a hold may still do before it lifts: nothing.
 * The platform's own long press, and the click of the lift, land on whatever
 * is under the finger by then.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useContextMenuGesture } from '../useContextMenuGesture';

const opened = vi.fn<(name: string) => void>();
const pressed = vi.fn<(name: string) => void>();

function Item({ name, onOpen }: { name: string; onOpen?: () => boolean }) {
  const gesture = useContextMenuGesture({
    onOpen: () => {
      opened(name);
      return onOpen?.() ?? true;
    },
  });
  return (
    <button type="button" {...gesture} onClick={() => pressed(name)}>
      {name}
    </button>
  );
}

/** A list whose first item leaves once it is held, as a replaced row does. */
function List({ replaced = false }: { replaced?: boolean }) {
  const [held, setHeld] = useState(false);
  return (
    <>
      {!(replaced && held) && (
        <Item
          name="held"
          onOpen={() => {
            setHeld(true);
            return true;
          }}
        />
      )}
      <Item name="neighbour" />
    </>
  );
}

const item = (name: string) => screen.getByRole('button', { name });
const finger = (target: Element, isPrimary = true) =>
  fireEvent(
    target,
    new PointerEvent('pointerdown', {
      bubbles: true,
      pointerType: 'touch',
      isPrimary,
    }),
  );
const lift = (target: Element) =>
  fireEvent.pointerUp(target, { pointerType: 'touch' });
const hold = () => {
  finger(item('held'));
  vi.advanceTimersByTime(500);
  expect(opened.mock.calls).toEqual([['held']]);
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  // No guard may outlive its test.
  fireEvent.keyDown(document.body);
  cleanup();
  opened.mockClear();
  pressed.mockClear();
  vi.useRealTimers();
});

it("gives the platform's long press to the held item, not the one now under the finger", () => {
  render(<List />);
  hold();
  expect(fireEvent.contextMenu(item('neighbour'), { clientX: 5 })).toBe(false);
  expect(opened.mock.calls).toEqual([['held'], ['held']]);
});

it.each([false, true])(
  'swallows the click of the lift wherever it lands (held item replaced: %s)',
  (replaced) => {
    render(<List replaced={replaced} />);
    hold();
    lift(item('neighbour'));
    fireEvent.click(item('neighbour'));
    expect(pressed).not.toHaveBeenCalled();
    // Only that one click: the next is the person's.
    fireEvent.click(item('neighbour'));
    expect(pressed.mock.calls).toEqual([['neighbour']]);
  },
);

it('keeps guarding however long the finger stays down', () => {
  render(<List />);
  hold();
  vi.advanceTimersByTime(5_000);
  lift(item('neighbour'));
  fireEvent.click(item('neighbour'));
  expect(pressed).not.toHaveBeenCalled();
});

it('is not ended by a second finger beside the one that holds', () => {
  render(<List />);
  hold();
  finger(item('neighbour'), false);
  fireEvent.click(item('neighbour'));
  expect(pressed).not.toHaveBeenCalled();
});

it('guards only the first primary mousedown after the holding finger lifts', () => {
  render(<List />);
  hold();
  const target = item('neighbour');
  fireEvent.pointerUp(target, { pointerType: 'touch', pointerId: 2 });
  expect(fireEvent.mouseDown(target)).toBe(true);
  lift(item('held'));
  expect(fireEvent.mouseDown(target, { button: 2 })).toBe(true);
  expect(fireEvent.mouseDown(target)).toBe(false);
  expect(fireEvent.mouseDown(target)).toBe(true);
  expect(fireEvent.click(target)).toBe(false);
});

it('leaves a real mouse press alone even immediately after a hold', () => {
  render(<List />);
  hold();
  lift(item('held'));
  const target = item('neighbour');
  fireEvent.pointerDown(target, { pointerType: 'mouse', isPrimary: true });
  expect(fireEvent.mouseDown(target)).toBe(true);
  fireEvent.pointerUp(target, { pointerType: 'mouse' });
  fireEvent.mouseUp(target);
  fireEvent.click(target);
  expect(pressed.mock.calls).toEqual([['neighbour']]);
});

it('does not guard a mousedown after pointer cancellation', () => {
  render(<List />);
  hold();
  fireEvent.pointerCancel(item('held'), { pointerType: 'touch' });
  expect(fireEvent.mouseDown(item('neighbour'))).toBe(true);
});

it('guards the lift when the platform opens the menu before the timer', () => {
  render(<List />);
  const target = item('held');
  finger(target);
  fireEvent.contextMenu(target);
  lift(target);
  expect(opened.mock.calls).toEqual([['held']]);
  expect(fireEvent.mouseDown(item('neighbour'))).toBe(false);
});

it('leaves the lift alone when there was no menu to open', () => {
  render(<Item name="Unavailable" onOpen={() => false} />);
  const target = item('Unavailable');
  finger(target);
  vi.advanceTimersByTime(500);
  lift(target);
  expect(fireEvent.mouseDown(target)).toBe(true);
  expect(fireEvent.click(target)).toBe(true);
});

it.each([
  ['a new press', () => finger(item('neighbour'))],
  ['a key', () => fireEvent.keyDown(item('neighbour'), { key: 'Enter' })],
  ['a moment without a click', () => vi.advanceTimersByTime(700)],
])('ends with %s, so the next click is the person’s', (_, next) => {
  render(<List />);
  hold();
  lift(item('held'));
  next();
  fireEvent.click(item('neighbour'));
  expect(pressed.mock.calls).toEqual([['neighbour']]);
});
