import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * The command launcher and the Active work phone sheet now open through the
 * shared dialog surface. jsdom cannot prove real focus order or that the key
 * lands on the surface, so this mounts the real components and the real
 * stylesheet in Chromium and uses the keyboard the way a person does: the
 * dialog takes focus, Tab never leaves it, Escape closes it, and focus is back
 * on the button that opened it.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {CommandLauncher} from './src-ui/src/components/chat-dock/CommandLauncher';
  import {ActiveWorkContextFrame} from './src-ui/src/components/chat-dock/ActiveWorkContextFrame';
  const session = {
    id: 'task-1', agentSlug: 'codex', agentName: 'Codex', title: 'Active work',
    source: 'manual', messages: [], input: '', attachments: [], queuedMessages: [],
    status: 'idle', createdAt: 1, updatedAt: 2, inputHistory: [], projectSlug: 'station', projectName: 'Station',
  };
  const gitStatus = { isRepo: true, branch: 'main', changes: [' M a.ts', ' M b.ts'], staged: 0, unstaged: 2, untracked: 0, lastCommit: null, ahead: 0, behind: 0 };
  function App() {
    const [launcher, setLauncher] = React.useState(false);
    const [sheet, setSheet] = React.useState(false);
    return (
      <>
        <header><a href="#top">Skip</a></header>
        <main>
          <button id="open-launcher" type="button" onClick={() => setLauncher(true)}>Open launcher</button>
          <button id="open-sheet" type="button" onClick={() => setSheet(true)}>Open sheet</button>
        </main>
        {launcher && (
          <CommandLauncher
            context={{ project: 'Station', agent: 'Codex', model: 'm', mode: 'bottom', attachments: [] }}
            returnFocusTarget={document.getElementById('open-launcher')}
            onClose={() => setLauncher(false)}
            onConfirm={() => {}}
          />
        )}
        {sheet && (
          <ActiveWorkContextFrame
            panel="files" isMobile session={session} gitStatus={gitStatus} link={{projectSlug: null, projectId: null, dockProjectSlug: null, openPathInMain: () => {}}} readsSessionDirectory={false}
            returnFocusTarget={document.getElementById('open-sheet')}
            onClose={() => setSheet(false)} onOpenProjectContext={() => {}}
          />
        )}
      </>
    );
  }
  createRoot(document.getElementById('root')).render(<App />);
`;

const activeInside = (selector: string) =>
  `Boolean(document.activeElement?.closest(${JSON.stringify(selector)}))`;

for (const [label, width, height] of [
  ['desktop', 1440, 900],
  ['phone', 390, 844],
] as const) {
  for (const [name, opener, dialogName] of [
    ['command launcher', '#open-launcher', 'Command launcher'],
    ['Active work sheet', '#open-sheet', 'Active work files'],
  ] as const) {
    // The Active work frame is a phone sheet; on desktop it is an in-pane
    // aside (see its own tests), so it is exercised at phone width only.
    if (name === 'Active work sheet' && label === 'desktop') continue;
    test(`${label} ${name}: takes focus, keeps Tab inside, closes on Escape and returns focus to its opener`, async () => {
      const { page, browser, errors } = await scrollBrowserFixture(fixture);
      try {
        await page.addStyleTag({
          content: resolveCssImports(resolve('src-ui/src/index.css')),
        });
        await page.setViewportSize({ width, height });
        await page.locator(opener).focus();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: dialogName });
        await dialog.waitFor();

        // Focus is in the dialog now, and stays there through a full lap.
        await expect
          .poll(() => page.evaluate(activeInside('[role="dialog"]')))
          .toBe(true);
        for (let press = 0; press < 12; press += 1) {
          await page.keyboard.press('Tab');
          expect(await page.evaluate(activeInside('[role="dialog"]'))).toBe(
            true,
          );
        }
        for (let press = 0; press < 12; press += 1) {
          await page.keyboard.press('Shift+Tab');
          expect(await page.evaluate(activeInside('[role="dialog"]'))).toBe(
            true,
          );
        }

        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        await expect
          .poll(() =>
            page.evaluate(
              (selector) =>
                document.activeElement === document.querySelector(selector),
              opener,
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
