/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, test } from 'vitest';
import {
  getRecentLayoutIds,
  trackRecentLayout,
} from '../hooks/useRecentLayouts';

beforeEach(() => {
  localStorage.clear();
});

describe('useRecentLayouts helpers', () => {
  test('tracks canonical IDs in most-recent-first order without duplicate IDs', () => {
    trackRecentLayout('builtin:coding');
    trackRecentLayout('plugin:review');
    trackRecentLayout('builtin:coding');

    expect(getRecentLayoutIds()).toEqual(['builtin:coding', 'plugin:review']);
  });

  test('keeps only a small bounded history', () => {
    for (const id of ['one', 'two', 'three', 'four', 'five', 'six']) {
      trackRecentLayout(id);
    }

    expect(getRecentLayoutIds()).toEqual([
      'six',
      'five',
      'four',
      'three',
      'two',
    ]);
  });

  test('recovers from malformed or invalid stored data', () => {
    localStorage.setItem('recentLayouts', '{not valid json');
    expect(getRecentLayoutIds()).toEqual([]);

    localStorage.setItem(
      'recentLayouts',
      JSON.stringify(['plugin:review', null, 'plugin:review', 4, '']),
    );
    expect(getRecentLayoutIds()).toEqual(['plugin:review']);
  });

  test('reading the recent layouts records nothing; only an explicit track does', () => {
    const trackedLayoutId = 'plugin:review';

    expect(getRecentLayoutIds()).toEqual([]);

    trackRecentLayout(trackedLayoutId);

    // Exactly the tracked id: had either read above recorded a layout, it
    // would sit behind this one.
    expect(getRecentLayoutIds()).toEqual([trackedLayoutId]);
  });
});
