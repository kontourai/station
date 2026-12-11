/**
 * @vitest-environment jsdom
 *
 * archive#3513. Same gap `BannerHost.touch-target.test.tsx` (archive#3453)
 * closed, found again in this component: `index.css`'s global mobile
 * touch-target net is a DESCENDANT selector
 * (`:is([class*="__actions"], [class*="__footer"], [class*="__toolbar"],...)
 * > :is(button, a, .button, [role="button"])`), so it only reaches a control
 * that is a CHILD of one of those named wrappers. Two controls in this
 * component sit outside its reach:
 *
 * - `.notification-container__dismiss-all` (`NotificationContainer.tsx`) is a
 *   direct child of `.notification-container`, not of any `__actions`/
 *   `__footer`/`__toolbar` wrapper — its own declared `min-height: 36px`
 *   (`NotificationContainer.css`) is the only thing sizing it, at every
 *   viewport, with no mobile override anywhere in the file.
 * - `.toast-card__dismiss` sits inside `.toast-card__header`, not
 *   `.toast-card__actions` — the net cannot reach it either. It has its own
 *   44px override, but it used to live at `@media (max-width: 640px)`, a
 *   *different* breakpoint from the shell's `@media (max-width: 768px)`, so a
 *   viewport between 641px and 768px (and 915x412, the exact landscape-phone
 *   geometry archive#3453 measured) got the un-overridden 32x32 declaration.
 * Same check shape as `BannerHost.touch-target.test.tsx`: render the REAL
 * `NotificationContainer` (via `@testing-library/react`, jsdom) with a
 * fixture that exercises `.notification-container__dismiss-all` and every
 * `.toast-card` control (`.toast-card__dismiss`, `.toast-card__action`),
 * inject the resulting markup into a real Chromium
 * page carrying the REAL, unmodified source stylesheets (`index.css`'s
 * global net + `NotificationContainer.css`'s own rules, `@import`s fully
 * resolved), and enumerate EVERY `button, a` under `.notification-container`
 * as an exact, ordered class-name list.
 *
 * Approval coverage opens the real queue and measures Inspect alongside its
 * neighbouring decision and dismissal actions.
 *
 * PRECONDITION / RESOURCE CLASSIFICATION: identical to
 * `BannerHost.touch-target.test.tsx` — this launches a real Chromium via
 * `@playwright/test` (provisioned by `npm run install:playwright`, not
 * plain `npm ci`) and is listed in
 * `scripts/vitest-resource-manifest.mjs`'s `PROCESS_HEAVY_VITEST_FILES`.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { fireEvent, render, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  isWslHost,
  WSL_QUARANTINE_REASON,
} from '../../../../../scripts/lib/wsl-host-class.mjs';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import {
  measureTapAreas,
  tapAreaProblems,
} from '../../../../../tests/helpers/tap-areas';
import { MIN_TOUCH_TARGET_PX } from '../../../../../tests/helpers/touch-target';
import { NotificationContainer } from '../NotificationContainer';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../../');
const INDEX_CSS_PATH = resolve(HERE, '../../../index.css');
const NOTIFICATION_CSS_PATH = resolve(HERE, '../NotificationContainer.css');

function buildFixtureCss(): string {
  const css = `${resolveCssImports(INDEX_CSS_PATH)}\n${resolveCssImports(NOTIFICATION_CSS_PATH)}`;
  assertNoImportsSurvive(css);
  return css;
}

// Same mocking shape as `NotificationContainer.test.tsx`: the component reads
// three contexts this file has no reason to provide real instances of.
const dismissToast = vi.fn();
const dismissAllToasts = vi.fn();
let notifications: Array<Record<string, unknown>> = [];

vi.mock('../../../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../contexts/ToastContext')>()),
  useNotificationHistory: () => notifications,
  useToast: () => ({ dismissToast, dismissAllToasts }),
}));
vi.mock('../../../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'approval-geometry',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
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

/**
 * Three transient notifications: enough to cross the `>= 3` threshold that
 * renders `.notification-container__dismiss-all`, and enough to populate the
 * toast stack with more than one `.toast-card__dismiss`. The front card also
 * carries an action button so `.toast-card__action` is in the same audit —
 * it is already reached by the global net (a child of `.toast-card__actions`,
 * which matches `[class*="__actions"]`) and is included as a passing control,
 * not a suspected defect. The mid card uses the `conversationTitle` +
 * `onNavigate` shape of real turn-activity toasts, which makes
 * `NotificationContainer.tsx` render its primary “Open chat” action. Both
 * action buttons are children of `.toast-card__actions`, so the global
 * touch-target net reaches them; the exact control list below keeps that
 * caller shape covered as the component changes.
 */
