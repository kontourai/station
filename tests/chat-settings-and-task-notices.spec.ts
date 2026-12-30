import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { build } from 'esbuild';
import { desktopChatDetailsTrigger } from './helpers/chat-inventory';
import { contrastRatio } from './helpers/color-contrast';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { foregroundProviderAmbiguityRefusal } from './helpers/execution-receipt';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  captureProviderEvidence,
  expectProviderSentenceSpacing,
  expectProviderTouchArea,
} from './helpers/lane-q-capture';
import {
  DEFAULT_CONVERSATION_LOOKUPS,
  DEFAULT_CONVERSATIONS,
  emitMockOrchestrationEvent,
  installMockOrchestrationConversationEventWindow,
  installMockOrchestrationEventWindow,
  installMockOrchestrationSse,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import {
  enableChatWorkspacePreview,
  mockShellRecoveryStatus,
} from './helpers/station-shell-fixtures';

/**
 * Chat Details keeps its close control reachable, and a
 * backgrounded task's settle uses the shared child-work disclosure, through the real
 * dock at a phone and a desktop width. Child-work settles arrive through the
 * mock orchestration SSE seam (`emitMockOrchestrationEvent`), the same path
 * the live `child-work.updated` stream takes.
 */

// The shared orchestration fixture's conversation (DEFAULT_CONVERSATION_LOOKUPS).
const SESSION_ID = 'session-1';
const CONVERSATION_ID = 'conv-1';
const PHONE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1440, height: 900 } as const;

async function seedChat(page: Page, several = false) {
  const preferences: AccountPreferencesView = {
    schemaVersion: 1,
    values: { developerToolsEnabled: true },
  };
  await page.route(/\/api\/me\/preferences(?:\?.*)?$/, (route) => {
    if (route.request().method() === 'PATCH') {
      preferences.values = {
        ...preferences.values,
        ...route.request().postDataJSON(),
      };
    }
    return route.fulfill({ json: { success: true, data: preferences } });
  });
  // Presence reporting is outside this journey; keep it off the shared server.
  await page.route('**/api/presence/focus', (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.addInitScript(() => {
    // These journeys also exercise the developer-only Event replay entry.
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({ version: 2, values: { developerToolsEnabled: true } }),
    );
  });
  const chatIndices = several ? [1, 2] : [1];
  await seedActiveChats(
    page,
    chatIndices.map((index) => ({
      sessionId: `session-${index}`,
      conversationId: `conv-${index}`,
      title: `Working chat ${index}`,
      agentSlug: 'dev-agent',
      model: 'claude-sonnet',
      provider: 'codex',
      agentConnectionId: 'codex',
      projectSlug: 'dev',
      orchestrationSessionStarted: true,
      ephemeralMessages: [],
      inputHistory: [],
    })),
  );
  await installMockOrchestrationSse(page);
  await seedOrchestrationRoutes(page, {
    executionBySession: Object.fromEntries(
      chatIndices.map((index) => {
        const sessionId = `session-${index}`;
        return [
          sessionId,
          {
            sessionId,
            agentId: agentId('dev-agent'),
            provider: 'codex',
            engineConnectionId: 'codex',
            model: 'claude-sonnet',
          },
        ];
      }),
    ),
    ...(several
      ? {
          conversations: [
            ...DEFAULT_CONVERSATIONS,
            {
              id: 'conv-2',
              title: 'Working chat 2',
              createdAt: '2026-10-14T08:00:00.000Z',
              updatedAt: '2026-10-14T08:00:00.000Z',
              messageCount: 0,
            },
          ],
          conversationLookups: {
            ...DEFAULT_CONVERSATION_LOOKUPS,
            'conv-2': {
              id: 'conv-2',
              currentSessionId: 'session-2',
              agentSlug: 'dev-agent',
              projectSlug: 'dev',
              title: 'Working chat 2',
            },
          },
        }
      : {}),
  });
  await page.route('**/api/connections/agents', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: [agentConnectionFixture({ id: 'codex', type: 'codex' })],
      },
    });
  });
  await installMockOrchestrationEventWindow(page, 'codex', {
    [SESSION_ID]: [
      {
        method: 'turn.started',
        provider: 'codex',
        threadId: SESSION_ID,
        turnId: 'turn-0',
        createdAt: '2026-10-14T08:00:00.000Z',
        prompt: 'Capture the mismatch screen',
      },
      {
        method: 'turn.completed',
        provider: 'codex',
        threadId: SESSION_ID,
        turnId: 'turn-0',
        createdAt: '2026-10-14T08:00:01.000Z',
        outputText: 'Started the captures in the background.',
      },
    ],
  });
  await installMockOrchestrationConversationEventWindow(
    page,
    (conversationId) =>
      conversationId === CONVERSATION_ID
        ? [SESSION_ID]
        : several && conversationId === 'conv-2'
          ? ['session-2']
          : [],
  );
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: (several ? [1, 2] : [1]).map((index) => ({
          threadId: `session-${index}`,
          // A real Station always names the row's chat; without it the open
          // chat is listed twice.
          conversationId: `conv-${index}`,
          provider: 'codex',
          status: 'running',
          lifecycleState: 'running',
          hasActiveTurn: false,
          controlMode: 'station-owned',
          answerability: { answerable: true },
          isLoaded: true,
          isPersisted: true,
          eventCount: 2,
          createdAt: '2026-10-14T08:00:00.000Z',
          updatedAt: '2026-10-14T08:00:01.000Z',
        })),
      },
    }),
  );
  await mockShellRecoveryStatus(page);
}

async function openChat(page: Page, viewport: { width: number }) {
  const layoutsReady = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/projects/dev/layouts',
  );
  const chat = encodeURIComponent(CONVERSATION_ID);
  if (viewport.width === PHONE.width) {
    // A phone holds Chat in the maximized dock, not a layout region.
    await page.goto(`/?dock=open&maximize=true&chat=${chat}`);
  } else {
    await page.goto(`/projects/dev/layouts/code?chat=${chat}`);
    await openChatRegion(page);
  }
  await waitForMockOrchestrationSse(page);
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Started the captures in the background.');
  await (await layoutsReady).finished();
}

