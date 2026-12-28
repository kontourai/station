import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Where the shared floating row menu opens, measured in Chromium with the real
 * component: a menu with a long title must keep the width its content wants
 * (the pull-request menus in the Inbox and on a Task have one), end at its
 * trigger on a desktop, and stay inside a 390px phone. Placing a menu from a
 * provisional anchor once narrowed such a menu from about 600px to 208px and
 * pushed it past the phone's right edge.
 */
const LONG =
  'Open pull request #5406: Let any Customize item be pinned to the sidebar with its own dot and order';

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {AnchoredMenuActions} from './src-ui/src/components/AnchoredMenuActions';
  const items = [
    {id:'open', label:${JSON.stringify(LONG)}, onSelect:()=>{}},
    {id:'dismiss', label:'Dismiss', onSelect:()=>{}},
  ];
  createRoot(document.getElementById('root')).render(
    <div style={{height: 600}}>
      <div id="row" style={{position:'absolute', top:40, left:8, right:8, display:'flex', justifyContent:'space-between', alignItems:'center'}}>
        <span>A pull request row</span>
        <span id="tail"><AnchoredMenuActions items={items} label="Pull request actions" /></span>
      </div>
      <div id="side" style={{position:'absolute', top:200, left:0, width:240, height:40}}>
        <AnchoredMenuActions items={items} label="Beside actions" placeBeside={() => document.getElementById('side')} />
      </div>
      <div style={{position:'absolute', top:320, left:8}}>
        <AnchoredMenuActions items={[{id:'a', label:'Unpin from sidebar', onSelect:()=>{}}, {id:'b', label:'Move up', onSelect:()=>{}}]} label="Short actions" />
      </div>
    </div>);
`;

const measure = (page: import('@playwright/test').Page, name: string) =>
  page.evaluate((label) => {
    const trigger = document
      .querySelector(`button[aria-label="${label}"]`)!
      .getBoundingClientRect();
    const menu = document
      .querySelector(`[role="menu"][aria-label="${label}"]`)!
      .getBoundingClientRect();
    return {
      width: Math.round(menu.width),
      left: Math.round(menu.left),
      right: Math.round(menu.right),
      triggerRight: Math.round(trigger.right),
      viewport: window.innerWidth,
    };
  }, name);

test.skipIf(!chromiumIsInstalled(resolve(import.meta.dirname, '../../..')))(
  'a long-title row menu keeps its width and stays inside the viewport, on a desktop and on a 390px phone',
  async () => {
    const results: Record<string, Awaited<ReturnType<typeof measure>>> = {};
    for (const [where, width] of [
      ['desktop', 1000],
      ['phone', 390],
    ] as const) {
      const { page, browser, errors } = await scrollBrowserFixture(
        fixture,
        [],
        { viewport: { width, height: 700 } },
      );
      try {
        const css = resolveCssImports(resolve('src-ui/src/index.css'));
        await page.addStyleTag({ content: css });
        await page
          .getByRole('button', { name: 'Pull request actions' })
          .click();
        await page.waitForTimeout(300);
        results[where] = await measure(page, 'Pull request actions');
        expect(errors).toEqual([]);

        // Beside an anchor: the same menu, the same width, level and to its right.
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Beside actions' }).click();
        await page.waitForTimeout(300);
        const beside = await measure(page, 'Beside actions');
        const anchorRight = await page.evaluate(() =>
          Math.round(
            document.getElementById('side')!.getBoundingClientRect().right,
          ),
        );
        if (where === 'desktop') {
          expect(beside.left).toBe(anchorRight + 4);
          expect(beside.width).toBe(results.desktop.width);
        } else {
          // Never past the phone's edge, whatever the anchor.
          expect(beside.right).toBeLessThanOrEqual(beside.viewport);
        }
        await page.keyboard.press('Escape');

        // A short menu is as wide as it always was.
        await page.getByRole('button', { name: 'Short actions' }).click();
        await page.waitForTimeout(300);
        const short = await measure(page, 'Short actions');
        expect(short.width).toBeLessThan(260);
        expect(short.left).toBeGreaterThanOrEqual(8);
      } finally {
        await browser.close();
      }
    }
    const { desktop, phone } = results;
    // Desktop: the width the content wants, ending at its trigger.
    expect(desktop.width).toBeGreaterThan(500);
    expect(Math.abs(desktop.right - desktop.triggerRight)).toBeLessThanOrEqual(
      1,
    );
    expect(desktop.left).toBeGreaterThanOrEqual(8);
    // Phone: as wide as the screen allows, wholly inside it.
    expect(phone.width).toBeGreaterThan(300);
    expect(phone.left).toBeGreaterThanOrEqual(0);
    expect(phone.right).toBeLessThanOrEqual(phone.viewport);
  },
  60_000,
);
