/**
 * @vitest-environment jsdom
 *
 * The phone list while choosing chats: the box beside each row must be easy to
 * see, and must not touch the unread dot or the title. jsdom has no layout, so
 * this renders the real sheet and measures its markup in Chromium.
 */
import { resolve } from 'node:path';
import { type Browser, chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { paintLuminance } from '../../../../../tests/helpers/color-contrast';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { loadHomeTaskStatus } from '../../../views/home/home-task-status-loader';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import { MobileInboxPanel } from '../MobileInboxPanel';

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => null,
}));

const NOW = Date.parse('2026-09-30T10:01:15.000Z');
const css = [
  '../../../index.css',
  '../../control-surfaces.css',
  '../../ActionOverflowMenu.css',
  '../ChatDockInboxPanel.css',
  '../ChatDockHeader.css',
  '../MobileInboxPanel.css',
  '../../inbox-row/InboxRow.css',
  '../../inbox-row/ChatRowCorners.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

/** WCAG's floor for the edge that identifies a control. */
const NON_TEXT_CONTRAST = 3;
/** Closer than this and the box and the unread dot read as one shape. */
const CLEAR_OF_DOT_PX = 4;

const chats: HomeWorkItem[] = ['first', 'second'].map((id) => ({
  id,
  chatSessionId: id,
  conversationId: id,
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: `${id} chat with an unread reply`,
  projectLabel: 'station',
  projectSlug: 'station',
  agentLabel: 'Claude Code',
  modelLabel: 'Opus',
  updatedAt: NOW - 120_000,
  lifecycleLabel: 'Ready',
  unread: true,
  readVersion: 1,
}));

/** The sheet with the first of two unread chats chosen. */
function choosing(chatWorkspace: boolean, canPin = false): string {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  if (canPin)
    deviceSettingsStore.merge({
      developerToolsEnabled: true,
      experimentalInboxRowActionsEnabled: true,
    });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatWorkspacePreviewContext.Provider
        value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: chatWorkspace }}
      >
        <MobileInboxPanel
          open
          tasks={chats}
          activeChatSessionId={null}
          triggerRef={createRef<HTMLButtonElement>()}
          onClose={vi.fn()}
          onFocusChat={vi.fn()}
          onOpenConversation={vi.fn()}
          onOpenSession={vi.fn()}
          onCloseChat={vi.fn()}
          now={NOW}
        />
      </ChatWorkspacePreviewContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Chats' }));
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Select conversations' }),
  );
  fireEvent.click(screen.getByRole('button', { name: /first chat/ }));
  return document.body.innerHTML;
}

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const available = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !available)
  throw new Error('Chromium is required for this run and is not installed');

describe.skipIf(!available)('choosing chats on a phone', () => {
  let browser: Browser;
  beforeAll(async () => {
    await loadHomeTaskStatus();
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(() => cleanup());

  test.each([
    { rows: 'standard', chatWorkspace: false },
    { rows: 'Chat Workspace', chatWorkspace: true },
  ])(
    '$rows rows: the box is easy to see and clear of the unread dot',
    async ({ chatWorkspace }) => {
      const markup = choosing(chatWorkspace);
      for (const theme of ['dark', 'light']) {
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        try {
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${css}</style></head><body>${markup}</body></html>`,
          );
          const rows = page.locator('[data-testid="inbox-row"]');
          expect(await rows.count()).toBe(2);
          for (const [index, pressed] of ['true', 'false'].entries()) {
            const at = `${theme}, chosen ${pressed}`;
            const row = rows.nth(index);
            expect(
              await row
                .locator('.inbox-row__open')
                .getAttribute('aria-pressed'),
              at,
            ).toBe(pressed);
            const mark = row.locator('.inbox-row__selection-mark');
            const box = (await mark.boundingBox())!;
            // The dot is drawn before the title, from the title's own edge.
            const dotLeft = await row
              .locator('.inbox-row__title')
              .evaluate((title) => {
                const dot = getComputedStyle(title, '::before');
                if (dot.content === 'none') throw new Error('no unread dot');
                return (
                  title.getBoundingClientRect().left +
                  Number.parseFloat(dot.left)
                );
              });
            expect(dotLeft - (box.x + box.width), at).toBeGreaterThanOrEqual(
              CLEAR_OF_DOT_PX,
            );
            // Painted as a background, a see-through edge is blended with the
            // row behind it, as it is on screen.
            const edge = await mark.evaluate(
              (element) => getComputedStyle(element).borderTopColor,
            );
            const painted = async (background: string) => {
              await mark.evaluate((element: HTMLElement, value) => {
                element.style.background = value;
              }, background);
              return paintLuminance(mark);
            };
            const [low, high] = [
              await painted(edge),
              await painted('none'),
            ].sort((a, b) => a - b);
            expect((high! + 0.05) / (low! + 0.05), at).toBeGreaterThanOrEqual(
              NON_TEXT_CONTRAST,
            );
          }
        } finally {
          await page.close();
        }
      }
    },
  );

  test.each([
    { row: 'Snooze and Mark done', canPin: false, actionCount: 3 },
    { row: 'Snooze, Mark done and Pin', canPin: true, actionCount: 4 },
  ])(
    'More stands beside $row, and has Details only for one chat',
    async ({ canPin, actionCount }) => {
      choosing(false, canPin);
      const actions = screen
        .getByRole('region', { name: 'Selected conversations' })
        .querySelector('.mobile-inbox-selection__commands')!;
      const more = () => screen.queryByRole('button', { name: /^More/ });
      expect(actions.contains(more())).toBe(true);
      expect(actions.querySelectorAll('button')).toHaveLength(actionCount);
      fireEvent.click(more()!);
      const details = screen.getByRole('menuitem', { name: 'Details' });
      fireEvent.keyDown(details, { key: 'Escape' });
      fireEvent.click(screen.getByRole('button', { name: /second chat/ }));
      // Several chats, none of which can be deleted here: nothing is left.
      expect(more()).toBeNull();
    },
  );
});