function presentFixtureNotifications(showMenu: boolean): void {
  const now = Date.now();
  notifications = [
    {
      id: 'station-3513:front',
      message: 'Build finished',
      type: 'info',
      timestamp: now,
      dismissed: false,
      actions: [
        { label: 'Retry', variant: 'secondary', onClick: () => {} },
        ...(showMenu ? [{ label: 'Mute', onClick: () => {} }] : []),
      ],
    },
    {
      id: 'station-3513:mid',
      message: 'Dev Agent (Codex) finished',
      type: 'turn-activity',
      timestamp: now,
      dismissed: false,
      conversationTitle: 'Repo Chat',
      onNavigate: () => {},
    },
    {
      id: 'station-3513:back',
      message: 'A third notification',
      type: 'info',
      timestamp: now,
      dismissed: false,
    },
  ];
}

function renderFixtureMarkup(openApproval = false): string {
  const { container, unmount } = render(<NotificationContainer />);
  if (openApproval)
    fireEvent.click(
      within(container).getByRole('button', {
        name: '1 pending approval',
      }),
    );
  const markup = container.innerHTML;
  unmount();
  return markup;
}

function fixtureHtml(openApproval = false): string {
  const css = buildFixtureCss();
  const markup = renderFixtureMarkup(openApproval);
  return `<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <style>${css}</style>
  </head>
  <body>${markup}</body>
</html>`;
}

function buildFixtureHtml(showMenu = false): string {
  presentFixtureNotifications(showMenu);
  return fixtureHtml();
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

/**
 * archive#4177 INTERIM quarantine — WSL2 fleet-runner host class ONLY. With
 * archive#4170's provisioning live, this file's real-Chromium assertions executed on
 * the runner's Chromium for the first time ever and failed there while green
 * on macOS Chromium — the same never-green-baseline shape as the
 * verification-coordinator family (WSL2 Chromium rendering metrics; evidence
 * on archive#4177). On a WSL host the real-Chromium cases skip and the
 * sentinel below names the skip with the archive#4177 reason; the missing-Chromium
 * fail-loud sentinel keeps its behavior on ALL hosts. The open fix is WSL
 * compatibility, not this skip.
 */
const wslQuarantinedHost = isWslHost();

/**
 * Three viewports, each proving a different half of archive#3513:
 * - 390x844: an ordinary portrait phone, well under every breakpoint in play
 * `.notification-container__dismiss-all` has no breakpoint that helps it
 *   at all, so this alone is enough to catch that defect.
 * - 700x900 coarse: inside the 641-768px gap between the shell's 768px net
 *   and `.toast-card__dismiss`'s old 640px override — the case that made the
 *   two controls different defects, not the same one.
 * - 915x412 coarse: the exact landscape-phone geometry archive#3453 measured
 *   for the same class of defect.
 */
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 700, height: 900 },
  { width: 915, height: 412 },
] as const;

