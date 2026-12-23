/** @vitest-environment jsdom */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readCardSizes, writeCardSizes } from '../home-chart-sizes';

const A = 'http://a.test';
const SHORT = { charts: [], needs: 0 };

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('what Home’s cards held last time', () => {
  test('is kept for each Station', () => {
    writeCardSizes(A, { charts: ['tasks', 'tokens'], needs: 4 });
    expect(readCardSizes(A)).toEqual({ charts: ['tokens', 'tasks'], needs: 4 });
    expect(readCardSizes('http://b.test')).toEqual(SHORT);
    expect(readCardSizes(undefined)).toEqual(SHORT);
  });

  test.each(['{', 'null', '3', '{"charts":"tokens","needs":99}'])(
    'starts short on a record it cannot use: %s',
    (stored) => {
      writeCardSizes(A, { charts: ['tokens'], needs: 1 });
      localStorage.setItem(localStorage.key(0)!, stored);
      expect(readCardSizes(A)).toEqual(SHORT);
    },
  );

  test('a browser that refuses storage leaves every card short', () => {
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
