/**
 * The line that says where a removed copy's commits are, with real styles in
 * Chromium: on a phone and on a wide screen it is one line with its button.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const ROOT = resolve(import.meta.dirname, '../../..');
const css = [
  'src-ui/src/index.css',
  'src-ui/src/workspace-panes/agents/AgentsWorkspacePane.css',
  'src-ui/src/components/chat-dock/BranchesLeft.css',
  'src-ui/src/views/page-layout.css',
  'src-ui/src/components/chat-dock/BranchesLeftDialog.css',
  'src-ui/src/components/coding-layout/BranchToolbar.css',
]
  .map((path) => resolveCssImports(resolve(ROOT, path)))
  .join('\n');
assertNoImportsSurvive(css);
/** Set to look at it: the pictures are saved there. */
const PICTURES = process.env.STATION_BRANCHES_LEFT_PICTURES;
async function picture(page: Page, name: string) {
  if (!PICTURES) return;
  mkdirSync(PICTURES, { recursive: true });
  await captureSettledScreenshot(page, join(PICTURES, `${name}.png`));
}

const DIGEST = '0123456789abcdef'.repeat(2);
const PARSER = `station/session/codex-parser-${DIGEST}`;
const REPOSITORY = {
  workspace: '/work/harbor-map',
  workspaceIsRepo: true,
  repos: [{ root: '/work/harbor-map', name: 'harbor-map', branch: 'main' }],
};
const BRANCHES = [
  ['main', '3 hours ago'],
  ['chart-colors', '5 days ago'],
  [PARSER, '2 days ago'],
  [`${PARSER}-1`, '2 days ago'],
  [`station/session/codex-tides-${DIGEST}`, '4 days ago'],
].map(([name, date]) => ({
  name,
  date,
  sha: 'a1b2c3d',
  current: name === 'main',
}));
const SESSIONS = [
  { threadId: 'codex:parser', displayTitle: 'Write the import parser' },
  {
    threadId: 'codex:tides',
    displayTitle:
      'Compare the tide tables of all harbors with the ones of last winter',
  },
];
async function answers(page: Page) {
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const data = pathname.endsWith('/coding/repos')
      ? REPOSITORY
      : pathname.endsWith('/git/branches')
        ? BRANCHES
        : pathname.endsWith('/orchestration/sessions/read-model')
          ? SESSIONS
          : [];
    return route.fulfill({ json: { success: true, data } });
  });
}

test.each([
  [390, 'light'],
  [390, 'dark'],
  [900, 'light'],
])(
  'the sentence and its button stand in one line, however long the names are (%i px, %s)',
  async (width, theme) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
      import {BranchesLeft} from './src-ui/src/components/chat-dock/BranchesLeft';
      import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
      import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
      const name = '${PARSER}';
      const one = {branch: name, commits: 1, at: new Date(Date.now() - 2 * 86_400_000).toISOString()};
      const other = {branch: name + '-1', commits: 12, at: new Date(Date.now() - 2 * 86_400_000).toISOString()};
      document.documentElement.dataset.theme = '${theme}';
      createRoot(document.getElementById('root')).render(
        <ApiBaseProvider><QueryClientProvider client={new QueryClient()}><NavigationProvider>
          <div className="agents-pane__branches"><BranchesLeft conversationId="fixture-chat" branches={[one]} /></div>
          <div className="agents-pane__branches"><BranchesLeft conversationId="fixture-chat" branches={[one, other]} /></div>
          <div className="agents-pane__branches"><BranchesLeft conversationId="fixture-chat" more={2} branches={[one, other]} /></div>
        </NavigationProvider></QueryClientProvider></ApiBaseProvider>
      );
    `,
      [],
      {},
      answers,
    );
    try {
      await page.setViewportSize({ width, height: 420 });
      await page.addStyleTag({ content: css });
      const press = page.getByRole('button', { name: 'Show changes' });
      await expect.poll(() => press.count()).toBe(3);
      const lines = await page.evaluate(() =>
        [...document.querySelectorAll('.branches-left')].map((line) => {
          const sentence = line.querySelector('span')!.getBoundingClientRect();
          const button = line.querySelector('button')!.getBoundingClientRect();
          return {
            text: line.querySelector('span')!.textContent,
            oneLine:
              button.top < sentence.bottom && sentence.top < button.bottom,
            right: button.right,
            height: button.height,
            page: document.documentElement.clientWidth,
            overflow: document.documentElement.scrollWidth,
          };
        }),
      );
      expect(lines.map(({ text }) => text)).toEqual([
        '1 commit is on a branch of its own',
        '13 commits are on 2 branches',
        'Its commits are on 4 branches',
      ]);
      for (const line of lines) {
        expect(line.oneLine).toBe(true);
        expect(line.right).toBeLessThanOrEqual(line.page);
        expect(line.overflow).toBe(line.page);
        // Big enough for a thumb where there is one, and small elsewhere.
        if (width < 500) expect(line.height).toBeGreaterThanOrEqual(44);
        else expect(line.height).toBeLessThanOrEqual(32);
      }
      await picture(page, `branches-left-line-${width}-${theme}`);
      await press.nth(1).click();
      const view = page.getByRole('dialog', { name: 'Where the commits are' });
      const row = view.getByRole('button', {
        name: 'Write the import parser · commits made on no branch',
      });
      await row.waitFor();
      // The words the branch menu has from Git.
      expect(await view.getByText('12 commits · 2 days ago').count()).toBe(1);
      // The whole row is one target: its arrow stands beside the words.
      const arrow = await view
        .locator('.page-row__chevron')
        .last()
        .boundingBox();
      const words = await view
        .locator('.page-row__content')
        .last()
        .boundingBox();
      expect(arrow!.x).toBeGreaterThan(words!.x);
      expect(arrow!.y).toBeLessThan(words!.y + words!.height);
      await picture(page, `branches-left-list-${width}-${theme}`);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  // The first one also builds the page and starts the browser.
  60_000,
);

test.each([390, 900])(
  'the branch list names agents’ branches by their chat and day (%i px)',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
      import {BranchToolbar} from './src-ui/src/components/coding-layout/BranchToolbar';
      import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
      import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
      document.documentElement.dataset.theme = 'light';
      createRoot(document.getElementById('root')).render(
        <ApiBaseProvider><QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}><NavigationProvider>
          <BranchToolbar projectSlug="harbor-map" workingDir="/work/harbor-map" activeFile="/work/harbor-map/a.ts" />
        </NavigationProvider></QueryClientProvider></ApiBaseProvider>
      );
    `,
      [],
      {},
      answers,
    );
    try {
      await page.setViewportSize({ width, height: 420 });
      await page.addStyleTag({ content: css });
      await page.getByRole('button', { name: /Switch branch/ }).click();
      await page
        .getByRole('menuitem', { name: '3 branches of agents' })
        .click();
      const row = page.getByRole('menuitemradio', {
        name: /^Write the import parser 2 days ago$/,
      });
      await row.waitFor();
      const inside = await page.getByRole('menu').evaluate((menu) => {
        const box = menu.getBoundingClientRect();
        return {
          left: box.left,
          right: box.right,
          page: document.documentElement.clientWidth,
          // No title is cut: two of one chat differ only at the end.
          whole: [
            ...menu.querySelectorAll('.branch-toolbar__menu-item-name'),
          ].every((name) => name.scrollWidth <= name.clientWidth),
        };
      });
      expect(inside.left).toBeGreaterThanOrEqual(0);
      expect(inside.right).toBeLessThanOrEqual(inside.page);
      expect(inside.whole).toBe(true);
      await picture(page, `branch-list-${width}`);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