/** Details' redesigned sheet is part of the Chat workspace preview. */
async function enableChatWorkspace(page: Page, parallelWorktree = false) {
  const data = [
    { id: 'chat-workspace', label: 'Chat workspace', enabled: true },
  ];
  if (parallelWorktree)
    data.push({
      id: 'parallel-worktree',
      label: 'Parallel worktree',
      enabled: true,
    });
  await page.route('**/api/feature-previews', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { success: true, data } })
      : rejectUnexpectedFixtureRequest(route),
  );
}

async function openChatDetails(
  page: Page,
): Promise<{ panel: Locator; close: string }> {
  // The chat header's More holds Details: a menu on a desktop, a sheet on a
  // phone. Details is a sheet, or, beside a wide Chats page, the inspector.
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Details\b/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Details', exact: true });
  const inline = page.getByRole('complementary', {
    name: 'Details',
    exact: true,
  });
  await expect(dialog.or(inline)).toBeVisible();
  const sheet = await dialog.isVisible();
  const panel = sheet ? dialog : inline;
  await panel.evaluate((element) =>
    Promise.allSettled(
      element.getAnimations().map((animation) => animation.finished),
    ),
  );
  return { panel, close: sheet ? 'Close details' : 'Close inspector' };
}

/** The settle shape a Claude backgrounded Bash reports (its summary quotes the title); child-work events are engine-agnostic. */
async function settle(
  page: Page,
  childId: string,
  status: 'completed' | 'failed' | 'cancelled',
  title: string,
  summary?: string,
) {
  await emitMockOrchestrationEvent(page, 'orchestration:event', {
    event: {
      provider: 'codex',
      threadId: SESSION_ID,
      createdAt: '2026-10-14T08:05:00.000Z',
      method: 'child-work.updated',
      delta: {
        kind: 'settle',
        producer: 'engine-subagent',
        reporterThreadId: SESSION_ID,
        childId,
        status,
        result: summary
          ? { summary }
          : {
              handle: {
                kind: 'transcript-file',
                path: `/tmp/claude/tasks/${childId}.output`,
              },
            },
        identity: { title, backgrounded: true, workKind: 'command' },
      },
    },
  });
}

async function evidence(page: Page, name: string, testInfo: TestInfo) {
  await page.screenshot({ path: testInfo.outputPath(name) });
}

for (const [label, viewport] of [
  ['phone', PHONE],
  ['desktop', DESKTOP],
] as const) {
  test.describe(`chat settings and task notices (${label})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(viewport);
      await seedChat(page);
    });

    test('Details keeps its close button reachable while scrolled', async ({
      page,
    }, testInfo) => {
      await enableChatWorkspace(page);
      await openChat(page, viewport);
      const { panel: dialog, close } = await openChatDetails(page);
      const done = dialog.getByRole('button', { name: close });

      const hittable = async () => {
        const box = await done.boundingBox();
        const panel = await dialog.boundingBox();
        expect(box && panel).toBeTruthy();
        // Fully inside the panel and the viewport…
        expect(box!.y).toBeGreaterThanOrEqual(panel!.y);
        expect(box!.y + box!.height).toBeLessThanOrEqual(
          panel!.y + panel!.height + 0.5,
        );
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
        // …and nothing else draws over its centre.
        const topmost = await page.evaluate(
          ([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return hit?.closest('button')?.getAttribute('aria-label') ?? null;
          },
          [box!.x + box!.width / 2, box!.y + box!.height / 2] as const,
        );
        expect(topmost).toBe(close);
      };

      // Details opens short: every section starts folded, and unfolding
      // them all gives the scroll this checks.
      for (const section of ['Setup', 'Usage', 'Work']) {
        const toggle = dialog.getByRole('button', {
          name: section,
          exact: true,
        });
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      }
      const setup = dialog.getByRole('button', { name: 'Setup', exact: true });
      await setup.click();
      await expect(setup).toHaveAttribute('aria-expanded', 'false');
      await setup.click();
      await expect(
        dialog.getByRole('link', {
          name: 'More chat options in Settings › Chat',
        }),
      ).toHaveAttribute('href', '/settings?view=chat');
      await hittable();
      await evidence(page, `chat-details-${label}-top.png`, testInfo);

      await dialog
        .getByRole('button', { name: 'Work', exact: true })
        .scrollIntoViewIfNeeded();
      await hittable();
      await evidence(page, `chat-details-${label}-bottom.png`, testInfo);
      const bounds = await dialog.boundingBox();
      expect(bounds?.width).toBeLessThanOrEqual(viewport.width);
      await done.click();
      await expect(dialog).toBeHidden();
    });

    test('settled background tasks use shared disclosures with distinct outcomes', async ({
      page,
    }, testInfo) => {
      await openChat(page, viewport);
      const transcript = page.getByRole('log', {
        name: 'Conversation transcript',
      });
      await expect(transcript).toContainText(
        'Started the captures in the background.',
      );

      const finishedTitle = 'Capture the mismatch screen once';
      const failedTitle = 'Capture the screen five times and save images';
      await settle(
        page,
        'bg-ok',
        'completed',
        finishedTitle,
        `Background command "${finishedTitle}" completed (exit code 0)`,
      );
      await settle(
        page,
        'bg-fail',
        'failed',
        failedTitle,
        `Background command "${failedTitle}" failed with exit code 1`,
      );
      await settle(page, 'bg-stop', 'cancelled', 'List open issues');

      const cards = page.getByTestId('subagent-card');
      await expect(cards).toHaveCount(3);
      await expect(page.getByTestId('background-task-notice')).toHaveCount(0);
      const finished = cards.filter({ hasText: finishedTitle });
      const failed = cards.filter({ hasText: failedTitle });
      const stopped = cards.filter({ hasText: 'List open issues' });
      await expect(finished).toContainText('Run finished');
      await expect(failed).toContainText('Failed');
      await expect(stopped).toContainText('Canceled');

      const colour = (card: Locator) =>
        card
          .locator('.subagent-card__status')
          .evaluate((element) => getComputedStyle(element).color);
      expect(await colour(finished)).not.toBe(await colour(failed));

      const visible = await finished.evaluate(
        (element) => (element as HTMLElement).innerText,
      );
      expect(visible.split(finishedTitle)).toHaveLength(2);
      const disclosure = finished.getByRole('button', {
        name: /Capture the mismatch screen once/,
      });
      await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
      await expect(failed.getByText('Exit code 1')).toBeVisible();
      await expect(stopped).not.toContainText('⏹');

      await stopped.scrollIntoViewIfNeeded();
      await evidence(page, `task-notices-${label}.png`, testInfo);

      await disclosure.click();
      await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
      await expect(finished.getByText('Exit code 0')).toBeVisible();
      await evidence(page, `task-notices-${label}-details.png`, testInfo);
    });
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`Details close hover keeps readable contrast (${theme})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedChat(page);
    await enableChatWorkspace(page);
    await page.emulateMedia({ colorScheme: theme });
    await openChat(page, PHONE);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const { panel: dialog, close } = await openChatDetails(page);
    const done = dialog.getByRole('button', { name: close, exact: true });
    await done.hover();
    // The hover colours fade in: read them once the button's own
    // transitions settle (or are replaced), not mid-fade.
    await done.evaluate((element) =>
      Promise.allSettled(
        element.getAnimations().map((animation) => animation.finished),
      ),
    );
    expect(await contrastRatio(done)).toBeGreaterThanOrEqual(4.5);
    await evidence(page, `chat-settings-${theme}-hover.png`, testInfo);
    await done.click();
    await expect(dialog).toBeHidden();
  });
}

