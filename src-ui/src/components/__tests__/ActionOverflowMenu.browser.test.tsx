import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../__tests__/scroll-browser-fixture';

/*
 * An open menu whose rows change, in Chromium with the production component
 * and stylesheets. jsdom lays nothing out and does not send a removed row's
 * focus events, so placement and focus are only real here.
 */
const CSS = resolveCssImports(resolve(import.meta.dirname, '../../index.css'));

const FIXTURE = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ActionOverflowMenu} from './src-ui/src/components/ActionOverflowMenu';
const rows = (names) => names.map((name) => ({key:name, label:name,
  onSelect:() => { window.chosen = name; }}));
function Actions() {
  const [names, setNames] = useState(['Rename', 'Inventory', 'Copy chat ID', 'Copy link']);
  window.setRows = setNames;
  return <div style={{position:'fixed', right:20, bottom:12}}>
    <ActionOverflowMenu label="Actions" actions={rows(names)} />
  </div>;
}
createRoot(document.getElementById('root')).render(<Actions/>);
`;

async function openMenu(viewport = { width: 1000, height: 400 }) {
  const { browser, page, errors } = await scrollBrowserFixture(FIXTURE, [], {
    viewport,
  });
  await page.addStyleTag({ content: CSS });
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menu').waitFor();
  return { browser, page, errors };
}

const setRows = (page: Page, names: string[]) =>
  page.evaluate(
    (next) =>
      (window as unknown as { setRows(names: string[]): void }).setRows(next),
    names,
  );

const boxes = async (page: Page) => {
  const menu = (await page.getByRole('menu').boundingBox())!;
  const trigger = (await page
    .getByRole('button', { name: 'Actions', exact: true })
    .boundingBox())!;
  return { menu, trigger };
};

test('an open menu keeps its place beside the trigger as rows leave and arrive', async () => {
  const { browser, page, errors } = await openMenu();
  try {
    await setRows(page, ['Rename', 'Inventory']);
    await expect.poll(() => page.getByRole('menuitem').count()).toBe(2);
    let { menu, trigger } = await boxes(page);
    const gap = trigger.y - (menu.y + menu.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(8);

    // More rows than the room above holds: capped, on screen, and scrolling.
    await setRows(
      page,
      Array.from({ length: 30 }, (_, index) => `Row ${index}`),
    );
    await expect.poll(() => page.getByRole('menuitem').count()).toBe(30);
    ({ menu, trigger } = await boxes(page));
    expect(menu.y).toBeGreaterThanOrEqual(0);
    expect(menu.y + menu.height).toBeLessThanOrEqual(trigger.y);

    await page.getByRole('menuitem', { name: 'Row 29', exact: true }).click();
    expect(
      await page.evaluate(
        () => (window as unknown as { chosen?: string }).chosen,
      ),
    ).toBe('Row 29');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a menu opened downward moves above when new rows no longer fit below', async () => {
  const { browser, page, errors } = await openMenu();
  try {
    await page
      .getByRole('button', { name: 'Actions', exact: true })
      .evaluate((trigger) => {
        const row = trigger.parentElement!;
        row.style.bottom = '';
        row.style.top = '220px';
        window.dispatchEvent(new Event('resize'));
      });
    await setRows(page, ['Rename', 'Inventory']);
    await expect
      .poll(async () => {
        const { menu, trigger } = await boxes(page);
        return menu.y > trigger.y;
      })
      .toBe(true);
    await setRows(page, ['Rename', 'Inventory', 'Three', 'Four', 'Five']);
    await expect
      .poll(async () => {
        const { menu, trigger } = await boxes(page);
        return menu.y >= 0 && menu.y + menu.height <= trigger.y;
      })
      .toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('the keyboard keeps working when the focused row leaves', async () => {
  const { browser, page, errors } = await openMenu();
  try {
    await page.keyboard.press('End');
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toContain('Copy link');
    await setRows(page, ['Rename', 'Inventory']);
    await expect.poll(() => page.getByRole('menuitem').count()).toBe(2);
    await page.keyboard.press('ArrowDown');
    expect(
      await page.evaluate(() => document.activeElement?.textContent),
    ).toContain('Rename');
    await page.keyboard.press('Escape');
    expect(await page.getByRole('menu').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
