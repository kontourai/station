/**
 * @vitest-environment jsdom
 */

import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { preloadableLazy } from '../preloadable-lazy';

const View = () => <p>View</p>;

function renderFirstCommit(Component: React.ComponentType) {
  render(
    <Suspense fallback={<p>Pending</p>}>
      <Component />
    </Suspense>,
  );
  return screen.queryByText('Pending')
    ? 'pending'
    : screen.queryByText('View')
      ? 'view'
      : 'nothing';
}

describe('preloadableLazy', () => {
  afterEach(cleanup);

  test('renders without suspending once preloaded, loading the module once', async () => {
    const load = vi.fn(async () => ({ default: View }));
    const Lazy = preloadableLazy(load);
    await Lazy.preload();
    expect(renderFirstCommit(Lazy)).toBe('view');
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('suspends like React.lazy when nothing preloaded it', async () => {
    const Lazy = preloadableLazy(async () => ({ default: View }));
    expect(renderFirstCommit(Lazy)).toBe('pending');
    await screen.findByText('View');
  });

  test('forgets a failed preload, so the first render imports again', async () => {
    const load = vi
      .fn<() => Promise<{ default: typeof View }>>()
      .mockRejectedValueOnce(new Error('chunk 404'))
      .mockResolvedValue({ default: View });
    const Lazy = preloadableLazy(load);
    await expect(Lazy.preload()).rejects.toThrow('chunk 404');
    expect(renderFirstCommit(Lazy)).toBe('pending');
    await screen.findByText('View');
    expect(load).toHaveBeenCalledTimes(2);
  });
});
