/**
 * @vitest-environment jsdom
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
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
 * archive#4474 — reproduces (and pins the fix for) "the connection-status
 * component reflows content" as it applies to `HeaderActions`' toolbar
 * connection chip (`ConnectionStatusDot` + `.app-toolbar__conn-state`,
 * `@kontourai/station-connect`'s `ConnectionStatusDot`), the ONE instance of
 * this status surface mounted on every page — see `HeaderActions.tsx`'s own
 * comment naming `ChatDockMobileConnection` as the mobile-dock twin, the
 * other consumer.
 *
 * jsdom does not lay out CSS (same precondition as
 * `BannerHost.touch-target.test.tsx` / `BannerHost.disclosure-overlap.test.tsx`),
 * so this renders the real `HeaderActions` component through
 * `@testing-library/react`, injects the resulting markup for several
 * connection states into a real Chromium page carrying the real, cascade-
 * resolved `index.css` + `components/chat/chat.css` (`.app-toolbar__conn*`
 * lives there, not in a component-local stylesheet — `HeaderActions.tsx`
 * imports no CSS of its own). Desktop tests measure the rendered x-offset of
 * the avatar (the last laid-out control there — the `⋯` overflow is
 * `display: none` at desktop widths, and the phone-only Settings gear that
 * used to trail it is gone; Settings lives in the sidebar drawer's footer).
 * Phone tests measure the action cluster's own width across states.
 *
 * The chip's width follows its state: dot, name, a state word only while the
 * Station is not connected, then a chevron. Nothing reserves room for the
 * longest word, so a state change moves what sits to the chip's LEFT (the
 * search entry), never what sits to its right. The row is right-anchored
 * (`.app-toolbar__spacer` takes the slack), and the desktop test builds that
 * row so it can see it: the trailing control must hold still across every
 * state. On a phone the chip is a dot and a chevron in every state, with the
 * name and the state in its accessible name and the name revealed by a long
 * press, so the whole cluster holds one width.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../');
const INDEX_CSS_PATH = resolve(HERE, '../index.css');
const COUNT_CSS_PATH = resolve(HERE, '../components/Count.css');
const CONTROL_CSS_PATH = resolve(HERE, '../components/control-surfaces.css');

function buildFixtureCss(): string {
  const css = `${resolveCssImports(INDEX_CSS_PATH)}\n${resolveCssImports(CONTROL_CSS_PATH)}\n${resolveCssImports(COUNT_CSS_PATH)}`;
  assertNoImportsSurvive(css);
  return css;
}

let connectionStatus: 'connected' | 'connecting' | 'error' = 'connected';
let connectionReason: string | null = null;

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionStatusDot: ({
    status,
    size = 8,
  }: {
    status: string;
    size?: number;
  }) => (
    <span
      data-testid="connection-status"
      data-state={status}
      // Sized from the prop, not from a literal: the real dot is `size` wide
      // in every state (the alert branch's triangle takes the same `size`),
      // and the row bound this file asserts against counts it. A zero-width
      // stand-in would leave the fixture's chip lighter than the budget and
      // quietly spend that slack; a hardcoded 7 would stop tracking the call
      // site the moment it changed. `flexShrink` mirrors the real component.
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        flexShrink: 0,
      }}
    />
  ),
  useConnectionStatus: () => ({
    status: connectionStatus,
    reason: connectionReason,
    failureStreak: connectionReason === 'unreachable' ? 3 : 0,
    recheck: vi.fn(),
  }),
  // No pending record in this environment's real localStorage, so this
  // never needs to be mocked to reach `awaiting-approval` — archive#4512
  // review wires `reason === 'awaiting-approval'` into
  // `connectionIndicatorState` directly, which `renderMarkupForState` below
  // reaches through `connectionReason` alone.
  useConnections: () => ({
    activeConnection: {
      id: 'c1',
      name: 'Default',
      lastSuccessAt: '2026-08-18T00:00:00.000Z',
      endpoints: [],
    },
    connections: [
      {
        id: 'c1',
        name: 'Default',
        lastSuccessAt: '2026-08-18T00:00:00.000Z',
        endpoints: [],
      },
    ],
  }),
}));

/**
 * #1132: drivable, because the notification badge is an in-flow flex child of
 * the same `flex-shrink: 0` cluster the connection chip sits in, so its width
 * is row width — and `min-width: 18px; padding: 0 5px` is a floor, not a
 * ceiling. A fixture pinned at zero cannot see that at all.
 */
