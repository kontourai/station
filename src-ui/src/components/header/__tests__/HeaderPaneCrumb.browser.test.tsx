// @vitest-environment jsdom

/**
 * A direct pane route's top-bar crumb, in a real Chromium against the real
 * cascade. jsdom renders the real `Header` for a view (its breadcrumb derived
 * by the real view model's `getHeaderBreadcrumb`), and Chromium lays that
 * markup out with `index.css` and the header sheets.
 *
 * Checked: a pane route names its project and pane ("Demo Project / Browser")
 * at desktop and phone width. A phone also shows the project name in the
 * toolbar on a Project route. On desktop the Project frame names it.
 */

import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { getBlockingAccessibilityViolations } from '../../../../../tests/helpers/accessibility';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { WindowsCaption } from '../../../platform/native/WindowsCaption';
import type { NavigationView } from '../../../types';
import { getHeaderBreadcrumb } from '../utils';

const css = [
  '../../../index.css',
  '../../../platform/native/WindowsCaption.css',
  '../../control-surfaces.css',
  '../Header.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
// The entry sheet after the component sheets.
const cssEntryLast = [
  '../../../platform/native/WindowsCaption.css',
  '../../control-surfaces.css',
  '../Header.css',
  '../../../index.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const shortcut = vi.hoisted(() => ({ display: '' }));
vi.mock('../../../contexts/KeyboardShortcutsContext', async (original) => ({
  ...(await original<
    typeof import('../../../contexts/KeyboardShortcutsContext')
  >()),
  useOptionalShortcutRegistry: () => ({
    getDisplay: (id: string) =>
      id === 'command-palette' ? shortcut.display : '',
  }),
}));
vi.mock('../../../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../HeaderActions', () => ({ HeaderActions: () => null }));
vi.mock('../RegionToolbarControls', () => ({
  RegionToolbarControls: () => null,
}));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'demo', name: 'Demo Project' }] }),
}));
vi.mock('../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({ projectSidebarCollapsed: false }),
}));
const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => mobile.value,
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ productName: 'Station' }),
}));
vi.mock('@kontourai/station-sdk/workspace-pane', () => ({
  useProjectWorkspacePanesQuery: (slug: string) => ({
    data:
      slug === 'demo'
        ? {
            descriptors: [
              { id: 'pane:browser', name: 'Browser' },
              { id: 'pane:device', name: 'Device' },
            ],
          }
        : undefined,
  }),
}));
// The view model's breadcrumb is the real derivation; the rest of it (menus,
// notifications) is not what this measures.
vi.mock('../useHeaderViewModel', () => ({
  useHeaderViewModel: ({ currentView }: { currentView?: NavigationView }) => ({
    breadcrumb: getHeaderBreadcrumb(currentView),
    closeHelp: vi.fn(),
    closeNotifications: vi.fn(),
    closeOverflow: vi.fn(),
    goHome: vi.fn(),
    openConnectionModal: vi.fn(),
    openProfile: vi.fn(),
    showHelp: false,
    showNotifications: false,
    showOverflow: false,
    openHelp: vi.fn(),
    toggleNotifications: vi.fn(),
    toggleOverflow: vi.fn(),
    userInitials: 'BA',
  }),
}));

import { Header } from '../Header';

const PANE: NavigationView = {
  type: 'workspace-pane',
  projectSlug: 'demo',
  descriptorId: 'pane:browser',
  instanceId: 'browser-preview:1',
};

let browser: Awaited<ReturnType<typeof chromium.launch>>;

