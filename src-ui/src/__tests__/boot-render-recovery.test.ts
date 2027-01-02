/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * boot.ts shows "Station could not finish loading" when the app cannot
 * start. For a themed person main.tsx renders only after the color-theme
 * stylesheet settles, so a render that throws then happens after the module
 * loaded: boot.ts must still reach the recovery, not leave the splash up over
 * an unhandled rejection. The real boot.ts runs here; main.tsx is replaced by
 * its exported `rendered` contract.
 */

const outcome = vi.hoisted(() => ({
  rendered: Promise.resolve(),
  asked: () => {},
  /** Asked before the app itself: what is thrown here did not arrive. */
  styles: async (): Promise<unknown> => undefined,
}));
vi.mock('../main', () => ({
  get rendered() {
    outcome.asked();
    return outcome.rendered;
  },
}));
vi.mock('../lib/startup-styles', () => ({
  restoreStartupStyles: () => outcome.styles(),
}));
vi.mock('../lib/startup-presentation', () => ({
  dismissInitialStartup: vi.fn(),
}));
vi.mock('../platform/native/startupPresentation', () => ({
  observeInitialStartupVisibility: vi.fn(),
}));

async function boot(): Promise<void> {
  vi.resetModules();
  await import('../boot');
  // Let the import, `rendered` and the catch handler settle.
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

describe('boot render recovery', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"><div id="splash"></div></div>';
  });

  test('a render that throws after the color-theme wait shows the recovery', async () => {
    outcome.rendered = Promise.reject(new Error('render threw'));
    outcome.rendered.catch(() => {});
    await boot();
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.getAttribute('aria-label')).toBe('Station could not start');
    expect(alert?.textContent).toContain('Station could not finish loading.');
    expect(document.getElementById('splash')).toBeNull();
  });

  test('a render that succeeds leaves the page to the app', async () => {
    outcome.rendered = Promise.resolve();
    await boot();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.getElementById('splash')).not.toBeNull();
  });
});

describe('a file that stays away', () => {
  const COULD_NOT = 'Station could not finish loading.';
  const UPDATED = 'Station was updated. Reload to go on.';
  const missing = (mark: string) => async () => {
    throw Object.assign(new Error('no file'), { [mark]: true });
  };
  const asked = vi.fn(async (): Promise<unknown> => undefined);
  const reload = vi.fn();
  const rendered = vi.fn();
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const alert = () => document.querySelector('[role="alert"]')!;

  beforeEach(async () => {
    document.body.innerHTML = '<div id="root"><div id="splash"></div></div>';
    sessionStorage.clear();
    reload.mockClear();
    rendered.mockClear();
    outcome.asked = rendered;
    outcome.rendered = Promise.resolve();
    outcome.styles = asked.mockReset().mockImplementation(missing('refused'));
    vi.stubGlobal('location', { ...window.location, reload });
    vi.stubGlobal('fetch', async () => new Response('page'));
    vi.useFakeTimers();
    vi.resetModules();
    await import('../boot');
    await pass(100);
    expect(alert().textContent).toContain(COULD_NOT);
    asked.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('is looked for calmly behind the way out, and Station goes on by itself', async () => {
    const before = document.body.innerHTML;
    const button = document.querySelector('button')!;
    button.focus();
    await pass(4_000);
    expect(asked).not.toHaveBeenCalled();
    await pass(41_500);
    expect(asked).toHaveBeenCalledTimes(3);
    expect(document.body.innerHTML).toBe(before);
    expect(document.activeElement).toBe(button);

    asked.mockResolvedValue(undefined);
    window.dispatchEvent(new Event('online'));
    await pass(100);
    // The app is asked for, and its first render takes the screen's place.
    expect(rendered).toHaveBeenCalled();
    await pass(600_000);
    expect(asked).toHaveBeenCalledTimes(4);
    expect(reload).not.toHaveBeenCalled();
  });

  test('rests with a hidden page, and is looked for when it is seen again', async () => {
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    await pass(120_000);
    window.dispatchEvent(new Event('online'));
    await pass(100);
    expect(asked).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await pass(100);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  test('loads the page anew when a look finds an update', async () => {
    asked.mockImplementation(missing('gone'));
    await pass(5_100);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('says that Station was updated when the reloads are used up, and does not flicker', async () => {
    sessionStorage.setItem(
      'station-page-reloads',
      JSON.stringify({ count: 3, last: Date.now() }),
    );
    asked.mockImplementation(missing('gone'));
    await pass(5_100);
    expect(alert().textContent).toContain(UPDATED);
    const drawn = vi.fn();
    const watch = new MutationObserver(drawn);
    watch.observe(document.body, { childList: true, subtree: true });
    await pass(300_000);
    // The file is looked for all the time; only the reload waits.
    expect(asked.mock.calls.length).toBeGreaterThan(5);
    expect(reload).not.toHaveBeenCalled();
    expect(drawn).not.toHaveBeenCalled();
    watch.disconnect();
    await pass(330_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('is given up once its code has arrived and failed', async () => {
    asked.mockRejectedValue(new Error('broken code'));
    await pass(5_100);
    expect(alert().textContent).toContain(COULD_NOT);
    await pass(600_000);
    expect(asked).toHaveBeenCalledTimes(1);
  });
});
