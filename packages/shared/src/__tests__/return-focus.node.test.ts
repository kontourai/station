/**
 * @vitest-environment node
 *
 * The focus helper is imported by code that can also run with no DOM (a
 * server render, a Node test). Each call returns safely there: nothing to
 * capture, nothing to restore, no frame to wait for.
 */
import { describe, expect, test } from 'vitest';
import {
  applyReturnFocus,
  captureReturnFocus,
  enterDismissLayer,
  restoreReturnFocus,
  tabStops,
} from '../return-focus';

describe('return-focus with no DOM', () => {
  test('capture, apply and restore do not throw and do nothing', () => {
    expect(typeof document).toBe('undefined');
    expect(captureReturnFocus()).toEqual([]);
    expect(() => applyReturnFocus([])).not.toThrow();
    expect(restoreReturnFocus([])).toBe(0);
    expect(tabStops(null)).toEqual([]);
  });

  test('dismiss layers need no DOM: only the newest is on top', () => {
    const outer = enterDismissLayer();
    const inner = enterDismissLayer();
    expect(outer.isTop()).toBe(false);
    expect(inner.isTop()).toBe(true);
    inner.leave();
    expect(outer.isTop()).toBe(true);
    outer.leave();
  });
});
