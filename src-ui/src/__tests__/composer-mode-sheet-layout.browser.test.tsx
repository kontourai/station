import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { waitForPickerPaint } from './approval-picker-fixture';
import {
  captureSettledScreenshot,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

// The production picker, opened from a real trigger, with the account state
// that shows the "save as default" checkbox.
const fixture = `
import React, {useRef, useState} from 'react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {createRoot} from 'react-dom/client';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {AccountPreferencesContext} from './src-ui/src/contexts/AccountPreferencesContext';
import {ComposerModeSheet} from './src-ui/src/components/badges/ComposerModeSheet';
const client = new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity,refetchOnMount:false}}});
client.setQueryData(['feature-previews','default'],[{id:'autopilot-mode', enabled:true}]);
const account = {status:'account', saving:false, retrying:false, waitingForConnection:false, error:false, conflict:false, save(){throw new Error('Timer changed account preferences')}, retry(){}};
function Host() {
  const trigger = useRef(null);
  const [seconds, onPick] = useState();
  return <div style={{position:'fixed',left:16,bottom:16}}>
    <button ref={trigger} type="button">Approval</button>
    <ComposerModeSheet triggerRef={trigger} effectiveMode="ask" engineConnectionId="codex"
      onClose={()=>{}} onSelect={()=>{}} sourceNote="From adapter default" isNewSession draftAutopilot={{seconds, onPick}} />
  </div>;
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={client}><DialogHistoryHostBoundary><AccountPreferencesContext.Provider value={account}><Host/></AccountPreferencesContext.Provider></DialogHistoryHostBoundary></QueryClientProvider>);
`;

test('approval picker aligns its controls and toggles Autopilot independently on phone and desktop in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.addStyleTag({
      // The app's cascade order: index.css, then the chat styles that own
      // the popover panel and `composer-actions-menu` rows.
      content:
        resolveCssImports(resolve(import.meta.dirname, '../index.css')) +
        resolveCssImports(
          resolve(import.meta.dirname, '../components/control-surfaces.css'),
        ) +
        resolveCssImports(
          resolve(import.meta.dirname, '../components/chat/chat.css'),
        ),
    });
    const out = resolve('.kontourai/composer-mode-sheet');
    mkdirSync(out, { recursive: true });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [375, 390, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const sheet = page.getByRole('dialog', { name: 'Approval mode' });
        await sheet.getByText('Applies when the chat starts').waitFor();
        await waitForPickerPaint(page);
        const edges = await sheet.evaluate((root) => {
          // Where text starts: the content box of each element.
          const contentLeft = (el: Element) =>
            el.getBoundingClientRect().left +
            parseFloat(getComputedStyle(el).paddingLeft);
          const find = (text: string) =>
            [...root.querySelectorAll('p, label')].find((el) =>
              el.textContent?.trim().startsWith(text),
            )!;
          const row = root.querySelector('[role="radiogroup"] > label')!;
          return {
            row: contentLeft(row),
            source: find('From adapter default').getBoundingClientRect().left,
            applies: root
              .querySelector('.responsive-dialog-header span')!
              .getBoundingClientRect().left,
            title: root
              .querySelector('.responsive-dialog-header strong')!
              .getBoundingClientRect().left,
            save: find('Save as my Codex default').getBoundingClientRect().left,
          };
        });
        const hour = sheet.getByRole('button', { name: '1 hour', exact: true });
        expect((await hour.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        await hour.click();
        expect(await hour.getAttribute('aria-pressed')).toBe('true');
        expect(
          await sheet.getByRole('radio', { name: /^Ask first/ }).isChecked(),
        ).toBe(true);
        await waitForPickerPaint(page);
        await captureSettledScreenshot(page, `${out}/${width}-${theme}.png`);
        await hour.click();
        expect(await hour.getAttribute('aria-pressed')).toBe('false');
        expect(await sheet.getByText('Autopilot · Off').isVisible()).toBe(true);
        expect(Math.abs(edges.applies - edges.title)).toBeLessThanOrEqual(1);
        for (const note of ['source', 'save'] as const)
          expect(
            Math.abs(edges[note] - edges.row),
            `${note} at ${width}px ${theme}`,
          ).toBeLessThanOrEqual(1);
        const comparison = sheet.getByText('Compare other Codex modes');
        const detail = sheet.getByText(/File writes stay sandboxed/);
        expect(await detail.isVisible()).toBe(false);
        expect(
          await sheet
            .getByText(/Codex asks about untrusted commands/)
            .isVisible(),
        ).toBe(true);
        await comparison.focus();
        await page.keyboard.press('Enter');
        await detail.waitFor({ state: 'visible' });
        expect(
          await sheet.getByRole('radio', { name: /^Ask first/ }).isChecked(),
        ).toBe(true);
        await page.keyboard.press('Enter');
        await detail.waitFor({ state: 'hidden' });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
