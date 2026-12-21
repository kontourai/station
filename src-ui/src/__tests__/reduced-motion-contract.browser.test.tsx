/**
 * Motion that the stylesheets own, in Chromium with the real cascade: a
 * leaving chat notice runs on the motion tokens (no inline timing the ratchet
 * cannot see), and the person's own Reduced setting (`data-motion`) zeroes a
 * staggered list's delays as the device setting does (docs/design/motion.md).
 *
 * Like the turn-rail tests, a local run without worktree browsers exports
 * PLAYWRIGHT_BROWSERS_PATH.
 */
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';

const ROOT = resolve(import.meta.dirname, '../../..');

test('a leaving chat notice runs on the motion tokens, and Reduced collapses it', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {EphemeralMessage} from './src-ui/src/components/chat/EphemeralMessage';
    createRoot(document.getElementById('root')).render(
      <EphemeralMessage msg={{id:'notice',content:'Retry failed'}} idx={0} fontSize={14} isRemoving onDismiss={() => {}}/>
    );
  `,
    [shellStubs],
  );
  try {
    await page.addStyleTag({ content: appCss() });
    // A leaving notice has no visible box; it is there to be timed.
    await page.waitForSelector('.ephemeral-message.removing', {
      state: 'attached',
    });
    const timing = () =>
      page.evaluate(() => {
        const notice = document.querySelector('.ephemeral-message')!;
        const style = getComputedStyle(notice);
        return {
          duration: style.transitionDuration,
          base: getComputedStyle(document.documentElement)
            .getPropertyValue('--motion-base')
            .trim(),
        };
      });
    const standard = await timing();
    expect(standard.duration).toBe(`${standard.base}, ${standard.base}`);
    await page.evaluate(() => {
      document.documentElement.dataset.motion = 'reduce';
    });
    expect((await timing()).duration).toBe('0s');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Reduced motion shows every staggered list row without a delay', async () => {
  const css = resolveCssImports(
    resolve(ROOT, 'src-ui/src/components/SplitPaneLayout.css'),
  );
  assertNoImportsSurvive(css);
  const { browser, page } = await scrollBrowserFixture(
    `
    const list = document.createElement('ul');
    list.className = 'entrance-stagger';
    for (let index = 0; index < 6; index += 1)
      list.append(Object.assign(document.createElement('li'), { textContent: 'Row ' + index }));
    document.getElementById('root').append(list);
  `,
  );
  try {
    await page.addStyleTag({ content: appCss() + css });
    const rows = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll('.entrance-stagger > *'),
          (row) => {
            const style = getComputedStyle(row);
            return `${style.animationName} ${style.animationDelay}`;
          },
        ),
      );
    // The stagger is real without the setting...
    expect(new Set(await rows()).size).toBeGreaterThan(1);
    await page.evaluate(() => {
      document.documentElement.dataset.motion = 'reduce';
    });
    // ...and gone with it.
    expect(new Set(await rows())).toEqual(new Set(['none 0s']));
  } finally {
    await browser.close();
  }
});