let attentionPendingCount = 0;
/** Station notices: each one adds the chip's "!" mark. */
let stationConditionCount = 0;

vi.mock(
  '../components/notifications/StationConditions',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useStationConditions: () =>
      Array.from({ length: stationConditionCount }, (_, index) => ({
        id: `condition-${index}`,
      })),
  }),
);

vi.mock('@kontourai/station-sdk', () => ({
  useNotificationsQuery: () => ({ isLoading: false }),
  useAttentionQuery: () => ({
    data: {
      items: [],
      pendingCount: attentionPendingCount,
      needsYouCount: attentionPendingCount,
    },
  }),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'header-fixture',
    isCurrent: () => true,
  }),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ supervisesBundledServer: true }),
}));

vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
}));

vi.mock('../components/notifications/NotificationHistory', () => ({
  NotificationHistory: () => null,
}));

vi.mock('../components/header/HelpMenu', () => ({ HelpMenu: () => null }));
vi.mock('../components/header/OverflowMenu', () => ({
  OverflowMenu: () => null,
}));

/**
 * Every label-bearing chip state, not just the original three — archive#4512
 * review widened this after `needs-repair` and `awaiting-approval`
 * shipped two labels LONGER than any this guard previously reproduced
 * ("Station changed", "Awaiting approval" ≈102px vs "Can't connect"
 * ≈81px), and a straight revert of the reserved-width bump these two
 * required stayed green here: nothing exercised the strings it was sized
 * for.
 */
type ChipState =
  | 'connected'
  | 'connecting'
  | 'error'
  | 'needs-credential'
  | 'needs-repair'
  | 'awaiting-approval';

function statusAndReasonFor(state: ChipState): {
  status: 'connected' | 'connecting' | 'error';
  reason: string | null;
} {
  switch (state) {
    case 'connected':
      return { status: 'connected', reason: null };
    case 'connecting':
      return { status: 'connecting', reason: null };
    case 'error':
      return { status: 'error', reason: 'unreachable' };
    case 'needs-credential':
      return { status: 'error', reason: 'authentication-failed' };
    case 'needs-repair':
      return { status: 'error', reason: 'identity-mismatch' };
    case 'awaiting-approval':
      return { status: 'error', reason: 'awaiting-approval' };
  }
}

async function renderMarkupForState(state: ChipState): Promise<string> {
  const { status, reason } = statusAndReasonFor(state);
  connectionStatus = status;
  connectionReason = reason;
  const { HeaderActions } = await import('../components/header/HeaderActions');
  const { container, unmount } = render(
    <HeaderActions
      showHelp={false}
      showNotifications={false}
      showOverflow={false}
      userInitials="ST"
      onCloseHelp={() => {}}
      onCloseNotifications={() => {}}
      onCloseOverflow={() => {}}
      onOpenConnections={() => {}}
      onOpenStation={() => {}}
      onOpenProfile={() => {}}
      onOpenHelp={() => {}}
      onOpenNotifications={() => {}}
      onToggleOverflow={() => {}}
      onViewAllNotifications={() => {}}
    />,
  );
  const markup = container.innerHTML;
  unmount();
  return markup;
}

/**
 * `toolbar` builds the real header row around the actions: the spacer takes
 * the slack, so the cluster is anchored to the right edge as it is in the app.
 */
