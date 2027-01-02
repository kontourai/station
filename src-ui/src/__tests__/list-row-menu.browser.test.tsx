import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {NeedRow} from './src-ui/src/components/needs/NeedRow';
const now = Date.now();
createRoot(document.getElementById('root')).render(
  <NavigationProvider><ul className="needs-list" style={{containerType: 'inline-size', width: 358}}>
    <NeedRow
      need={{key: 'a', kind: 'failed', title: 'Farm stand price list', place: 'Market kitchen', at: now, action: 'See why', target: {automation: 'a'}}}
      now={now} onOpen={() => {}}
      menuItems={[
        {id: 'snooze-hour', label: 'Snooze for an hour', onSelect: () => { document.title = 'snoozed'; }},
        {id: 'dismiss', label: 'Mark done', onSelect: () => {}},
      ]}
    />
  </ul></NavigationProvider>);
`;

test('on a phone a screen reader reaches the row menu that a finger holds for', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const trigger = page.getByRole('button', {
      name: 'Actions for Farm stand price list',
    });
    // In the accessibility tree, named, and it takes no room from the words.
    await trigger.waitFor({ state: 'attached' });
    const room = await trigger.evaluate((element) => {
      const slot = element.closest('.need-row__menu')!;
      const box = slot.getBoundingClientRect();
      return {
        width: box.width,
        pointer: getComputedStyle(slot).pointerEvents,
        position: getComputedStyle(slot).position,
      };
    });
    expect(room).toEqual({ width: 1, pointer: 'auto', position: 'absolute' });

    // What a screen reader's press does.
    await trigger.evaluate((element) => (element as HTMLElement).click());
    const snooze = page.getByRole('menuitem', { name: 'Snooze for an hour' });
    await snooze.waitFor();
    expect(
      await page.getByRole('menuitem', { name: 'Mark done' }).isVisible(),
    ).toBe(true);
    await snooze.click();
    expect(await page.title()).toBe('snoozed');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