describe.skipIf(!chromiumAvailable || wslQuarantinedHost)(
  'NotificationContainer mobile touch targets (station#3513)',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;

    beforeAll(async () => {
      browser = await chromium.launch();
    });

    afterAll(async () => {
      await browser?.close();
    });

    test.each([1440, 390])(
      'toast links and View all have 44px hit areas at %ipx',
      async (width) => {
        const page = await browser.newPage({
          viewport: { width, height: width === 390 ? 844 : 900 },
          hasTouch: width === 390,
          reducedMotion: 'reduce',
        });
        try {
          await page.setContent(buildFixtureHtml(true));
          expect(
            await page
              .getByRole('button', { name: 'More actions' })
              .isVisible(),
          ).toBe(true);
          const taps = await measureTapAreas(
            page,
            '.toast-card__action--link, .notification-container__overflow .button--link',
          );
          expect(taps.targets.map((target) => target.name)).toEqual([
            '1 more notification · View all',
            'Retry',
            'Open chat',
          ]);
          expect(tapAreaProblems(taps, MIN_TOUCH_TARGET_PX)).toEqual([]);
        } finally {
          await page.close();
        }
      },
    );

    test.each([1440, 390])(
      'approval Inspect has an unobstructed 44px area and the time clears dismiss at %ipx',
      async (width) => {
        notifications = [
          {
            id: 'approval-geometry',
            type: 'tool-approval',
            message:
              'Read the generated report and compare its findings with the original request before making changes.',
            timestamp: Date.now(),
            dismissed: false,
            approvalReference: {
              threadId: 'fixture-chat',
              requestId: 'fixture-request',
              requestEventId: 'fixture-event',
            },
            actions: [
              { label: 'Allow once', variant: 'primary', onClick: vi.fn() },
              { label: 'Deny', variant: 'danger', onClick: vi.fn() },
            ],
          },
        ];
        const page = await browser.newPage({
          viewport: { width, height: width === 390 ? 844 : 900 },
          hasTouch: width === 390,
          reducedMotion: 'reduce',
        });
        try {
          await page.setContent(fixtureHtml(true));
          const taps = await measureTapAreas(
            page,
            '.toast-card--approval :is(.toast-card__action, .toast-card__dismiss)',
          );
          const inspect = taps.targets.find(
            (target) => target.name === 'Inspect',
          );
          if (!inspect) throw new Error('Expected the approval Inspect action');
          expect(taps.targets.map((target) => target.name)).toEqual([
            'Dismiss approval alert',
            'Inspect',
            'Allow once',
            'Deny',
          ]);
          expect(
            tapAreaProblems(
              { ...taps, targets: [inspect] },
              MIN_TOUCH_TARGET_PX,
            ),
          ).toEqual([]);
          const time = page.locator('.toast-card--approval time');
          expect(await time.textContent()).toBe('now');
          const timeBox = await time.boundingBox();
          const dismiss = await page
            .getByRole('button', { name: 'Dismiss approval alert' })
            .boundingBox();
          if (!timeBox || !dismiss)
            throw new Error('Expected the approval time and dismiss control');
          expect(timeBox.x + timeBox.width).toBeLessThanOrEqual(dismiss.x);
          const message = await page
            .locator('.toast-card--approval .toast-card__message')
            .boundingBox();
          if (!message) throw new Error('Expected the approval message');
          expect(dismiss.y).toBeLessThan(message.y);
        } finally {
          await page.close();
        }
      },
    );

    for (const viewport of VIEWPORTS) {
      // Named for what this fixture renders, not for the component: the
      // approval-queue trigger is a control NotificationContainer renders and
      // this file never measures (see the docblock). Claiming "every control"
      // in the name is the same defect one layer up from the one this file
      // exists to catch — a control outside the fixture's reach reads as
      // covered because the enumeration derives from the fixture.
      test(`every interactive control this fixture renders clears the touch-target floor at ${viewport.width}x${viewport.height} coarse`, async () => {
        const page = await browser.newPage({
          viewport,
          hasTouch: true,
          isMobile: true,
        });
        try {
          await page.setContent(buildFixtureHtml());
          const controls = page
            .locator('.notification-container')
            .locator('button, a');
          const count = await controls.count();
          const classNames: string[] = [];
          for (let i = 0; i < count; i += 1) {
            classNames.push(
              (await controls.nth(i).getAttribute('class')) ?? '',
            );
          }
          expect(
            await controls.evaluateAll((elements) =>
              elements.map(
                (element) =>
                  element.getAttribute('aria-label') ??
                  element.textContent?.trim(),
              ),
            ),
          ).toEqual([
            '1 more notification · View all',
            'Dismiss all',
            'Dismiss notification',
            'Retry',
            'Dismiss notification',
            'Open chat',
          ]);

          const failures: string[] = [];
          for (let i = 0; i < count; i += 1) {
            const control = controls.nth(i);
            const className = classNames[i] ?? '';
            const accessibleName =
              (await control.getAttribute('aria-label')) ??
              (await control.textContent())?.trim() ??
              '';
            const label = `<${await control.evaluate((el) => el.tagName.toLowerCase())} class="${className}"> "${accessibleName}"`;

            const box = await control.boundingBox();
            if (box === null) {
              failures.push(
                `${label}: not visible (boundingBox() returned null)`,
              );
              continue;
            }
            // The hit box: the drawn box, or the invisible `::before` that
            // carries the 44px floor (a ghost icon button draws smaller).
            const hit = await control.evaluate((element) => {
              const before = getComputedStyle(element, '::before');
              return {
                width: Number.parseFloat(before.width) || 0,
                height: Number.parseFloat(before.height) || 0,
              };
            });
            const hitHeight = Math.max(box.height, hit.height);
            const hitWidth = Math.max(box.width, hit.width);
            if (hitHeight < MIN_TOUCH_TARGET_PX) {
              failures.push(
                `${label}: height ${hitHeight}px < ${MIN_TOUCH_TARGET_PX}px floor`,
              );
            }
            if (hitWidth < MIN_TOUCH_TARGET_PX) {
              failures.push(
                `${label}: width ${hitWidth}px < ${MIN_TOUCH_TARGET_PX}px floor`,
              );
            }
          }

          expect(
            failures,
            `touch-target floor violation(s) at ${viewport.width}x${viewport.height}:\n${failures.join('\n')}`,
          ).toEqual([]);
        } finally {
          await page.close();
        }
      });
    }
  },
);