function buildFixtureHtml(markup: string, toolbar = false): string {
  const css = buildFixtureCss();
  return `<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <style>${css}</style>
  </head>
  <body style="margin:0">${
    toolbar
      ? `<header class="app-toolbar"><div class="app-toolbar__spacer"></div>${markup}</header>`
      : markup
  }</body>
</html>`;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'HeaderActions connection chip does not reflow sibling toolbar controls (station#4474)',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;

    beforeAll(async () => {
      browser = await chromium.launch();
    });

    afterAll(async () => {
      await browser?.close();
    });

    afterEach(() => {
      cleanup();
      attentionPendingCount = 0;
    });

    /**
     * The x of the row's TRAILING control, in the right-anchored header row.
     * The chip sits to its left, so a chip that grows with its state must not
     * push it.
     *
     * Notifications: the `⋯` overflow is `display: none` at desktop widths,
     * the account menu moved to the sidebar footer and the phone-only Settings
     * gear is gone (Settings lives in the drawer's footer), so on this 1280px
     * fixture the bell is the cluster's last laid-out control. The contract
     * station#4474 pinned is about the chip not reflowing its siblings, and
     * it holds for whichever sibling is last.
     */
    async function trailingControlX(
      markup: string,
      viewport: { width: number; height: number },
    ): Promise<number> {
      const page = await browser.newPage({ viewport });
      try {
        await page.setContent(buildFixtureHtml(markup, true));
        const box = await page.locator('[aria-label^="Inbox"]').boundingBox();
        expect(box, 'trailing toolbar control not visible').not.toBe(null);
        return box!.x;
      } finally {
        await page.close();
      }
    }

    /**
     * station#1401, retired arithmetic. This used to pin that the widest
     * labelled cluster still fits at the first width that keeps the label
     * (375px), against a 396px row budget derived term by term. There is no
     * Remedy labels stay hidden on the toolbar at phone widths, and every
     * state shows the active saved Station name in a fixed-width slot. That
     * slot must keep the chip and the whole cluster invariant across every
     * connection state, and the chip must meet the 44px target floor.
     */
    test('the phone cluster is invariant across every state with a touchable status dot (#1401, #2406)', async () => {
      const viewport = { width: 390, height: 200 };
      const states: ChipState[] = [
        'connected',
        'connecting',
        'error',
        'needs-credential',
        'needs-repair',
        'awaiting-approval',
      ];
      const clusterWidths: number[] = [];
      const chipWidths: number[] = [];
      // Every state again with a Station notice: its "!" mark must not
      // widen the chip either.
      const cases = [0, 1].flatMap((notices) =>
        states.map((state) => ({ state, notices })),
      );
      for (const { state, notices } of cases) {
        const page = await browser.newPage({ viewport });
        try {
          stationConditionCount = notices;
          await page.setContent(
            buildFixtureHtml(await renderMarkupForState(state)),
          );
          const measured = await page.evaluate(() => {
            const cluster = document.querySelector<HTMLElement>(
              '.app-toolbar__actions',
            );
            const boxes = Array.from(cluster?.children ?? [])
              .map((child) => child.getBoundingClientRect())
              .filter((box) => box.width > 0);
            if (!boxes.length) throw new Error('no toolbar controls rendered');
            const chip =
              document.querySelector<HTMLElement>('.app-toolbar__conn');
            if (!chip) throw new Error('connection chip not found');
            // Neither the state text nor the Station name is laid out at this
            // breakpoint: the chip is the dot and the chevron.
            const label = document.querySelector<HTMLElement>(
              '.app-toolbar__conn-state',
            );
            const nameLabel = document.querySelector<HTMLElement>(
              '.app-toolbar__conn-label',
            );
            if (!nameLabel) throw new Error('Station name not found');
            return {
              content:
                Math.max(...boxes.map((box) => box.right)) -
                Math.min(...boxes.map((box) => box.left)),
              chipWidth: chip.getBoundingClientRect().width,
              // Laid out, not merely present: `display: none` is exactly what
              // this test is about, and a hidden span has no boxes.
              labelBoxes: label?.getClientRects().length ?? 0,
              nameBoxes: nameLabel.getClientRects().length,
              noticeBoxes:
                chip
                  .querySelector('.app-toolbar__conn-notice')
                  ?.getClientRects().length ?? 0,
              accessibleName: chip.getAttribute('aria-label'),
            };
          });
          expect(
            measured.labelBoxes,
            `the ${state} state lays out desktop remedy text on a phone`,
          ).toBe(0);
          expect(
            measured.noticeBoxes,
            `the ${state} chip with ${notices} notice(s) shows its notice mark`,
          ).toBe(notices);
          expect(
            measured.chipWidth,
            `the ${state} chip must meet the 44px touch floor on a phone`,
          ).toBeGreaterThanOrEqual(44);
          expect(
            measured.nameBoxes,
            `the ${state} phone chip lays out its Station name beside the dot`,
          ).toBe(0);
          // The words the chip does not draw are the ones it is named by.
          expect(
            measured.accessibleName,
            `the ${state} chip must keep its words in the accessible name`,
          ).toMatch(/^Default, (.+, )?Station menu$/);
          clusterWidths.push(Math.round(measured.content * 100) / 100);
          chipWidths.push(Math.round(measured.chipWidth * 100) / 100);
        } finally {
          stationConditionCount = 0;
          await page.close();
        }
      }
      expect(
        clusterWidths,
        'The phone action cluster changed width as the connection chip flipped state — the chip must not reflow the toolbar.',
      ).toEqual(cases.map(() => clusterWidths[0]));
      expect(
        chipWidths,
        'The phone connection chip changed width as it flipped state or gained a notice.',
      ).toEqual(cases.map(() => chipWidths[0]));
    });

    test('the trailing control holds its position across every chip state on a desktop-width toolbar', async () => {
      // The chip's width follows its state, and the row is right-anchored: the
      // chip grows into the slack on its left, so the control after it must
      // not move whichever state it shows, including the widest words
      // ("Station changed", "Awaiting approval") and the one with no word.
      const viewport = { width: 1280, height: 400 };
      const states: ChipState[] = [
        'connected',
        'connecting',
        'error',
        'needs-credential',
        'needs-repair',
        'awaiting-approval',
        'connected',
      ];
      const xs: number[] = [];
      for (const state of states) {
        xs.push(
          await trailingControlX(await renderMarkupForState(state), viewport),
        );
      }

      expect(
        xs,
        'The trailing toolbar control shifted horizontally as the connection chip flipped state — the chip must grow into the slack on its left, not push the controls after it.',
      ).toEqual(states.map(() => xs[0]));
    });

    test('the compact connected chip shows Station and reclaims header width', async () => {
      // The short label makes the connection control clear while retaining
      // most of the width freed by collapsing the full state and identity.
      const viewport = { width: 1280, height: 400 };
      const chipWidth = async (state: ChipState): Promise<number> => {
        const page = await browser.newPage({ viewport });
        try {
          await page.setContent(
            buildFixtureHtml(await renderMarkupForState(state)),
          );
          const box = await page.locator('.app-toolbar__conn').boundingBox();
          expect(box, `connection chip not visible in ${state}`).not.toBe(null);
          return box!.width;
        } finally {
          await page.close();
        }
      };

      /** Any sibling icon button, for the one-button-size comparison below. */
      const siblingWidth = async (): Promise<number> => {
        const page = await browser.newPage({ viewport });
        try {
          await page.setContent(
            buildFixtureHtml(await renderMarkupForState('connected')),
          );
          const box = await page.locator('[aria-label="Inbox"]').boundingBox();
          expect(box, 'notifications control not visible').not.toBe(null);
          return box!.width;
        } finally {
          await page.close();
        }
      };

      const collapsed = await chipWidth('connected');
      const widest = await chipWidth('awaiting-approval');
      const sibling = await siblingWidth();

      const page = await browser.newPage({ viewport });
      try {
        await page.setContent(
          buildFixtureHtml(await renderMarkupForState('connected')),
        );
        expect(
          await page.locator('.app-toolbar__conn-label').textContent(),
        ).toBe('Default');
      } finally {
        await page.close();
      }
      expect(collapsed).toBeGreaterThan(sibling);
      // Font metrics differ between macOS and Linux. Require the compact
      // control to save at least a quarter of the wide attention state's
      // width, rather than baking one host's pixel difference into CI.
      expect(collapsed).toBeLessThan(widest * 0.75);
    });

    test.each(['dark', 'light'] as const)(
      'the mobile status dot preserves a touchable control in the %s theme',
      async (theme) => {
        const viewport = { width: 320, height: 568 };
        const page = await browser.newPage({ viewport });
        try {
          await page.setContent(
            buildFixtureHtml(await renderMarkupForState('connected')),
          );
          const measured = await page.evaluate((activeTheme) => {
            document.documentElement.setAttribute('data-theme', activeTheme);
            const button =
              document.querySelector<HTMLElement>('.app-toolbar__conn');
            const label = button?.querySelector<HTMLElement>(
              '.app-toolbar__conn-label',
            );
            if (!button || !label) throw new Error('Station label missing');
            const box = button.getBoundingClientRect();
            return {
              name: button.getAttribute('aria-label'),
              color: getComputedStyle(button).color,
              background: getComputedStyle(document.documentElement)
                .getPropertyValue('--bg-primary')
                .trim(),
              x: box.x,
              right: box.right,
              width: box.width,
              height: box.height,
              labelBoxes: label.getClientRects().length,
            };
          }, theme);
          // A dot and a chevron: the Station's name is the button's name, not
          // text beside the dot.
          expect(measured.name).toBe('Default, Station menu');
          expect(measured.labelBoxes).toBe(0);
          expect(measured.color).not.toBe('rgba(0, 0, 0, 0)');
          expect(measured.background).toBe(
            theme === 'light' ? '#f5f4ef' : '#0a0e13',
          );
          expect(measured.x).toBeGreaterThanOrEqual(0);
          expect(measured.right).toBeLessThanOrEqual(viewport.width);
          expect(measured.width).toBeGreaterThanOrEqual(44);
          expect(measured.height).toBeGreaterThanOrEqual(44);
        } finally {
          await page.close();
        }
      },
    );

    /**
     * The row's membership, both directions. The desktop cluster is two named
     * controls, the status dot and Notifications; the region toggles are
     * `RegionToolbarControls`, the toolbar's last sibling, and the account
     * menu is the sidebar footer's. The phone row is the connection dot,
     * Notifications, and the `⋯` overflow — no account control and no
     * Settings gear: the account control lives in the sidebar drawer's
     * footer, which the hamburger opens, and its menu opens Settings.
     *
     * Added because a fault injection went green without it, and kept
     * because a `display` rule can fail either way: a regressed gear (or a
     * regressed avatar/overflow) changes this inventory, and
     * `tests/toolbar-reachability.spec.ts` measures the same inventory
     * against the running app.
     */
    test('the fine-pointer row holds two named controls; a phone holds the dot, the bell, and the overflow', async () => {
      const inventory = async (viewport: {
        width: number;
        height: number;
      }): Promise<string[]> => {
        const page = await browser.newPage({ viewport });
        try {
          await page.setContent(
            buildFixtureHtml(await renderMarkupForState('connected')),
          );
          return await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                '.app-toolbar__actions button',
              ),
            ]
              // Laid out, not merely present: `display: none` is exactly what
              // this test is about, and a hidden control has no boxes.
              .filter((button) => button.getClientRects().length > 0)
              .map(
                (button) =>
                  button.getAttribute('aria-label') ??
                  button.getAttribute('title') ??
                  (button.textContent || '').trim(),
              ),
          );
        } finally {
          await page.close();
        }
      };

      const desktop = await inventory({ width: 1280, height: 400 });
      expect(desktop).toEqual(['Default, Station menu', 'Inbox']);
      expect(desktop).not.toContain('Profile and settings');
      expect(desktop).not.toContain('Open settings');

      // The `connected` fixture names its chip by the Station and its menu at
      // both widths; a state word joins the name only while not connected.
      const phone = await inventory({ width: 390, height: 600 });
      expect(phone).toEqual(['Default, Station menu', 'Inbox', 'More actions']);
      expect(phone).not.toContain('Profile and settings');
      expect(phone).not.toContain('Open settings');
    });

    /**
     * The chip's parts are separated by the row's own gap, not by a generated
     * dot. It used to print "<state> · <name>" with a middle dot generated
     * after the state, and a reserved state width left slack between the two.
     * Now the order is dot, name, state word, chevron, so a generated mark
     * would print after the last word with nothing following it, and any
     * reserved slack would split the name from its state.
     *
     * MEASURED ON A STATE WITH A WORD. The connected chip draws no state word,
     * so it has no state to place.
     */
    async function measureChip(
      state: ChipState,
      viewport: { width: number; height: number },
    ) {
      const page = await browser.newPage({ viewport });
      try {
        await page.setContent(
          buildFixtureHtml(await renderMarkupForState(state)),
        );
        return await page.evaluate(() => {
          const stateSpan = document.querySelector('.app-toolbar__conn-state');
          const nameSpan = document.querySelector('.app-toolbar__conn-label');
          if (!stateSpan || !nameSpan) throw new Error('chip parts missing');
          const textBox = (element: Element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getBoundingClientRect();
          };
          const name = textBox(nameSpan);
          const word = textBox(stateSpan);
          return {
            stateAfter: window.getComputedStyle(stateSpan, '::after').content,
            stateBefore: window.getComputedStyle(stateSpan, '::before').content,
            nameAfter: window.getComputedStyle(nameSpan, '::after').content,
            nameVisible: nameSpan.getBoundingClientRect().width > 0,
            gapBetweenPhrases: word.width === 0 ? null : word.left - name.right,
          };
        });
      } finally {
        await page.close();
      }
    }

    test('the name and its state word are one gap apart, with no generated separator', async () => {
      const chip = await measureChip('connecting', {
        width: 1280,
        height: 400,
      });

      // Structural: nothing is generated around either part.
      expect(chip.stateAfter).toBe('none');
      expect(chip.stateBefore).toBe('none');
      expect(chip.nameAfter).toBe('none');
      expect(chip.nameVisible).toBe(true);
      // Geometric: the state word follows the name by the row's gap and no
      // reserved slack (a gap and a glyph's side bearings, measured in this
      // fixture as under a dozen pixels).
      expect(chip.gapBetweenPhrases).not.toBeNull();
      expect(chip.gapBetweenPhrases as number).toBeGreaterThanOrEqual(0);
      expect(chip.gapBetweenPhrases as number).toBeLessThanOrEqual(12);
    });

    test('lays out neither the name nor the state word on a phone, so there is no gap to place', async () => {
      // Both spans are `display: none` at this breakpoint: the chip is the dot
      // and the chevron. `measureChip` still finds them in the DOM (hidden,
      // not absent) and reads zero text geometry out of the state word.
      const chip = await measureChip('needs-credential', {
        width: 390,
        height: 200,
      });

      expect(chip.nameVisible).toBe(false);
      expect(chip.gapBetweenPhrases).toBeNull();
    });

    /**
     * #1132, retired breakpoint. This used to pin that the chip drops its
     * label below the width the row can hold (375px keeps it, 374px drops
     * it). On a phone the Station name label shows in every state; error
     * remedy text stays in the accessible name and banner, and the fixed
     * name holds the same mobile toolbar geometry. A
     * screen reader reads the same sentence whatever the viewport, because
     * the name is the button's `aria-label` and never this span's text.
     *
     * WHAT THIS FIXTURE CAN SEE: the chip's own box and the button's
     * accessible name, in a real Chromium page with the real stylesheets. It
     * cannot see the row's absolute geometry — `HeaderActions` mounts alone
     * here, so every control is "inside the viewport" whatever the chip does.
     * The reachability claim itself is browser-measured against the whole app
     * in `tests/toolbar-reachability.spec.ts`.
     */
    test('the error chip lays out no remedy text at phone widths, keeping its accessible name (#1132)', async () => {
      const measure = async (width: number) => {
        const page = await browser.newPage({
          viewport: { width, height: 200 },
        });
        try {
          await page.setContent(
            buildFixtureHtml(await renderMarkupForState('error')),
          );
          return await page.evaluate(() => {
            const button = document.querySelector<HTMLElement>(
              '[data-testid="app-toolbar-connection"]',
            );
            const label = document.querySelector<HTMLElement>(
              '.app-toolbar__conn-state',
            );
            if (!button || !label) throw new Error('connection chip not found');
            return {
              chipWidth: Math.round(button.getBoundingClientRect().width),
              labelBoxes: label.getClientRects().length,
              accessibleName: button.getAttribute('aria-label'),
            };
          });
        } finally {
          await page.close();
        }
      };

      // Both sides of the retired breakpoint: the error label stays gone and
      // the chip keeps its touch floor.
      for (const width of [375, 374, 360]) {
        const measured = await measure(width);
        expect(
          measured.labelBoxes,
          `the error state lays out remedy text at ${width}px`,
        ).toBe(0);
        expect(measured.chipWidth).toBeGreaterThanOrEqual(44);
        expect(measured.accessibleName).toContain("Can't connect");
      }
    });

    /**
     * #1132. The dot-only chip is a BOUND only if every member of the row is
     * bounded, and one was not: the notification badge is an in-flow flex child
     * of the same `flex-shrink: 0` cluster, and `chat.css`'s
     * `min-width: 18px; padding: 0 5px` is a floor. Measured in this fixture
     * before the cap: 18.00px at one digit, 21.80px at "12", 23.91px at "99",
     * 28.59px at "123", 35.58px at "1234" — so a person with a hundred pending
     * items grew the cluster ~10px past the width the tests above pin.
     *
     * Both halves, because either alone is satisfiable while the row is still
     * unbounded: the GLYPH is capped at two characters, and the resulting BOX
     * is no wider than a two-character badge. A cap that rendered "9999+"
     * would pass the first and fail the second.
     *
     * No pixel figure is asserted here, and two attempts to assert one both
     * red on CI. Glyph metrics are platform-specific: the badge is 23.80px on
     * macOS and 25.34px on the Linux runner, and "+" is NARROWER than a digit
     * on one and WIDER on the other, so even "no wider than two digits" is a
     * platform claim rather than a property.
     *
     * What is a property, and is all the row arithmetic needs, is that the
     * badge STOPS GROWING: past the cap its width is the same whatever the
     * count, so a member that was unbounded in the count is now a constant.
     * The size of that constant is a per-platform measurement, recorded in
     * `chat.css` as a macOS figure. Nothing enforces that figure: the e2e
     * never renders a badge at all, and at its 360px case the label is
     * suppressed anyway, so the row there sits nowhere near the bound. That
     * gap is station#1721.
     */
    test('the notification badge is bounded, so the row stays bounded (#1132)', async () => {
      const measureBadge = async (pendingCount: number) => {
        attentionPendingCount = pendingCount;
        const page = await browser.newPage({
          viewport: { width: 390, height: 200 },
        });
        try {
          await page.setContent(
            buildFixtureHtml(await renderMarkupForState('error')),
          );
          return await page.evaluate(() => {
            const badge = document.querySelector<HTMLElement>(
              'button[aria-label^="Notifications"] .count-pill',
            );
            const bell = badge?.closest('button');
            if (!badge || !bell) throw new Error('no notification badge');
            return {
              text: badge.textContent,
              width: badge.getBoundingClientRect().width,
              accessibleName: bell.getAttribute('aria-label'),
            };
          });
        } finally {
          await page.close();
        }
      };

      const single = await measureBadge(3);
      expect(single.text).toBe('3');

      const many = await measureBadge(123);
      expect(
        many.text,
        'a three-digit count must not reach this badge, or the row is unbounded',
      ).toBe('9+');

      // The bound itself: past the cap the badge is a constant, so no count a
      // person can accumulate moves the trailing controls any further right.
      const far = await measureBadge(999999);
      expect(far.text).toBe('9+');
      expect(
        far.width,
        'the badge must stop growing at the cap, or the row arithmetic is not a bound',
      ).toBe(many.width);
      expect(single.width).toBeLessThanOrEqual(many.width);

      // The exact count is what the cap gives up on screen, so it must survive
      // in the accessible name — that is the trade this cap is allowed to make.
      expect(many.accessibleName).toContain('123 need you');
    });

    // The old #1401 dot-only chip budget retired with its behavior; the
    // fitted label width and 44px target are now measured above.
  },
);

test.skipIf(chromiumAvailable)(
  'HeaderActions connection-chip reflow — Chromium not installed, cannot verify (station#4474)',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the ' +
        'connection-chip reflow fix (station#4474) could not be checked — ' +
        'this is a missing precondition, not a passing check. Install it ' +
        'with `npm run install:playwright` and re-run.',
    );
  },
);
