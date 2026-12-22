/**
 * #6067: the chat's Station tools row in **This chat**, the real component
 * and stylesheets in Chromium: the anchored popover of a 1440px window and
 * the bottom sheet of a 390px phone, each with the tools and without them,
 * in both themes. It checks what layout alone decides (the row is inside the
 * panel, nothing in it overflows, its controls are touch-sized on a phone)
 * and writes each render to `.kontourai/chat-station-tools/` for review.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const ROOT = resolve(import.meta.dirname, '../../..');
const CAPTURES = resolve(ROOT, '.kontourai/chat-station-tools');

function appCss(): string {
  const css = [
    'src-ui/src/index.css',
    'src-ui/src/components/chat-dock/SessionContextChip.css',
    'src-ui/src/components/chat-dock/SessionContextCard.css',
  ]
    .map((path) => resolveCssImports(resolve(ROOT, path)))
    .join('\n');
  assertNoImportsSurvive(css);
  return css;
}

const TOOLS = [
  'list_conversations',
  'read_conversation',
  'search_conversations',
  'list_active_work',
  'get_session_digest',
  'fork_conversation',
  'settle_conversation',
  'list_delegation_targets',
  'delegate_task',
  'get_task',
  'list_delegated_tasks',
];

const FACTS = {
  on: { tools: TOOLS, route: 'session-key' },
  off: { tools: [], reason: 'engine-outdated' },
} as const;

async function render(
  state: keyof typeof FACTS,
  theme: 'dark' | 'light',
  width: 390 | 1440,
) {
  const phone = width === 390;
  const fixture = await scrollBrowserFixture(
    `
    import React, {useRef, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {SessionContextSheet} from './src-ui/src/components/chat-dock/SessionContextSheet';
    import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    const client = new QueryClient({defaultOptions: {queries: {retry: false, enabled: false}}});
    function App() {
      const chip = useRef(null);
      const [open, setOpen] = useState(false);
      return <>
        <button ref={chip} type="button" className="session-context-chip" aria-haspopup="dialog" aria-expanded={open}
          style={{position: 'fixed', top: 60, right: 240}} onClick={() => setOpen(true)}>Working</button>
        {open && <SessionContextSheet
          anchorRef={chip}
          returnFocusTarget={chip.current}
          onClose={() => setOpen(false)}
          workspace={{projectName: 'station', directory: '/Users/dev/src/station'}}
          gitStatus={{isRepo: true, branch: 'feat/chat-station-tools', changes: [], staged: 0, unstaged: 0, untracked: 0, ahead: 0, behind: 0, lastCommit: null}}
          status={{text: 'Idle', tone: 'neutral'}}
          backgroundTasksRunning={0}
          pendingMessages={0}
          conversationId={null}
          stationTools={{key: ${JSON.stringify(JSON.stringify({ fact: FACTS[state], engine: 'Kiro', agent: 'kiro' }))}, onOpen() { window.__openedAgent = true; }}}
        />}
      </>;
    }
    document.documentElement.dataset.theme = '${theme}';
    createRoot(document.getElementById('root')).render(
      <ApiBaseProvider>
        <QueryClientProvider client={client}>
          <NavigationProvider><App/></NavigationProvider>
        </QueryClientProvider>
      </ApiBaseProvider>
    );
  `,
    [],
    phone
      ? {
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
        }
      : { viewport: { width: 1440, height: 900 } },
  );
  await fixture.page.addStyleTag({ content: appCss() });
  return fixture;
}

test.each([
  ['on', 'dark', 1440],
  ['on', 'light', 1440],
  ['off', 'dark', 1440],
  ['off', 'light', 1440],
  ['on', 'dark', 390],
  ['on', 'light', 390],
  ['off', 'dark', 390],
  ['off', 'light', 390],
] as const)('Station tools %s, %s, %ipx', async (state, theme, width) => {
  const { browser, page, errors } = await render(state, theme, width);
  try {
    await page.getByRole('button', { name: 'Working' }).click();
    const dialog = page.getByRole('dialog', { name: 'This chat' });
    await dialog.waitFor();
    const row = dialog.locator('[data-station-tools]');
    await row.waitFor();
    if (state === 'on') {
      const toggle = row.getByRole('button', { name: '11 tools' });
      await toggle.click();
      await row.getByText('list_delegated_tasks').waitFor();
    } else {
      await row.getByText('Not in this chat').waitFor();
      await row
        .getByText(
          'This Kiro can’t take tool servers. Update it, then check the connection.',
        )
        .waitFor();
    }
    await row.scrollIntoViewIfNeeded();
    const geometry = await page.evaluate(() => {
      const rowElement = document.querySelector<HTMLElement>(
        '[data-station-tools]',
      )!;
      const panel = document.querySelector<HTMLElement>(
        '.session-context-sheet-panel',
      )!;
      const rect = rowElement.getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      const overflowing = [
        rowElement,
        ...rowElement.querySelectorAll<HTMLElement>('*'),
      ].filter((element) => element.scrollWidth > element.clientWidth + 1);
      const controls = [
        ...rowElement.querySelectorAll<HTMLElement>('button'),
      ].map((button) => ({
        name: button.textContent,
        height: button.getBoundingClientRect().height,
      }));
      return {
        inside: rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5,
        overflowing: overflowing.map(
          (element) => element.className || element.tagName,
        ),
        controls,
        sheet: document
          .querySelector('.session-context-sheet-overlay')!
          .hasAttribute('data-sheet'),
      };
    });
    expect(geometry.sheet).toBe(width === 390);
    expect(geometry.inside).toBe(true);
    expect(geometry.overflowing).toEqual([]);
    expect(geometry.controls.map((control) => control.name)).toEqual(
      state === 'on' ? ['11 tools', 'Agent’s tools'] : ['Agent’s tools'],
    );
    if (width === 390)
      for (const control of geometry.controls)
        expect(control.height).toBeGreaterThanOrEqual(44);
    // Reached from the keyboard, so the render shows its focus ring.
    await row.getByRole('button', { name: 'Agent’s tools' }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(
      'Agent’s tools',
    );
    mkdirSync(CAPTURES, { recursive: true });
    await page.screenshot({
      path: resolve(CAPTURES, `station-tools-${state}-${theme}-${width}.png`),
    });
    await row.getByRole('button', { name: 'Agent’s tools' }).click();
    expect(
      await page.evaluate(
        () => (window as unknown as { __openedAgent?: true }).__openedAgent,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