test.skipIf(chromiumAvailable)(
  'NotificationContainer mobile touch targets — Chromium not installed, cannot verify (station#3513)',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the ' +
        'NotificationContainer touch-target floor (station#3513) could not ' +
        'be checked — this is a missing precondition, not a passing check. ' +
        'Install it with `npm run install:playwright` and re-run.',
    );
  },
);

// Runs (and immediately self-skips, named) ONLY on a WSL host with Chromium
// installed — the one configuration where the real cases above were
// quarantined — so the runner's reporter shows WHY this file went quiet
// instead of a silent deselection. Everywhere else this sentinel is itself
// skipped at collection.
test.runIf(chromiumAvailable && wslQuarantinedHost)(
  'NotificationContainer mobile touch targets — quarantined on the WSL2 host class (station#4177)',
  (ctx) => {
    ctx.skip(WSL_QUARANTINE_REASON);
  },
);

/**
 * A warning or error toast must stand out from the transcript it floats
 * over, and a one-line toast must not carry the dismiss button's height as
 * empty space below its message. Measured on the real stylesheets in real
 * Chromium, at a phone width, in both themes.
 */
describe.skipIf(!chromiumAvailable || wslQuarantinedHost)(
  'NotificationContainer severity toasts (station#4266)',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;

    beforeAll(async () => {
      browser = await chromium.launch();
    });

    afterAll(async () => {
      await browser?.close();
    });

    function severityHtml(theme: 'dark' | 'light'): string {
      const now = Date.now();
      notifications = [
        {
          id: 'severity:info',
          message: 'Copied the link.',
          type: 'info',
          timestamp: now,
          dismissed: false,
        },
        {
          id: 'severity:warning',
          message: 'Project config was not loaded.',
          type: 'warning',
          timestamp: now,
          dismissed: false,
        },
      ];
      const { container, unmount } = render(<NotificationContainer />);
      const markup = container.innerHTML;
      unmount();
      return `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1.0" /><style>${buildFixtureCss()}</style></head><body>${markup}</body></html>`;
    }

    test('on a phone a short message keeps its one link on its own line, and the menu is a ghost icon with a 44px hit area', async () => {
      const now = Date.now();
      notifications = [
        {
          id: 'align:error',
          message: 'Nightly sync failed',
          type: 'error',
          timestamp: now,
          dismissed: false,
          actions: [
            { label: 'Runs', onClick: () => {} },
            { label: 'Mute', onClick: () => {} },
          ],
        },
      ];
      const { container, unmount } = render(<NotificationContainer />);
      const markup = container.innerHTML;
      unmount();
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      try {
        await page.setContent(
          `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1.0" /><style>${buildFixtureCss()}</style></head><body>${markup}</body></html>`,
        );
        const m = await page.evaluate(() => {
          const rect = (selector: string) =>
            (
              document.querySelector(selector) as HTMLElement
            ).getBoundingClientRect();
          const menu = document.querySelector(
            '.toast-card__more',
          ) as HTMLElement;
          const style = getComputedStyle(menu);
          const hit = getComputedStyle(menu, '::before');
          return {
            message: rect('.toast-card__message'),
            link: rect('.toast-card__action--link'),
            cardWidth: rect('[data-testid="toast-card"]').width,
            menuBorder: style.borderTopWidth,
            menuBackground: style.backgroundColor,
            menuHeight: menu.getBoundingClientRect().height,
            hitWidth: Number.parseFloat(hit.width),
            hitHeight: Number.parseFloat(hit.height),
            control: Number.parseFloat(
              getComputedStyle(document.documentElement).getPropertyValue(
                '--st-control-h-sm',
              ),
            ),
          };
        });
        // A message that fits keeps its link on its line, after the words; a
        // long one drops the actions under it (phone-shell-polish).
        expect(m.link.left).toBeGreaterThanOrEqual(m.message.right - 0.5);
        expect(
          Math.abs(
            (m.link.top + m.link.bottom) / 2 -
              (m.message.top + m.message.bottom) / 2,
          ),
        ).toBeLessThan(4);
        // Not stretched across the row: a link is as wide as its words.
        expect(m.link.width).toBeLessThan(m.cardWidth / 2);
        expect(m.menuBorder).toBe('0px');
        expect(m.menuBackground).toBe('rgba(0, 0, 0, 0)');
        expect(m.hitWidth).toBeGreaterThanOrEqual(44);
        expect(m.hitHeight).toBeGreaterThanOrEqual(44);
        // On a phone --st-control-h-sm is 32px: the drawn box is that, the hit area 44px.
        expect(m.menuHeight).toBe(m.control);
      } finally {
        await page.close();
      }
    });

    for (const theme of ['dark', 'light'] as const) {
      test(`a warning toast carries its tone on the icon alone and is tight at 390px (${theme})`, async () => {
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
        });
        try {
          await page.setContent(severityHtml(theme));
          const measured = await page.evaluate(() => {
            const card = (selector: string) => {
              const element = document.querySelector<HTMLElement>(selector)!;
              const message = element
                .querySelector('.toast-card__message')!
                .getBoundingClientRect();
              const style = getComputedStyle(element);
              return {
                background: style.backgroundImage + style.backgroundColor,
                border: `${style.borderTopWidth} ${style.borderTopColor}`,
                borderStart: style.borderInlineStartWidth,
                paddingBottom: Number.parseFloat(style.paddingBottom),
                belowMessage:
                  element.getBoundingClientRect().bottom - message.bottom,
              };
            };
            const icon = document.querySelector<HTMLElement>(
              '.toast-card--warning .toast-card__icon',
            );
            return {
              info: card('.toast-card:not(.toast-card--warning)'),
              warning: card('.toast-card--warning'),
              message: document.querySelector(
                '.toast-card--warning .toast-card__message',
              )?.textContent,
              iconName: icon?.getAttribute('aria-label'),
              iconColor: icon ? getComputedStyle(icon).color : undefined,
              iconHasMark: Boolean(icon?.querySelector('svg')),
              bodyColor: getComputedStyle(
                document.querySelector('.toast-card--warning')!,
              ).color,
            };
          });
          // Tone is the icon only: the card is the overlay surface, the same
          // fill and border as a plain toast's, with no tone stripe.
          expect(measured.warning.background).toBe(measured.info.background);
          expect(measured.warning.border).toBe(measured.info.border);
          expect(measured.warning.borderStart).toBe(measured.info.borderStart);
          // No word before the message; the icon is named and carries the tone.
          expect(measured.message).toBe('Project config was not loaded.');
          expect(measured.iconName).toBe('Warning');
          expect(measured.iconHasMark).toBe(true);
          expect(measured.iconColor).not.toBe(measured.bodyColor);
          // Tight: no more below a one-line message than the card's padding.
          for (const card of [measured.info, measured.warning]) {
            expect(card.belowMessage).toBeLessThanOrEqual(
              // The 44px dismiss target overhangs a ~20px line by a pixel or two.
              card.paddingBottom + 2,
            );
          }
        } finally {
          await page.close();
        }
      });
    }
  },
);
