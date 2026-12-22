import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { fixtures } from './project-settings-fixtures';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The Gallery's phone audit over real Project settings, inside the shell's
// order of route outlet, footer slot and chat dock.
const phone = (section: string) => `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {navigationStore} from './src-ui/src/contexts/navigation-store';
import {DetailFooterSlot} from './src-ui/src/components/DetailFooterSlot';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {ProjectSettingsView} from './src-ui/src/views/ProjectSettingsView';
navigationStore.navigate('/projects/demo/settings?section=${section}');
document.documentElement.style.setProperty('--dock-slot-size','53px');
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
    <NavigationProvider>
      <DialogHistoryHostBoundary>
        <div className="app__main">
          <main className="main-content">
            <div className="content-view"><ProjectSettingsView slug="demo"/></div>
          </main>
          <DetailFooterSlot/>
          <div className="chat-dock is-collapsed" style={{position:'fixed',inset:'auto 0 0',height:53}}>Chats</div>
        </div>
      </DialogHistoryHostBoundary>
    </NavigationProvider>
  </QueryClientProvider>
);
`;

async function openPhone(section: string) {
  const fixture = await scrollBrowserFixture(phone(section), [fixtures], {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const { page } = fixture;
  page.setDefaultTimeout(5000);
  const base = await page.addStyleTag({
    content:
      resolveCssImports(
        resolve(import.meta.dirname, '../components/editor-controls.css'),
      ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
  });
  await base.evaluate((element) => document.head.prepend(element));
  await page.addStyleTag({
    content:
      'html,body,#root,.app__main{height:100%;margin:0}*,*::before,*::after{box-sizing:border-box}',
  });
  return fixture;
}

const audit = (page: Page) =>
  page.evaluate(HIT_TARGET_AUDIT) as Promise<HitTargetAudit>;

/** Pairs in which a Save bar button competes with a control on the page. */
async function saveBarOverlaps(page: Page) {
  const { overlapPairs } = await audit(page);
  return overlapPairs
    .filter(({ layered }) => !layered)
    .map(({ first, second }) => `${first} / ${second}`)
    .filter((pair) => /\b(Save|Discard|Retry|Review your changes)$/.test(pair));
}

test('each way a phone chat can use the folder is a full-size target', async () => {
  const { browser, page, errors } = await openPhone('workspace');
  try {
    const worktree = page.getByRole('radio', {
      name: 'A Git worktree per chat',
    });
    await worktree.waitFor();
    const { smallTargets } = await audit(page);
    expect(
      smallTargets.filter(({ anchor }) => anchor.includes('radio')),
    ).toEqual([]);
    // The far corner of the row, clear of the circle and its words.
    const row = worktree.locator('xpath=..');
    await row.evaluate((element) =>
      element.scrollIntoView({ block: 'center' }),
    );
    const box = (await row.boundingBox())!;
    const corner = { x: box.x + box.width - 4, y: box.y + 4 };
    expect(corner.y).toBeLessThan(844 - 53);
    await page.touchscreen.tap(corner.x, corner.y);
    expect(await worktree.isChecked()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('the phone Save bar never covers a field, at one row or when it wraps', async () => {
  const { browser, page, errors } = await openPhone('general');
  try {
    const name = page.getByRole('textbox', { name: 'Name *' });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const outlet = page.locator('.content-view');
    const settled = async () => {
      // The page takes the bar's new height on the next frame.
      await expect
        .poll(async () => {
          const bar = (await save.locator('xpath=..').boundingBox())!;
          const view = (await outlet.boundingBox())!;
          return Math.round(view.y + view.height - bar.y);
        })
        .toBe(0);
      // Every scroll position: a field may meet the bar at only some of them.
      const { height, reach } = await outlet.evaluate((element) => ({
        height: element.clientHeight,
        reach: element.scrollHeight - element.clientHeight,
      }));
      for (let top = 0; top <= reach; top += Math.round(height / 6)) {
        await outlet.evaluate((element, value) => {
          element.scrollTop = value;
        }, top);
        expect(await saveBarOverlaps(page), `scrolled to ${top}px`).toEqual([]);
      }
      const bar = (await save.locator('xpath=..').boundingBox())!;
      return Math.round(bar.height);
    };
    await name.fill('Updated project');
    await save.waitFor();
    const oneRow = await settled();
    // A blank name adds a sentence and a second action, so the bar wraps.
    await name.fill('');
    await page.getByRole('button', { name: 'Save', exact: true }).waitFor();
    await expect.poll(() => save.isDisabled()).toBe(true);
    expect(await settled()).toBeGreaterThan(oneRow);
    // Fixing it shrinks the bar, and the page takes the room back.
    await name.fill('Updated project');
    await expect.poll(() => save.isDisabled()).toBe(false);
    expect(await settled()).toBe(oneRow);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
