/** @vitest-environment jsdom */
import { expect, test } from 'vitest';
import { deriveDockSlotGeometry } from '../dock-slot-geometry';

const closed = {
  placement: 'bottom',
  isOpen: false,
  height: 320,
  width: 400,
} as const;

test('a closed bottom panel takes the room of its bar, and none without one', () => {
  expect(deriveDockSlotGeometry(closed).size).toBe(38);
  expect(deriveDockSlotGeometry({ ...closed, hasClosedBar: false }).size).toBe(
    0,
  );
  // Open, or being dragged open, it takes its own height either way.
  expect(
    deriveDockSlotGeometry({ ...closed, isOpen: true, hasClosedBar: false })
      .size,
  ).toBe(320);
  expect(
    deriveDockSlotGeometry({
      ...closed,
      hasClosedBar: false,
      liveDragHeight: 120,
    }).size,
  ).toBe(120);
});