async function openWorkingChat(page: Page, several = false) {
  await page.setViewportSize(DESKTOP);
  await seedChat(page, several);
  await page.goto('/?dock=open&maximize=true&chat=conv-1');
  await waitForMockOrchestrationSse(page);
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Started the captures in the background.');
  await emitMockOrchestrationEvent(page, 'orchestration:event', {
    event: {
      provider: 'codex',
      threadId: SESSION_ID,
      method: 'turn.started',
      turnId: 'keyboard-active',
      createdAt: new Date().toISOString(),
      prompt: 'Working chat',
    },
  });
  // The working count rides the inbox toggle; the working chats themselves
  // are the first rows of the dock's More menu.
  await expect(
    page.getByRole('button', { name: /^(Hide|Show) chats, 1 working/ }),
  ).toBeVisible();
  const activity = page.getByRole('button', {
    name: /^More dock actions/,
  });
  return activity;
}

for (const key of ['Enter', 'Space']) {
  test(`working chat indicator toggles with ${key}`, async ({ page }) => {
    const activity = await openWorkingChat(page);
    await activity.focus();
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press(key);
    await expect(activity).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
  });
}

test('working chat selection keeps composer focus when its turn completes', async ({
  page,
}, testInfo) => {
  const activity = await openWorkingChat(page);
  await activity.focus();
  await page.keyboard.press('Enter');
  await expect(activity).toHaveAttribute('aria-expanded', 'true');
  const chats = page.getByRole('menu', { name: 'More dock actions' });
  await expect(chats).toBeVisible();
  await expect(chats.getByRole('menuitem').first()).toBeFocused();
  await evidence(page, 'working-chat-keyboard.png', testInfo);
  await page.keyboard.press('Escape');
  await expect(chats).toBeHidden();
  await expect(activity).toBeFocused();
  await page.keyboard.press('Space');
  await expect(chats).toBeVisible();
  await expect(chats.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chats).toBeHidden();
  const composer = page.locator('.chat-input textarea');
  await expect(composer).toBeFocused();

  await activity.click();
  await expect(chats).toBeVisible();
  await page
    .getByRole('button', { name: 'Close more dock actions', exact: true })
    .click();
  await expect(chats).toBeHidden();
  await activity.focus();
  await page.keyboard.press('Enter');
  await expect(chats.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(composer).toBeFocused();
  await emitMockOrchestrationEvent(page, 'orchestration:event', {
    event: {
      provider: 'codex',
      threadId: SESSION_ID,
      method: 'turn.completed',
      turnId: 'keyboard-active',
      createdAt: new Date().toISOString(),
      outputText: 'Working chat completed.',
    },
  });
  await expect(
    page.getByRole('button', { name: /^(Hide|Show) chats, 1 working/ }),
  ).toHaveCount(0);
  await expect(composer).toBeFocused();
});

test('working chat selection focuses the selected composer among several chats', async ({
  page,
}) => {
  await openWorkingChat(page, true);
  await emitMockOrchestrationEvent(page, 'orchestration:event', {
    event: {
      provider: 'codex',
      threadId: 'session-2',
      method: 'turn.started',
      turnId: 'second-active',
      createdAt: new Date().toISOString(),
      prompt: 'Second working chat',
    },
  });
  await expect(
    page.getByRole('button', { name: /^(Hide|Show) chats, 2 working/ }),
  ).toBeVisible();
  const activity = page.getByRole('button', { name: /^More dock actions/ });
  await activity.focus();
  await page.keyboard.press('Enter');
  const selected = page
    .getByRole('menu', { name: 'More dock actions' })
    .getByRole('menuitem', { name: /Working chat 2/ });
  await selected.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/chat=conv-2/);
  const composer = page.locator('.chat-input textarea');
  await expect(composer).toBeFocused();
  await composer.fill('Draft for the selected chat');
  await expect(composer).toHaveValue('Draft for the selected chat');
});

