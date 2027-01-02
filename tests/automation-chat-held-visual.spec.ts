/**
 * #5869: how a held automation chat looks in the running app, against the
 * real UI build. The chats are fixtures: a chat a rule started, an ordinary
 * chat in the same Project, a later Session of a held chat, and a held
 * chat's delegate. Station's hold read is routed per Session, as the
 * server answers it. Captures go to each test's output folder.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { expect, type Page, type TestInfo } from '@playwright/test';
import {
  buildLongSessionTurns,
  type LongSessionEvent,
} from './fixtures/long-session';
import { mockChatShell } from './helpers/chat-shell-fixture';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { seedActiveChats } from './helpers/orchestration';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';

const json = (data: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ success: true, data }),
});

interface Chat {
  conversationId: string;
  sessionId: string;
  title: string;
  held: boolean;
}
const HELD: Chat = {
  conversationId: 'task-rule-task-1',
  sessionId: 'task-rule-task-1',
  title: 'Triage new issue 41',
  held: true,
};
const ORDINARY: Chat = {
  conversationId: 'plain-chat',
  sessionId: 'plain-chat',
  title: 'Plan the release notes',
  held: false,
};
const CONTINUED: Chat = {
  conversationId: 'task-rule-task-2',
  sessionId: 'task-rule-task-2:session:0b8f2a7e-5c1d-4e7a-9f3b-2d6c8e1a4b5f',
  title: 'Review pull request 77',
  held: true,
};
const DELEGATE: Chat = {
  conversationId: 'helper-chat',
  sessionId: 'helper-chat',
  title: 'Check the failing test',
  held: true,
};
const CHATS = [HELD, ORDINARY, CONTINUED, DELEGATE];

async function seed(
  page: Page,
  options: { holdUnavailableFor?: string; forkRefused?: boolean } = {},
) {
  await mockChatShell(page);
  await seedActiveChats(
    page,
    CHATS.map((chat) => ({
      id: chat.conversationId,
      sessionId: chat.sessionId,
      currentSessionId: chat.sessionId,
      conversationId: chat.conversationId,
      agentSlug: 'station',
      title: chat.title,
      provider: 'codex',
      agentConnectionId: 'codex',
      model: 'gpt-5',
      requestedModel: 'gpt-5',
      projectSlug: 'default',
      projectName: 'Default',
      orchestrationSessionStarted: true,
      orchestrationStatus: 'ready',
      orchestrationTurnOpen: false,
    })) as never,
  );
  const turnsOf = new Map<string, LongSessionEvent[][]>();
  for (const chat of CHATS)
    turnsOf.set(
      chat.conversationId,
      buildLongSessionTurns({
        threadId: chat.sessionId,
        provider: 'codex',
        turnCount: 2,
        promptText: (index) =>
          index === 0 ? `${chat.title}.` : 'Summarise what you found.',
        replyText: (index) =>
          index === 0
            ? 'I read the item and the linked files. Here is what I found.'
            : 'The failure comes from a stale fixture; the fix is one line.',
      }),
    );
  const sessions = CHATS.map(
    (chat): OrchestrationSessionSummary => ({
      threadId: chat.sessionId,
      conversationId: chat.conversationId,
      provider: 'codex',
      model: 'gpt-5',
      projectSlug: 'default',
      assignedAgentSlug: agentId('station'),
      status: 'ready',
      lifecycleState: 'idle',
      controlMode: 'station-owned',
      answerability: { answerable: true },
      isLoaded: true,
      isPersisted: true,
      eventCount: turnsOf.get(chat.conversationId)!.flat().length,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:05:00.000Z',
      displayTitle: chat.title,
    }),
  );
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json(sessions))
      : rejectUnexpectedFixtureRequest(route),
  );
  // Station's hold read, per Session, as the server answers it.
  await page.route(
    (url) =>
      url.pathname.startsWith('/api/orchestration/sessions/') &&
      url.pathname.endsWith('/automation-hold'),
    (route) => {
      const id = decodeURIComponent(
        new URL(route.request().url()).pathname.split('/').at(-2)!,
      );
      if (id === options.holdUnavailableFor)
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: 'Unavailable' }),
        });
      // Held for any id of a held chat, as the server reads it through the
      // conversation.
      const chat = CHATS.find(
        (c) => c.sessionId === id || c.conversationId === id,
      );
      return route.fulfill(json({ held: chat?.held ?? false }));
    },
  );
  for (const chat of CHATS) {
    const turns = turnsOf.get(chat.conversationId)!;
    await mockRuntimeConversation(page, {
      id: chat.conversationId,
      agentSlug: 'station',
      title: chat.title,
      provider: 'codex',
      model: 'gpt-5',
      projectSlug: 'default',
      canContinue: true,
      turns: () => turns,
    });
    await page.route(`**/api/conversations/${chat.conversationId}`, (route) =>
      route.fulfill(
        json({
          id: chat.conversationId,
          agentSlug: 'station',
          title: chat.title,
        }),
      ),
    );
    await page.route(
      `**/api/orchestration/conversations/${chat.conversationId}/event-window**`,
      (route) =>
        route.fulfill(
          json({
            protocolVersion: 1,
            conversationId: chat.conversationId,
            currentSessionId: chat.sessionId,
            session: { threadId: chat.sessionId, status: 'idle' },
            sessionLineage: [
              {
                sessionId: chat.sessionId,
                agentSlug: 'station',
                agentDisplayName: 'Station',
              },
            ],
            handoffs: [],
            contextBoundaries: [],
            events: turns.flat().map((event, index) => ({
              sequence: index + 1,
              event,
            })),
            hasMore: false,
            watermark: turns.length,
          }),
        ),
    );
  }
  // Each Session's own reads, by its decoded id: none has a worktree, a
  // schedule, a turn directory, a checkpoint or a recorded basis.
  const sessionIds = new Set(
    CHATS.flatMap((c) => [c.conversationId, c.sessionId]),
  );
  const sessionRead = (url: URL) => {
    const match =
      /^\/api\/orchestration\/(?:sessions|agent-schedule|session-reads)\/([^/]+)(\/.*)?$/.exec(
        url.pathname,
      );
    return match && sessionIds.has(decodeURIComponent(match[1]!))
      ? { id: decodeURIComponent(match[1]!), rest: match[2] ?? '' }
      : undefined;
  };
  await page.route(
    (url) => {
      const read = sessionRead(url);
      return (
        read !== undefined &&
        /^(\/(worktree-settlement|checkpoints|event-window|turn-directory|turns\/[^/]+\/basis))?$/.test(
          read.rest,
        )
      );
    },
    (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      const url = new URL(route.request().url());
      const read = sessionRead(url)!;
      if (url.pathname.startsWith('/api/orchestration/agent-schedule/'))
        return route.fulfill(json({ wakeUps: [], jobProposals: [], jobs: [] }));
      if (read.rest === '/worktree-settlement')
        return route.fulfill(json({ settlement: null, worktree: null }));
      if (read.rest === '/checkpoints') return route.fulfill(json([]));
      if (read.rest === '/turn-directory')
        return route.fulfill(
          json({ session: { turnCount: 2 }, turns: [], nextCursor: null }),
        );
      // No event window of its own (the conversation's is read) and no basis.
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'Not found' }),
      });
    },
  );
  // No Project chat layer: the client's own 404 meaning.
  await page.route('**/api/projects/default/chat-defaults', (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'Not found' }),
    }),
  );
  await page.route('**/api/terminal/runs?*', (route) =>
    route.fulfill(json({ runs: [] })),
  );
  if (options.forkRefused)
    await page.route('**/agents/station/conversations/*/fork', (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          code: 'conversation_fork_automation_held',
          error:
            'An automation rule started this chat, and its approval applies only here, so it can’t be copied.',
        }),
      }),
    );
}

async function openChat(page: Page, chat: Chat) {
  await page.goto(
    `/?dock=open&maximize=true&chat=${encodeURIComponent(chat.conversationId)}`,
  );
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Here is what I found.', { timeout: 20_000 });
}

/** Retained for review beside the test output, as the timeline journey does. */
const RETAINED = join(
  process.cwd(),
  '.kontourai',
  'automation-chat-held-visual',
);

async function shot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  mkdirSync(RETAINED, { recursive: true });
  copyFileSync(
    testInfo.outputPath(`${name}.png`),
    join(RETAINED, `${name}.png`),
  );
}

const VIEWS = [
  { label: '1440', width: 1440, height: 900 },
  { label: '390', width: 390, height: 844 },
] as const;
const SCHEMES = ['light', 'dark'] as const;

test.describe('a held automation chat, as it looks (#5869)', () => {
  for (const view of VIEWS)
    for (const scheme of SCHEMES)
      test(`header chip and refused actions at ${view.label} ${scheme}`, async ({
        page,
      }, testInfo) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width: view.width, height: view.height });
        await page.emulateMedia({ colorScheme: scheme });
        await seed(page);
        const tag = `${view.label}-${scheme}`;
        let heldPhoneSheet = '';
        const heldMenuRows: Partial<Record<'answer' | 'message', string[]>> =
          {};
        for (const chat of [HELD, ORDINARY]) {
          const kind = chat.held ? 'held' : 'ordinary';
          await openChat(page, chat);
          // The desktop headers show the chip; the phone header names the
          // hold in its line under the title.
          const chip =
            view.width >= 768
              ? page.getByTestId('automation-chat-chip')
              : page.locator('.chat-dock__mobile-eyebrow', {
                  hasText: 'Automation chat',
                });
          if (chat.held) await expect(chip.first()).toBeVisible();
          else await expect(chip).toHaveCount(0);
          if (chat.held && view.width < 768)
            // The line ellipsizes, so the words must fit before its edge.
            expect(
              await chip.first().evaluate((line) => {
                const walker = document.createTreeWalker(
                  line,
                  NodeFilter.SHOW_TEXT,
                );
                while (walker.nextNode()) {
                  if (walker.currentNode.textContent !== 'Automation chat')
                    continue;
                  const words = document.createRange();
                  words.selectNodeContents(walker.currentNode);
                  return (
                    words.getBoundingClientRect().right <=
                    line.getBoundingClientRect().right
                  );
                }
                return false;
              }),
            ).toBe(true);
          await shot(page, testInfo, `${tag}-${kind}-header`);
          // The dock's More menu.
          await (view.width >= 768
            ? page
                .getByRole('button', { name: /^More/ })
                .filter({ visible: true })
                .first()
            : page
                .getByRole('button', { name: /^Chat actions/ })
                .filter({ visible: true })
                .first()
          ).click();
          const menu = page
            .getByRole('menu')
            .or(page.getByRole('dialog'))
            .filter({ visible: true })
            .first();
          await expect(menu).toBeVisible();
          // The desktop menu lists New Task disabled with the reason. The
          // phone's chat actions offer no New Task for any chat, so the two
          // chats' sheets list the same rows there.
          if (view.width >= 768) {
            if (chat.held)
              await expect(menu).toContainText(AUTOMATION_CHAT_HELD_REASON);
            else
              await expect(menu).not.toContainText(AUTOMATION_CHAT_HELD_REASON);
          } else {
            const rows = await menu.innerText();
            if (chat.held) heldPhoneSheet = rows;
            else expect(rows).toBe(heldPhoneSheet);
          }
          await shot(page, testInfo, `${tag}-${kind}-chat-menu`);
          await page.keyboard.press('Escape');
          // The answer's and the message's menus: the held chat lists the
          // same rows as the ordinary chat, the refused ones disabled under
          // one reason line that each of them points to.
          for (const [menuName, label] of [
            ['answer', 'More answer actions'],
            ['message', 'More message actions'],
          ] as const) {
            // Phone actions are in sheets, not hover menus.
            if (view.width < 768) continue;
            const row = page
              .locator('.message-row')
              .filter({
                hasText:
                  menuName === 'answer'
                    ? 'the fix is one line'
                    : 'Summarise what you found',
              })
              .last();
            await (menuName === 'answer'
              ? row.locator('.turn-footer')
              : row
            ).hover();
            await row.getByRole('button', { name: label }).click();
            const popup = page
              .getByRole('menu')
              .filter({ visible: true })
              .last();
            await expect(popup).toBeVisible();
            const rows = popup.getByRole('menuitem');
            if (chat.held) {
              const reason = popup.locator('.turn-footer__withheld-reason');
              await expect(reason).toHaveCount(1);
              await expect(reason).toHaveText(AUTOMATION_CHAT_HELD_REASON);
              const reasonId = await reason.getAttribute('id');
              const withheld = popup.locator('.turn-footer__withheld-item');
              expect(await withheld.count()).toBeGreaterThan(0);
              for (const row of await withheld.all()) {
                await expect(row).toHaveAttribute(
                  'aria-describedby',
                  reasonId!,
                );
                await expect(row).toHaveAttribute('aria-disabled', 'true');
                await expect(row).not.toContainText(
                  AUTOMATION_CHAT_HELD_REASON,
                );
              }
              if (menuName === 'answer')
                await expect(
                  withheld.filter({ hasText: 'Regenerate' }),
                ).toHaveCount(1);
              await withheld.first().focus();
              await expect(withheld.first()).toBeFocused();
              heldMenuRows[menuName] = (await rows.allInnerTexts()).map((r) =>
                r.trim(),
              );
            } else {
              await expect(popup).not.toContainText(
                AUTOMATION_CHAT_HELD_REASON,
              );
              // An action a lazily loaded row offers (Add to Task) appears
              // once its code loads; then both chats list the same rows.
              const expected = heldMenuRows[menuName] ?? [];
              await expect(rows).toHaveCount(expected.length, {
                timeout: 10_000,
              });
              expect((await rows.allInnerTexts()).map((r) => r.trim())).toEqual(
                expected,
              );
            }
            await shot(page, testInfo, `${tag}-${kind}-${menuName}-menu`);
            await page.keyboard.press('Escape');
          }
          // On a phone, an answer's actions are in its details sheet.
          if (view.width < 768) {
            await page
              .getByRole('button', { name: 'Answer details and actions' })
              .last()
              .click();
            const sheet = page
              .getByRole('dialog')
              .filter({ visible: true })
              .last();
            await expect(sheet).toBeVisible();
            if (chat.held) {
              const reason = sheet.locator('.turn-footer__withheld-reason');
              await expect(reason).toHaveText(AUTOMATION_CHAT_HELD_REASON);
              // Refused rows look refused: the reason's muted colour.
              const muted = await reason.evaluate(
                (el) => getComputedStyle(el).color,
              );
              const refused = sheet.locator('.turn-footer__withheld-item');
              expect(await refused.count()).toBeGreaterThan(0);
              for (const row of await refused.all())
                await expect(row).toHaveCSS('color', muted);
              await expect(
                sheet.getByRole('button', { name: 'Provenance' }),
              ).not.toHaveCSS('color', muted);
            } else
              await expect(sheet).not.toContainText(
                AUTOMATION_CHAT_HELD_REASON,
              );
            await shot(page, testInfo, `${tag}-${kind}-answer-sheet`);
            await page.keyboard.press('Escape');
          }
        }
      });

  test('a later Session and a delegate of a held chat carry the hold', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await seed(page);
    for (const chat of [CONTINUED, DELEGATE]) {
      const kind = chat === CONTINUED ? 'continuation' : 'delegate';
      await openChat(page, chat);
      await expect(
        page.getByTestId('automation-chat-chip').first(),
      ).toBeVisible();
      await shot(page, testInfo, `1440-${kind}-header`);
      await page
        .getByRole('button', { name: /^More/ })
        .filter({ visible: true })
        .first()
        .click();
      const menu = page.getByRole('menu').filter({ visible: true }).first();
      await expect(menu).toContainText(AUTOMATION_CHAT_HELD_REASON);
      await shot(page, testInfo, `1440-${kind}-chat-menu`);
      await page.keyboard.press('Escape');
    }
  });

  test('a refusal the UI did not gate reads properly', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // The hold read fails, so nothing is withheld and Station refuses.
    await seed(page, { holdUnavailableFor: HELD.sessionId, forkRefused: true });
    await openChat(page, HELD);
    await expect(page.getByTestId('automation-chat-chip')).toHaveCount(0);
    const answer = page
      .locator('.message-row')
      .filter({ hasText: 'the fix is one line' })
      .last();
    await answer.locator('.turn-footer').hover();
    await answer.getByRole('button', { name: 'More answer actions' }).click();
    await page.getByRole('menuitem', { name: /Fork from here/ }).click();
    await shot(page, testInfo, '1440-refusal-fork-dialog');
    const refused = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/fork') &&
        response.request().method() === 'POST',
    );
    await page
      .getByRole('dialog', { name: 'Fork from here' })
      .getByRole('button', { name: /^Fork with / })
      .click();
    expect((await refused).status()).toBe(403);
    await expect(
      page
        .getByText(
          'An automation rule started this chat, and its approval applies only here, so it can’t be copied.',
        )
        .first(),
    ).toBeVisible({ timeout: 15_000 });
    await shot(page, testInfo, '1440-refusal-copy');
  });
});
