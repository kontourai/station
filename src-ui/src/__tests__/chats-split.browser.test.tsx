import { resolve } from 'node:path';
import { expect as expectBrowser } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConnectionsProvider } from '@kontourai/station-connect';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from './src-ui/src/app-shell/chat-workspace-preview';
import { ChatsSplit } from './src-ui/src/components/chat-dock/ChatsSplit';
import { KeyboardShortcutsProvider } from './src-ui/src/contexts/KeyboardShortcutsContext';
const noop = () => {};
window.approvalScope = { apiBase: location.origin, authorityKey: 'split-fixture', isCurrent: () => true };
setClientCredentialResolver(() => ({ origin: location.origin, requestAuthority: window.approvalScope }));
const now = Date.now();
const started = new Date(now - 420_000).toISOString();
const run = { kind: 'orchestration', kindLabel: 'Chat', lifecycleLabel: 'Running',
  agentLabel: 'Coder', projectLabel: 'Station', updatedAt: now };
const items = [
  { id: 'review', kind: 'chat', title: 'Review the change', kindLabel: 'Direct chat',
    updatedAt: now, lifecycleLabel: 'Ready', chatSessionId: 'review', agentLabel: 'Coder', projectLabel: 'Station' },
  { ...run, id: 'request', orchestrationThreadId: 'approval-thread', title: 'Pending edit', lifecycleLabel: 'Needs attention' },
  { ...run, id: 'running', title: 'Active run' },
  { ...run, id: 'quiet', title: 'Quiet run', turnProgress: {
    lastProgressEventAt: started,
    progressSilence: { detectedAt: new Date(now).toISOString(), silentSinceEventAt: started, windowMs: 300_000, provider: 'claude' },
  }},
];
const activity = { turnStartedAt: started };
const workFacts = new Map([['request', { attention: 'approval' }], ['quiet', { activity }], ['running', { activity }]]);
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}>
    <ConnectionsProvider defaultUrl={location.origin}><KeyboardShortcutsProvider>
      <ChatWorkspacePreviewContext.Provider value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true }}>
      <main className="chat-dock__workspace">
        <ChatsSplit
          items={items} workFacts={workFacts} now={now}
          activeChatSessionId="review" openChatSessionIds={['review']}
          onFocusChat={noop} onOpenConversation={noop} onOpenSession={noop}
          onCloseChat={noop} onNewChat={noop}
          sync={{failed: false, pending: false, updating: false}}
        />
        <article className="chat-dock__conversation-surface">Current reader</article>
      </main>
    </ChatWorkspacePreviewContext.Provider>
    </KeyboardShortcutsProvider></ConnectionsProvider>
  </QueryClientProvider>,
);
`;

test('the Chats column occupies 340 pixels beside the reader and releases its space when hidden', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 1224, height: 900 },
  });
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const chat = page
      .getByRole('article')
      .filter({ hasText: 'Current reader' });
    const list = page.getByRole('complementary', { name: 'Chats' });
    await list
      .locator('.inbox-row__open[aria-current=true]')
      .getByText('Review the change')
      .waitFor();
    const listBox = await list.boundingBox();
    const chatBox = await chat.boundingBox();
    expect(listBox!.width).toBeCloseTo(339, 0);
    expect(chatBox!.x - listBox!.x).toBeCloseTo(340, 0);
    await page.getByRole('button', { name: /Hide chats/ }).click();
    await list.waitFor({ state: 'hidden' });
    expect((await chat.boundingBox())!.width).toBeGreaterThan(chatBox!.width);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Chats leaves room for Search chats beside the reader at 125% text size', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 1440, height: 900 },
  });
  try {
    await page.addStyleTag({
      content: ['../index.css', '../components/control-surfaces.css']
        .map((file) => resolveCssImports(resolve(import.meta.dirname, file)))
        .join('\n'),
    });
    await page.evaluate(() => {
      document.documentElement.dataset.density = 'compact';
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    const list = page.getByRole('complementary', { name: 'Chats' });
    const search = list.getByRole('searchbox', { name: 'Search chats' });
    for (const name of ['New chat', 'Filter chats']) {
      const action = list.getByRole('button', { name, exact: true });
      await action.click({ trial: true });
      const box = await action.boundingBox();
      expect(box!.width, name).toBeGreaterThanOrEqual(32);
      expect(box!.height, name).toBeGreaterThanOrEqual(32);
    }
    await expectBrowser(search).toHaveAttribute('placeholder', 'Search chats');
    const space = await search.evaluate((input: HTMLInputElement) => {
      const style = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = getComputedStyle(input, '::placeholder').font;
      return {
        available:
          input.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        required: context.measureText(input.placeholder).width,
      };
    });
    expect(space.available).toBeGreaterThanOrEqual(space.required);
    await search.fill('no-such-chat');
    await expectBrowser(
      list.getByText('No chats match “no-such-chat”'),
    ).toBeVisible();
    await list
      .locator('.chat-list-bar')
      .getByRole('button', { name: 'Clear search' })
      .click();
    await expectBrowser(search).toHaveValue('');
    await search.fill('Review the change');
    await expectBrowser(
      list.getByText('Review the change', { exact: true }),
    ).toBeVisible();
    await expectBrowser(
      list.getByText('Active run', { exact: true }),
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('the open chat stays in sight when a panel takes height, until somebody scrolls it away', async () => {
  const many = fixture
    .replace(
      "createRoot(document.getElementById('root')).render(",
      "const root = createRoot(document.getElementById('root')); window.items = items; window.draw = () => root.render(",
    )
    .replace('items={items}', 'items={[...items]}')
    .replace(/$/, 'window.draw();')
    .replace(
      'const activity =',
      `items[0].updatedAt = now - 1_200_000;