async function selectDelayedWorkingChat(page: Page, readOnly = false) {
  await openWorkingChat(page, true);
  await emitMockOrchestrationEvent(page, 'orchestration:event', {
    event: {
      provider: 'codex',
      threadId: 'session-2',
      method: 'turn.started',
      turnId: 'second-active',
      createdAt: new Date().toISOString(),
      prompt: 'Second working chat',
    },
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markRequested = () => {};
  const requested = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  await page.route('**/api/conversations/conv-2/open', async (route) => {
    markRequested();
    await held;
    if (readOnly) {
      return route.fulfill({
        json: {
          success: true,
          data: {
            status: 'resolved',
            currentSessionId: 'session-2',
            canContinue: false,
            conversation: {
              id: 'conv-2',
              source: 'runtime',
              title: 'Working chat 2',
              agentSlug: agentId('dev-agent'),
              projectSlug: 'dev',
              mutable: false,
              answerability: { answerable: true },
              createdAt: '2026-10-14T08:00:00.000Z',
              updatedAt: '2026-10-14T08:00:00.000Z',
              messageCount: 0,
            },
            transcript: { available: true, owner: 'runtime', messageCount: 0 },
            recoveryActions: [],
            execution: {
              sessionId: 'session-2',
              agentId: agentId('dev-agent'),
              provider: 'codex',
            },
            answerability: { answerable: true },
          } satisfies ConversationOpenResolution,
        },
      });
    }
    await route.fallback();
  });
  const activity = page.getByRole('button', { name: /^More dock actions/ });
  await activity.focus();
  await page.keyboard.press('Enter');
  await page
    .getByRole('menu', { name: 'More dock actions' })
    .getByRole('menuitem', { name: /Working chat 2/ })
    .focus();
  await page.keyboard.press('Enter');
  const composer = page.locator('.chat-input textarea');
  try {
    await requested;
    await expect(page).toHaveURL(/chat=conv-2/);
    await expect(composer).toHaveAttribute(
      'placeholder',
      /^Start typing\. You can send once this chat opens/,
    );
    await expect(composer).toBeEditable();
  } catch (error) {
    release();
    throw error;
  }
  return { composer, release };
}

async function finishDelayedOpen(
  page: Page,
  composer: Locator,
  release: () => void,
) {
  release();
  await expect(composer).toHaveAttribute('placeholder', /^Write a message/);
  await expect(composer).toBeEditable();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

test('delayed working chat selection preserves deliberate Station home focus', async ({
  page,
}) => {
  const { composer, release } = await selectDelayedWorkingChat(page);
  try {
    const send = page.getByRole('button', {
      name: /^(Send|Queue for next turn)$/,
    });
    await composer.fill('Keep this draft while the chat opens');
    await expect(send).toBeDisabled();
    const home = page.getByRole('button', {
      name: 'Station home',
      exact: true,
    });
    await home.focus();
    await expect(home).toBeFocused();
    await finishDelayedOpen(page, composer, release);
    await expect(home).toBeFocused();
    await expect(composer).toHaveValue('Keep this draft while the chat opens');
    await expect(send).toBeEnabled();
  } finally {
    release();
  }
});

test('delayed working chat request stays cancelled after keyboard reselection', async ({
  page,
}) => {
  const { composer, release } = await selectDelayedWorkingChat(page);
  try {
    await page.keyboard.press('ControlOrMeta+1');
    await expect(page).toHaveURL(/chat=conv-1/);
    await page.keyboard.press('ControlOrMeta+2');
    await expect(page).toHaveURL(/chat=conv-2/);
    await expect(composer).toHaveAttribute(
      'placeholder',
      /^Start typing\. You can send once this chat opens/,
    );
    await finishDelayedOpen(page, composer, release);
    await expect(composer).not.toBeFocused();
  } finally {
    release();
  }
});

test('delayed working chat selection restores composer focus after resizing to 390px', async ({
  page,
}) => {
  const { composer, release } = await selectDelayedWorkingChat(page);
  try {
    await page.setViewportSize(PHONE);
    await expect(
      page.getByRole('button', { name: 'Chat actions', exact: true }),
    ).toBeVisible();
    // Keep opening pending beyond the former 60-frame retry window.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let frames = 0;
          const tick = () => {
            if (++frames === 75) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    // At 390px the phone bar keeps its opening hint to one line.
    await expect(composer).toHaveAttribute('placeholder', 'Start typing…');
    await finishDelayedOpen(page, composer, release);
    await expect(composer).toBeFocused();
  } finally {
    release();
  }
});

test('later textarea enable fulfils the working chat focus request', async ({
  page,
}) => {
  // The mounted owner changes conversation readiness and textarea enabled state
  // separately, through keyboard actions; ChatInputArea reports its real state.
  const script = (
    await build({
      stdin: {
        resolveDir: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
        loader: 'tsx',
        contents: `
import React,{useRef,useState} from 'react';import{createRoot}from'react-dom/client';
import{QueryClient,QueryClientProvider}from'@tanstack/react-query';
import{ChatInputArea}from'./src-ui/src/components/chat/ChatInputArea';
import{PreviewProvider}from'./src-ui/src/contexts/PreviewContext';
import{useWorkingChatFocus}from'./src-ui/src/hooks/useWorkingChatFocus';
const base={attachments:[],isSending:false,turnInFlight:false,modelSupportsAttachments:true,fontSize:14,dockHeight:500,canModelSelect:false,availableModels:[],modelQuery:null,commandQuery:null,slashCommands:[],onCancel:()=>{},onClearInput:()=>{},onRemoveAttachment:()=>{},onClearAttachments:()=>{},onModelSelect:()=>{},onModelReset:()=>{},onModelClose:()=>{},onModelOpen:()=>{},onModelRuntimeOptionChange:()=>{},onApprovalModeChange:()=>{},onCommandSelect:async()=>{},onCommandClose:()=>{},onHistoryUp:()=>{},onHistoryDown:()=>{},updateFromInput:()=>{},closeAll:()=>{}};
function App(){
 const ref=useRef(null),surfaceRef=useRef(null);
 const[ready,setReady]=useState(false),[disabled,setDisabled]=useState(true),[input,setInput]=useState('');
 const{requestComposerFocus,onComposerEnabledChange}=useWorkingChatFocus({activeSessionId:'selected',ready,terminal:false,surfaceRef});
 return <main ref={surfaceRef} onKeyDown={e=>{if(e.key==='F7')setReady(true);if(e.key==='F8')setDisabled(false)}}>
 <div data-working-chat-origin=""><button onClick={()=>requestComposerFocus('selected')}>Select working chat</button></div>
 <output>{ready?'Conversation ready':'Opening conversation'}</output>
 <ChatInputArea {...base} sessionId="selected" input={input} onInputChange={setInput} onSend={async()=>{}} disabled={disabled} textareaRef={ref} onEnabledChange={onComposerEnabledChange}/>
 </main>;
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><PreviewProvider><App/></PreviewProvider></QueryClientProvider>);
`,
      },
      bundle: true,
      format: 'iife',
      jsx: 'automatic',
      write: false,
      platform: 'browser',
      define: {
        'process.env.NODE_ENV': '"production"',
        'import.meta.env': '{"DEV":false}',
      },
      loader: { '.css': 'empty' },
    })
  ).outputFiles[0].text;
  await page.route(
    'http://station.test/api/**',
    rejectUnexpectedFixtureRequest,
  );
  await page.route('http://station.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://station.test/');
  await page.addScriptTag({ content: script });
  await page.getByRole('button', { name: 'Select working chat' }).click();
  const composer = page.locator('textarea');
  await page.keyboard.press('F7');
  await expect(
    page.getByText('Conversation ready', { exact: true }),
  ).toBeVisible();
  await expect(composer).toBeDisabled();
  await page.keyboard.press('F8');
  await expect(composer).toBeEnabled();
  await expect(composer).toBeFocused();
  await composer.fill('Draft after the later enable');
  await expect(composer).toHaveValue('Draft after the later enable');
});

test('read-only working chat selection focuses its transcript', async ({
  page,
}) => {
  const { composer, release } = await selectDelayedWorkingChat(page, true);
  try {
    release();
    await expect(page.getByText(/read-only/).first()).toBeVisible();
    await expect(composer).toBeDisabled();
    await expect(
      page.getByRole('log', { name: 'Conversation transcript' }),
    ).toBeFocused();
  } finally {
    release();
  }
});

for (const expired of [false, true]) {
  test(`working chat focus ${expired ? 'expires after its bounded lifetime' : 'survives a slow remote open'}`, async ({
    page,
  }) => {
    await page.clock.install();
    const { composer, release } = await selectDelayedWorkingChat(page);
    try {
      await page.clock.fastForward(expired ? 60_001 : 59_000);
      await finishDelayedOpen(page, composer, release);
      if (expired) await expect(composer).not.toBeFocused();
      else await expect(composer).toBeFocused();
    } finally {
      release();
    }
  });
}

test('approval dialog cancels pending working chat focus at phone width', async ({
  page,
}) => {
  const { composer, release } = await selectDelayedWorkingChat(page);
  try {
    await page.setViewportSize(PHONE);
    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          provider: 'codex',
          threadId: 'session-2',
          method: 'request.opened',
          turnId: 'second-active',
          eventId: 'focus-approval',
          requestId: 'focus-approval',
          requestType: 'approval',
          title: 'Allow protected write',
          createdAt: new Date().toISOString(),
          payload: { toolName: 'shell', command: 'write protected file' },
        },
      },
      { sequence: 2 },
    );
    const dialog = page.getByRole('dialog', {
      name: /Needs approval|Allow protected write/,
    });
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole('button', { name: 'Close and answer later' })
      .click();
    await expect(dialog).toBeHidden();
    await finishDelayedOpen(page, composer, release);
    await expect(composer).not.toBeFocused();
    await expect(dialog).toBeHidden();
  } finally {
    release();
  }
});

test('replay working chat selection focuses its transcript', async ({
  page,
}) => {
  await openWorkingChat(page, true);
  await page.route(
    /\/api\/orchestration\/sessions\/(?:session-1|conv-1)\/event-page(?:\?.*)?$/,
    (route) => {
      const threadId = decodeURIComponent(
        new URL(route.request().url()).pathname.split('/').at(-2)!,
      );
      const base = {
        provider: 'codex',
        threadId,
        createdAt: '2026-10-14T08:00:00.000Z',
      };
      const events = [
        {
          ...base,
          eventId: 'replay-start',
          method: 'turn.started',
          turnId: 'replay-live',
          prompt: 'Replay working turn',
        },
        {
          ...base,
          eventId: 'replay-delta1',
          method: 'content.text-delta',
          turnId: 'replay-live',
          itemId: 'replay-answer',
          delta: 'Replay answer ',
        },
        {
          ...base,
          eventId: 'replay-delta2',
          method: 'content.text-delta',
          turnId: 'replay-live',
          itemId: 'replay-answer',
          delta: 'still working.',
        },
      ];
      return route.fulfill({
        json: {
          success: true,
          data: {
            session: { model: 'claude-sonnet' },
            events: events.map((event, index) => ({
              sequence: index + 1,
              event,
            })),
            nextSequence: 3,
            hasMore: false,
          },
        },
      });
    },
  );
  const actions = page.getByRole('button', { name: /^More dock actions/ });
  await actions.click();
  await page.getByRole('menuitem', { name: 'Event replay' }).click();
  const transport = page.getByTestId('replay-transport');
  await expect(transport).toBeVisible();
  await transport.getByText('Replay controls · 0 / 3', { exact: true }).click();
  const step = transport.getByRole('button', { name: 'Step', exact: true });
  await step.click();
  await step.click();
  await step.click();
  const activity = page.getByRole('button', { name: /^More dock actions/ });
  await activity.focus();
  await page.keyboard.press('Enter');
  const replay = page
    .getByRole('menu', { name: 'More dock actions' })
    .getByRole('menuitem', { name: /Event replay/ });
  await expect(replay).toBeVisible();
  await replay.focus();
  await page.keyboard.press('Enter');
  await expect(transport).toBeVisible();
  await expect(page.locator('.chat-input textarea')).toHaveCount(0);
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toBeFocused();
});

async function seedChatWithCallerAccess(page: Page) {
  await seedChat(page);
  await page.route(`**/api/conversations/${CONVERSATION_ID}/open`, (request) =>
    request.request().method() !== 'GET'
      ? rejectUnexpectedFixtureRequest(request)
      : request.fulfill({
          json: {
            success: true,
            data: {
              status: 'resolved',
              currentSessionId: SESSION_ID,
              conversation: {
                id: CONVERSATION_ID,
                source: 'runtime',
                title: 'Working chat 1',
                agentSlug: agentId('dev-agent'),
                projectSlug: 'dev',
                mutable: false,
                answerability: { answerable: true },
                createdAt: '2026-10-14T08:00:00.000Z',
                updatedAt: '2026-10-14T08:00:01.000Z',
                messageCount: 2,
              },
              execution: {
                sessionId: SESSION_ID,
                agentId: agentId('dev-agent'),
                provider: 'codex',
              },
              transcript: {
                available: true,
                owner: 'runtime',
                messageCount: 2,
              },
              canContinue: true,
              callerAccess: {
                continue: true,
                startChat: true,
              },
              answerability: { answerable: true },
              recoveryActions: [],
            } satisfies ConversationOpenResolution,
          },
        }),
  );
}

for (const viewport of [PHONE, DESKTOP]) {
  test(`a proven provider refusal fits the message bubble at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await seedChatWithCallerAccess(page);
    const route = '**/api/orchestration/chat/**/continue';
    const requests: string[] = [];
    const mockRefusal = (request: import('@playwright/test').Route) => {
      requests.push(new URL(request.request().url()).pathname);
      return request.fulfill(
        foregroundProviderAmbiguityRefusal(
          'Recorded internal diagnostic for this fixture',
        ),
      );
    };
    await page.route('**/api/orchestration/chat', mockRefusal);
    await page.route(route, mockRefusal);
    await openChat(page, viewport);
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await page
      .locator('.chat-input textarea')
      .fill('Send the prepared summary');
    await page.getByRole('button', { name: /^Send(?: to .+)?$/ }).click();
    const note = transcript.locator('[data-delivery-state="not-sent"]');
    const reason = transcript.locator('.message-delivery-notice');
    await expect(note.getByRole('status').first()).toHaveText('Not sent');
    await expect(reason).toContainText(
      'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
    );
    const recovery = reason
      .locator('p')
      .getByRole('link', { name: 'Open providers' });
    await expect(recovery).toHaveAttribute('href', '/customize/providers');
    if (viewport.width === PHONE.width) {
      await expectProviderTouchArea(recovery);
      await expectProviderSentenceSpacing(reason.locator('p'));
    }
    await expect(
      transcript.getByRole('button', { name: 'Send now', exact: true }),
    ).toHaveCount(0);
    await expect(
      transcript.getByText('May have reached the agent'),
    ).toHaveCount(0);
    expect(requests).toEqual(['/api/orchestration/chat']);
    await expect(
      transcript.getByText('Send the prepared summary'),
    ).toBeVisible();
    const bounds = await reason.boundingBox();
    expect(bounds).not.toBeNull();
    if (!bounds) throw new Error('The refusal was not laid out');
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
    expect(
      await reason.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    const bubble = transcript.locator('.message.user').filter({
      has: page.locator('[data-delivery-state="not-sent"]'),
    });
    await captureProviderEvidence(
      bubble,
      testInfo,
      `approved-bubble-${viewport.width}`,
    );
  });
}

for (const viewport of [PHONE, DESKTOP]) {
  test(`coded unavailable conversation banner at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await seedChatWithCallerAccess(page);
    await page.route('**/api/agents', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              slug: 'dev-agent',
              name: 'Release Helper',
              source: 'local',
              available: false,
              unavailableReason: 'Private fixture diagnostic',
              unavailableFix: {
                kind: 'model-connection',
                code: 'model_provider_ambiguous',
              },
            },
          ],
        },
      }),
    );
    await openChat(page, viewport);
    const banner = page
      .locator('div')
      .filter({
        has: page.getByText('This agent can’t start:', { exact: true }),
      })
      .filter({ has: page.getByRole('link', { name: 'Open providers' }) })
      .last();
    const recovery = banner.getByRole('link', { name: 'Open providers' });
    await expect(recovery).toBeVisible();
    if (viewport.width === PHONE.width) {
      await expectProviderTouchArea(recovery);
      await expectProviderSentenceSpacing(banner);
    }
    await expect(banner).not.toContainText('Private fixture diagnostic');
    await captureProviderEvidence(
      banner,
      testInfo,
      `conversation-banner-${viewport.width}`,
    );
  });
}

