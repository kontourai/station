import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * A control that goes off (or leaves) while it holds focus used to strand
 * focus on `body`: a disabled button takes no keys, so the first Escape did
 * nothing (the automation editor's Name-taken refusal, found live). The shared
 * dialog surface now keeps focus inside. This mounts the real `Dialog` and its
 * stylesheet in Chromium and uses the keyboard: press the primary action, then
 * Escape once.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {Dialog} from './src-ui/src/components/Dialog';
  function App() {
    const [open, setOpen] = React.useState(false);
    const [pending, setPending] = React.useState(false);
    const [gone, setGone] = React.useState(false);
    window.__closes = 0;
    return (
      <>
        <main>
          <button id="open" type="button" onClick={() => setOpen(true)}>Open</button>
        </main>
        {open && (
          <Dialog
            title="Pending write"
            closeLabel="Close pending write"
            onClose={() => { window.__closes += 1; setOpen(false); setPending(false); setGone(false); }}
            returnFocusTarget={document.getElementById('open')}
            footer={
              <>
                <button id="send" type="button" disabled={pending} onClick={() => setPending(true)}>Send</button>
                {!gone && (
                  <button id="remove" type="button" onClick={() => setGone(true)}>Remove me</button>
                )}
              </>
            }
          >
            <input id="field" aria-label="Field" />
          </Dialog>
        )}
      </>
    );
  }
  createRoot(document.getElementById('root')).render(<App />);
`;

const activeState = `(() => {
  const active = document.activeElement;
  const dialog = document.querySelector('[role="dialog"]');
  return {
    inside: Boolean(dialog && active && dialog.contains(active)),
    disabled: Boolean(active && active.matches(':disabled')),
    body: active === document.body,
  };
})()`;

for (const [label, width, height] of [
  ['desktop', 1440, 900],
  ['phone', 390, 844],
] as const) {
  for (const [name, control] of [
    ['disabled while pending', '#send'],
    ['removed while focused', '#remove'],
  ] as const) {
    test(`${label}: a control ${name} leaves focus in the dialog, and Escape closes it once, back on its opener`, async () => {
      const { page, browser, errors } = await scrollBrowserFixture(fixture);
      try {
        await page.addStyleTag({
          content: resolveCssImports(resolve('src-ui/src/index.css')),
        });
        await page.setViewportSize({ width, height });
        await page.locator('#open').focus();
        await page.keyboard.press('Enter');
        await page.getByRole('dialog', { name: 'Pending write' }).waitFor();

        await page.locator(control).focus();
        await page.keyboard.press('Enter');
        // Let the browser run its own focus fix-up before looking.
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        );
        expect(await page.evaluate(activeState)).toEqual({
          inside: true,
          disabled: false,
          body: false,
        });

        await page.keyboard.press('Escape');
        await page
          .getByRole('dialog', { name: 'Pending write' })
          .waitFor({ state: 'detached' });
        expect(await page.evaluate('window.__closes')).toBe(1);
        await expect
          .poll(() =>
            page.evaluate(
              () => document.activeElement === document.getElementById('open'),
            ),
          )
          .toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 60_000);
  }
}