for (let i = 1; i <= 9; i += 1)
  items.push({ ...items[0], id: 'other-' + i, chatSessionId: 'other-' + i, title: 'Other chat ' + i, updatedAt: now - i * 60_000 });
items.push(items.shift());
const activity =`,
    );
  expect(many).not.toBe(fixture);
  const { browser, page, errors } = await scrollBrowserFixture(many, [], {
    viewport: { width: 1224, height: 1000 },
  });
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await page.addStyleTag({
      content: '#root, .chat-dock__workspace { block-size: 100dvh; }',
    });
    const row = page.locator('.inbox-row__open[aria-current=true]');
    await row.getByText('Review the change').waitFor();
    /** How far the row stands out of the list, above or below. */
    const outside = () =>
      row.evaluate((button) => {
        const list = button
          .closest('.chat-dock-inbox__scroll')!
          .getBoundingClientRect();
        const { top, bottom } = button.parentElement!.getBoundingClientRect();
        return Math.max(0, list.top - top, bottom - list.bottom);
      });
    await expectBrowser.poll(outside).toBeLessThanOrEqual(1);
    // A panel opens below.
    await page.setViewportSize({ width: 1224, height: 560 });
    await expectBrowser.poll(outside).toBeLessThanOrEqual(1);
    const list = page.locator('.chat-dock-inbox__scroll');
    expect(
      await list.evaluate((node) => node.scrollTop),
      'the row is below the fold here',
    ).toBeGreaterThan(0);

    // It starts to work and moves up to Working. While somebody is in the
    // list, the list waits until they leave.
    await list.hover();
    await page.evaluate(() => {
      const shown = window as unknown as {
        items: { id: string; lifecycleLabel: string }[];
        draw(): void;
      };
      shown.items.find(({ id }) => id === 'review')!.lifecycleLabel = 'Running';
      shown.draw();
    });
    // More than a row: out of sight, not off by an edge.
    await expectBrowser.poll(outside).toBeGreaterThan(100);
    await page.waitForTimeout(300);
    expect(await outside()).toBeGreaterThan(100);
    await page.getByRole('article').hover();
    await expectBrowser.poll(outside).toBeLessThanOrEqual(1);

    // Scrolled away on purpose, it stays away.
    await list.hover();
    await page.mouse.wheel(0, 5000);
    await expectBrowser.poll(outside).toBeGreaterThan(1);
    const away = await list.evaluate((node) => node.scrollTop);
    await page.getByRole('article').hover();
    await page.setViewportSize({ width: 1224, height: 520 });
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => setTimeout(done, 50)),
        ),
    );
    expect(await list.evaluate((node) => node.scrollTop)).toBe(away);
    expect(await outside()).toBeGreaterThan(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

const approvalAuthority: Plugin = {
  name: 'split-approval-authority',
  setup(build) {
    build.onLoad(
      { filter: /[\\/]contexts[\\/]ApiBaseContext\.tsx$/ },
      async (args) => {
        const { readFile } = await import('node:fs/promises');
        const source = await readFile(args.path, 'utf8');
        return {
          loader: 'tsx',
          contents: source.replace(
            /export function useHostRequestAuthorityScope\([^)]*\)[^{]*\{/,
            '$& return Reflect.get(window, "approvalScope");',
          ),
        };
      },
    );
  },
};

test('the 340px Chats column answers its own approval beside the current reader', async () => {
  const reference = {
    threadId: 'approval-thread',
    requestId: 'pending-edit',
    requestEventId: 'pending-edit-opened',
  };
  const writes: unknown[] = [];
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [approvalAuthority],
    { viewport: { width: 1224, height: 900 } },
    async (page) => {
      await page.route('**/api/attention', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: {
              items: [{ kind: 'approval', requestReference: reference }],
            },
          },
        }),
      );
      await page.route(
        (url) =>
          url.pathname ===
            '/api/orchestration/sessions/approval-thread/requests/pending-edit' &&
          url.searchParams.get('eventId') === reference.requestEventId,
        (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                state: 'open',
                reference,
                requestType: 'permission',
                provider: 'claude',
                title: 'Approve edits',
                body: 'Edit README.md',
                openedAt: new Date().toISOString(),
                answerability: { answerable: true },
                canRespond: true,
                allowedDecisions: [
                  {
                    id: 'allow-once',
                    label: 'Allow once',
                    effect: 'allow',
                    scope: 'once',
                    decision: 'accept',
                  },
                ],
              },
            },
          }),
      );
      await page.route('**/api/orchestration/commands', (route) => {
        writes.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            success: true,
            data: null,
            receipt: { commandId: 'split-decision' },
          },
        });
      });
    },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const list = page.getByRole('complementary', { name: 'Chats' });
    // #6710: an answerable approval folds its row to one line; Review
    // unfolds the decision in place.
    const review = list.getByRole('button', { name: 'Review', exact: true });
    const allow = list.getByRole('button', { name: 'Allow once', exact: true });
    await expectBrowser(review).toHaveAttribute('aria-expanded', 'false');
    await expectBrowser(allow).toHaveCount(0);
    await review.click();
    await expectBrowser(review).toHaveAttribute('aria-expanded', 'true');
    await expectBrowser(allow).toBeEnabled();
    expect(writes).toEqual([]);
    const bounds = await list.boundingBox();
    const button = await allow.boundingBox();
    expect(bounds!.width).toBeCloseTo(339, 0);
    expect(button!.x).toBeGreaterThanOrEqual(bounds!.x);
    expect(button!.x + button!.width).toBeLessThanOrEqual(
      bounds!.x + bounds!.width,
    );
    await allow.click();
    await list
      .getByRole('status')
      .filter({ hasText: 'Allowed once.' })
      .waitFor();
    expect(writes).toEqual([
      expect.objectContaining({
        type: 'respondToRequest',
        threadId: reference.threadId,
        requestId: reference.requestId,
        expectedRequestEventId: reference.requestEventId,
        decision: 'accept',
      }),
    ]);
    expect(await page.getByText('Current reader').isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a quiet run’s duration in a Chats row is neutral, never the colour of what needs the person', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 1224, height: 900 },
  });
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const quiet = page
      .getByRole('button', { name: /Quiet run/ })
      .locator('.inbox-row__elapsed.chat-row__quiet')
      .filter({ hasText: '7m' });
    const active = page
      .getByRole('button', { name: /Active run/ })
      .getByText('7m', { exact: true });
    await quiet.waitFor();
    await active.waitFor();
    const readColors = (node: HTMLElement | SVGElement) => {
      const sample = document.createElement('span');
      node.appendChild(sample);
      const painted = (color: string) => {
        sample.style.color = color;
        return getComputedStyle(sample).color;
      };
      const colors = {
        text: getComputedStyle(node).color,
        neutral: painted('var(--k-text-muted)'),
        amber: [painted('var(--st-warning)'), painted('var(--st-warning-ink)')],
      };
      sample.remove();
      return colors;
    };
    const quietColor = await quiet.evaluate(readColors);
    const activeColor = await active.evaluate(readColors);
    expect(quietColor.text).toBe(quietColor.neutral);
    expect(quietColor.amber).not.toContain(quietColor.text);
    expect(activeColor.amber).not.toContain(activeColor.text);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