test.describe('first provider refusal on a cold page', () => {
  test.use({ serviceWorkers: 'block' });

  test('the first refused bubble includes the complete cause and recovery link', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await seedChatWithCallerAccess(page);
    const refusal = (route: import('@playwright/test').Route) =>
      route.fulfill(
        foregroundProviderAmbiguityRefusal('Private fixture diagnostic'),
      );
    await page.route('**/api/orchestration/chat', refusal);
    await page.route('**/api/orchestration/chat/**/continue', refusal);
    await openChat(page, PHONE);
    const firstAppearance = await page.evaluateHandle(() => ({
      snapshot: new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          const reason = document.querySelector('.message-delivery-notice p');
          if (!reason) return;
          observer.disconnect();
          resolve({
            text: reason.textContent,
            recovery: reason.querySelector('a')?.getAttribute('href'),
          });
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }),
    }));
    await page
      .locator('.chat-input textarea')
      .fill('Send the prepared summary');
    await page.getByRole('button', { name: /^Send(?: to .+)?$/ }).click();

    const note = page.locator('[data-delivery-state="not-sent"]');
    await expect(note.getByRole('status').first()).toHaveText('Not sent');
    const first = await firstAppearance.evaluate(({ snapshot }) => snapshot);
    await firstAppearance.dispose();
    expect(first).toEqual({
      text: 'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use. Open providers',
      recovery: '/customize/providers',
    });
  });
});

