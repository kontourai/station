/** @vitest-environment jsdom */

import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  installVisualViewportInset,
  VISUAL_VIEWPORT_BOTTOM_INSET_VAR,
} from '../hooks/useMobileVisualViewport';

describe('installVisualViewportInset', () => {
  afterEach(() => {
    document.documentElement.style.removeProperty(
      VISUAL_VIEWPORT_BOTTOM_INSET_VAR,
    );
    vi.unstubAllGlobals();
  });

  /** A window whose visible viewport ends `inset` px above the layout bottom. */
  function windowWith(inset: number) {
    const listeners = new Map<string, Set<() => void>>();
    const on = (type: string, listener: () => void) => {
      const bucket = listeners.get(type) ?? new Set();
      bucket.add(listener);
      listeners.set(type, bucket);
    };
    const off = (type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener);
    };
    const target = {
      innerHeight: 844,
      document,
      visualViewport: {
        height: 844 - inset,
        offsetTop: 0,
        addEventListener: on,
        removeEventListener: off,
      },
      addEventListener: on,
      removeEventListener: off,
      // Synchronous, so the assertion reads a settled value.
      requestAnimationFrame: (callback: () => void) => {
        callback();
        return 1;
      },
      cancelAnimationFrame: () => undefined,
      listeners,
    };
    return target as unknown as Window & { listeners: typeof listeners };
  }

  test('publishes the inset on the document element, where any surface can read it', () => {
    const target = windowWith(320);
    const dispose = installVisualViewportInset(target);
    expect(
      document.documentElement.style.getPropertyValue(
        VISUAL_VIEWPORT_BOTTOM_INSET_VAR,
      ),
    ).toBe('320px');
    dispose();
  });

  test('republishes when the viewport changes, and stops when disposed', () => {
    const target = windowWith(0);
    const dispose = installVisualViewportInset(target);
    expect(
      document.documentElement.style.getPropertyValue(
        VISUAL_VIEWPORT_BOTTOM_INSET_VAR,
      ),
    ).toBe('0px');

    (
      target as never as { visualViewport: { height: number } }
    ).visualViewport.height = 500;
    for (const listener of target.listeners.get('resize') ?? []) listener();
    expect(
      document.documentElement.style.getPropertyValue(
        VISUAL_VIEWPORT_BOTTOM_INSET_VAR,
      ),
    ).toBe('344px');

    dispose();
    (
      target as never as { visualViewport: { height: number } }
    ).visualViewport.height = 844;
    for (const listener of target.listeners.get('resize') ?? []) listener();
    expect(
      document.documentElement.style.getPropertyValue(
        VISUAL_VIEWPORT_BOTTOM_INSET_VAR,
      ),
    ).toBe('344px');
  });
});
