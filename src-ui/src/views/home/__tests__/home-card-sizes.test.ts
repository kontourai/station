/** @vitest-environment jsdom */
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type HomeCardSizes,
  readCardSizes,
  writeCardSizes,
} from '../home-card-sizes';

const A = 'http://a.test';
const SHORT: HomeCardSizes = {
  charts: [],
  needs: 0,
  working: 0,
  finished: 0,
  projects: 0,
  loose: 0,
  elsewhere: 0,
  chats: 0,
  seenAt: 0,
};

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('what Home held last time', () => {
  test('is kept for each Station, a part at a time', () => {
    writeCardSizes(A, { charts: ['automations', 'tokens'] });
    writeCardSizes(A, { needs: 4, working: 2, finished: 6 });
    writeCardSizes(A, { projects: 3, loose: 1 });
    writeCardSizes(A, { elsewhere: 1, seenAt: 1_800_000_000_000 });
    expect(readCardSizes(A)).toEqual({
      charts: ['tokens', 'automations'],
      needs: 4,
      working: 2,
      finished: 6,
      projects: 3,
      loose: 1,
      elsewhere: 1,
      chats: 0,
      seenAt: 1_800_000_000_000,
    });
    expect(readCardSizes('http://b.test')).toEqual(SHORT);
    expect(readCardSizes(undefined)).toEqual(SHORT);
  });

  test('a record from before first chats were kept is not that of somebody new', () => {
    writeCardSizes(A, { projects: 1 });
    const key = localStorage.key(0)!;
    const { chats: _, ...old } = readCardSizes(A);
    localStorage.setItem(key, JSON.stringify({ ...old, seenAt: 1 }));
    expect(readCardSizes(A).chats).toBe(1);
    // What is written from then on keeps it.
    writeCardSizes(A, { needs: 2 });
    expect(readCardSizes(A)).toMatchObject({ chats: 1, needs: 2 });
  });

  test.each([
    '{',
    'null',
    '3',
    '{"charts":"tokens","needs":"99","projects":-1,"working":1e9}',
  ])('starts short on a record it cannot use: %s', (stored) => {
    writeCardSizes(A, { charts: ['tokens'], needs: 1 });
    localStorage.setItem(localStorage.key(0)!, stored);
    expect(readCardSizes(A)).toEqual(SHORT);
  });

  test('a browser that refuses storage leaves every part short', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => writeCardSizes(A, SHORT)).not.toThrow();
    expect(readCardSizes(A)).toEqual(SHORT);
  });
});