test.describe('foldable chat workspace', () => {
  test.use({
    viewport: { width: 382, height: 580 },
    hasTouch: true,
    isMobile: true,
  });
  test('keeps the same focused draft and turn through Book, Laptop and cover transitions', async ({
    page,
  }) => {
    await seedChat(page);
    await enableChatWorkspacePreview(page);
    await page.goto('/?dock=open&maximize=true&chat=conv-1');
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await expect(transcript).toContainText(
      'Started the captures in the background.',
    );
    const draft = page.locator('#chat-dock .chat-input textarea');
    const text = 'Check the profile on a narrow display';
    await draft.fill(text);
    await draft.press('ArrowLeft');
    const cdp = await page.context().newCDPSession(page);
    const change = async (
      width: number,
      height: number,
      orientation?: 'horizontal' | 'vertical',
    ) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: true,
        ...(orientation
          ? { displayFeature: { orientation, offset: 456, maskLength: 40 } }
          : {}),
      });
      await cdp.send('Emulation.setDevicePostureOverride', {
        posture: { type: orientation ? 'folded' : 'continuous' },
      });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(width);
      await expect
        .poll(() =>
          page.evaluate(() => document.documentElement.dataset.foldAxis),
        )
        .toBe(orientation);
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue(text);
      await expect(draft).toHaveJSProperty('selectionStart', text.length - 1);
      await expect(transcript).toContainText(
        'Started the captures in the background.',
      );
    };
    await change(951, 669, 'vertical');
    const inbox = page.locator('#chat-dock .chat-dock-inbox');
    await expect(inbox).toBeVisible();
    await expect
      .poll(() => inbox.evaluate((el) => el.getBoundingClientRect().right))
      .toBeCloseTo(456, 0);
    await expect
      .poll(() => draft.evaluate((el) => el.getBoundingClientRect().left))
      .toBeGreaterThanOrEqual(496);
    await expect
      .poll(() =>
        draft.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
      )
      .toBeGreaterThanOrEqual(16);
    await change(669, 951, 'horizontal');
    await expect
      .poll(() =>
        transcript.evaluate((el) => el.getBoundingClientRect().bottom),
      )
      .toBeCloseTo(456, 0);
    await expect
      .poll(() => draft.evaluate((el) => el.getBoundingClientRect().top))
      .toBeGreaterThanOrEqual(496);
    await change(669, 951);
    await expect
      .poll(() =>
        transcript.evaluate((el) => el.getBoundingClientRect().bottom),
      )
      .toBeGreaterThan(496);
    await change(594, 368);
    await expect
      .poll(() => draft.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeLessThanOrEqual(1);
    await change(594, 150);
    await expect(draft).toHaveCSS('overflow-y', 'auto');
    const send = page.locator('#chat-dock .chat-input__send-btn');
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(draft).toBeInViewport({ ratio: 1 });
    await change(385, 571);
    await change(382, 580);
    await draft.press('!');
    await expect(draft).toHaveValue(`${text.slice(0, -1)}!y`);
  });
});