beforeAll(async () => {
  // Measure the loaded header. Keep the first transform of its lazy pane
  // breadcrumb out of the DOM wait, just like the static header imports.
  await import('../HeaderBreadcrumb');
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

afterEach(cleanup);

async function headerMarkup(view: NavigationView): Promise<string> {
  const { container, findByRole, findByText } = render(
    <Header currentView={view} onNavigate={() => undefined} />,
  );
  await findByRole('link', { name: 'Demo Project' });
  if (view.type === 'workspace-pane') await findByText('Browser');
  return container.innerHTML;
}

async function crumb(
  markup: string,
  width: number,
  theme: 'dark' | 'light',
  shot: string,
) {
  const page = await browser.newPage({ viewport: { width, height: 120 } });
  try {
    await page.setContent(
      `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head>` +
        `<body style="margin:0">${markup}</body></html>`,
    );
    const evidence = process.env.STATION_UI_EVIDENCE_DIR;
    if (evidence)
      await page.screenshot({
        path: `${evidence}/${shot}-${width}-${theme}.png`,
      });
    return await page.evaluate(() => {
      const crumb = document.querySelector<HTMLElement>(
        '.app-toolbar__breadcrumb',
      );
      const current = document.querySelector<HTMLElement>(
        '.app-toolbar__breadcrumb-current',
      );
      const shown = (element: HTMLElement | null) =>
        !!element &&
        getComputedStyle(element).display !== 'none' &&
        element.getBoundingClientRect().width > 0;
      return {
        crumbShown: shown(crumb),
        text:
          crumb && shown(crumb)
            ? [...crumb.children]
                .map((segment) => segment.textContent?.trim())
                .join(' ')
            : '',
        currentWhole: !!current && current.scrollWidth <= current.clientWidth,
        currentName: current?.getAttribute('aria-current') ?? null,
      };
    });
  } finally {
    await page.close();
  }
}

for (const theme of ['dark', 'light'] as const) {
  for (const width of [1440, 390]) {
    test(`a pane route's top bar names its project and pane (${width}px, ${theme})`, async () => {
      const facts = await crumb(
        await headerMarkup(PANE),
        width,
        theme,
        'pane-crumb',
      );
      expect(facts.crumbShown).toBe(true);
      expect(facts.text).toBe('Demo Project › Browser');
      expect(facts.currentName).toBe('page');
      expect(facts.currentWhole).toBe(true);
    });
  }
}

test('a Project route names the project in the phone toolbar', async () => {
  const markup = await headerMarkup({ type: 'project', slug: 'demo' });
  expect((await crumb(markup, 390, 'dark', 'project-crumb')).text).toBe(
    'Demo Project',
  );
  expect((await crumb(markup, 1440, 'dark', 'project-crumb')).crumbShown).toBe(
    false,
  );
});

test('reserves the Windows caption area in the header that sits at the top right', async () => {
  const { container, findByText } = render(
    <div className="app">
      <div className="app__main">
        <Header currentView={PANE} onNavigate={() => undefined} />
        <section
          className="chat-dock chat-dock--right is-collapsed"
          data-region="right"
        >
          <div className="chat-dock__header">
            <button type="button">Dock action</button>
          </div>
        </section>
      </div>
    </div>,
  );
  await findByText('Browser');
  const caption = renderToStaticMarkup(<WindowsCaption />);
  for (const [width, ratio, theme] of [
    [1440, 1, 'light'],
    [1440, 1.5, 'dark'],
    [800, 1.5, 'dark'],
    [390, 1, 'light'],
    [390, 1.5, 'dark'],
  ] as const) {
    const page = await browser.newPage({
      viewport: { width, height: 480 },
      deviceScaleFactor: ratio,
    });
    try {
      await page.setContent(
        `<!doctype html><html data-theme="${theme}" data-platform="native-windows"><head><style>${css}</style></head>` +
          `<body style="margin:0">${caption}${container.innerHTML}</body></html>`,
      );
      const close = page.getByRole('button', { name: 'Close' });
      const closeBox = await close.boundingBox();
      expect(closeBox?.width).toBe(46);
      expect((closeBox?.x ?? 0) + 46).toBe(width);
      const captionStart = (closeBox?.x ?? 0) - 92;
      const toolbar = page.locator('.app-toolbar');
      const dragStrip = page.locator('.windows-caption-drag-strip');
      expect(await dragStrip.isVisible()).toBe(false);
      if (width === 800) {
        await page.locator('.app__main').evaluate((element) => {
          element.style.marginInlineStart = '216px';
        });
        const search = toolbar.getByRole('button', {
          name: 'Search or run a command',
        });
        expect(await search.isVisible()).toBe(true);
        expect(
          await search.locator('.app-toolbar__palette-entry-label').isVisible(),
        ).toBe(false);
      }
      const lastToolbarAction = toolbar.getByRole('button').last();
      const toolbarRight = await lastToolbarAction.evaluate(
        (element) => element.getBoundingClientRect().right,
      );
      expect(toolbarRight).toBeLessThanOrEqual(captionStart);
      expect(
        await toolbar.evaluate((element) =>
          parseFloat(getComputedStyle(element).paddingRight),
        ),
      ).toBeGreaterThan(138);

      if (width > 769) {
        const dock = page.locator('[data-region="right"]');
        await dock.evaluate((element) =>
          element.classList.remove('is-collapsed'),
        );
        const dockHeader = page.locator('.chat-dock__header');
        const dockBounds = await dockHeader.boundingBox();
        expect(dockBounds?.y).toBe(0);
        expect((dockBounds?.x ?? 0) + (dockBounds?.width ?? 0)).toBe(width);
        expect(
          await dockHeader.evaluate((element) =>
            parseFloat(getComputedStyle(element).paddingRight),
          ),
        ).toBeGreaterThan(138);
        expect(
          await toolbar.evaluate(
            (element) => element.getBoundingClientRect().right,
          ),
        ).toBeLessThan(captionStart);
        if (width === 800) {
          const dockLeft = await dock.evaluate(
            (element) => element.getBoundingClientRect().left,
          );
          const actionRight = await lastToolbarAction.evaluate(
            (element) => element.getBoundingClientRect().right,
          );
          expect(actionRight).toBeLessThan(dockLeft);
        }
      }

      const evidence = process.env.STATION_UI_EVIDENCE_DIR;
      if (evidence) {
        await page.screenshot({
          path: `${evidence}/windows-caption-${width}-${theme}.png`,
        });
      }
    } finally {
      await page.close();
    }
  }
});

test('Windows startup owns a drag region until the toolbar mounts', async () => {
  const caption = renderToStaticMarkup(<WindowsCaption />);
  const page = await browser.newPage({ viewport: { width: 800, height: 480 } });
  try {
    await page.setContent(
      `<!doctype html><html data-platform="native-windows"><head><style>${css}</style></head>` +
        `<body>${caption}<main><p>Preparing this device</p></main></body></html>`,
    );
    const strip = page.locator('.windows-caption-drag-strip');
    const stripBounds = await strip.boundingBox();
    const closeBounds = await page
      .getByRole('button', { name: 'Close' })
      .boundingBox();
    expect(stripBounds).toMatchObject({
      x: 0,
      y: 0,
      width: 800,
      height: closeBounds?.height,
    });
    expect(
      await page.evaluate(() =>
        document
          .elementFromPoint(100, 12)
          ?.hasAttribute('data-tauri-drag-region'),
      ),
    ).toBe(true);
    expect(
      await page.evaluate(() =>
        document
          .elementFromPoint(780, 12)
          ?.closest('button')
          ?.getAttribute('aria-label'),
      ),
    ).toBe('Close');
  } finally {
    await page.close();
  }
});

test('clearing the shortcut leaves the search button named without a keycap', () => {
  shortcut.display = 'Not set';
  try {
    const header = render(
      <Header currentView={PANE} onNavigate={() => undefined} />,
    );
    const label = 'Search or run a command';
    const entry = header.getByRole('button', { name: label });
    expect(entry.title).toBe(label);
    expect(entry.querySelector('kbd')).toBeNull();
  } finally {
    shortcut.display = '';
  }
});

test.each(['light', 'dark'])(
  'the visible search label and its shortcut match the accessible name in %s mode',
  async (theme) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 120 },
    });
    try {
      const page = await context.newPage();
      shortcut.display = 'Ctrl+K';
      await page.setContent(
        `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head><body>${await headerMarkup(PANE)}</body></html>`,
      );
      const entry = page.getByRole('button', {
        name: 'Search or run a command Ctrl+K',
        exact: true,
      });
      expect(await entry.locator('kbd').isVisible()).toBe(true);
      expect(await entry.locator('kbd').textContent()).toBe('Ctrl+K');
      expect(
        await entry.locator('.app-toolbar__palette-entry-label').isVisible(),
      ).toBe(true);
      const evidence = process.env.STATION_UI_EVIDENCE_DIR;
      if (evidence)
        await page.screenshot({
          path: `${evidence}/palette-shortcut-${theme}.png`,
        });
      expect(
        await getBlockingAccessibilityViolations(
          page,
          'header-search',
          '.app-toolbar__palette-entry',
        ),
      ).toEqual([]);
      const rule = 'label-content-name-mismatch';
      const audit = await new AxeBuilder({ page })
        .include('.app-toolbar__palette-entry')
        .withRules([rule])
        .analyze();
      expect(audit.violations).toEqual([]);
      expect(audit.passes.map((pass) => pass.id)).toEqual([rule]);
    } finally {
      shortcut.display = '';
      await context.close();
    }
  },
);
