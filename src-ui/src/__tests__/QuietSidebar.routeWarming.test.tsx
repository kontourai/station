/**
 * @vitest-environment jsdom
 *
 * The sidebar starts its destinations' pages before they are pressed: each
 * row on a pointer or focus arriving, and every destination in an idle period
 * once Home has painted its composer (never before, which would spend the
 * cold Home first-paint budget), or right away off Home.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { preloadRoute, warmDestinations } = vi.hoisted(() => ({
  preloadRoute: vi.fn(async (_path: string) => {}),
  warmDestinations: vi.fn(),
}));
vi.mock('../app-shell/route-preload', () => ({
  preloadRoute,
  warmDestinations,
}));

import { markHomeStartPainted } from '../app-shell/after-home-paint';
import QuietSidebarPart from '../components/project-sidebar/QuietSidebar';

let idle: IdleRequestCallback[] = [];
async function runIdle() {
  await act(async () => {
    for (const callback of idle.splice(0))
      callback({ didTimeout: false, timeRemaining: () => 50 });
  });
}

function renderPlaces(activePath: string) {
  return render(
    <QuietSidebarPart
      part="places"
      collapsed={false}
      isMobile={false}
      navigate={() => {}}
      activePath={activePath}
    />,
  );
}

// `markHomeStartPainted` holds for the page's life, so the tests run in
// order: off Home and Home before its paint first, then the paint.
describe('the quiet sidebar warms its destinations', () => {
  beforeEach(() => {
    idle = [];
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) =>
      idle.push(callback),
    );
    vi.stubGlobal('cancelIdleCallback', () => {});
    preloadRoute.mockClear();
    warmDestinations.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test('off Home, in the next idle period', async () => {
    renderPlaces('/settings');
    expect(warmDestinations).not.toHaveBeenCalled();
    await runIdle();
    await vi.waitFor(() => expect(warmDestinations).toHaveBeenCalledTimes(1));
  });

  test('on Home, not until the composer has painted', async () => {
    renderPlaces('/');
    await runIdle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warmDestinations).not.toHaveBeenCalled();

    act(() => markHomeStartPainted());
    expect(warmDestinations).not.toHaveBeenCalled();
    await runIdle();
    await vi.waitFor(() => expect(warmDestinations).toHaveBeenCalledTimes(1));
  });

  test('a pointer or focus on a row starts that page', async () => {
    renderPlaces('/');
    const row = screen.getByRole('button', { name: 'Automations' });
    fireEvent.pointerEnter(row);
    await vi.waitFor(() =>
      expect(preloadRoute).toHaveBeenCalledWith('/automations'),
    );
    preloadRoute.mockClear();
    fireEvent.focus(row);
    await vi.waitFor(() =>
      expect(preloadRoute).toHaveBeenCalledWith('/automations'),
    );
  });
});
