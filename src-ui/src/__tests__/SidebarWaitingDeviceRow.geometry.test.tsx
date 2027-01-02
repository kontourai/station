/**
 * The sidebar's row for a device that isn't set up as the owner's yet, in
 * Chromium: both lines are seen, the second starts where the label's words
 * do, and with large text the row grows instead of scrolling by itself.
 */

import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = ['../index.css', '../components/project-sidebar/ProjectSidebar.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

// Only the row imports its styles here. No Home route or notice is mounted.
const chatSidebar = `
  import { createRoot } from 'react-dom/client';
  import SidebarWaitingDeviceRow from './src-ui/src/views/home/HomeWaitingDeviceNotice';
  history.replaceState(null, '', '/chats');
  createRoot(document.getElementById('root')).render(
    <div style={{inlineSize:216}}>
      <div className="sidebar__waiting-device" id="frame">
        <SidebarWaitingDeviceRow />
      </div>
    </div>
  );
`;

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
// A run that requires a browser must fail without one, never skip to green.
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

describe.skipIf(!chromiumAvailable)(
  'the sidebar row of a device waiting for its owner',
  () => {
    test.each([
      ['normal text', '100%'],
      ['large text', '200%'],
    ])(
      'with %s both lines are seen and the row has no scroll area of its own',
      async (_label, size) => {
        const {
          browser,
          page: pg,
          errors,
        } = await scrollBrowserFixture(chatSidebar, [], {
          viewport: { width: 390, height: 800 },
        });
        try {
          await pg.addStyleTag({ content: css });
          await pg.evaluate((fontSize) => {
            document.documentElement.dataset.theme = 'light';
            document.documentElement.style.fontSize = fontSize;
          }, size);
          await pg.locator('#frame').waitFor();
          expect(errors).toEqual([]);
          const box = await pg.evaluate(() => {
            const hint = document.querySelector(
              '.sidebar__waiting-device .empty__description',
            ) as HTMLElement;
            const label = document.querySelector(
              '.empty__label',
            ) as HTMLElement;
            const frame = document.getElementById('frame') as HTMLElement;
            const style = getComputedStyle(hint);
            const range = document.createRange();
            range.selectNodeContents(label);
            return {
              hintText: hint.textContent,
              hintHeight: hint.getBoundingClientRect().height,
              hintVisible:
                style.display !== 'none' &&
                style.visibility !== 'hidden' &&
                Number(style.opacity) > 0,
              hintLeft: hint.getBoundingClientRect().left,
              labelWordsLeft: range.getBoundingClientRect().left,
              frameScrolls: frame.scrollHeight > frame.clientHeight + 1,
              hintBottom: hint.getBoundingClientRect().bottom,
              frameBottom: frame.getBoundingClientRect().bottom,
            };
          });
          expect(box.hintText).toBe(
            'If this is your Station, confirm it on the computer Station runs on, in Manage Station › Devices with access.',
          );
          expect(box.hintVisible).toBe(true);
          expect(box.hintHeight).toBeGreaterThan(0);
          // Its words start where the label's do.
          expect(Math.abs(box.hintLeft - box.labelWordsLeft)).toBeLessThan(1);
          // The row grows with the text: nothing scrolls inside it, nothing is cut.
          expect(box.frameScrolls).toBe(false);
          expect(box.hintBottom).toBeLessThanOrEqual(box.frameBottom + 0.5);
        } finally {
          await browser.close();
        }
      },
    );
  },
);
