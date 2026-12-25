/**
 * @vitest-environment jsdom
 *
 * The sidebar starts its destinations' pages before they are pressed: every
 * destination in an idle period once Home has painted its composer (never before, which would spend the
 * cold Home first-paint budget), or right away off Home.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { warmDestinations } = vi.hoisted(() => ({
  warmDestinations: vi.fn(),
}));
vi.mock('../app-shell/route-preload', () => ({ warmDestinations }));
// The footer's own controls are not under test.
vi.mock('../components/updates/UpdatesControl', () => ({
  UpdatesControl: () => null,
}));
vi.mock('../components/project-sidebar/SidebarAccountControl', () => ({
  SidebarAccountControl: () => null,
}));
vi.mock('../views/customize/useSidebarPins', () => ({
  useSidebarPins: () => ({ pinned: [] }),
}));
vi.mock('../app-shell/AfterFirstView', () => ({ AfterFirstView: () => null }));

import { markHomeStartPainted } from '../app-shell/after-home-paint';
import QuietSidebarPart from '../components/project-sidebar/QuietSidebar';

let idle: IdleRequestCallback[] = [];
async function runIdle() {
  await act(async () => {
    for (const callback of idle.splice(0))
      callback({ didTimeout: false, timeRemaining: () => 50 });
  });
}

function renderFooter(activePath: string) {
  return render(
    <QuietSidebarPart
      part="footer"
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
    warmDestinations.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test('off Home, in the next idle period', async () => {
    renderFooter('/settings');
    expect(warmDestinations).not.toHaveBeenCalled();
    await runIdle();
    await vi.waitFor(() => expect(warmDestinations).toHaveBeenCalledTimes(1));
  });

  test('on Home, not until the composer has painted', async () => {
    renderFooter('/');
    await runIdle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warmDestinations).not.toHaveBeenCalled();

    act(() => markHomeStartPainted());
    expect(warmDestinations).not.toHaveBeenCalled();
    await runIdle();
    await vi.waitFor(() => expect(warmDestinations).toHaveBeenCalledTimes(1));
  });
});
