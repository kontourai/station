/** @vitest-environment jsdom */
import { expect, test } from 'vitest';
import { deriveDockSlotGeometry } from '../dock-slot-geometry';

const closed = {
  placement: 'bottom',
  isOpen: false,
  closedSize: 54,
  height: 320,
  width: 400,
} as const;

test('a closed bottom panel takes the room of its bar, and none without one', () => {
  expect(deriveDockSlotGeometry(closed).size).toBe(54);
  expect(deriveDockSlotGeometry({ ...closed, closedSize: 0 }).size).toBe(0);
  // Open, or being dragged open, it takes its own height either way.
  expect(
    deriveDockSlotGeometry({ ...closed, isOpen: true, closedSize: 0 }).size,
  ).toBe(320);
  expect(
    deriveDockSlotGeometry({
      ...closed,
      closedSize: 0,
      liveDragHeight: 120,
    }).size,
  ).toBe(120);
});
