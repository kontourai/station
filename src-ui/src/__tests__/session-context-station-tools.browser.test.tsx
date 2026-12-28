/**
 * #6067: the chat's Station tools row in **This chat**, the real component
 * and stylesheets in Chromium: the anchored popover of a 1440px window and
 * the bottom sheet of a 390px phone, each with the tools and without them,
 * in both themes. It checks navigation and layout (the row is inside the
 * panel, nothing in it overflows, its controls are touch-sized on a phone)
 * and writes each render to `.kontourai/chat-station-tools/` for review.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect as browserExpect } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { holdDialogBack } from '../../../tests/helpers/hold-dialog-back';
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
  layers = 0,
  legacy = false,
) {
  const phone = width === 390;
  const fixture = await scrollBrowserFixture(
    `
    import React, {useRef, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {SessionContextSheet} from './src-ui/src/components/chat-dock/SessionContextSheet';
    import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
    import {registerDialogHistory} from './src-ui/src/components/dialog-history';
    import {NavigationProvider, useNavigation} from './src-ui/src/contexts/NavigationContext';
    const client = new QueryClient({defaultOptions: {queries: {retry: false, enabled: false}}});
    function App() {
      const {navigate, pathname} = useNavigation();
      const chip = useRef(null);
      const [open, setOpen] = useState(false);
      return <>
        {${layers} > 0 && <>
          <button onClick={() => {
            const close = ['sheet', 'menu', 'dialog'].slice(0, ${layers})
              .map(id => registerDialogHistory(id, () => {}));
            for (const dismiss of close) dismiss();
          }}>Close layers</button>
          <button onClick={() => navigate('/projects')}>Projects</button>
          <output>{pathname}</output>
        </>}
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
          stationTools={{key: ${JSON.stringify(JSON.stringify({ fact: FACTS[state], engine: 'Kiro', agent: 'kiro' }))}, onOpen: navigate}}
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
    async (page) => {
      if (legacy)
        await page.addInitScript(() => {
          Object.defineProperty(window, 'navigation', { value: undefined });
        });
    },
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
    await browserExpect(page).toHaveURL(/\/agents\/kiro\/tools$/);
    await browserExpect(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// Stop the last cleanup Back. Each earlier one still lands on a closed
// layer through the browser, so the last step must own its own entry.
test.each([390, 1440] as const)(
  'Agent’s tools survives the last Back across closed layers at %ipx',
  async (width) => {
    for (const { layers, userBack, legacy } of [
      { layers: 1, userBack: false },
      { layers: 2, userBack: false },
      { layers: 2, userBack: false, legacy: true },
      { layers: 3, userBack: false },
      { layers: 2, userBack: true },
    ]) {
      const { browser, page, errors } = await render(
        'on',
        'light',
        width,
        layers,
        legacy,
      );
      try {
        if (legacy)
          expect(await page.evaluate(() => window.navigation)).toBeUndefined();
        const button = (name: string) =>
          page.getByRole('button', { name, exact: true });
        const press = (name: string) =>
          width === 390 ? button(name).tap() : button(name).click();
        let held = await page.evaluateHandle(holdDialogBack);
        await press('Close layers');
        for (let i = 1; i < layers; i++) {
          const next = await page.evaluateHandle(holdDialogBack);
          await held.evaluate((step) => {
            void step.release();
          });
          await expect
            .poll(() => next.evaluate((step) => step.pending()))
            .toBe(true);
          held = next;
        }
        expect(await held.evaluate((step) => step.pending())).toBe(true);
        const route = page.locator('output');
        await press('Working');
        await browserExpect(button('Agent’s tools')).toBeVisible();
        if (layers === 1) {
          await page.keyboard.press('Escape');
          await browserExpect(page.getByRole('dialog')).toHaveCount(0);
          await browserExpect(route).toHaveText('/');
          await press('Working');
        }
        await press('Agent’s tools');
        await browserExpect(route).toHaveText('/agents/kiro/tools');
        await browserExpect(page.getByRole('dialog')).toHaveCount(0);
        if (layers === 3) await press('Projects');
        const chosen = layers === 3 ? '/projects' : '/agents/kiro/tools';
        await browserExpect(route).toHaveText(chosen);
        // The person's own Back can supersede a cleanup that never arrives.
        if (!userBack) {
          await held.evaluate((step) => step.release());
          expect(new URL(page.url()).pathname, `${layers} layer(s)`).toBe(
            chosen,
          );
          await browserExpect(route).toHaveText(chosen);
        }
        await page.goBack();
        await browserExpect(route).toHaveText('/');
        expect(new URL(page.url()).pathname).toBe('/');
        await browserExpect(page.getByRole('dialog')).toHaveCount(0);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }
  },
  60000,
);
