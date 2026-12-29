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
import type { ReactNode } from 'react';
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
// A phone's search button stands among the bar's own buttons.
vi.mock('../HeaderActions', () => ({
  HeaderActions: ({ search }: { search?: ReactNode }) =>
    search ? <div className="app-toolbar__actions">{search}</div> : null,
}));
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

afterEach(() => {
  mobile.value = false;
  cleanup();
});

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
      mobile.value = width <= 768;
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

// The breadcrumb's lazy chunk can fail to load; `Header` then shows the
// location's name and a Reload control in its place. On a phone that control
// must stay a whole 44px target beside a name that still shows, beside the
// header actions a phone keeps, and whichever sheet lands last: the entry
// sheet can arrive after the component sheets.
for (const theme of ['dark', 'light'] as const) {
  for (const [route, view] of [
    ['Project', { type: 'project', slug: 'demo' }],
    ['pane', PANE],
  ] as const) {
    for (const [order, sheet] of [
      ['entry first', css],
      ['entry last', cssEntryLast],
    ] as const) {
      test(`an unavailable ${route} breadcrumb keeps a 44px Reload and its name on a phone (${theme}, ${order})`, async () => {
        // The header a phone renders: hamburger, compact search, no history.
        mobile.value = true;
        const markup = await headerMarkup(view as NavigationView).finally(
          () => {
            mobile.value = false;
          },
        );
        const page = await browser.newPage({
          viewport: { width: 390, height: 120 },
        });
        try {
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><style>${sheet}</style></head>` +
              `<body style="margin:0">${markup}</body></html>`,
          );
          // The markup `Header`'s `unavailable` fallback renders, and a
          // stand-in for the phone's header actions (Station, bell, you).
          await page.evaluate(() => {
            const crumb = document.querySelector('.app-toolbar__breadcrumb')!;
            crumb.innerHTML =
              '<span class="app-toolbar__breadcrumb-current">Project brief for the long-running billing migration</span>' +
              '<button type="button" class="app-toolbar__icon-btn" aria-label="Reload to show this location">' +
              '<svg width="16" height="16" aria-hidden="true"></svg></button>';
            const actions = document.createElement('div');
            actions.style.cssText = 'flex:none;inline-size:136px';
            crumb.parentElement!.append(actions);
          });
          const reload = (await page
            .getByRole('button', { name: 'Reload to show this location' })
            .boundingBox())!;
          expect(reload.width).toBeGreaterThanOrEqual(44);
          expect(reload.height).toBeGreaterThanOrEqual(44);
          // Nothing clips it: the press at its centre reaches it.
          expect(
            await page.evaluate(
              ([x, y]) =>
                document
                  .elementFromPoint(x, y)
                  ?.closest('[aria-label="Reload to show this location"]') !=
                null,
              [reload.x + reload.width / 2, reload.y + reload.height / 2],
            ),
          ).toBe(true);
          const crumbBox = (await page
            .locator('.app-toolbar__breadcrumb')
            .boundingBox())!;
          expect(reload.x + reload.width).toBeLessThanOrEqual(
            crumbBox.x + crumbBox.width + 0.5,
          );
          const name = (await page
            .locator('.app-toolbar__breadcrumb-current')
            .boundingBox())!;
          // Room for the name: it ellipsizes, but never collapses to nothing.
          expect(name.width).toBeGreaterThanOrEqual(40);
          expect(name.x + name.width).toBeLessThanOrEqual(reload.x + 0.5);
        } finally {
          await page.close();
        }
      });
    }
  }
}

// A narrow window with the sidebar open leaves the bar about 580px. The search
// box keeps "Search" readable, so there it gives its place to the page's name.
test('in a narrow window the page name keeps its room and nothing runs under the search box', async () => {
  const markup = await headerMarkup(PANE);
  const page = await browser.newPage({ viewport: { width: 800, height: 120 } });
  try {
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><style>${css}</style></head>` +
        `<body style="margin:0 0 0 216px">${markup}</body></html>`,
    );
    // A trail of three, and a stand-in for the bar's own buttons at its end.
    await page.evaluate(() => {
      const crumb = document.querySelector('.app-toolbar__breadcrumb')!;
      const separator =
        '<span class="app-toolbar__breadcrumb-sep" aria-hidden="true">›</span>';
      crumb.innerHTML =
        '<span class="app-toolbar__breadcrumb-link">Customize</span>' +
        separator +
        '<span class="app-toolbar__breadcrumb-link">Agents</span>' +
        separator +
        '<span class="app-toolbar__breadcrumb-current">Compare the harbor map with last year’s printed edition</span>';
      const actions = document.createElement('div');
      actions.style.cssText = 'flex:none;inline-size:250px';
      crumb.parentElement!.append(actions);
    });
    const narrow = await page.evaluate(() => {
      const at = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const bar = document.querySelector('.app-toolbar')!;
      return {
        name: at('.app-toolbar__breadcrumb-current').width,
        crumbsEnd: at('.app-toolbar__breadcrumb').right,
        search: at('.app-toolbar__palette-entry').left,
        searchWidth: at('.app-toolbar__palette-entry').width,
        overflow: bar.scrollWidth - bar.clientWidth,
      };
    });
    expect(narrow.name).toBeGreaterThanOrEqual(80);
    expect(narrow.crumbsEnd).toBeLessThanOrEqual(narrow.search);
    expect(narrow.searchWidth).toBeLessThan(60);
    expect(narrow.overflow).toBe(0);
    // The Station's button as `HeaderActions` draws it. When the connection
    // drops, the word takes the name's place: the button, the search glyph and
    // the trail stay where they are, and no button leaves the bar.
    // The word has to fit there in this test's fallback font too, so the longest
    // one goes with a long name.
    for (const [name, dropped] of [
      ['Studio', 'Offline'],
      ['Workshop computer upstairs', 'Reconnecting…'],
    ] as const) {
      const at = (word: string | null) =>
        page.evaluate(
          ([name, word]) => {
            const bar = document.querySelector('.app-toolbar')!;
            const actions = bar.lastElementChild as HTMLElement;
            // One row, like the bar's own actions.
            actions.className = 'app-toolbar__actions';
            actions.style.inlineSize = 'auto';
            actions.innerHTML =
              '<button type="button" class="app-toolbar__icon-btn app-toolbar__conn">' +
              '<span style="inline-size:7px"></span>' +
              `<span class="app-toolbar__conn-label">${name}</span>` +
              (word
                ? ` <span class="app-toolbar__conn-state">${word}</span>`
                : '') +
              '<svg class="choice-caret" width="12" height="12"></svg></button>' +
              '<span style="flex:none;inline-size:130px"></span>';
            const box = (selector: string) => {
              const { left, right } = document
                .querySelector(selector)!
                .getBoundingClientRect();
              return [left, right];
            };
            const shown = (selector: string) => {
              const element = document.querySelector(selector);
              return (
                !!element &&
                getComputedStyle(element).visibility === 'visible' &&
                element.getBoundingClientRect().width > 0
              );
            };
            return {
              places: [
                '.app-toolbar__breadcrumb',
                '.app-toolbar__palette-entry',
                '.app-toolbar__conn',
              ].map(box),
              overflow: bar.scrollWidth - bar.clientWidth,
              name: shown('.app-toolbar__conn-label'),
              word: shown('.app-toolbar__conn-state'),
            };
          },
          [name, word] as const,
        );
      const calm = await at(null);
      expect(calm).toMatchObject({ name: true, word: false, overflow: 0 });
      expect(await at(dropped)).toEqual({
        ...calm,
        name: false,
        word: true,
      });
    }
  } finally {
    await page.close();
  }
});

// A connection drops without asking: what a finger is on its way to must still
// be there when it lands.
test('on a phone nothing moves when the Station goes offline, only the name gets shorter', async () => {
  mobile.value = true;
  const pane = await headerMarkup(PANE).finally(() => {
    mobile.value = false;
  });
  // Each computer has another fallback font here, and a person can choose their
  // own: wider letters must not move anything, either.
  for (const letters of ['', '* { letter-spacing: 0.06em !important }']) {
    for (const [width, trail] of [390, 375, 360, 320].flatMap((width) => [
      [width, true] as const,
      [width, false] as const,
    ])) {
      const context = `${width}${letters && ', wide letters'}`;
      const page = await browser.newPage({ viewport: { width, height: 120 } });
      try {
        await page.setContent(
          `<!doctype html><html data-theme="light"><head><style>${css} ${letters}</style></head>` +
            `<body style="margin:0">${pane}</body></html>`,
        );
        const at = (word: string | null) =>
          page.evaluate(
            ([word, trail]) => {
              const bar = document.querySelector('.app-toolbar')!;
              if (!trail)
                bar.querySelector('.app-toolbar__breadcrumb')?.remove();
              const search = bar.querySelector('.app-toolbar__palette-entry')!;
              bar.querySelector('.app-toolbar__actions')?.remove();
              const actions = document.createElement('div');
              actions.className = 'app-toolbar__actions';
              const icon = (name: string) =>
                `<button type="button" class="app-toolbar__icon-btn" aria-label="${name}"><svg width="16" height="16"></svg></button>`;
              actions.innerHTML =
                '<button type="button" class="app-toolbar__icon-btn app-toolbar__conn">' +
                '<span style="flex:none;inline-size:7px"></span>' +
                '<span class="app-toolbar__conn-label">Studio</span>' +
                (word
                  ? ` <span class="app-toolbar__conn-state app-toolbar__conn-state--said">${word}</span>`
                  : '') +
                '<svg class="choice-caret" width="14" height="14"></svg></button>' +
                icon('Inbox') +
                icon('More');
              actions.firstElementChild!.after(search);
              bar.append(actions);
              const word_ = document.querySelector('.app-toolbar__conn-state');
              return {
                places: [
                  '.app-toolbar__sidebar-toggle',
                  '.app-toolbar__logo',
                  '.app-toolbar__palette-entry',
                  '[aria-label="Inbox"]',
                  '[aria-label="More"]',
                ].map((selector) =>
                  Math.round(
                    document.querySelector(selector)!.getBoundingClientRect()
                      .left,
                  ),
                ),
                // Whole or sensibly shortened, or not there at all.
                names: [
                  ...bar.querySelectorAll(
                    '.app-toolbar__breadcrumb-link, .app-toolbar__breadcrumb-current',
                  ),
                ].map((name) => Math.round(name.getBoundingClientRect().width)),
                // Where the Station button ends: "Offline" grows to its left.
                station: Math.round(
                  bar
                    .querySelector('.app-toolbar__conn')!
                    .getBoundingClientRect().right,
                ),
                overflow: bar.scrollWidth - bar.clientWidth,
                fromLogo: Math.round(
                  (bar
                    .querySelector('.app-toolbar__breadcrumb-link')
                    ?.getBoundingClientRect().left ?? 0) -
                    bar
                      .querySelector('.app-toolbar__logo')!
                      .getBoundingClientRect().right,
                ),
                cut: !!word_ && word_.scrollWidth > word_.clientWidth,
              };
            },
            [word, trail] as const,
          );
        const calm = await at(null);
        expect(calm.overflow, context).toBe(0);
        // Four letters and the dots at least, or no name.
        const readable = (names: number[], when: string) => {
          for (const name of names)
            expect(name === 0 || name >= 34, `${name} ${when}`).toBe(true);
        };
        readable(calm.names, context);
        // Every usual phone shows it, clear of the logo; the narrowest may not.
        if (trail && width >= 360) {
          expect(Math.min(...calm.names)).not.toBe(0);
          expect(calm.fromLogo).toBeGreaterThanOrEqual(6);
        }
        for (const word of ['Offline', 'Busy']) {
          const { names, fromLogo: _, ...said } = await at(word);
          const { names: before, fromLogo: __, ...still } = calm;
          expect(said, `${word} at ${context}`).toEqual(still);
          readable(names, `with ${word} at ${context}`);
          for (const [index, name] of names.entries())
            expect(name).toBeLessThanOrEqual(before[index]);
        }
      } finally {
        await page.close();
      }
    }
  }
});

test('with room for both, the search box keeps its words beside a long page name', async () => {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 120 },
  });
  try {
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><style>${css}</style></head>` +
        `<body style="margin:0 0 0 216px">${await headerMarkup(PANE)}</body></html>`,
    );
    await page.evaluate(() => {
      document.querySelector('.app-toolbar__breadcrumb-current')!.textContent =
        'Compare the harbor map with last year’s printed edition';
      const actions = document.createElement('div');
      actions.style.cssText = 'flex:none;inline-size:250px';
      document.querySelector('.app-toolbar')!.append(actions);
    });
    const wide = await page.evaluate(() => {
      const at = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      return {
        name: at('.app-toolbar__breadcrumb-current').width,
        crumbsEnd: at('.app-toolbar__breadcrumb').right,
        search: at('.app-toolbar__palette-entry').left,
        searchWidth: at('.app-toolbar__palette-entry').width,
      };
    });
    expect(wide.searchWidth).toBeGreaterThanOrEqual(144);
    expect(wide.name).toBeGreaterThanOrEqual(80);
    expect(wide.crumbsEnd).toBeLessThanOrEqual(wide.search);
  } finally {
    await page.close();
  }
});

test('a Project route names the project in the phone toolbar', async () => {
  const project = { type: 'project', slug: 'demo' } as const;
  mobile.value = true;
  const markup = await headerMarkup(project);
  expect((await crumb(markup, 390, 'dark', 'project-crumb')).text).toBe(
    'Demo Project',
  );
  cleanup();
  mobile.value = false;
  expect(
    (await crumb(await headerMarkup(project), 1440, 'dark', 'project-crumb'))
      .crumbShown,
  ).toBe(false);
});

test('reserves the Windows caption area in the header that sits at the top right', async () => {
  const shell = () =>
    render(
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
  const caption = renderToStaticMarkup(<WindowsCaption />);
  for (const [width, ratio, theme] of [
    [1440, 1, 'light'],
    [1440, 1.5, 'dark'],
    [800, 1.5, 'dark'],
    [390, 1, 'light'],
    [390, 1.5, 'dark'],
  ] as const) {
    mobile.value = width <= 768;
    const { container, findByText, unmount } = shell();
    await findByText('Browser');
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
      unmount();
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
      const label = entry.locator('.app-toolbar__palette-entry-label');
      expect(await label.isVisible()).toBe(true);
      expect(
        await label.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight,
        ),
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
