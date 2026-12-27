/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { HomeGlyph, PlusGlyph } from '../components/icons/Glyph';
import { NavRow } from '../components/NavRow';
import { SIDEBAR_ICONS } from '../components/project-sidebar/nav-items';
import { ProjectSidebarHeader } from '../components/project-sidebar/ProjectSidebarHeader';
import { QuietRow } from '../components/project-sidebar/QuietRow';

const css = [
  'index.css',
  'components/NavRow.css',
  'components/Tag.css',
  'components/project-sidebar/ProjectSidebar.css',
  'components/project-sidebar/QuietSidebar.css',
  'components/chat-dock/ChatWorkspaceHeader.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, '..', path)))
  .join('\n')
  .replaceAll(
    '/fonts/dm-sans-latin.woff2',
    'data:font/woff2;base64,' +
      readFileSync(
        resolve(import.meta.dirname, '../../public/fonts/dm-sans-latin.woff2'),
      ).toString('base64'),
  );

const header = renderToStaticMarkup(
  <ProjectSidebarHeader
    appName="Station"
    homeLabel="Station Nightly"
    channelBadge="Nightly"
    isMobile={false}
    onGoHome={() => {}}
    onCloseMobile={() => {}}
  />,
);

const rows = renderToStaticMarkup(
  <>
    {['New chat', 'Home'].map((label) => (
      <QuietRow
        key={label}
        label={label}
        icon={label === 'Home' ? <HomeGlyph /> : <PlusGlyph />}
        current={false}
        collapsed={false}
        onSelect={() => {}}
        className={label === 'Home' ? '' : ' sidebar__quiet-new-chat'}
      />
    ))}
    <NavRow
      className="sidebar__nav-btn"
      icon={SIDEBAR_ICONS.chats}
      label="Chats"
    />
  </>,
);

test('the sidebar fits the Nightly label and keeps both headers aligned when scrolling to a setting', async () => {
  assertNoImportsSurvive(css);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 800 },
    });
    // A protruding sidebar descendant gives overflow:hidden room to pan
    // the whole shell when a nested scroller aligns its target at the top.
    await page.setContent(`<!doctype html><html class="is-desktop-mac"><style>${css}</style>
      <div id="root"><div class="app app--with-sidebar" data-chat-workspace>
        <aside class="sidebar">
          ${header}
          <div class="sidebar__body">${rows}</div>
          <div style="position:absolute;top:100%;width:1px;height:48px"></div>
        </aside>
        <div class="app__main">
          <header class="app-toolbar">Settings</header>
          <main class="main-content"><div class="content-view">
            <div style="flex:none;height:150vh"></div>
            <input value="Station"><select><option>General</option></select><textarea></textarea>
          </div></main>
          <div data-region="bottom" class="chat-dock is-collapsed">
            <div class="chat-workspace-header"><div class="chat-workspace-header__title-zone">
              <button class="chat-workspace-header__title">Chat</button>
            </div></div>
          </div>
        </div>
      </div></div>`);
    const loaded = await page.evaluate(async () => {
      const faces = await document.fonts.load(
        '600 13px "DM Sans"',
        'Station Nightly',
      );
      await document.fonts.ready;
      return faces.length;
    });
    expect(loaded).toBeGreaterThan(0);
    for (const scale of [1.25, 1]) {
      const measurements = await page
        .locator('.sidebar__header')
        .evaluate((header, value) => {
          document.documentElement.style.setProperty(
            '--st-font-scale',
            String(value),
          );
          const bounds = header.getBoundingClientRect();
          return Array.from(
            header.querySelectorAll(
              '.sidebar__brand-name, .sidebar__brand-name > span',
            ),
            (el) => {
              const rect = el.getBoundingClientRect();
              return {
                name: el.textContent,
                width: el.clientWidth,
                content: el.scrollWidth,
                top: rect.top - bounds.top,
                bottom: bounds.bottom - rect.bottom,
              };
            },
          );
        }, scale);
      expect(measurements).toHaveLength(3);
      for (const { name, width, content, top, bottom } of measurements) {
        const label = `${name} at ${scale * 100}%`;
        expect(width, label).toBeGreaterThan(0);
        expect(content, label).toBeLessThanOrEqual(width);
        expect(top, label).toBeGreaterThanOrEqual(0);
        expect(bottom, label).toBeGreaterThanOrEqual(0);
      }
    }
    await page
      .locator('textarea')
      .evaluate((el) => el.scrollIntoView({ block: 'start' }));
    expect(
      await page.locator('.content-view').evaluate((el) => el.scrollTop),
    ).toBeGreaterThan(0);
    for (const selector of ['.app-toolbar', '.sidebar__header']) {
      expect((await page.locator(selector).boundingBox())?.y).toBe(0);
    }
    const labels = await page
      .locator('.sidebar__project-name, .nav-row__label')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left));
    expect(labels).toHaveLength(3);
    expect(new Set(labels).size).toBe(1);
    for (const density of ['comfortable', 'compact']) {
      await page.evaluate(
        (value) => (document.documentElement.dataset.density = value),
        density,
      );
      const fonts = await page
        .locator('.nav-row__label, input, select, textarea')
        .evaluateAll((els) =>
          els.map((el) => {
            const style = getComputedStyle(el);
            return [style.fontSize, style.fontFamily];
          }),
        );
      expect(fonts).toHaveLength(4);
      for (const font of fonts) expect(font).toEqual(fonts[0]);
      expect(
        await page
          .locator('.chat-workspace-header__title')
          .evaluate((el) => getComputedStyle(el).fontSize),
      ).toBe('14px');
    }
  } finally {
    await browser.close();
  }
});