async function seedChangedFile(page: Page) {
  // The answer's checkpoint names its changed files, as the transcript's
  // own changed-files row reads them.
  await page.route(
    `**/api/orchestration/sessions/${SESSION_ID}/checkpoints**`,
    (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      return route.fulfill({
        json: {
          success: true,
          data: [
            {
              turnId: 'turn-0',
              changedFiles: {
                status: 'available',
                files: [{ path: 'tests/capture/fonts.ts', status: 'added' }],
              },
            },
          ],
        },
      });
    },
  );
}

async function dismissLoadingDetails(
  page: Page,
  where: 'dock' | 'chats',
  trigger: Locator,
  open: () => Promise<void>,
  dismiss: 'Escape' | 'Close details',
) {
  // Keep the actual chunk pending until focus returns to the opener.
  const chunk =
    where === 'chats'
      ? /\/ChatCodingInspectorPanel(?:-[^/]+\.js|\.tsx)(?:\?.*)?$/
      : /\/SessionContextSheet(?:-[^/]+\.js|\.tsx)(?:\?.*)?$/;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested = false;
  await page.route(chunk, async (route) => {
    requested = true;
    await held;
    await route.continue();
  });
  const dialog = page.getByRole('dialog', { name: 'Details', exact: true });
  try {
    await open();
    await expect.poll(() => requested).toBe(true);
    const close = dialog.getByRole('button', {
      name: where === 'chats' ? 'Close inspector' : 'Close details',
    });
    await expect(close).toBeVisible();
    await expect(dialog.getByRole('status', { name: 'Loading' })).toBeVisible();
    await expect(trigger).not.toBeFocused();
    if (dismiss === 'Escape') await page.keyboard.press('Escape');
    else await close.click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    const arrived = page.waitForResponse(chunk);
    release();
    const response = await arrived;
    expect(response.ok()).toBe(true);
    expect(await response.finished()).toBeNull();
    // Join the same module load and let React commit any late retry.
    await page.evaluate(async (url) => {
      await import(/* @vite-ignore */ url);
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    }, response.url());
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    release();
  }
}

