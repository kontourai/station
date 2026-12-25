/**
 * @vitest-environment jsdom
 */

import { resolve } from 'node:path';
import { chromium, type Locator } from '@playwright/test';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

/**
 * The toast stack loads after the entry bundle (`main.tsx`). When its chunk
 * fails, the failure reads as the stack's own: "Couldn\'t load notifications.",
 * drawn above framed pages or where the toasts stand in an unframed workspace.
 * Retry imports again and the notices that waited in the eager store draw once.
 */
const chunk = vi.hoisted(() => ({ fail: true, gone: false, attempts: 0 }));
const notifications = vi.hoisted(
  () =>
    [
      {
        id: 'waited',
        message: 'Raised while the stack was unavailable',
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
      },
    ] as Array<Record<string, unknown>>,
);

// Reject the download, then let Retry load the real stack. The built UI
// test in tests/notifications.spec.ts covers the browser's failed URL cache.
vi.mock('../lib/retryableUiChunk', () => ({
  retryableUiChunk: (load: () => Promise<unknown>) => ({
    resetFailure: vi.fn(),
    async load() {
      chunk.attempts += 1;
      if (chunk.fail)
        throw Object.assign(
          new TypeError('Failed to fetch dynamically imported module'),
          chunk.gone ? { gone: true } : { lost: true },
        );
      return load();
    },
  }),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibility: () => ({ flags: new Set(), previewsLoading: false }),
}));
vi.mock('../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ToastContext')>()),
  useNotificationHistory: () => notifications,
  useToast: () => ({ dismissToast: vi.fn(), dismissAllToasts: vi.fn() }),
}));
vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({
    setProject: vi.fn(),
    setLayout: vi.fn(),
    navigate: vi.fn(),
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { Button } from '../components/Button';
import {
  failedLazyBoundaries,
  RECOVERY_WAITS_MS,
} from '../components/LazyBoundary';
import { LazyNotificationContainer } from '../components/notifications/LazyNotificationContainer';
import { PageCallout } from '../components/PageCallout';
import { recoverLazyBoundaries } from '../components/recoverLazyBoundaries';
import {
  claimApprovalThreads,
  OPEN_APPROVAL_QUEUE_EVENT,
} from '../components/status/approvalReveal';
import { publishStationReachability } from '../hooks/useOwnFailure';

afterEach(() => {
  cleanup();
  notifications[0].dismissed = false;
  chunk.fail = true;
  chunk.gone = false;
  chunk.attempts = 0;
});

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../components/chat-dock/ChatDockHeader.css',
  '../components/chat-dock/ChatWorkspaceHeader.css',
  '../components/LazyBoundary.css',
  '../components/PageCallout.css',
  '../components/notifications/LazyNotificationContainer.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

describe('a failed load of the toast stack', () => {
  // The first import compiles the whole stack, which on a busy machine takes
  // longer than a test waits. The tests are about Retry, not that.
  beforeAll(async () => {
    await import('../components/notifications/NotificationContainer');
  }, 120_000);

  test('dismissed history leaves the stack unloaded until a notice needs it', async () => {
    notifications[0].dismissed = true;
    const view = render(<LazyNotificationContainer />);
    await vi.dynamicImportSettled();
    expect(chunk.attempts).toBe(0);
    notifications[0].dismissed = false;
    view.rerender(<LazyNotificationContainer />);
    await screen.findByRole('alert');
    expect(chunk.attempts).toBeGreaterThan(0);
  });

  test('a chat can open its claimed approval while the stack is waiting for Retry', async () => {
    const release = claimApprovalThreads(['thread-7']);
    const original = notifications[0];
    notifications[0] = {
      ...original,
      type: 'tool-approval',
      sessionId: 'thread-7',
      approvalRequestId: 'req-7',
      actions: [],
    };
    try {
      render(<LazyNotificationContainer />);
      const retry = await screen.findByRole('button', { name: 'Retry' });
      fireEvent(window, new Event(OPEN_APPROVAL_QUEUE_EVENT));
      chunk.fail = false;
      fireEvent.click(retry);
      const trigger = await screen.findByRole('button', {
        name: '1 pending approval',
      });
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(trigger);
      expect(
        screen.queryByRole('button', { name: '1 pending approval' }),
      ).toBeNull();
      fireEvent(window, new Event(OPEN_APPROVAL_QUEUE_EVENT));
      expect(
        screen
          .getByRole('button', { name: '1 pending approval' })
          .getAttribute('aria-expanded'),
      ).toBe('true');
    } finally {
      cleanup();
      notifications[0] = original;
      release();
    }
  });

  test('an approval raised during an outage appears once Station is back, without a press', async () => {
    const original = notifications[0];
    notifications[0] = {
      ...original,
      type: 'tool-approval',
      sessionId: 'thread-9',
      approvalRequestId: 'req-9',
      actions: [],
    };
    act(() => publishStationReachability(false));
    try {
      render(<LazyNotificationContainer />);
      await waitFor(() => expect(failedLazyBoundaries.size).toBe(1));
      const approval = { name: '1 pending approval' };
      expect(screen.queryByRole('button', approval)).toBeNull();
      chunk.fail = false;
      await act(async () => {
        publishStationReachability(true);
        await recoverLazyBoundaries();
      });
      expect(await screen.findByRole('button', approval)).toBeTruthy();
      expect(screen.queryByText("Couldn't load notifications.")).toBeNull();
    } finally {
      act(() => publishStationReachability(true));
      cleanup();
      notifications[0] = original;
    }
  });

  test('stays quiet through an outage, and Close puts the message away until the queue is asked for', async () => {
    act(() => publishStationReachability(false));
    const view = render(<LazyNotificationContainer />);
    try {
      await waitFor(() => expect(failedLazyBoundaries.size).toBe(1));
      expect(screen.queryByRole('alert')).toBeNull();
      act(() => publishStationReachability(true));
      await screen.findByRole('alert');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('alert')).toBeNull();
      act(() => {
        window.dispatchEvent(new Event(OPEN_APPROVAL_QUEUE_EVENT));
      });
      expect(await screen.findByRole('alert')).toBeTruthy();
    } finally {
      act(() => publishStationReachability(true));
      view.unmount();
    }
  });

  test('the message goes by itself once the file is here, with the Station in reach all along', async () => {
    const view = render(<LazyNotificationContainer />);
    await screen.findByText("Couldn't load notifications.");
    chunk.fail = false;
    // Nobody announces that one lost file is back; the shared clock asks.
    await waitFor(
      () => {
        expect(screen.queryByText("Couldn't load notifications.")).toBeNull();
        expect(
          screen.getAllByText('Raised while the stack was unavailable'),
        ).toHaveLength(1);
      },
      { timeout: RECOVERY_WAITS_MS[0] + 5_000 },
    );
    view.unmount();
  });

  test('after an update it offers the reload, which is what brings the notices', async () => {
    chunk.gone = true;
    const view = render(<LazyNotificationContainer />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Station was updated since you opened it.',
    );
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    view.unmount();
  });

  test('is named for what failed, stands where the toasts stand, and Retry draws the waiting notices once', async () => {
    const view = render(<LazyNotificationContainer />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Couldn't load notifications.");
    expect(alert.textContent).not.toContain('this part of Station');
    expect(alert.dataset.lazySurface).toBe('notifications');
    // Nothing of the stack is drawn while it is unavailable.
    expect(
      screen.queryByText('Raised while the stack was unavailable'),
    ).toBeNull();

    chunk.fail = false;
    const before = chunk.attempts;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(
        screen.getAllByText('Raised while the stack was unavailable'),
      ).toHaveLength(1),
    );
    expect(chunk.attempts).toBeGreaterThan(before);
    expect(screen.queryByRole('alert')).toBeNull();
    view.unmount();
  });
});

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the failed toast stack row, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    test.each([390, 1440])(
      'keeps both Retry buttons reachable when Settings cannot save at %ipx',
      async (width) => {
        const view = render(
          <>
            <main className="app__main">
              <PageCallout
                calloutId="settings-save-error"
                tone="error"
                ariaLabel="Settings save error"
                role="alert"
                action={<Button variant="secondary">Retry</Button>}
              >
                Could not save settings. Check your connection and try again.
              </PageCallout>
              <input type="search" aria-label="Filter settings" />
            </main>
            <LazyNotificationContainer />
          </>,
        );
        await screen.findByText("Couldn't load notifications.");
        const page = await browser.newPage({
          viewport: { width, height: 844 },
          hasTouch: width === 390,
        });
        try {
          await page.setContent(`<!doctype html><style>${css}</style>
            <div id="root">
              ${view.container.innerHTML}
            </div>`);
          const save = page.getByRole('alert', { name: 'Settings save error' });
          const notices = page.getByRole('alert').filter({
            hasText: "Couldn't load notifications.",
          });
          const bottom = await notices.evaluate(
            (el) => el.getBoundingClientRect().bottom,
          );
          const top = await save.evaluate(
            (el) => el.getBoundingClientRect().top,
          );
          // It stands over the page and does not move it.
          expect(top).toBeLessThan(bottom);
          if (width === 390) {
            const workspace = page.locator('main');
            await workspace.evaluate((el) => el.setAttribute('inert', ''));
            expect(
              await page.locator('.lazy-boundary__error').isVisible(),
            ).toBe(false);
            await workspace.evaluate((el) => el.removeAttribute('inert'));
          }
          const press = async (control: Locator) => {
            if (width === 390) await control.tap({ timeout: 3000 });
            else await control.click({ timeout: 3000 });
          };
          for (const control of [
            save.getByRole('button', { name: 'Retry' }),
            page.getByRole('searchbox'),
            notices.getByRole('button', { name: 'Retry' }),
          ]) {
            await page.keyboard.press('Tab');
            expect(
              await control.evaluate((el) => el.matches(':focus-visible')),
            ).toBe(true);
          }
          await press(notices.getByRole('button', { name: 'Retry' }));
          await press(notices.getByRole('button', { name: 'Close' }));
          // The markup is static here, so take away what Close takes away.
          await notices.evaluate((el) => el.remove());
          await press(save.getByRole('button', { name: 'Retry' }));
        } finally {
          await page.close();
        }
      },
    );

    test.each([
      [390, 844, 'page-frame__header', 'is-maximized'],
      [1440, 900, 'project-frame__bar', 'is-maximized'],
      [390, 480, 'page-frame__header', 'is-maximized'],
      [390, 480, 'project-frame__bar', ''],
      [1440, 540, 'page-frame__header', 'is-maximized'],
    ] as const)(
      'clears Chat and the revealed %s×%s %s actions',
      async (width, height, frame, mode) => {
        const view = render(<LazyNotificationContainer />);
        await screen.findByRole('alert');
        const phone = width === 390;
        const page = await browser.newPage({
          viewport: { width, height },
          hasTouch: phone,
        });
        try {
          // The page behind Chat stays mounted. On short phones even the
          // half dock fills the screen and covers the toolbar.
          const header = `<div class="chat-workspace-header" ${phone ? 'data-mobile data-touch' : ''}>
            <button style="margin-inline-start:auto">More</button>
          </div>`;
          await page.setContent(`<!doctype html><style>${css}</style>
            <div id="root">
              <main class="app__main">
                <header class="app-toolbar"></header>
                <div class="${frame}" style="text-align:right"><button>Settings</button></div>
                <section class="chat-dock chat-dock--bottom ${mode}"
                  style="--chat-visual-viewport-top:0px;--chat-visual-viewport-height:100dvh;height:calc(100dvh - var(--app-toolbar-total-height))">
                  ${phone ? header : `<div class="chat-dock__header region-chrome is-maximized">${header}</div>`}
                  <div style="flex:1 1 auto;height:100%;min-height:0"></div>
                </section>
              </main>
              ${view.container.innerHTML}
            </div>`);
          const bar = page.locator('.chat-dock > :first-child');
          const alert = page.getByRole('alert');
          const gap =
            (await alert.evaluate((el) => el.getBoundingClientRect().top)) -
            (await bar.evaluate((el) => el.getBoundingClientRect().bottom));
          expect(gap).toBeGreaterThanOrEqual(0);
          expect(gap).toBeLessThanOrEqual(12);
          const activate = async (name: string) => {
            const control = page.getByRole('button', { name });
            if (phone) await control.tap({ timeout: 3000 });
            else await control.click({ timeout: 3000 });
          };
          await activate('More');
          await activate('Retry');
          await activate('Close');
          await alert.evaluate((el) => el.remove());
          await page.locator('.chat-dock').evaluate((el) => el.remove());
          await activate('Settings');
        } finally {
          await page.close();
        }
      },
    );

    test('stands over a page, framed or not, without moving it', async () => {
      const view = render(<LazyNotificationContainer />);
      await screen.findByRole('alert');
      const row = view.container.innerHTML;
      view.unmount();
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        // The app's root is a viewport-high flex column whose last child is the
        // stack's mount, so a row in the page flow would shrink the workspace.
        const html = (withRow: boolean) => `<!doctype html>
<html><head><style>${css}</style></head>
<body style="margin:0"><div id="root" style="display:flex;flex-direction:column;height:100dvh">
<main id="workspace" style="flex:1;min-height:0">workspace</main>${withRow ? row : ''}</div></body></html>`;
        const measure = async (withRow: boolean) => {
          await page.setContent(html(withRow));
          return page.evaluate(() => {
            const workspace = document
              .getElementById('workspace')!
              .getBoundingClientRect();
            const error = document.querySelector(
              '[data-lazy-surface="notifications"]',
            );
            const box = error?.getBoundingClientRect();
            return {
              workspaceHeight: workspace.height,
              position: error ? getComputedStyle(error).position : null,
              top: box?.top ?? null,
              right: box ? window.innerWidth - box.right : null,
              width: box?.width ?? null,
            };
          });
        };
        const without = await measure(false);
        const withIt = await measure(true);
        expect(without.workspaceHeight).toBe(900);
        expect(withIt.workspaceHeight).toBe(900);
        expect(withIt.position).toBe('fixed');
        expect(withIt.top).toBeGreaterThan(0);
        expect(withIt.top).toBeLessThan(120);
        expect(withIt.right).toBe(20);
        expect(withIt.width).toBeLessThanOrEqual(400);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('#workspace').evaluate((workspace) => {
          workspace.innerHTML =
            '<div class="page-frame__header"><h1>Automation</h1><button>Pause</button></div>';
        });
        const header = page.getByRole('heading', { name: 'Automation' });
        const alert = page.getByRole('alert');
        const top = () =>
          header.evaluate((el) => el.getBoundingClientRect().top);
        const withNotice = await top();
        expect(
          await alert.evaluate((el) => getComputedStyle(el).position),
        ).toBe('fixed');
        await alert.evaluate((el) => el.remove());
        expect(await top()).toBe(withNotice);
        await page
          .getByRole('button', { name: 'Pause' })
          .click({ timeout: 3000 });
      } finally {
        await page.close();
      }
    }, 120_000);
  },
);

test.skipIf(chromiumAvailable)(
  'failed toast stack row geometry — Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the failed ' +
        'toast stack row could not be measured. This is a missing ' +
        'precondition, not a passing check. Install it with ' +
        '`npm run install:playwright` and re-run.',
    );
  },
);