test.describe('desktop Details gear', () => {
  test.use({ viewport: DESKTOP, serviceWorkers: 'block' });

  for (const dismiss of ['Escape', 'Close details'] as const) {
    test(`keyboard activation returns focus on ${dismiss} during loading and after opening`, async ({
      page,
    }) => {
      await seedChat(page);
      await page.goto('/?dock=open&chat=conv-1');
      await waitForMockOrchestrationSse(page);
      const gear = page.getByRole('button', {
        name: 'Open chat details',
        exact: true,
      });
      await dismissLoadingDetails(
        page,
        'dock',
        gear,
        () => gear.press('Enter'),
        dismiss,
      );

      await page.keyboard.press('Space');
      const dialog = page.getByRole('dialog', { name: 'Details', exact: true });
      for (const name of ['Setup', 'Usage', 'Work']) {
        await expect(
          dialog.getByRole('button', { name, exact: true }),
        ).toHaveAttribute('aria-expanded', 'false');
      }
      await expect(dialog).toBeFocused();
      if (dismiss === 'Escape') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: 'Close details' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(gear).toBeFocused();

      // The shortcut must not inherit the preceding gear's focus target.
      await page.keyboard.press('ControlOrMeta+i');
      await expect(
        dialog.getByRole('button', { name: 'Setup', exact: true }),
      ).toHaveAttribute('aria-expanded', 'false');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(desktopChatDetailsTrigger(page)).toBeFocused();
    });
  }
});

test.describe('Escape while phone Details is loading', () => {
  test.use({
    viewport: PHONE,
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  });

  for (const [where, name] of [
    ['dock', 'Chat actions'],
    ['dock', 'More'],
    ['chats', 'More'],
    ['chats', 'Open turn patch'],
  ] as const) {
    test(`returns to ${name} in the ${where} before the file arrives`, async ({
      page,
    }) => {
      const patch = name === 'Open turn patch';
      if (patch) {
        await seedChatWithCallerAccess(page);
        await seedChangedFile(page);
      } else {
        await seedChat(page);
      }
      if (name !== 'Chat actions') await enableChatWorkspace(page, patch);

      const chat = encodeURIComponent(CONVERSATION_ID);
      await page.goto(
        where === 'chats'
          ? `/chats/${chat}`
          : `/?dock=open&maximize=true&chat=${chat}`,
      );
      await waitForMockOrchestrationSse(page);
      if (patch) {
        await page
          .getByRole('log', { name: 'Conversation transcript' })
          .getByText('1 changed file', { exact: true })
          .tap();
      }
      const trigger = page.getByRole('button', { name, exact: true });
      await dismissLoadingDetails(
        page,
        where,
        trigger,
        async () => {
          await trigger.tap();
          if (!patch)
            await page.getByRole('menuitem', { name: /^Details\b/ }).tap();
        },
        'Escape',
      );
    });
  }
});

test('Details’ Work lists the files an answer changed, with only Chat workspace on', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await seedChat(page);
  await enableChatWorkspace(page);
  await seedChangedFile(page);
  await openChat(page, PHONE);
  // The transcript already shows them on the answer.
  await expect(
    page
      .getByRole('log', { name: 'Conversation transcript' })
      .getByText('1 changed file'),
  ).toBeVisible();
  const { panel } = await openChatDetails(page);
  await panel.getByRole('button', { name: 'Work', exact: true }).click();
  await expect(panel.getByText('tests/capture/fonts.ts')).toBeVisible();
});

test('without Chat workspace, Details keeps the copy actions reachable without unfolding Work', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await seedChat(page);
  await openChat(page, PHONE);
  // Without the preview the chat's menus carry no copy rows; the card does.
  await page.getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Details\b/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Details', exact: true });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Work', exact: true }),
  ).toHaveAttribute('aria-expanded', 'false');
  for (const name of ['Copy chat ID', 'Copy session ID']) {
    const copy = dialog.getByRole('button', { name, exact: true });
    await copy.scrollIntoViewIfNeeded();
    await expect(copy).toBeVisible();
    expect((await copy.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
});

// Guard: Details keeps every section and the blocks that always show in
// them, in each place it opens and with Chat workspace on or off (the owner
// replaced the card for everyone). Dropping one fails here by name.
for (const [where, preview] of [
  ['dock', true],
  ['chats', true],
  ['dock', false],
] as const) {
  test(`Details keeps every section in the ${where} with the preview ${preview ? 'on' : 'off'}`, async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await seedChat(page);
    if (preview) await enableChatWorkspace(page);
    const chat = encodeURIComponent(CONVERSATION_ID);
    await page.goto(
      where === 'chats'
        ? `/chats/${chat}`
        : `/?dock=open&maximize=true&chat=${chat}`,
    );
    await waitForMockOrchestrationSse(page);
    await page
      .getByRole('button', {
        name: preview ? 'More' : 'Chat actions',
        exact: true,
      })
      .click();
    await page.getByRole('menuitem', { name: /^Details\b/ }).click();
    const details = page.getByRole('dialog', { name: 'Details', exact: true });
    await expect(details).toBeVisible();
    await expect(
      details.getByRole('region', { name: 'Now running' }),
    ).toBeVisible();
    // Background tasks is a line only while tasks run (owner, 2026-12-23),
    // which the dock's unit tests pin; Chat inventory is always one.
    await expect(
      details.getByText('Chat inventory', { exact: true }),
    ).toBeVisible();
    const blocks = {
      Setup: [details.getByRole('button', { name: 'Change model' })],
      Usage: [details.getByRole('region', { name: 'Context' })],
      Work: [details.getByRole('region', { name: 'Delegated' })],
    };
    for (const [section, inside] of Object.entries(blocks)) {
      const toggle = details.getByRole('button', {
        name: section,
        exact: true,
      });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      for (const block of inside) await expect(block).toBeVisible();
    }
    await expect(
      details.getByRole('button', { name: 'Customize' }),
    ).toBeVisible();
  });
}
