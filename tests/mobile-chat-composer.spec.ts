import { copyFileSync, mkdirSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationAgentSchedule } from '@kontourai/station-contracts/agent-schedule';
import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import type {
  OrchestrationSessionDetail,
  TurnDeliveryInspection,
} from '@kontourai/station-contracts/orchestration';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  expect,
  type Locator,
  type Page,
  type Route,
  type TestInfo,
} from '@playwright/test';
import { PNG } from 'pngjs';
import {
  buildLongSessionTurns,
  createLongSessionEventWindowHandler,
} from './fixtures/long-session';
import { expectNoBlockingAccessibilityViolations } from './helpers/accessibility';
import {
  mockChatShell as mockStationChatShell,
  seedMobileTaskSwitcher as seedStationMobileTaskSwitcher,
} from './helpers/chat-shell-fixture';
import { backgroundPaint, contrastRatio } from './helpers/color-contrast';
import { installSpeechInput } from './helpers/dictation';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import {
  profileFiveStreams,
  replayThreads,
} from './helpers/five-stream-typing';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  installJourneyProfile,
  profileJourney,
} from './helpers/journey-profile';
import { mockLongTranscriptConversation } from './helpers/long-transcript-conversation';
import { composerModelTrigger, modelPicker } from './helpers/model-picker';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  seedActiveChats,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { chooseChatRegionRow } from './helpers/region-placement';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';
import { STATION_CHIP_NAME } from './helpers/station-chrome';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';
import { storeConversation } from './helpers/stored-conversation-fixture';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import {
  recordPaintedRowTops,
  transcriptRowKey,
} from './helpers/transcript-frame-sampler';
import { setVisualViewport } from './helpers/visual-viewport';

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

const retryHistoryId = 'retry-with-history';

// These conversations have an event window and open receipt but no scheduled
// work, terminal commands, worktrees, or indexed turn directory.
const mobileFixtureConversations = new Set([
  'conv-review',
  'conv-running',
  'delegated-review',
  'draft-send-conversation',
  'paste-thread',
  'refused-first-send',
  retryHistoryId,
  'staged-attachment-thread',
  'thread-long-transcript',
  'thread-reference-dispatch',
  'touch-target-conversation',
]);

async function mockMobileReadContracts(
  page: Page,
  conversations = mobileFixtureConversations,
) {
  await page.route('**/api/projects/default/chat-defaults', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill(
      json({
        success: true,
        data: {
          version: 'station.project-chat-defaults/v1',
          projectSlug: 'default',
          model: { selection: 'fixed', lastUsed: [] },
          approvalMode: { selection: 'fixed', resolved: { source: 'none' } },
        } satisfies ProjectChatDefaultsView,
      }),
    );
  });

  await page.route('**/api/terminal/runs?*', (route) => {
    const id = new URL(route.request().url()).searchParams.get(
      'conversationId',
    );
    if (route.request().method() !== 'GET' || !id || !conversations.has(id))
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill(json({ success: true, data: { runs: [] } }));
  });

  for (const id of conversations) {
    await page.route(
      `**/api/orchestration/sessions/${id}/worktree-settlement`,
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill(
              json({
                success: true,
                data: { settlement: null, worktree: null },
              }),
            )
          : rejectUnexpectedFixtureRequest(route),
    );
    await page.route(`**/api/orchestration/agent-schedule/${id}`, (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      return route.fulfill(
        json({
          success: true,
          data: {
            wakeUps: [],
            jobProposals: [],
            jobs: [],
          } satisfies ConversationAgentSchedule,
        }),
      );
    });
    await page.route(
      `**/api/orchestration/session-reads/${id}/turn-directory?*`,
      (route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        return route.fulfill({
          ...json({
            success: false,
            code: 'session_not_found',
            error: 'Session not found',
          }),
          status: 404,
        });
      },
    );
  }
  await page.route(
    '**/api/orchestration/conversations/paste-thread/inbox',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(json({ success: true, data: { entries: [] } }))
        : rejectUnexpectedFixtureRequest(route),
  );
  for (const id of ['paste-thread', 'staged-attachment-thread']) {
    await page.route(
      `**/api/orchestration/sessions/${id}/checkpoints?*`,
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill(json({ success: true, data: [] }))
          : rejectUnexpectedFixtureRequest(route),
    );
  }
}

async function mockChatShell(page: Page) {
  const shell = await mockStationChatShell(page);
  await mockMobileReadContracts(page);
  return shell;
}

async function seedMobileTaskSwitcher(page: Page, overflow = false) {
  await seedStationMobileTaskSwitcher(page, overflow);
  await mockMobileReadContracts(page);
}

async function expectSettledTouchTargetHeight(locator: Locator) {
  // Visibility begins at the first painted animation frame. Geometry must be
  // sampled after the opening scale reaches its resting size, especially when
  // a loaded whole-file run advances frames more slowly than a focused case.
  await expect
    .poll(async () => (await locator.boundingBox())?.height ?? 0)
    .toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
}

/**
 * The execution a chat opened from the New chat draft carries, per Agent of the
 * shared shell. The draft test below reads a real draft Send back out of
 * `activeChats` and requires exactly these values, so the seed cannot drift
 * from what the product writes.
 */
function draftChatExecution(agentSlug: string) {
  return agentSlug === 'claude'
    ? {
        model: 'model-selected',
        modelSource: 'agent default',
        requestedModel: 'model-selected',
        requestedModelSource: 'agent default',
        defaultModel: 'model-selected',
        defaultModelSource: 'agent default',
        executionMode: 'external' as const,
        agentConnectionId: 'claude',
        provider: 'claude',
        providerOptions: { thinking: true, effort: 'medium' },
      }
    : {
        model: 'test-model',
        modelSource: 'agent default',
        requestedModel: 'test-model',
        requestedModelSource: 'agent default',
        defaultModel: 'test-model',
        defaultModelSource: 'agent default',
        executionMode: 'station' as const,
        executionScope: 'global' as const,
        providerId: 'ollama-local',
        defaultProviderId: 'ollama-local',
        provider: 'ollama',
        providerOptions: {},
      };
}

/**
 * An open, empty chat with `agentSlug`, in the shape a client-only draft chat
 * has before its first send (`<agent>:<timestamp>`, no conversation yet).
 *
 * #3201 made the New chat draft the start surface: choosing an Agent there
 * selects it for the draft and only Send starts the chat. This spec measures
 * the composer, which needs a chat that has not been sent to, and no Home
 * journey reaches one any more (a Send starts a turn). The chat is therefore
 * seeded in the state the old pick-an-agent journey produced; the draft
 * journey itself is exercised by 'the New chat draft starts the chat with the
 * chosen Agent only on Send'.
 */
/** The reply composer's Agent & model trigger, which names the chat's model. */
function replyModelTrigger(page: Page) {
  return page
    .locator('.chat-input .chat-controls-row')
    .getByRole('button', { name: /^Agent & model:/ });
}

async function openComposer(
  page: Page,
  projectScoped = false,
  agentSlug = 'claude',
  options: {
    /** Overrides for a spec whose connections differ from the shared shell's. */
    execution?: Record<string, unknown>;
  } = {},
) {
  // The shell advertises this delegated session; declare its real event window.
  const delegatedTurns = buildLongSessionTurns({
    threadId: 'delegated-review',
    provider: 'codex',
    turnCount: 1,
    replyText: () => 'Delegated review is ready.',
  });
  await page.route(
    '**/api/orchestration/sessions/delegated-review/event-window**',
    createLongSessionEventWindowHandler({
      threadId: 'delegated-review',
      provider: 'codex',
      availableTurns: () => delegatedTurns,
    }),
  );
  const sessionId = `${agentSlug}:1760000000000`;
  await seedActiveChats(page, [
    {
      sessionId,
      agentSlug,
      ...draftChatExecution(agentSlug),
      ...options.execution,
      ...(projectScoped
        ? { projectSlug: 'default', projectName: 'Default' }
        : {}),
    },
  ]);
  await page.goto(`/?dock=open&chat=${encodeURIComponent(sessionId)}`);
  const textarea = page.locator('textarea[placeholder*="Write a message"]');
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  if (agentSlug === 'claude') {
    const composer = page.locator('.chat-input').filter({ has: textarea });
    await expect(
      composerModelTrigger(
        composer,
        'Agent & model: Claude, Selected Test Model',
      ),
    ).toContainText('Selected Test Model');
    await composerModelTrigger(
      composer,
      'Agent & model: Claude, Selected Test Model',
    ).click();
    const picker = modelPicker(page);
    await expect(
      picker.getByRole('button', { name: /^Approval mode:/ }),
    ).toBeVisible();
    await picker.press('Escape');
  }
  // The dock settles its height before geometry is compared; compare boxes
  // from one frame, not from a transition.
  await page.locator('.chat-dock').evaluate(async (element) => {
    await Promise.allSettled(
      element.getAnimations().map((animation) => animation.finished),
    );
  });
  await closeRunSetup(page);
  return textarea;
}

// #3201, then one start composer (owner, 2026-10): Home's composer is the
// draft. Choosing an Agent on its chip selects it; only Start starts the
// chat, so no chat composer exists until then.
for (const [slug, name] of [
  ['claude', 'Claude'],
  ['station', 'Station'],
] as const) {
  test(`Home's start composer starts a ${name} chat only on Start`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await installMockOrchestrationSse(page);
    await mockChatShell(page);
    const dispatched: Record<string, unknown>[] = [];
    await page.route(
      '**/api/orchestration/chat{,/background}',
      async (route) => {
        dispatched.push(
          route.request().postDataJSON() as Record<string, unknown>,
        );
        await route.fulfill(
          json(
            foregroundMessageReceiptEnvelope({
              conversationId: 'draft-send-conversation',
              agent: `agent:${slug}`,
            }),
          ),
        );
      },
    );
    const startedTurns = buildLongSessionTurns({
      threadId: 'draft-send-conversation',
      provider: slug,
      turnCount: 1,
      replyText: () => 'Started from the draft.',
    });
    await mockRuntimeConversation(page, {
      id: 'draft-send-conversation',
      agentSlug: slug,
      title: 'Start from the draft.',
      provider: slug,
      model: 'model-selected',
      canContinue: true,
      turns: () => startedTurns,
    });
    await page.goto('/');
    const draft = page.getByRole('form', { name: 'Start work' });
    await expect(draft).toBeVisible({ timeout: 15_000 });
    await (
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', { name: /^Agent:/ }),
      )
    ).click();
    const agents = page.getByRole('dialog', { name: 'Choose agent' });
    await expect(agents).toBeVisible();
    await agents
      .locator(`.new-chat-modal__agent[data-agent-slug="${slug}"]`)
      .click();
    await expect(agents).toHaveCount(0);
    await expect(
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', {
          name: new RegExp(`^Agent: ${name}(?: · [^,]+)?$`),
        }),
      ),
    ).toBeVisible();
    // Choosing the Agent did not start anything.
    await expect(
      page.locator('textarea[placeholder*="Write a message"]'),
    ).toHaveCount(0);
    expect(dispatched).toHaveLength(0);
    await closeRunSetup(page);
    await draft
      .getByRole('textbox', { name: 'What would you like done?', exact: true })
      .fill('Start from the draft.');
    expect(dispatched).toHaveLength(0);
    await draft.getByRole('button', { name: 'Start', exact: true }).click();
    await expect.poll(() => dispatched.length).toBe(1);
    const expected = draftChatExecution(slug);
    // The Agent and model the turn was dispatched with are the chosen ones.
    expect(dispatched[0]).toMatchObject({
      target: {
        agent: slug,
        model: {
          override: expected.model,
          options: expected.providerOptions,
        },
      },
      message: 'Start from the draft.',
    });
    // And the chat it opened carries exactly the execution `openComposer`
    // seeds, so that seed cannot drift from what the product writes.
    const stored = await page.evaluate(
      (agentSlug) =>
        (
          JSON.parse(sessionStorage.getItem('activeChats') ?? '[]') as Record<
            string,
            unknown
          >[]
        ).find((chat) => chat.agentSlug === agentSlug),
      slug,
    );
    expect(stored).toMatchObject(expected);
    // The chat the draft started belongs to the Agent that was chosen.
    await expect(page.locator('.chat-dock__mobile-identity')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('.chat-dock__mobile-title-text')).toHaveText(
      'Start from the draft.',
    );
    await expect(page.locator('.chat-dock__mobile-eyebrow')).toContainText(
      name,
    );
  });
}

test('ChatDock sends scoped file and conversation references while preserving a cited passage across reload', async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  const threadId = 'thread-reference-dispatch';
  const storeId = 'station:reference-dispatch';
  const cwd = '/repo/project';
  // The mobile header and file menu read the chat's folder on open and reload.
  await page.route('**/api/coding/git/status?*', (route) => {
    const request = route.request();
    const params = new URL(request.url()).searchParams;
    if (
      request.method() !== 'GET' ||
      params.size !== 2 ||
      params.get('projectSlug') !== 'default' ||
      params.get('path') !== cwd
    )
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill(json({ success: true, data: { isRepo: false } }));
  });
  const quote = {
    version: 1,
    sessionId: 'source-session',
    turnId: 'source-turn',
    messageId: 'source-message',
    revision: 'a'.repeat(64),
    excerpt: 'Quoted context stays separate.',
  };
  await page.route('**/api/coding/files/search**', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [{ name: 'alpha.ts', path: 'src/alpha.ts', type: 'file' }],
        scanTruncated: false,
      }),
    ),
  );
  await page.route(/\/api\/conversations(?:\?.*)?$/, (route) =>
    route.fulfill(
      json({
        success: true,
        data: {
          items: [
            {
              id: threadId,
              source: 'runtime',
              agentSlug: 'station',
              provider: 'bedrock',
              model: 'model-selected',
              projectSlug: 'default',
              title: 'Reference dispatch',
              createdAt: '2026-09-20T00:02:00.000Z',
              updatedAt: '2026-09-20T00:03:00.000Z',
              messageCount: 0,
              mutable: true,
              answerability: { answerable: true },
              referenceEligibility: {
                eligible: true,
                visibility: 'personal-private',
              },
            },
            {
              id: 'earlier-conversation',
              source: 'runtime',
              agentSlug: 'station',
              projectSlug: 'other-project',
              title: 'Earlier work',
              createdAt: '2026-09-20T00:00:00.000Z',
              updatedAt: '2026-09-20T00:01:00.000Z',
              messageCount: 2,
              mutable: false,
              answerability: { answerable: true },
              referenceEligibility: {
                eligible: true,
                visibility: 'personal-private',
              },
            },
          ],
          hasMore: false,
        },
      }),
    ),
  );
  // The `@` menu's Chats group also asks the server's message search.
  await page.route(/\/api\/conversations\/search\?/, (route) =>
    route.fulfill(json({ success: true, data: [], instances: [] })),
  );
  // Persisted tabs are reconciled against the owning agent's durable catalog
  // during reload. Keep that catalog consistent with the global inventory.
  await page.route(/\/agents\/station\/conversations(?:\?.*)?$/, (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            id: threadId,
            title: 'Reference dispatch',
            agentSlug: 'station',
            updatedAt: '2026-09-20T00:03:00.000Z',
          },
        ],
      }),
    ),
  );
  const quoteSourceText = `**${quote.excerpt}**`;
  const quoteTurns = buildLongSessionTurns({
    threadId,
    turnCount: 1,
    replyText: () => quoteSourceText,
  });
  await mockRuntimeConversation(page, {
    id: threadId,
    agentSlug: 'station',
    title: 'Reference dispatch',
    provider: 'bedrock',
    model: 'model-selected',
    projectSlug: 'default',
    canContinue: true,
    turns: () => quoteTurns,
  });
  let quoteMessageId = '';
  await page.route(
    `**/api/orchestration/sessions/${threadId}/turns/turn-0/quote-source`,
    (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            version: 1,
            sessionId: threadId,
            turnId: 'turn-0',
            messageId: quoteMessageId,
            text: quoteSourceText,
            revision: quote.revision,
          },
        }),
      ),
  );
  await page.route(
    new RegExp(`/api/conversations/${threadId}(?:\\?.*)?$`),
    (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            id: threadId,
            agentSlug: 'station',
            projectSlug: 'default',
            title: 'Reference dispatch',
          },
        }),
      ),
  );
  await page.route(
    `**/api/conversations/${threadId}/acknowledgement`,
    (route) => route.fulfill(json({ success: true })),
  );
  await page.route(
    new RegExp(
      `/api/orchestration/sessions/${encodeURIComponent(storeId)}/checkpoints(?:\\?.*)?$`,
    ),
    (route) => route.fulfill(json({ success: true, data: [] })),
  );
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            threadId,
            provider: 'bedrock',
            model: 'model-selected',
            cwd,
            projectSlug: 'default',
            assignedAgentSlug: 'station',
            status: 'ready',
            lifecycleState: 'idle',
            createdAt: '2026-09-20T00:02:00.000Z',
            updatedAt: '2026-09-20T00:03:00.000Z',
            isLoaded: true,
            isPersisted: true,
            eventCount: 2,
          },
        ],
      }),
    ),
  );
  let dispatched: Record<string, unknown> | undefined;
  await page.route('**/api/orchestration/chat', async (route) => {
    dispatched = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill(
      json(
        foregroundMessageReceiptEnvelope({
          conversationId: threadId,
          agent: 'agent:station',
        }),
      ),
    );
  });
  await seedActiveChats(
    page,
    [
      {
        sessionId: storeId,
        conversationId: threadId,
        agentSlug: 'station',
        projectSlug: 'default',
        projectName: 'Default',
        cwd,
        model: 'model-selected',
        title: 'Reference dispatch',
        provider: 'bedrock',
        orchestrationSessionStarted: true,
      },
    ],
    { preserveExisting: true },
  );
  await page.goto(`/?dock=open&maximize=true&chat=${threadId}`);
  await page.getByRole('button', { name: 'Chats', exact: true }).click();
  const taskSwitcher = page.getByRole('region', { name: 'Chats', exact: true });
  await taskSwitcher
    .getByRole('button', { name: /^Reference dispatch.*Default/ })
    .click();
  const answer = page.getByText(quote.excerpt, { exact: true });
  await expect(answer).toBeVisible();
  const quoteSource = answer.locator(
    'xpath=ancestor-or-self::*[@data-citation-message]',
  );
  quoteMessageId = (await quoteSource.getAttribute('data-citation-message'))!;
  await page.evaluate(() => document.fonts.ready);
  await answer.scrollIntoViewIfNeeded();
  const answerBox = (await answer.boundingBox())!;
  await page.mouse.move(answerBox.x + 1, answerBox.y + answerBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    answerBox.x + answerBox.width - 1,
    answerBox.y + answerBox.height / 2,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe(quote.excerpt);
  await page.getByRole('button', { name: 'Cite', exact: true }).click();
  const composer = page.locator('textarea[placeholder*="Write a message"]');
  const activeDraftId = await page
    .getByRole('log', { name: 'Conversation transcript' })
    .getAttribute('data-chat-session-id');
  expect(activeDraftId).toBeTruthy();
  const citationChip = page
    .getByRole('list', { name: 'Composer references' })
    .getByRole('button', { name: `Quote 1 “${quote.excerpt}”. Open` });
  await expect(citationChip).toBeVisible();
  // The draft holds a short marker; only the chip carries the words.
  await expect(composer).toHaveValue('“1 ');
  await expect(composer).toBeFocused();
  await closeRunSetup(page);
  // Typed after the citation, which keeps its place in the reply.
  await composer.click();
  await composer.press('End');
  await composer.pressSequentially('Review @alpha');
  await expect(page.getByRole('option', { name: /alpha\.ts/ })).toBeVisible();
  await page.getByRole('option', { name: /alpha\.ts/ }).click();
  // #6606: the same `@` menu mentions a chat, in its own group.
  await expect(composer).toBeFocused();
  await composer.press('End');
  await composer.pressSequentially('@earl');
  const mentionMenu = page.getByRole('listbox', {
    name: 'Mention a file or chat',
  });
  const chatsGroup = mentionMenu.getByRole('group', { name: 'Chats' });
  const referenceOption = chatsGroup.getByRole('option', {
    name: /Earlier work/,
  });
  await expect(referenceOption).toBeVisible();
  await expect(referenceOption).toContainText('other-project');
  // The open chat is never offered as a reference to itself.
  await expect(
    chatsGroup.getByRole('option', { name: /Reference dispatch/ }),
  ).toHaveCount(0);
  expect(
    (await referenceOption.boundingBox())?.height ?? 0,
  ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  await referenceOption.click();
  await expect(mentionMenu).toBeHidden();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('“1 Review @alpha.ts ↗Earlier work ');
  await expect
    .poll(() =>
      page.evaluate((draftId) => {
        const stored = JSON.parse(
          localStorage.getItem('station:chat-drafts:v1') ?? '{}',
        );
        const draft = stored.sessions?.[draftId];
        return {
          hasFileReference:
            typeof draft?.text === 'string' && draft.text.includes('@[m:'),
          hasConversationReference:
            typeof draft?.text === 'string' && draft.text.includes('@[r:'),
          hasQuote:
            draft?.quotes?.[0]?.kind === 'citation' &&
            draft.quotes[0].text === 'Quoted context stays separate.' &&
            typeof draft?.text === 'string' &&
            draft.text.includes(`|${draft.quotes[0].id}]`),
        };
      }, activeDraftId!),
    )
    .toEqual({
      hasFileReference: true,
      hasConversationReference: true,
      hasQuote: true,
    });
  const preReloadIdentity = await page.evaluate(() => ({
    url: window.location.href,
    activeChats: JSON.parse(sessionStorage.getItem('activeChats') ?? '[]'),
  }));
  await page.reload();
  const postReloadIdentity = await page.evaluate(() => {
    return {
      url: window.location.href,
      activeChats: JSON.parse(sessionStorage.getItem('activeChats') ?? '[]'),
    };
  });
  expect(new URL(preReloadIdentity.url).searchParams.get('chat')).toBe(
    threadId,
  );
  expect(new URL(postReloadIdentity.url).searchParams.get('chat')).toBe(
    threadId,
  );
  expect(postReloadIdentity.activeChats).toEqual(preReloadIdentity.activeChats);
  expect(
    await page
      .getByRole('log', { name: 'Conversation transcript' })
      .getAttribute('data-chat-session-id'),
  ).toBe(activeDraftId);
  const restoredComposer = page.locator(
    'textarea[placeholder*="Write a message"]',
  );
  await expect(restoredComposer).toHaveValue(
    '“1 Review @alpha.ts ↗Earlier work ',
  );
  await expect(citationChip).toBeVisible();
  const evidenceRoot = join(process.cwd(), '.kontourai', 'chat-563');
  await mkdir(evidenceRoot, { recursive: true });
  const transcript = page.getByRole('log', {
    name: 'Conversation transcript',
  });
  const renderedAnswer = transcript.getByText(quote.excerpt, { exact: true });
  await expect(renderedAnswer).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      await expect(renderedAnswer).toBeVisible();
      expect(await contrastRatio(renderedAnswer)).toBeGreaterThanOrEqual(4.5);

      const wrapper = page.getByRole('group', { name: 'Message composer' });
      const wrapperBox = (await wrapper.boundingBox())!;
      const textareaBox = (await restoredComposer.boundingBox())!;
      expect(Math.abs(wrapperBox.x - textareaBox.x)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(wrapperBox.width - textareaBox.width),
      ).toBeLessThanOrEqual(1);
      const chips = page.getByRole('list', { name: 'Composer references' });
      const chipsBox = (await chips.boundingBox())!;
      expect(chipsBox.y + chipsBox.height).toBeLessThanOrEqual(textareaBox.y);
      // A chat chip opens its chat; its own × removes it. Both are full
      // touch targets.
      for (const control of [
        chips.getByRole('link', { name: 'Open chat Earlier work' }),
        chips.getByRole('button', { name: 'Remove chat Earlier work' }),
      ]) {
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }
      for (const chip of await chips
        .getByRole('button', { name: /^Remove file mention/ })
        .all()) {
        const chipBox = (await chip.boundingBox())!;
        expect(chipBox.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(
          await chip.evaluate((element) => {
            const probe = document.createElement('span');
            probe.style.background = 'var(--bg-tertiary)';
            probe.style.border = '1px solid var(--border-primary)';
            document.body.append(probe);
            const actual = getComputedStyle(element);
            const canonical = getComputedStyle(probe);
            const result = {
              backgroundIsCanonical:
                actual.backgroundColor === canonical.backgroundColor,
              borderIsCanonical:
                actual.borderTopColor === canonical.borderTopColor &&
                actual.borderTopStyle === 'solid' &&
                actual.borderTopWidth === '1px',
              padding: `${actual.paddingTop} ${actual.paddingRight} ${actual.paddingBottom} ${actual.paddingLeft}`,
              borderRadius: actual.borderRadius,
            };
            probe.remove();
            return result;
          }),
        ).toEqual({
          backgroundIsCanonical: true,
          borderIsCanonical: true,
          padding: '4px 9px 4px 9px',
          borderRadius: '999px',
        });
      }

      const screenshotName = `conversation-reference-dispatch-${width}-${theme}.png`;
      await page.screenshot({
        path: testInfo.outputPath(screenshotName),
        fullPage: true,
        animations: 'disabled',
      });
      await copyFile(
        testInfo.outputPath(screenshotName),
        join(evidenceRoot, screenshotName),
      );
    }
  }
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => dispatched).toBeTruthy();
  const input = String(dispatched?.message ?? '');
  expect(input).toContain('@"');
  expect(input).toContain('src/alpha.ts');
  expect(input).toContain(
    '[Earlier work](/?surface=chat&session=earlier-conversation)',
  );
  expect(input).toContain('Quoted context stays separate.');
  // The citation keeps its place; its passage rides in the trailing block.
  expect(input.startsWith('[quote 1](#station-cite=1) Review')).toBe(true);
  expect(input.indexOf('[Earlier work]')).toBeLessThan(
    input.indexOf('<station_citations>'),
  );
});

test('virtualizes a long real transcript while preserving reader controls on mobile', async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await installJourneyProfile(page);
  await mockChatShell(page);
  await installMockOrchestrationSse(page, { generalEvents: true });
  const threadId = 'thread-long-transcript';
  const turns = buildLongSessionTurns({ threadId });
  turns[9_997]?.splice(
    1,
    0,
    {
      eventId: 'turn-9997-tool-started',
      method: 'tool.started',
      provider: 'bedrock',
      threadId,
      turnId: 'turn-9997',
      itemId: 'tool-approval',
      toolCallId: 'call-approval',
      toolName: 'protected_write',
      arguments: { path: 'approved.txt' },
      createdAt: '2026-07-19T10:00:09.997Z',
    },
    {
      eventId: 'turn-9997-request-opened',
      method: 'request.opened',
      provider: 'bedrock',
      threadId,
      turnId: 'turn-9997',
      requestId: 'approval-browser',
      requestType: 'approval',
      title: 'Allow protected write',
      payload: { toolCallId: 'call-approval' },
      createdAt: '2026-07-19T10:00:09.998Z',
    },
  );
  turns[9_998]?.splice(
    1,
    0,
    {
      eventId: 'turn-9998-tool-started',
      method: 'tool.started',
      provider: 'bedrock',
      threadId,
      turnId: 'turn-9998',
      itemId: 'tool-error',
      toolCallId: 'call-error',
      toolName: 'failing_tool',
      arguments: { input: 'fixture' },
      createdAt: '2026-07-19T10:00:09.998Z',
    },
    {
      eventId: 'turn-9998-tool-completed',
      method: 'tool.completed',
      provider: 'bedrock',
      threadId,
      turnId: 'turn-9998',
      itemId: 'tool-error',
      toolCallId: 'call-error',
      toolName: 'failing_tool',
      status: 'error',
      error: 'browser fixture failure',
      createdAt: '2026-07-19T10:00:09.999Z',
    },
  );
  expect(
    new TextEncoder().encode(JSON.stringify(turns)).byteLength,
  ).toBeGreaterThanOrEqual(1_000_000);
  const persistedLiveTurn: Array<Record<string, unknown>> = [
    {
      eventId: 'turn-live-started',
      method: 'turn.started',
      provider: 'bedrock',
      threadId,
      turnId: 'turn-live',
      createdAt: '2026-07-19T10:09:59.000Z',
      prompt: 'Live question',
    },
    {
      eventId: 'turn-live-delta',
      method: 'content.text-delta',
      provider: 'bedrock',
      threadId,
      turnId: 'turn-live',
      itemId: 'turn-live',
      createdAt: '2026-07-19T10:10:00.000Z',
      delta: 'Live bounded streaming growth.',
    },
    {
      eventId: 'turn-live-completed',
      method: 'turn.completed',
      provider: 'bedrock',
      threadId,
      turnId: 'turn-live',
      createdAt: '2026-07-19T10:10:01.000Z',
      outputText: 'Live bounded streaming growth.',
    },
  ];
  let liveTurnPersisted = false;
  const requestedWindows: string[] = [];
  const conversation = await mockLongTranscriptConversation(page, {
    threadId,
    title: 'Long transcript',
    turns: () => (liveTurnPersisted ? [...turns, persistedLiveTurn] : turns),
    onWindow: (url) => requestedWindows.push(url),
  });

  await page.goto(`/?dock=open&maximize=true&chat=${threadId}`);

  const transcript = page.locator('.chat-messages');
  await expect(transcript).toBeVisible({ timeout: 20_000 });
  await expect(transcript).toHaveAttribute('role', 'log');
  await expect(transcript).toHaveAttribute(
    'aria-label',
    'Conversation transcript',
  );
  expect(conversation.messagesRequested()).toBe(false);
  expect(requestedWindows).toHaveLength(1);
  expect(new URL(requestedWindows[0]).searchParams.get('turnLimit')).toBe('10');
  await page.waitForFunction(
    () => (window as any).__mockOrchestrationSse?.count?.() === 1,
  );
  const recoveryStatus = page.locator(
    '[data-chat-status-pill="reconnecting"], [data-chat-status-pill="catching-up"], [data-chat-status-pill="blocked"], [data-chat-status-pill="restored"]',
  );
  await emitMockOrchestrationEvent(page, 'ping', undefined);
  await expect(
    page.locator('[data-chat-status-pill="catching-up"]'),
  ).toBeVisible();
  await emitMockOrchestrationEvent(page, 'orchestration:caughtUp', {});
  await expect(recoveryStatus).toHaveCount(0);
  const messageRows = transcript.locator('.message-row');
  const countHintedMessageRows = () =>
    messageRows.evaluateAll(
      (rows) =>
        rows.filter((row) => getComputedStyle(row).willChange !== 'auto')
          .length,
    );
  await expect.poll(() => messageRows.count()).toBeGreaterThan(1);
  await expect.poll(countHintedMessageRows).toBe(0);
  const composer = page.locator('textarea[placeholder*="Write a message"]');
  await closeRunSetup(page);
  await composer.fill('Live question');
  await closeRunSetup(page);
  await composer.press('Enter');
  await expect(
    transcript.getByText('Live question', { exact: true }),
  ).toHaveCount(1);
  const liveOrder = await transcript.evaluate((element) => {
    const text = element.textContent ?? '';
    return [
      text.indexOf('Transcript fixture 9999: prompt.'),
      text.indexOf('Transcript fixture 9999: retained content for selection.'),
      text.indexOf('Live question'),
    ];
  });
  expect(liveOrder.every((position) => position >= 0)).toBe(true);
  expect(liveOrder).toEqual([...liveOrder].sort((a, b) => a - b));
  // archive#2652 redesign: settled work renders inline as quiet rows in
  // reading order — there is no "Show N work activities" gate. The
  // historical approval call shows its outcome without any expansion step,
  // and a failed call discloses "Failed" collapsed.
  await expect(
    page.getByRole('button', { name: 'Show 1 work activities' }),
  ).toHaveCount(0);
  // This fixture opens an approval request on turn 9997 and that turn then
  // completes unanswered (`buildLongSessionTurns` ends every turn with
  // `turn.completed`). Since #2316 (PR #2375) the projection retires such a
  // card: the call it gated can no longer run, so it reads "Canceled"
  // rather than offering an answer nobody can act on
  // (`approvalRetiredBy` / `retireApprovalCard` in
  // `packages/shared/src/runtime-event-projection.ts`). What this asserts is
  // that the historical approval row renders inline, three turns back in a
  // virtualized transcript, with that honest outcome and no stale awaiting
  // marker. Live Allow/Deny controls are covered on the shape that wires
  // them by `tests/orchestration-chat-flow.spec.ts`.
  const approvalWork = transcript.getByRole('button', {
    name: 'Edit approved.txt',
  });
  await expect(approvalWork).toBeVisible();
  await expect(approvalWork).toContainText('Canceled');
  await expect(
    transcript.getByRole('img', { name: 'Needs approval' }),
  ).toHaveCount(0);
  // `callLabel` speaks the bare infinitive for an unresolved call
  // (`utils/tool-call-labels.ts:181-199`): "Used" is the resolved past tense.
  const failedWork = transcript.getByRole('button', {
    name: 'Use failing tool',
  });
  await expect(failedWork).toBeVisible();
  await expect(failedWork).toContainText('Failed');
  await failedWork.click();
  await expect(transcript.locator('.tool-call__code--error')).toContainText(
    'browser fixture failure',
  );

  const loadEarlier = page.getByRole('button', { name: 'Earlier messages' });
  await expect(loadEarlier).toBeVisible();
  // One PRESS is one page. The press is a keyboard activation on a button
  // focused without scrolling, never `locator.click()`: Playwright scrolls the
  // target into view first, and reaching the top is itself a history load
  // (#2706), so a click is a scroll-load plus a press, and Playwright retries
  // (re-scrolling to the top) once that load moves the button away. Those are
  // two reader actions, not a press loading two pages (#3288). After every
  // press the request count must hold across a run of frames, so a second
  // load raised by the press's own restoration cannot hide behind a poll that
  // is already satisfied.
  const pressEarlier = async (expectedRequests: number) => {
    await loadEarlier.evaluate((button) =>
      (button as HTMLElement).focus({ preventScroll: true }),
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => requestedWindows.length).toBe(expectedRequests);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let frames = 0;
          const tick = () =>
            ++frames >= 12 ? resolve() : requestAnimationFrame(tick);
          requestAnimationFrame(tick);
        }),
    );
    expect(requestedWindows).toHaveLength(expectedRequests);
  };
  for (let pageIndex = 1; pageIndex <= 3; pageIndex++) {
    await pressEarlier(pageIndex + 1);
    expect(
      new URL(requestedWindows[pageIndex]).searchParams.get('cursor'),
    ).toBe(`older-turns-${10 + (pageIndex - 1) * 20}`);
  }
  await expect
    .poll(async () => transcript.locator('[data-transcript-row]').count())
    .toBeGreaterThan(0);
  expect(
    await transcript.locator('[data-transcript-row]').count(),
  ).toBeLessThan(80);
  await page.evaluate(() => document.fonts.ready);
  // History loading lives above the rows. Capture what the reader actually
  // sees there once they reach it, before the page is prepended.
  await loadEarlier.scrollIntoViewIfNeeded();
  await expect(
    transcript.getByText('Transcript fixture 9930: prompt.', { exact: true }),
  ).toBeInViewport();
  const anchoredRow = await transcript.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const row = [
      ...element.querySelectorAll<HTMLElement>('[data-transcript-row]'),
    ].find(
      (candidate) =>
        candidate.getBoundingClientRect().bottom > bounds.top &&
        candidate.getBoundingClientRect().top < bounds.bottom,
    );
    return row
      ? {
          key: row.dataset.transcriptRow,
          offset: row.getBoundingClientRect().top - bounds.top,
        }
      : null;
  });
  expect(anchoredRow?.key).toBeTruthy();
  // The reader REACHING the top loads the next page by itself: since #2706
  // (63ad7bcca) any scroll that is not one of our own echoes is the reader —
  // keyboard and scrollbar drags included, not only wheel and touch — and
  // `handleScroll` loads older history at `scrollTop <= 96`. This step used to
  // click the button here and expect the fifth window from the click; but the
  // page the scroll itself loads restores the reader to the row they were on,
  // which moves the button out of view, so a Playwright click would scroll to
  // the top AGAIN and re-anchor on different rows. What the step guarantees is
  // unchanged: exactly one page loads (not two), and the row the reader was on
  // stays put when it is prepended (asserted below). The button's own
  // one-click-one-page contract is the first three clicks above and the loop
  // below.
  await expect.poll(() => requestedWindows.length).toBe(5);
  expect(new URL(requestedWindows[4]).searchParams.get('cursor')).toBe(
    'older-turns-70',
  );
  await expect
    .poll(() =>
      transcript.evaluate((element, anchor) => {
        const bounds = element.getBoundingClientRect();
        const row = [
          ...element.querySelectorAll<HTMLElement>('[data-transcript-row]'),
        ].find((candidate) => candidate.dataset.transcriptRow === anchor.key);
        return row
          ? Math.abs(
              row.getBoundingClientRect().top - bounds.top - anchor.offset,
            )
          : Number.POSITIVE_INFINITY;
      }, anchoredRow!),
    )
    .toBeLessThanOrEqual(2);
  const settledAnchorDrift = await transcript.evaluate(
    async (element, anchor) => {
      const samples: number[] = [];
      for (let frame = 0; frame < 8; frame += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const bounds = element.getBoundingClientRect();
        const row = [
          ...element.querySelectorAll<HTMLElement>('[data-transcript-row]'),
        ].find((candidate) => candidate.dataset.transcriptRow === anchor.key);
        samples.push(
          row
            ? Math.abs(
                row.getBoundingClientRect().top - bounds.top - anchor.offset,
              )
            : Number.POSITIVE_INFINITY,
        );
      }
      return samples;
    },
    anchoredRow!,
  );
  expect(Math.max(...settledAnchorDrift)).toBeLessThanOrEqual(2);

  // The BUTTON path keeps the reader's row too. A click cannot prove it here:
  // the button sits above the first row, so showing it scrolls the reader
  // within the auto-load threshold and that load, not the click, would be
  // under test. The reader is now mid-transcript (the auto-load restored their
  // row), so focus the button without scrolling and activate it from the
  // keyboard: one real Enter, no scroll event, one page, the same row.
  const sampleAnchor = () =>
    transcript.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const row = [
        ...element.querySelectorAll<HTMLElement>('[data-transcript-row]'),
      ].find(
        (candidate) =>
          candidate.getBoundingClientRect().bottom > bounds.top + 8 &&
          candidate.getBoundingClientRect().top < bounds.bottom,
      );
      return row
        ? {
            key: row.dataset.transcriptRow,
            offset: row.getBoundingClientRect().top - bounds.top,
            scrollTop: element.scrollTop,
          }
        : null;
    });
  const keyboardAnchor = await sampleAnchor();
  expect(keyboardAnchor?.key).toBeTruthy();
  expect(
    keyboardAnchor!.scrollTop,
    'the reader is clear of the auto-load threshold (96px)',
  ).toBeGreaterThan(200);
  const windowsBeforeEnter = requestedWindows.length;
  await loadEarlier.evaluate((button) =>
    (button as HTMLElement).focus({ preventScroll: true }),
  );
  await page.keyboard.press('Enter');
  await expect.poll(() => requestedWindows.length).toBe(windowsBeforeEnter + 1);
  await expect
    .poll(() =>
      transcript.evaluate((element, anchor) => {
        const bounds = element.getBoundingClientRect();
        const row = [
          ...element.querySelectorAll<HTMLElement>('[data-transcript-row]'),
        ].find((candidate) => candidate.dataset.transcriptRow === anchor.key);
        return row
          ? Math.abs(
              row.getBoundingClientRect().top - bounds.top - anchor.offset,
            )
          : Number.POSITIVE_INFINITY;
      }, keyboardAnchor!),
    )
    .toBeLessThanOrEqual(2);
  // ...and exactly one page, not two (nothing scrolled it into a second load).
  await expect.poll(() => requestedWindows.length).toBe(windowsBeforeEnter + 1);

  // A real reader scroll to the top right after a press still loads exactly
  // one page: the restoration suppression ends when the layout settles or the
  // reader acts, so it neither raises a second load for the press nor swallows
  // this one. A mouse wheel is reader input, with no scrollIntoView involved.
  await transcript.hover();
  await page.mouse.wheel(0, -1_000_000);
  await expect.poll(() => requestedWindows.length).toBe(windowsBeforeEnter + 2);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let frames = 0;
        const tick = () =>
          ++frames >= 12 ? resolve() : requestAnimationFrame(tick);
        requestAnimationFrame(tick);
      }),
  );
  expect(requestedWindows).toHaveLength(windowsBeforeEnter + 2);

  for (
    let requestCount = windowsBeforeEnter + 3;
    requestCount <= 11;
    requestCount++
  ) {
    await pressEarlier(requestCount);
  }
  expect(requestedWindows).toHaveLength(11);
  const jumpToTail = page.getByRole('button', { name: 'Scroll to bottom' });
  await expect(jumpToTail).toBeVisible();
  await jumpToTail.focus();
  await page.keyboard.press('Enter');

  await expect(recoveryStatus).toHaveCount(0);
  await profileJourney(
    page,
    testInfo,
    'long-transcript-stream',
    {
      corpusTurns: turns.length,
      loadedWindows: requestedWindows.length,
      caughtUpMarkers: 1,
      keepaliveFrames: 1,
    },
    async () => {
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          eventId: 'turn-live-started',
          method: 'turn.started',
          provider: 'bedrock',
          threadId,
          turnId: 'turn-live',
          createdAt: '2026-07-19T10:09:59.000Z',
          prompt: 'Live question',
        },
      });
      await expect(
        transcript.getByText('Live question', { exact: true }),
      ).toHaveCount(1);
      await expect(
        page.locator('[data-chat-status-pill="working"]'),
      ).toBeVisible();
      liveTurnPersisted = true;
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          eventId: 'turn-live-delta',
          method: 'content.text-delta',
          provider: 'bedrock',
          threadId,
          turnId: 'turn-live',
          itemId: 'turn-live',
          createdAt: '2026-07-19T10:10:00.000Z',
          delta: 'Live bounded streaming growth.',
        },
      });
      await expect(transcript).toContainText('Live bounded streaming growth.');
      await expect(
        transcript.getByText('Live bounded streaming growth.', { exact: true }),
      ).toHaveCount(1);
      const liveRowCount = Number(
        await transcript
          .getByTestId('virtualized-transcript-spacer')
          .getAttribute('data-transcript-row-count'),
      );
      expect(liveRowCount).toBeGreaterThan(0);
      expect(requestedWindows).toHaveLength(11);
      await expect
        .poll(() =>
          transcript.evaluate(
            (element) =>
              element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        )
        .toBeLessThanOrEqual(32);

      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          eventId: 'turn-live-completed',
          method: 'turn.completed',
          provider: 'bedrock',
          threadId,
          turnId: 'turn-live',
          createdAt: '2026-07-19T10:10:01.000Z',
          outputText: 'Live bounded streaming growth.',
        },
      });
      await expect.poll(() => requestedWindows.length).toBe(12);
      await expect(
        transcript.getByText('Live question', { exact: true }),
      ).toHaveCount(1);
      await expect
        .poll(async () =>
          Number(
            await transcript
              .getByTestId('virtualized-transcript-spacer')
              .getAttribute('data-transcript-row-count'),
          ),
        )
        // The local prompt becomes one canonical user row and gains exactly one
        // terminal assistant row. A sliding-window refresh that drops the
        // displaced prior-newest turn would decrease this count instead.
        .toBe(liveRowCount + 1);
      const terminalOrder = await transcript.evaluate((element) => {
        const text = element.textContent ?? '';
        return [
          text.indexOf('Transcript fixture 9999: prompt.'),
          text.indexOf(
            'Transcript fixture 9999: retained content for selection.',
          ),
          text.indexOf('Live question'),
          text.indexOf('Live bounded streaming growth.'),
        ];
      });
      expect(terminalOrder.every((position) => position >= 0)).toBe(true);
      expect(terminalOrder).toEqual([...terminalOrder].sort((a, b) => a - b));
    },
  );
  await expect.poll(countHintedMessageRows).toBe(0);
  await pressEarlier(13);
  expect(new URL(requestedWindows[12]).searchParams.get('cursor')).toBe(
    'older-turns-210',
  );

  // Selection is native browser selection on a production MessageBubble row;
  // virtual positioning must not turn completed text into a canvas or copy-only
  // control.
  const selection = await page.evaluate(() => {
    const paragraph = [...document.querySelectorAll('.chat-messages p')].find(
      (candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      },
    );
    if (!paragraph) return { selectedText: '', userSelect: 'none' };
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const nativeSelection = window.getSelection();
    nativeSelection?.removeAllRanges();
    nativeSelection?.addRange(range);
    return {
      selectedText: nativeSelection?.toString() ?? '',
      userSelect: getComputedStyle(paragraph).userSelect,
    };
  });
  expect(selection.userSelect).not.toBe('none');
  expect(selection.selectedText).toContain('Transcript fixture');

  // Establish the current viewport height before simulating a reader scroll;
  // ChatMessageList intentionally treats a height change as a dock/keyboard
  // transition, not reader navigation.
  await transcript.evaluate((element) => {
    element.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await expect(jumpToTail).toBeVisible();
  await jumpToTail.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() =>
      transcript.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThanOrEqual(32);

  await setVisualViewport(page, 500);
  const transcriptBox = await transcript.boundingBox();
  expect(
    (transcriptBox?.y ?? 0) + (transcriptBox?.height ?? 0),
  ).toBeLessThanOrEqual(500);
});

/**
 * Start a new chat through whichever affordance the current viewport actually
 * offers. Desktop keeps the dock's tab-action row; on a phone that row is gone
 * and New/Open/history live in the one-row header's overflow
 * (ChatDockMobileHeader). This helper is shared by mobile AND desktop specs, so
 * it must not assume either.
 */
/**
 * Take the mobile dock full-screen. Maximize/Restore are no longer permanent
 * buttons on a phone — the drag gesture owns dock height and the named
 * keyboard/agent path lives in the header overflow.
 */
async function expandMobileDock(page: Page) {
  await page.getByRole('button', { name: 'Chat actions' }).click();
  await page
    .getByRole('menu', { name: 'Chat actions' })
    .getByRole('menuitem', { name: /^Full screen/ })
    .click();
}

test.describe('Visual assistance', () => {
  test.use({ serviceWorkers: 'block' });
  async function enableVisualAssistance(page: Page) {
    await page.route('**/api/feature-previews', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'visual-assistance',
              enabled: true,
              label: 'Visual assistance',
            },
          ],
        }),
      ),
    );
  }

  test('reviews changed frames before Ask and stops the shared track on submit', async ({
    page,
  }) => {
    await mockChatShell(page);
    await installSpeechInput(page);
    await enableVisualAssistance(page);
    await openComposer(page, true);
    await closeRunSetup(page);
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 200;
      const context = canvas.getContext('2d')!;
      const paint = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 320, 200);
      };
      let color = 'blue';
      const stream = canvas.captureStream(10);
      function draw() {
        if (!stream.active) return;
        paint(color);
        requestAnimationFrame(draw);
      }
      draw();
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        value: async () => stream,
      });
      window.addEventListener('change-screen', () => {
        color = color === 'blue' ? 'lime' : 'red';
      });
      window.addEventListener('check-track', () => {
        document.body.dataset.track = stream.getVideoTracks()[0]!.readyState;
      });
    });
    const requests: unknown[] = [];
    await page.route('**/invoke', (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill(
        json({ success: true, response: 'Blue changed to red.' }),
      );
    });
    await page.getByRole('button', { name: 'Composer actions' }).click();
    await page.getByRole('menuitem', { name: 'Ask about a screen…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ask about a screen' });
    await dialog.getByRole('button', { name: 'Share a window' }).click();
    await expect(dialog.getByText('Tap the picture to point')).toBeVisible();
    const picture = dialog.locator('img[alt="Screen to share"]');
    const screenColor = () =>
      picture.evaluate(async (image: HTMLImageElement) => {
        await image.decode();
        const context = document.createElement('canvas').getContext('2d')!;
        context.drawImage(image, 0, 0);
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
        if (g! > 200) return 'green';
        return r! > 200 ? 'red' : b! > 200 ? 'blue' : 'other';
      });
    expect(await screenColor()).toBe('blue');
    const blue = await picture.getAttribute('src');
    await dialog.getByRole('button', { name: 'Hold to talk' }).focus();
    await page.keyboard.down('Space');
    await expect(dialog.getByText('Listening…')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('change-screen')));
    await expect(dialog.getByText('2 pictures')).toBeVisible();
    expect(await screenColor()).toBe('green');
    await page.evaluate(() => window.dispatchEvent(new Event('change-screen')));
    await expect(dialog.getByText('3 pictures')).toBeVisible();
    expect(await screenColor()).toBe('red');
    const red = await picture.getAttribute('src');
    await page.keyboard.up('Space');
    await expect(dialog.getByRole('textbox')).toHaveValue('the release notes');
    await dialog.getByRole('button', { name: 'View picture 1' }).click();
    expect(await screenColor()).toBe('blue');
    await expect(
      dialog.getByRole('button', { name: 'Earlier picture' }),
    ).toBeDisabled();
    await dialog.getByRole('button', { name: 'View picture 2' }).click();
    expect(await screenColor()).toBe('green');
    await dialog.getByRole('button', { name: 'Remove picture 2' }).click();
    await expect(dialog.getByText('2 pictures')).toBeVisible();
    expect(await screenColor()).toBe('red');
    expect(requests).toEqual([]);
    await dialog.getByRole('button', { name: 'Get answer' }).click();
    await expect(dialog.getByText('Blue changed to red.')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('check-track')));
    await expect(page.locator('body')).toHaveAttribute('data-track', 'ended');
    expect(requests).toEqual([
      {
        prompt: expect.stringMatching(/Images in order .+0, [1-9]/),
        visual: {
          mode: 'ask',
          frames: [blue, red],
        },
      },
    ]);
  });

  test('closing the chooser releases a late screen grant without sending it', async ({
    page,
  }) => {
    await mockChatShell(page);
    await installSpeechInput(page);
    await enableVisualAssistance(page);
    await openComposer(page);
    let sent = false;
    await page.route('**/invoke', (route) => {
      sent = true;
      return route.abort();
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        value: () =>
          new Promise((resolve) => {
            document.body.dataset.choosing = 'yes';
            window.addEventListener(
              'grant',
              () => {
                const stream = document.createElement('canvas').captureStream();
                resolve(stream);
                requestAnimationFrame(() => {
                  document.body.dataset.stopped = String(!stream.active);
                });
              },
              { once: true },
            );
          }),
      });
    });
    await page.getByRole('button', { name: 'Composer actions' }).click();
    await page.getByRole('menuitem', { name: 'Ask about a screen…' }).click();
    await page.getByRole('button', { name: 'Share a window' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-choosing', 'yes');
    await page.getByRole('button', { name: 'Close visual assistance' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Ask about a screen' }),
    ).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event('grant')));
    await expect(page.locator('body')).toHaveAttribute('data-stopped', 'true');
    expect(sent).toBe(false);
  });

  test('is absent with the preview off', async ({ page }, testInfo) => {
    await mockChatShell(page);
    await openComposer(page);
    await closeRunSetup(page);
    await page.getByRole('button', { name: 'Composer actions' }).click();
    await expect(
      page.getByRole('menuitem', { name: 'Mention a file or chat' }),
    ).toBeVisible();
    await expect(
      page.getByRole('menuitem', { name: /Reference chat/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('menuitem', { name: 'Ask about a screen…' }),
    ).toHaveCount(0);
    const root = join(process.cwd(), '.kontourai', 'visual-assistance');
    await mkdir(root, { recursive: true });
    await page.screenshot({
      path: testInfo.outputPath('off.png'),
      animations: 'disabled',
    });
    await copyFile(testInfo.outputPath('off.png'), join(root, 'off.png'));
  });

  for (const width of [390, 1440])
    for (const colorScheme of ['dark', 'light'] as const) {
      test(`points without acting and adds a reviewed draft at ${width}px in ${colorScheme}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 844 });
        await page.emulateMedia({ colorScheme });
        await mockChatShell(page);
        await installSpeechInput(page);
        const { dispatched, settleUpload } = await routeHeldStaging(page);
        settleUpload(true);
        await enableVisualAssistance(page);
        const draft = await openComposer(page, true);
        await draft.fill('Review the release notes');
        const composer = page.locator('.chat-input').filter({ has: draft });
        // The phone bar's Attach lives in its leading `+` (#6559); `+` is
        // the point the answer guides to.
        const attach = composer.getByRole('button', {
          name: 'Composer actions',
        });
        await expect(attach).toBeEnabled();
        const screenshot = await composer.screenshot({
          path: testInfo.outputPath('composer.png'),
          animations: 'disabled',
        });
        const box = (await composer.boundingBox())!;
        const target = (await attach.boundingBox())!;
        const x = Math.round(
          (100 * (target.x + target.width / 2 - box.x)) / box.width,
        );
        const y = Math.round(
          (100 * (target.y + target.height / 2 - box.y)) / box.height,
        );
        const questions: unknown[] = [];
        await page.route('**/invoke', (route) => {
          questions.push(route.request().postDataJSON());
          return route.fulfill(
            json({
              success: true,
              response: `Select + before the message.\nPOINT ${x} ${y}`,
            }),
          );
        });

        await page.getByRole('button', { name: 'Composer actions' }).click();
        const menuName = `${width}-${colorScheme}-entry.png`;
        await page.screenshot({
          path: testInfo.outputPath(menuName),
          animations: 'disabled',
        });
        await mkdir(join(process.cwd(), '.kontourai', 'visual-assistance'), {
          recursive: true,
        });
        await copyFile(
          testInfo.outputPath(menuName),
          join(process.cwd(), '.kontourai', 'visual-assistance', menuName),
        );
        await page
          .getByRole('menuitem', { name: 'Ask about a screen…' })
          .click();
        const dialog = page.getByRole('dialog', { name: 'Ask about a screen' });
        const captureView = async (step: string) => {
          const root = join(process.cwd(), '.kontourai', 'visual-assistance');
          await mkdir(root, { recursive: true });
          const name = `${width}-${colorScheme}-${step}.png`;
          await expect(
            dialog.getByRole('button', { name: 'Close visual assistance' }),
          ).toBeInViewport({ ratio: 0.99 });
          await expect
            .poll(() =>
              dialog.evaluate((panel) => {
                const grip = panel.parentElement?.querySelector(
                  '.responsive-sheet-handle__grip',
                );
                return (
                  !grip ||
                  grip.getBoundingClientRect().bottom <=
                    panel.querySelector('h2')!.getBoundingClientRect().top
                );
              }),
            )
            .toBe(true);
          await page.screenshot({
            path: testInfo.outputPath(name),
            animations: 'disabled',
          });
          await copyFile(testInfo.outputPath(name), join(root, name));
        };
        await expect(dialog).toBeVisible();
        await captureView('ask');
        await dialog.getByLabel('Open picture').setInputFiles({
          name: 'test.png',
          mimeType: 'image/png',
          buffer: screenshot,
        });
        const picture = dialog.getByRole('button', {
          name: 'Mark a point on the last picture',
        });
        // The picture is a capture of the one-row phone bar, so it is short:
        // mark a point at its vertical middle rather than a fixed offset.
        const pictureBox = (await picture.boundingBox())!;
        await picture.click({
          position: { x: 35, y: Math.round(pictureBox.height / 2) },
        });
        await dialog
          .getByRole('button', { name: 'Guide', exact: true })
          .click();
        const talk = dialog.getByRole('button', { name: 'Hold to talk' });
        await talk.focus();
        await page.keyboard.down('Space');
        await expect(dialog.getByText('Listening…')).toBeVisible();
        await page.keyboard.up('Space');
        await expect(dialog.getByRole('textbox')).toHaveValue(
          'the release notes',
        );
        await dialog.getByRole('textbox').fill('Where can I attach a file?');
        await captureView('question');
        expect(questions).toHaveLength(0);
        await dialog.getByRole('button', { name: 'Show me' }).click();
        await expect(
          dialog.getByText('Select + before the message.'),
        ).toBeVisible();
        await expect(dialog.getByLabel('Guide target')).toBeVisible();
        expect(questions).toEqual([
          {
            prompt: expect.stringContaining('Marked point'),
            visual: {
              mode: 'guide',
              frames: [expect.stringMatching(/^data:image\/jpeg;base64,/)],
            },
          },
        ]);
        await captureView('guide');
        expect(
          await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(1);
        await dialog
          .getByRole('button', { name: 'Draft a request', exact: true })
          .click();
        await expect(
          dialog.getByRole('button', { name: 'Add to draft' }),
        ).toBeEnabled();
        await dialog
          .getByRole('textbox')
          .fill('Make the attachment button easier to find.');
        await expect(dialog.getByLabel('Your point')).toHaveCSS('left', /.+px/);
        const marker = await dialog.getByLabel('Your point').boundingBox();
        const image = await picture.boundingBox();
        expect(
          Math.abs(
            marker!.x + marker!.width / 2 - image!.x - (image!.width * x) / 100,
          ),
        ).toBeLessThan(2);
        expect(
          Math.abs(
            marker!.y +
              marker!.height / 2 -
              image!.y -
              (image!.height * y) / 100,
          ),
        ).toBeLessThan(2);
        await captureView('act');
        await dialog.getByRole('button', { name: 'Add to draft' }).click();
        await expect(dialog).toBeHidden();
        await expect(draft).toHaveValue(
          /Review the release notes[\s\S]*Screen request: Make the attachment button easier to find/,
        );
        await expect(draft).toHaveValue(
          new RegExp(
            `Marked point on last image: ${x}% from left, ${y}% from top`,
          ),
        );
        await expect(
          page.getByRole('button', { name: 'Preview screen-1.jpg' }),
        ).toBeVisible();
        expect(dispatched).toHaveLength(0);
        expect(questions).toHaveLength(1);
      });
    }
});
test('keeps mobile attachment selection reviewable without moving the draft', async ({
  page,
}) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  const textarea = await openComposer(page);
  await closeRunSetup(page);
  await textarea.fill('Review the attached notes');

  // The phone bar folds Attach into its leading `+` (#6559): `+` is the
  // touch target, and its Attach files row opens the picker.
  const attach = page
    .locator('#chat-dock')
    .getByRole('button', { name: 'Composer actions' });
  await expect(attach).toBeVisible();
  const attachBox = await attach.boundingBox();
  expect(attachBox?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  expect(attachBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);

  await page.locator('#chat-dock .attachment-input').setInputFiles([
    {
      name: 'mobile-context.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Mobile context'),
    },
    {
      name: 'mobile-photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Q5q9WQAAAABJRU5ErkJggg==',
        'base64',
      ),
    },
    {
      name: 'requirements.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Requirements'),
    },
    {
      name: 'review-notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Review notes'),
    },
    {
      name: 'accessibility.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Accessibility'),
    },
  ]);
  const strip = page
    .locator('#chat-dock')
    .getByRole('list', { name: 'Attached files' });
  await expect(strip.getByRole('listitem')).toHaveCount(5);
  await expect(strip).toContainText('mobile-context.md');
  await expect(textarea).toHaveValue('Review the attached notes');

  // With files attached, the paperclip still opens the picker (to add more);
  // the strip is where they are reviewed, so there is no panel to open.
  const chooser = page.waitForEvent('filechooser');
  await attach.click();
  await page
    .getByRole('menu', { name: 'Composer actions' })
    .getByRole('menuitem', { name: /^Attach files/ })
    .click();
  await chooser;
  await expect(page.locator('.attachment-menu')).toHaveCount(0);

  // The image's thumbnail opens the transcript's previewer, at touch size.
  const thumbnail = strip.getByRole('button', {
    name: 'Preview mobile-photo.png',
  });
  const thumbBox = await thumbnail.boundingBox();
  expect(thumbBox?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  expect(thumbBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  await thumbnail.click();
  const preview = page.getByRole('dialog', { name: 'Preview' });
  await expect(preview).toBeVisible();
  await preview.getByRole('button', { name: 'Close preview' }).click();
  await expect(preview).toBeHidden();

  // Each chip removes its own file; the draft stays.
  for (const name of [
    'mobile-context.md',
    'mobile-photo.png',
    'requirements.md',
    'review-notes.md',
    'accessibility.md',
  ]) {
    const remove = strip.getByRole('button', { name: `Remove ${name}` });
    const box = await remove.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    await remove.click();
  }
  await expect(strip).toHaveCount(0);
  await expect(attach).toBeVisible();
  await expect(textarea).toHaveValue('Review the attached notes');
});

test('stages a current-host attachment before dispatching only its opaque reference', async ({
  page,
}) => {
  test.setTimeout(30_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);

  await page.route(
    '**/api/orchestration/conversations/staged-attachment-thread/inbox',
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      await route.fulfill(json({ success: true, data: { entries: [] } }));
    },
  );
  await page.route(
    '**/api/orchestration/conversations/staged-attachment-thread/event-window**',
    (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'This dispatch fixture does not emit provider events',
        }),
      }),
  );
  const stageId = 'stage_11111111-1111-4111-8111-111111111111';
  let prepared: Record<string, unknown> | undefined;
  const dispatched: unknown[] = [];
  await page.route(
    /\/api\/orchestration\/attachment-staging(?:\/.*)?$/u,
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/capability'))
        return route.fulfill(
          json({ state: 'supported', version: 1, maxConcurrentUploads: 3 }),
        );
      if (path.endsWith('/prepare')) {
        prepared = request.postDataJSON() as Record<string, unknown>;
        return route.fulfill(
          json({
            ...prepared,
            stageId,
            uploadGrant: 'a'.repeat(43),
            expiresAt: '2030-01-01T00:00:00.000Z',
          }),
        );
      }
      if (path.endsWith(`/${stageId}`) && request.method() === 'PUT')
        return route.fulfill(
          json({
            ...prepared,
            stageId,
            source: 'current-composer',
            digest: `sha256-${'a'.repeat(64)}`,
            expiresAt: '2030-01-01T00:00:00.000Z',
          }),
        );
      return route.abort();
    },
  );
  await page.route('**/api/orchestration/chat', async (route) => {
    dispatched.push(route.request().postDataJSON());
    return route.fulfill(
      json(
        foregroundMessageReceiptEnvelope({
          conversationId: 'staged-attachment-thread',
          agent: 'agent:claude',
        }),
      ),
    );
  });

  const textarea = await openComposer(page);
  await closeRunSetup(page);
  await textarea.fill('Send the staged attachment');
  await page.locator('#chat-dock .attachment-input').setInputFiles({
    name: 'staged-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('stage me'),
  });

  const strip = page.getByRole('list', { name: 'Attached files' });
  await expect(strip.getByText('Ready', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(() => expect(dispatched).toHaveLength(1)).toPass({
    timeout: 10_000,
  });
  expect(dispatched[0]).toMatchObject({
    attachmentRefs: [
      {
        stageId,
        source: 'current-composer',
        name: 'staged-notes.txt',
      },
    ],
  });
  expect(JSON.stringify(dispatched[0])).not.toContain('c3RhZ2UgbWU=');
});

// #4568: a person's follow-up whose engine start is queued behind another
// engine start. Station publishes the wait on the Session's summary and says
// so through the session-projection update; the dock shows it while the send
// is in flight and drops it when Station clears it.
test('shows the engine-start capacity wait while Station holds a send, and clears it with Station', async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockOrchestrationSse(page);
  await mockChatShell(page);
  const renderRoot = join(
    process.cwd(),
    '.kontourai',
    'engine-start-capacity-4644',
  );
  await mkdir(renderRoot, { recursive: true });
  const sessionId = 'claude:1760000000000';
  await page.route(
    `**/api/orchestration/sessions/${encodeURIComponent(sessionId)}/inventory**`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: 'Session inventory unavailable',
            }),
          })
        : rejectUnexpectedFixtureRequest(route),
  );
  let waiting = false;
  await page.route('**/api/orchestration/coordinator', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json({ success: true, data: { designation: null } }))
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            threadId: sessionId,
            provider: 'claude',
            model: 'model-selected',
            status: 'ready',
            lifecycleState: 'idle',
            controlMode: 'station-owned',
            answerability: { answerable: true },
            createdAt: '2026-11-06T12:00:00.000Z',
            updatedAt: '2026-11-06T12:00:00.000Z',
            isLoaded: true,
            isPersisted: true,
            eventCount: 1,
            ...(waiting
              ? { engineStartWait: { since: '2026-11-06T12:00:01.000Z' } }
              : {}),
          },
        ],
      }),
    ),
  );
  await page.route(
    `**/api/orchestration/conversations/${encodeURIComponent(sessionId)}/**`,
    (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'This capacity fixture does not emit provider events',
        }),
      }),
  );
  await page.route(
    `**/api/orchestration/sessions/${encodeURIComponent(sessionId)}/event-window**`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: 'This capacity fixture does not emit provider events',
            }),
          })
        : rejectUnexpectedFixtureRequest(route),
  );
  let releaseSend!: () => void;
  const sendHeld = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });
  const dispatched: unknown[] = [];
  await page.route('**/api/orchestration/chat', async (route) => {
    dispatched.push(route.request().postDataJSON());
    await sendHeld;
    await route
      .fulfill(
        json(
          foregroundMessageReceiptEnvelope({
            conversationId: sessionId,
            agent: 'agent:claude',
          }),
        ),
      )
      .catch(() => undefined);
  });

  const textarea = await openComposer(page);
  await textarea.fill('Continue the review.');
  waiting = true;
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(() => expect(dispatched).toHaveLength(1)).toPass({
    timeout: 10_000,
  });
  await emitMockOrchestrationEvent(
    page,
    'orchestration:session-projection-updated',
    { threadId: sessionId },
  );
  const badge = page.getByTestId('chat-dock-engine-start-wait');
  await expect(badge).toContainText('Waiting for another engine to start', {
    timeout: 10_000,
  });

  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await expect(badge).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(
          `engine-start-wait-${width}-${colorScheme}.png`,
        ),
        animations: 'disabled',
      });
      await copyFile(
        testInfo.outputPath(`engine-start-wait-${width}-${colorScheme}.png`),
        join(renderRoot, `engine-start-wait-${width}-${colorScheme}.png`),
      );
    }
  }

  waiting = false;
  await emitMockOrchestrationEvent(
    page,
    'orchestration:session-projection-updated',
    { threadId: sessionId },
  );
  await expect(badge).toHaveCount(0, { timeout: 10_000 });
  releaseSend();
});

// #4568: a brand-new chat's first start has no Session summary yet. Station
// reports its queued start on the orchestration stream, for the id the chat
// sent; Stop cancels it through the ordinary interrupt command.
for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const) {
  test(`shows a brand-new chat's first-start wait from the stream, and Stop cancels it at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    await installMockOrchestrationSse(page);
    await mockChatShell(page);
    const renderRoot = join(
      process.cwd(),
      '.kontourai',
      'engine-start-capacity-4644',
    );
    await mkdir(renderRoot, { recursive: true });
    const sessionId = 'claude:1760000000000';
    await page.route(
      `**/api/orchestration/sessions/${encodeURIComponent(sessionId)}/inventory**`,
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({
              status: 404,
              contentType: 'application/json',
              body: JSON.stringify({
                success: false,
                error: 'Session inventory unavailable',
              }),
            })
          : rejectUnexpectedFixtureRequest(route),
    );
    await page.route('**/api/orchestration/coordinator', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(json({ success: true, data: { designation: null } }))
        : rejectUnexpectedFixtureRequest(route),
    );
    await page.route(
      `**/api/orchestration/conversations/${encodeURIComponent(sessionId)}/**`,
      (route) =>
        route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            error: 'This capacity fixture does not emit provider events',
          }),
        }),
    );
    const commands: Array<Record<string, unknown>> = [];
    await page.route('**/api/orchestration/commands', async (route) => {
      commands.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill(
        json({
          success: true,
          data: { outcome: 'pending-turn-start', threadId: sessionId },
        }),
      );
    });
    let releaseSend!: () => void;
    const sendHeld = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const dispatched: Array<Record<string, unknown>> = [];
    await page.route('**/api/orchestration/chat', async (route) => {
      dispatched.push(
        route.request().postDataJSON() as Record<string, unknown>,
      );
      await sendHeld;
      await route
        .fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            code: 'resource_engine_start_cancelled',
            error: 'The engine start was cancelled before it began.',
          }),
        })
        .catch(() => undefined);
    });

    const textarea = await openComposer(page);
    await textarea.fill('Start the review.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(() => expect(dispatched).toHaveLength(1)).toPass({
      timeout: 10_000,
    });
    // The brand-new chat names itself; Station's frame answers for that id.
    expect(dispatched[0]).toMatchObject({ conversationId: sessionId });
    await page.emulateMedia({ colorScheme: 'light' });
    const before = `engine-start-wait-new-chat-${width}-before-light.png`;
    await page.screenshot({
      path: testInfo.outputPath(before),
      animations: 'disabled',
    });
    await copyFile(testInfo.outputPath(before), join(renderRoot, before));
    await emitMockOrchestrationEvent(page, 'orchestration:engine-start-wait', {
      threadId: sessionId,
      wait: { since: '2026-11-06T12:00:01.000Z' },
      pendingStart: true,
    });
    const badge = page.getByTestId('chat-dock-engine-start-wait');
    await expect(badge).toContainText('Waiting for another engine to start', {
      timeout: 10_000,
    });

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(badge).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(
          `engine-start-wait-new-chat-${width}-${colorScheme}.png`,
        ),
        animations: 'disabled',
      });
      await copyFile(
        testInfo.outputPath(
          `engine-start-wait-new-chat-${width}-${colorScheme}.png`,
        ),
        join(
          renderRoot,
          `engine-start-wait-new-chat-${width}-${colorScheme}.png`,
        ),
      );
    }

    await page.getByRole('button', { name: 'Stop the current turn' }).click();
    await expect(() =>
      expect(commands).toContainEqual(
        expect.objectContaining({ type: 'interruptTurn', threadId: sessionId }),
      ),
    ).toPass({ timeout: 10_000 });
    await emitMockOrchestrationEvent(page, 'orchestration:engine-start-wait', {
      threadId: sessionId,
      wait: null,
    });
    releaseSend();
    await expect(badge).toHaveCount(0, { timeout: 10_000 });
  });
}

/**
 * The staging fixture for an upload whose PUT is held until the test settles
 * it, so Send can be pressed while the file is still uploading.
 */
async function routeHeldStaging(page: Page) {
  await page.route(
    '**/api/orchestration/sessions/staged-attachment-thread/worktree-settlement',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({ success: true, data: { settlement: null, worktree: null } }),
          )
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    '**/api/orchestration/conversations/staged-attachment-thread/inbox',
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      await route.fulfill(json({ success: true, data: { entries: [] } }));
    },
  );
  await page.route(
    '**/api/orchestration/conversations/staged-attachment-thread/event-window**',
    (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'This dispatch fixture does not emit provider events',
        }),
      }),
  );
  const stageId = 'stage_22222222-2222-4222-8222-222222222222';
  let prepared: Record<string, unknown> | undefined;
  let settleUpload: (ok: boolean) => void = () => undefined;
  const uploadSettled = new Promise<boolean>((resolve) => {
    settleUpload = resolve;
  });
  const dispatched: unknown[] = [];
  await page.route(
    /\/api\/orchestration\/attachment-staging(?:\/.*)?$/u,
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/capability'))
        return route.fulfill(
          json({ state: 'supported', version: 1, maxConcurrentUploads: 3 }),
        );
      if (path.endsWith('/prepare')) {
        prepared = request.postDataJSON() as Record<string, unknown>;
        return route.fulfill(
          json({
            ...prepared,
            stageId,
            uploadGrant: 'b'.repeat(43),
            expiresAt: '2030-01-01T00:00:00.000Z',
          }),
        );
      }
      if (path.endsWith(`/${stageId}`) && request.method() === 'PUT') {
        if (!(await uploadSettled))
          return route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'upload failed' }),
          });
        return route.fulfill(
          json({
            ...prepared,
            stageId,
            source: 'current-composer',
            digest: `sha256-${'b'.repeat(64)}`,
            expiresAt: '2030-01-01T00:00:00.000Z',
          }),
        );
      }
      return route.abort();
    },
  );
  await page.route('**/api/orchestration/chat', async (route) => {
    dispatched.push(route.request().postDataJSON());
    return route.fulfill(
      json(
        foregroundMessageReceiptEnvelope({
          conversationId: 'staged-attachment-thread',
          agent: 'agent:claude',
        }),
      ),
    );
  });
  return { stageId, dispatched, settleUpload };
}

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`Send during an upload waits and sends with the file (${width}px ${colorScheme})`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(30_000);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await mockChatShell(page);
      const { stageId, dispatched, settleUpload } =
        await routeHeldStaging(page);

      const textarea = await openComposer(page);
      await closeRunSetup(page);
      await textarea.fill('Send it when the upload lands');
      await page.locator('#chat-dock .attachment-input').setInputFiles({
        name: 'held-notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('held upload'),
      });

      const strip = page.getByRole('list', { name: 'Attached files' });
      await expect(
        strip.getByText(/^(Uploading|Waiting to upload)/),
      ).toBeVisible();
      const send = page.getByRole('button', { name: 'Send', exact: true });
      // Uploading is progress, not a block: Send works and nothing is red.
      await expect(send).toBeEnabled();
      await send.click();
      const waiting = page.getByText('Sends when uploads finish');
      await expect(waiting).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(page.locator('.chat-input__attachment-error')).toHaveCount(
        0,
      );
      await page.screenshot({
        path: testInfo.outputPath(`upload-wait-${width}-${colorScheme}.png`),
      });
      expect(dispatched).toHaveLength(0);

      settleUpload(true);
      await expect(() => expect(dispatched).toHaveLength(1)).toPass({
        timeout: 10_000,
      });
      expect(dispatched[0]).toMatchObject({
        message: 'Send it when the upload lands',
        attachmentRefs: [{ stageId, name: 'held-notes.txt' }],
      });
      await expect(waiting).toBeHidden();
    });
  }
}

test('a failed upload under a waiting send shows its error and sends nothing', async ({
  page,
}) => {
  test.setTimeout(30_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  const { dispatched, settleUpload } = await routeHeldStaging(page);

  const textarea = await openComposer(page);
  await closeRunSetup(page);
  await textarea.fill('This upload will fail');
  await page.locator('#chat-dock .attachment-input').setInputFiles({
    name: 'failing-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('failing upload'),
  });
  const strip = page.getByRole('list', { name: 'Attached files' });
  await expect(strip.getByText(/^(Uploading|Waiting to upload)/)).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Sends when uploads finish')).toBeVisible();

  settleUpload(false);
  await expect(
    strip.getByRole('button', {
      name: /^(Retry|Upload again) failing-notes\.txt$/,
    }),
  ).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.chat-input__attachment-error')).toBeVisible();
  await expect(page.getByText('Sends when uploads finish')).toBeHidden();
  expect(dispatched).toHaveLength(0);
  await expect(textarea).toHaveValue('This upload will fail');
});

// archive#3344. The whole paste path against the STATION engine — the one an
// unbound Station agent uses, and the one whose composer used to refuse every
// image because no signal it read said yes. Three claims, each of which failed
// before the fix or would fail if the transport regressed: the paste attaches,
// the attachment is visible without opening a menu, and the dispatched turn
// carries the image bytes.
test('pasting an image into a Station-engine composer attaches it and sends it as image content', async ({
  page,
}) => {
  test.setTimeout(30_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  await page.route(
    '**/api/orchestration/conversations/paste-thread/event-window**',
    (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'This upload fixture does not emit provider events',
        }),
      }),
  );

  const dispatched: unknown[] = [];
  await page.route('**/api/orchestration/chat', async (route) => {
    dispatched.push(route.request().postDataJSON());
    return route.fulfill(
      json(
        foregroundMessageReceiptEnvelope({
          conversationId: 'paste-thread',
          agent: 'agent:station',
        }),
      ),
    );
  });

  const textarea = await openComposer(page, false, 'station');
  await closeRunSetup(page);
  await textarea.fill('what is in this screenshot?');

  // A real clipboard paste, synthesized as the browser delivers one: a
  // DataTransfer whose `items` carry a `kind: 'file'` entry. That is the
  // shape a macOS screenshot paste produces, and the shape `files` alone
  // misses in WKWebView.
  const PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Q5q9WQAAAABJRU5ErkJggg==';
  await textarea.evaluate(async (element, base64: string) => {
    const bytes = Uint8Array.from(atob(base64), (character) =>
      character.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([bytes], 'pasted-screenshot.png', { type: 'image/png' }),
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, PNG_BASE64);

  // Visible in the composer itself, not behind the paperclip popover.
  const strip = page.getByRole('list', { name: 'Attached files' });
  await expect(strip).toBeVisible();
  // The thumbnail is its Preview button; the image inside is decorative.
  await expect(
    strip.getByRole('button', { name: 'Preview pasted-screenshot.png' }),
  ).toBeVisible();
  const remove = strip.getByRole('button', {
    name: 'Remove pasted-screenshot.png',
  });
  await expect(remove).toBeVisible();
  // Same 44px floor this spec asserts for every other composer control.
  const removeBox = await remove.boundingBox();
  expect(removeBox?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  expect(removeBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  // The paste must not have eaten the draft.
  await expect(textarea).toHaveValue('what is in this screenshot?');

  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(() => expect(dispatched.length).toBeGreaterThan(0)).toPass({
    timeout: 10_000,
  });
  const body = dispatched[0] as {
    attachments?: {
      kind?: string;
      mimeType?: string;
      name?: string;
      dataUrl?: string;
      size?: number;
    }[];
  };
  // The payload assertion is the point: an attach that does not put image
  // bytes on the dispatched turn is the fake attach this issue is about.
  expect(body.attachments).toHaveLength(1);
  expect(body.attachments?.[0]).toMatchObject({
    kind: 'image',
    mimeType: 'image/png',
    name: 'pasted-screenshot.png',
  });
  expect(body.attachments?.[0]?.dataUrl).toBe(
    `data:image/png;base64,${PNG_BASE64}`,
  );
});

test('a Task inventory outage does not block the mobile inbox or New chat', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedMobileTaskSwitcher(page);
  await page.route('**/api/me/preferences', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: {
          schemaVersion: 1,
          values: {},
          revision: 'task-outage-fixture',
        } satisfies AccountPreferencesView,
      },
    });
  });
  let taskFailures = 0;
  await page.route('**/api/tasks', async (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    taskFailures++;
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        success: false,
        error: 'Task inventory unavailable',
      }),
    });
  });
  await page.goto('/?dock=open&maximize=true&chat=conv-running');
  // Wait for the real query to exhaust its one retry, rather than observing
  // the brief pending state before the failure reaches the host.
  await expect.poll(() => taskFailures).toBeGreaterThanOrEqual(2);
  await page.getByRole('button', { name: 'Chats', exact: true }).click();
  const menu = page.getByRole('region', { name: 'Chats', exact: true });
  const status = menu.getByRole('status').filter({ hasText: /^From / });
  await expect(
    status.getByText(/^From \d{1,2}:\d{2}(?:\s[AP]M)?$/),
  ).toBeVisible();
  const failedReads = taskFailures;
  await status.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(() => taskFailures).toBeGreaterThan(failedReads);
  await expect(
    menu.getByRole('button', { name: /^Station Chat.*Default/i }).first(),
  ).toBeVisible();
  await menu.getByRole('button', { name: 'New chat', exact: true }).click();
  const newChat = page.getByRole('region', { name: 'New chat', exact: true });
  await expect(newChat).toBeVisible();
});

test('switching chats before autosave keeps both messages after reload', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await seedMobileTaskSwitcher(page);
  const sends: string[] = [];
  await page.route('**/api/orchestration/chat{,/background}', (route) => {
    sends.push(route.request().method());
    return rejectUnexpectedFixtureRequest(route);
  });
  await page.goto('/?dock=open&maximize=true&chat=conv-running');
  const switcher = page.getByRole('button', { name: 'Chats', exact: true });
  const menu = page.getByRole('region', { name: 'Chats', exact: true });
  const textarea = page.getByRole('textbox', { name: 'Message', exact: true });
  await textarea.click();
  await expect(textarea).toBeFocused();
  // Hold the automatic save timer across both edits, regardless of host load.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 250);
  await textarea.fill('First draft before switching');
  await switcher.click();
  await menu
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Needs you' })
    .click();
  await expect(page).toHaveURL(/chat=conv-review/);
  await expect(textarea).toHaveValue('');
  await textarea.fill('Second draft after switching');
  await page.clock.runFor(500);
  await page.clock.resume();
  await page.reload();
  await expect(page).toHaveURL(/chat=conv-review/);
  await expect(textarea).toHaveValue('Second draft after switching');

  const storedDrafts = () =>
    page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('station:chat-drafts:v1') ?? '{}')
          .sessions,
    );
  expect((await storedDrafts())['chat-review'].text).toBe(
    'Second draft after switching',
  );
  // After a reload the list holds a chat's change to "Working" for a moment
  // (`useHeldLifecycles`). That timer has to end before the clock stands still.
  // Home's rows, behind the chat, do not hold it.
  await expect(
    page
      .locator('.mobile-inbox .chat-dock-inbox__row')
      .filter({ hasText: 'Working' }),
  ).toBeAttached();
  // Clearing cancels the pending edit. Neither a switch nor its old timer
  // may write it back after the user chose Clear message.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 250);
  await textarea.fill('Discard this edit');
  await page
    .getByRole('button', { name: 'Composer actions', exact: true })
    .click();
  await page
    .getByRole('menuitem', { name: 'Clear message', exact: true })
    .click();
  await expect(textarea).toHaveValue('');
  await switcher.click();
  await menu
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Working' })
    .click();
  await expect(page).toHaveURL(/chat=conv-running/);
  await expect(textarea).toHaveValue('First draft before switching');
  await page.clock.runFor(501);
  await page.clock.resume();
  const stored = await storedDrafts();
  expect(stored['chat-running'].text).toBe('First draft before switching');
  expect(stored['chat-review']).toBeUndefined();
  const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
  if (directory) {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator('html')).toHaveAttribute(
          'data-theme',
          colorScheme,
        );
        await expect(textarea).toHaveValue('First draft before switching');
        const file = `switch-${width}-${colorScheme}.png`;
        await page.screenshot({
          path: testInfo.outputPath(file),
          animations: 'disabled',
        });
        await copyFile(testInfo.outputPath(file), join(directory, file));
      }
    }
  }
  expect(sends).toEqual([]);
});

/**
 * The two-chat + delegated-row fixture the mobile task switcher is exercised
 * against. Shared by the switch-and-restore journey below and the Escape
 * dismissal regression beside it (archive#3771), so two tests about one sheet
 * cannot drift into describing two different products.
 */
test('switches between mobile tasks and restores the exact active chat context', async ({
  page,
}, testInfo) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await installJourneyProfile(page);
  await seedMobileTaskSwitcher(page);
  await page.route(
    '**/agents/station/conversations/delegated-review/messages',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({
              success: true,
              data: [
                {
                  role: 'user',
                  parts: [
                    { type: 'text', text: 'Transcript fixture 0: prompt.' },
                  ],
                },
                {
                  role: 'assistant',
                  parts: [{ type: 'text', text: 'Delegated review is ready.' }],
                },
              ],
            }),
          )
        : rejectUnexpectedFixtureRequest(route),
  );

  await page.goto('/?dock=open&maximize=true&chat=conv-running');

  const switcher = page.getByRole('button', { name: 'Chats', exact: true });
  await expect(switcher).toBeVisible({ timeout: 15_000 });
  const triggerBox = await switcher.boundingBox();

  await switcher.click();
  const menu = page.getByRole('region', { name: 'Chats', exact: true });
  await expect(menu).toBeVisible();
  await menu.evaluate(async (element) => {
    await Promise.allSettled(
      element.getAnimations().map((animation) => animation.finished),
    );
  });
  await expect(page.getByText(/credential|connect an account/i)).toHaveCount(0);
  // Match the conversation and its Project. The same title appears in two
  // lanes, so the visible status distinguishes the rows.
  await expect(
    menu
      .getByRole('button', { name: /^Station Chat.*Default/i })
      .filter({ hasText: 'Working' }),
  ).toBeVisible();
  const reviewRow = menu
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Needs you' });
  await expect(reviewRow).toBeVisible();
  const reviewBox = await reviewRow.boundingBox();
  expect(triggerBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  expect(reviewBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  const menuBox = await menu.boundingBox();
  expect(menuBox?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeLessThanOrEqual(390);

  const textarea = page.locator('textarea[placeholder*="Write a message"]');
  await profileJourney(
    page,
    testInfo,
    'conversation-switch',
    { conversations: 2 },
    async () => {
      await reviewRow.click();
      await expect(menu).toBeHidden();
      await expect(switcher).toBeFocused();
      expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-review');

      await expect(textarea).toBeEnabled();
      await closeRunSetup(page);
      await textarea.fill('return to this draft');

      // The sheet's own dismiss control. The Escape path is the same claim through
      // a different affordance and has its own test below (archive#3771), so this
      // journey keeps exercising the button.
    },
  );
  await switcher.click();
  await page.getByRole('button', { name: 'Actions for Chats' }).click();
  await page
    .getByRole('menuitem', { name: 'Back to chat', exact: true })
    .click();
  await expect(menu).toBeHidden();
  await expect(switcher).toBeFocused();

  await switcher.click();
  await menu
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Working' })
    .click();
  expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-running');

  await switcher.click();
  await menu
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Needs you' })
    .click();
  await expect(textarea).toHaveValue('return to this draft');
  // The reply trigger names the chat's model (#6559).
  await expect(replyModelTrigger(page)).toHaveAccessibleName(/Model Selected/);

  await switcher.click();
  await page.evaluate(() => (window as any).__setChatViewport(480, 120));
  await expect
    .poll(async () => {
      const box = await menu.boundingBox();
      return box ? box.y + box.height : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(600);
  // Anchored: the sibling snooze control's name is "Snooze <title>", so an
  // unanchored title match would resolve to both. The delegated row is titled
  // by its task, "Worker task · delegated review".
  // A query-only conversation switch keeps the current dock snap.
  expect(new URL(page.url()).searchParams.get('maximize')).toBe('true');
  await menu
    .getByRole('button', { name: /^Worker task · delegated review(?:\s|$)/i })
    .click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('chat'))
    .toBe('delegated-review');
  await expect(
    page
      .getByRole('log', { name: 'Conversation transcript' })
      .getByText('Delegated review is ready.', { exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(new URL(page.url()).searchParams.get('dock')).toBe('open');
  expect(new URL(page.url()).searchParams.get('maximize')).toBe('true');

  // A provider-backed task with an assigned agent rehydrates directly into
  // the chat dock. Returning to the prior chat restores its in-memory draft.
  await switcher.click();
  await menu
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Needs you' })
    .click();
  expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-review');
  expect(new URL(page.url()).searchParams.get('dock')).toBe('open');
  expect(new URL(page.url()).searchParams.get('maximize')).toBe('true');
  await expect(textarea).toHaveValue('return to this draft');
  // The Inbox row keeps the existing conversation’s Project.
  await switcher.click();
  await expect(
    menu
      .getByRole('button', { name: /^Station Chat.*Default/i })
      .filter({ hasText: 'Needs you' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Actions for Chats' }).click();
  await page
    .getByRole('menuitem', { name: 'Back to chat', exact: true })
    .click();
  await expect(menu).toBeHidden();
  await expect(replyModelTrigger(page)).toHaveAccessibleName(/Model Selected/);

  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => (window as any).__setChatViewport(568, 0));
  await expect(switcher).toBeVisible();

  // Repeat the real cross-kind continuation journey at the smallest supported
  // viewport, not only the dialog geometry checks.
  await switcher.click();
  await page
    .getByRole('region', { name: 'Chats', exact: true })
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Working' })
    .click();
  expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-running');
  await switcher.click();
  // The task retains its canonical identity after opening.
  await page
    .getByRole('region', { name: 'Chats', exact: true })
    .getByRole('button', { name: /^Worker task · delegated review(?:\s|$)/i })
    .click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('chat'))
    .toBe('delegated-review');
  await switcher.click();
  await page
    .getByRole('region', { name: 'Chats', exact: true })
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Needs you' })
    .click();
  await expect(textarea).toHaveValue('return to this draft');

  await switcher.click();
  const compactDialog = page.getByRole('region', {
    name: 'Chats',
    exact: true,
  });
  await expect(async () => {
    const compactBox = await compactDialog.boundingBox();
    expect(compactBox?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((compactBox?.x ?? 0) + (compactBox?.width ?? 0)).toBeLessThanOrEqual(
      320,
    );
  }).toPass({ timeout: 5_000 });
  const actions = page.getByRole('button', { name: 'Actions for Chats' });
  await actions.focus();
  await page.keyboard.press('Enter');
  const compactClose = page.getByRole('menuitem', {
    name: 'Back to chat',
    exact: true,
  });
  await compactClose.focus();
  await page.keyboard.press('Enter');
  await expect(compactDialog).toBeHidden();
  await expect(switcher).toBeFocused();

  await switcher.click();
  await expect(compactDialog).toBeVisible();
  await page.setViewportSize({ width: 800, height: 800 });
  await expect(compactDialog).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  if (!(await compactDialog.isVisible())) await switcher.click();
  await compactDialog
    .getByRole('button', { name: 'New chat', exact: true })
    .click();
  await expect(
    page
      .getByRole('region', { name: 'New chat', exact: true })
      .getByRole('button', { name: 'Project: No project' }),
  ).toBeVisible();
});

test.describe('Message details', () => {
  // The service worker can bypass the conversation routes and the delayed import.
  test.use({ serviceWorkers: 'block' });
  test(
    'mobile messages prioritize text and reveal 44px actions on demand',
    checkMobileMessageActions,
  );
});

async function checkMobileMessageActions(
  { page }: { page: Page },
  testInfo: TestInfo,
) {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  await page.route('**/api/tasks*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            success: true,
            data: [
              {
                id: 'touch-target-task',
                projectId: 'p-default',
                title: 'Review merge queue',
                description: '',
                priority: 'normal',
                status: 'todo',
                createdBy: 'fixture',
                createdAt: '2026-08-25T12:00:00.000Z',
                updatedAt: '2026-08-25T12:00:00.000Z',
              } satisfies TaskRecord,
            ],
          },
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  const touchTurns = buildLongSessionTurns({
    threadId: 'touch-target-conversation',
    provider: 'station-agent',
    turnCount: 1,
    replyText: () => 'A completed answer with actions.',
  });
  await mockRuntimeConversation(page, {
    id: 'touch-target-conversation',
    agentSlug: 'station',
    title: 'Merge queue review',
    provider: 'station-agent',
    model: 'model-selected',
    projectSlug: 'default',
    canContinue: true,
    turns: () => touchTurns,
  });

  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            threadId: 'touch-target-conversation',
            provider: 'station-agent',
            model: 'model-selected',
            projectSlug: 'default',
            assignedAgentSlug: 'station',
            status: 'ready',
            lifecycleState: 'idle',
            createdAt: '2026-08-25T12:00:00.000Z',
            updatedAt: '2026-08-25T12:00:01.000Z',
            isLoaded: true,
            isPersisted: true,
            eventCount: 2,
          },
        ],
      }),
    ),
  );
  await page.route(
    '**/api/orchestration/conversations/touch-target-conversation/event-window**',
    (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            protocolVersion: 1,
            conversationId: 'touch-target-conversation',
            currentSessionId: 'touch-target-conversation',
            sessionLineage: [
              {
                sessionId: 'touch-target-conversation',
                agentSlug: 'station',
                agentDisplayName: 'Station',
              },
            ],
            handoffs: [],
            contextBoundaries: [],
            events: [
              {
                sequence: 1,
                event: {
                  eventId: 'touch-target-started',
                  provider: 'station-agent',
                  threadId: 'touch-target-conversation',
                  turnId: 'touch-target-turn',
                  createdAt: '2026-08-25T12:00:00.000Z',
                  method: 'turn.started',
                  prompt:
                    'Can you help shepherd the open PRs through the merge queue?',
                },
              },
              {
                sequence: 2,
                event: {
                  eventId: 'touch-target-completed',
                  provider: 'station-agent',
                  threadId: 'touch-target-conversation',
                  turnId: 'touch-target-turn',
                  createdAt: '2026-08-25T12:00:01.000Z',
                  method: 'turn.completed',
                  outputText:
                    'I’ll review the open pull requests, check which are eligible, and report anything blocking the queue.',
                  finishReason: 'stop',
                },
              },
            ],
            hasMore: false,
            watermark: 2,
          },
        }),
      ),
  );
  await page.route(/\/agents\/station\/conversations(?:\?.*)?$/, (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            id: 'touch-target-conversation',
            title: 'Merge queue review',
            agentSlug: 'station',
            updatedAt: '2026-08-25T12:00:01.000Z',
          },
        ],
      }),
    ),
  );
  await seedActiveChats(page, [
    {
      sessionId: 'touch-target-conversation',
      conversationId: 'touch-target-conversation',
      agentSlug: 'station',
      projectSlug: 'default',
      projectName: 'Default',
      model: 'model-selected',
      title: 'Merge queue review',
      provider: 'bedrock',
      orchestrationSessionStarted: true,
      ephemeralMessages: [],
    },
  ]);

  await page.goto('/?dock=open&maximize=true&chat=touch-target-conversation');
  await expect(page.locator('#station-main')).toBeHidden();
  await expect(page.locator('#station-main')).toHaveAttribute('inert', '');
  const header = page.getByTestId('chat-dock-mobile-header');
  await expect(
    header.getByRole('button', {
      name: /^(Restore chat size|Full screen chat)$/,
    }),
  ).toBeVisible();
  await expect(
    header.getByRole('button', { name: 'Chats', exact: true }),
  ).toBeVisible();
  const title = header.locator('.chat-dock__mobile-identity');
  expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(80);
  await expect(
    page.getByText(
      'Can you help shepherd the open PRs through the merge queue?',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      'I’ll review the open pull requests, check which are eligible, and report anything blocking the queue.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Add to Task: message', exact: true }),
  ).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Good response' }),
  ).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Provenance', exact: true }),
  ).toBeHidden();
  // Copy rides beside each row's ⋯ — the question's and the answer's —
  // instead of one sheet deep, at the same 44px floor.
  const userRow = page.locator('.message-row--user');
  const answerRow = page.locator('.message-row:not(.message-row--user)');
  for (const [row, sheetName, copyName] of [
    [userRow, 'Your message actions', 'Copy your message'],
    [answerRow, 'Answer details and actions', 'Copy answer'],
  ] as const) {
    const copy = row.getByRole('button', { name: copyName, exact: true });
    const trigger = row.getByRole('button', { name: sheetName, exact: true });
    await expect(copy).toBeVisible();
    await expect(trigger).toBeVisible();
    // Both boxes from one layout read: two sequential boundingBox() calls can
    // straddle a transcript reflow and disagree by a pixel or two.
    const [copyBox, triggerBox] = await row.evaluate(
      (element, [copyLabel, label]) => {
        const box = (name: string) => {
          const button = [...element.querySelectorAll('button')].find(
            (candidate) => candidate.getAttribute('aria-label') === name,
          );
          const { x, y, width, height } = button!.getBoundingClientRect();
          return { x, y, width, height };
        };
        return [box(copyLabel), box(label)];
      },
      [copyName, sheetName] as const,
    );
    expect(copyBox.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(copyBox.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    // Side by side on one line, copy first.
    expect(
      Math.abs(
        copyBox.y + copyBox.height / 2 - (triggerBox.y + triggerBox.height / 2),
      ),
    ).toBeLessThan(1);
    expect(copyBox.x + copyBox.width).toBeLessThanOrEqual(triggerBox.x + 1);
  }
  // The answer's settle time shares the controls' line.
  const timeAndCopyCentres = await answerRow.evaluate((element) =>
    [
      element.querySelector('.message-meta__time')!,
      element.querySelector('button[aria-label="Copy answer"]')!,
    ].map((node) => {
      const { y, height } = node.getBoundingClientRect();
      return y + height / 2;
    }),
  );
  expect(
    Math.abs(timeAndCopyCentres[0]! - timeAndCopyCentres[1]!),
  ).toBeLessThan(1);
  await page.screenshot({
    path: testInfo.outputPath('mobile-chat-focused-390.png'),
  });
  await page.getByRole('button', { name: 'Your message actions' }).click();
  const inputTask = page.getByRole('button', {
    name: 'Add to Task: message',
    exact: true,
  });
  await expect(inputTask).toBeVisible();
  expect(await contrastRatio(inputTask)).toBeGreaterThanOrEqual(4.5);
  const userSheet = page.getByRole('dialog', { name: 'Your message actions' });
  await expect(userSheet.getByRole('button', { name: /^Copy/ })).toHaveCount(0);
  // The Task pin and the message's actions are one row: pin at the start,
  // the actions at the end, listed in the sheet itself (no second ⋯), as a
  // group of plain buttons (a menu role would promise arrow-key handling the
  // sheet does not have).
  const userActions = userSheet.getByRole('group', { name: 'Message actions' });
  await expect(userActions.getByRole('button').first()).toBeVisible();
  await expect(userSheet.getByRole('menuitem')).toHaveCount(0);
  await expect(
    userSheet.getByRole('button', { name: 'More message actions' }),
  ).toHaveCount(0);
  for (const item of await userActions.getByRole('button').all()) {
    const box = await item.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  }
  const userSheetRow = await userSheet.evaluate((sheet) => {
    const rect = (node: Element) => node.getBoundingClientRect();
    const pin = rect(
      sheet.querySelector('button[aria-label="Add to Task: message"]')!,
    );
    const menu = rect(sheet.querySelector('.message-details__menu')!);
    const summary = rect(sheet.querySelector('.message-details__summary')!);
    return {
      pinCentre: pin.top + pin.height / 2,
      menuCentre: menu.top + menu.height / 2,
      pinLeft: pin.left,
      menuRight: menu.right,
      summaryLeft: summary.left,
      summaryRight: summary.right,
    };
  });
  expect(
    Math.abs(userSheetRow.pinCentre - userSheetRow.menuCentre),
  ).toBeLessThan(1);
  expect(
    Math.abs(userSheetRow.menuRight - userSheetRow.summaryRight),
  ).toBeLessThan(1);
  expect(userSheetRow.pinLeft).toBeLessThan(userSheetRow.summaryLeft + 16);
  await page.getByRole('button', { name: 'Close message details' }).click();
  await page
    .getByRole('button', { name: 'Answer details and actions', exact: true })
    .click();
  const answerSheet = page.getByRole('dialog', {
    name: 'Answer details and actions',
  });
  // #4404 (A40): the sheet lists the answer's actions itself, below its
  // summary row, instead of behind a second ⋯.
  for (const control of [
    answerSheet.getByRole('button', { name: 'Provenance' }),
    page.getByRole('button', { name: 'Good response' }),
    page.getByRole('button', { name: 'Bad response' }),
  ]) {
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  }
  // Short provenance and the actions share ONE row: chips at the start, the
  // actions (one row of their own) at the end, no dead space under them.
  await expect(
    answerSheet.getByRole('button', { name: 'More answer actions' }),
  ).toHaveCount(0);
  const fitting = await answerSheetLayout(answerSheet);
  expect(fitting.actionCentres).toHaveLength(2);
  for (const centre of fitting.actionCentres) {
    expect(Math.abs(centre - fitting.actionCentres[0]!)).toBeLessThan(1);
  }
  expect(Math.abs(fitting.lead.centre - fitting.actions.centre)).toBeLessThan(
    1,
  );
  expect(fitting.lead.right).toBeLessThanOrEqual(fitting.actions.left);
  expect(Math.abs(fitting.actions.right - fitting.summary.right)).toBeLessThan(
    1,
  );
  expect(fitting.rows.top).toBeGreaterThanOrEqual(fitting.summary.bottom - 1);
  expect(fitting.panelBottom - fitting.rows.bottom).toBeLessThanOrEqual(
    MAX_SHEET_TAIL_PX,
  );
  await expect(answerSheet.getByRole('button', { name: /^Copy/ })).toHaveCount(
    0,
  );
  for (const theme of ['dark', 'light']) {
    await page.evaluate(
      (value) => document.documentElement.setAttribute('data-theme', value),
      theme,
    );
    await expectNoBlockingAccessibilityViolations(
      page,
      `mobile-answer-details-${theme}`,
      '[role="dialog"][aria-label="Answer details and actions"]',
    );
  }
  await page.getByRole('button', { name: 'Close message details' }).click();
  await expect(
    header.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeVisible();
  await header
    .getByRole('button', { name: 'Chat actions', exact: true })
    .click();
  await expect(
    page.getByRole('menuitem', { name: 'Exit full screen', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'New chat', exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('.app-toolbar')).toBeVisible();
  await expect(page.getByTestId('chat-dock-mobile-connection')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close actions menu' }).click();

  // A Station label too long to share the row: the chips keep every
  // character (wrapping, never truncated) and the actions move to a row of
  // their own, still at the end.
  const longStationName = 'https-very-long-station-name.example-tailnet.ts.net';
  await page.addInitScript((name) => {
    const stored = JSON.parse(
      localStorage.getItem('station-connect-connections') ?? '[]',
    ) as Array<{ id: string; name: string }>;
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify(stored.map((entry) => ({ ...entry, name }))),
    );
  }, longStationName);
  const taskActionChunk = '**/assets/AttachAnswerToTaskButton-*.js*';
  let releaseTaskAction: () => void = () => undefined;
  const taskActionMayLoad = new Promise<void>((resolve) => {
    releaseTaskAction = resolve;
  });
  let observeTaskRequest: () => void = () => undefined;
  const taskActionRequested = new Promise<void>((resolve) => {
    observeTaskRequest = resolve;
  });
  let refuseTaskAction = false;
  let refusedTaskChunkRequests = 0;
  await page.context().route(taskActionChunk, async (route) => {
    if (refuseTaskAction) {
      refusedTaskChunkRequests += 1;
      return route.abort('failed');
    }
    observeTaskRequest();
    await taskActionMayLoad;
    await route.continue();
  });
  await page.reload();
  await page
    .getByRole('button', { name: 'Answer details and actions', exact: true })
    .click();
  await expect(answerSheet.getByText(`via ${longStationName}`)).toBeVisible();
  // Every character is shown: the pill wraps rather than ellipsing.
  expect(
    await answerSheet
      .getByText(`via ${longStationName}`)
      .evaluate((pill) => pill.scrollWidth <= pill.clientWidth),
  ).toBe(true);
  // The answer's rows load lazily; measure once every action is present.
  await expect(
    answerSheet.getByRole('button', { name: 'Provenance' }),
  ).toBeVisible();
  const wrapped = await answerSheetLayout(answerSheet);
  expect(wrapped.actionCentres).toHaveLength(2);
  for (const centre of wrapped.actionCentres) {
    expect(Math.abs(centre - wrapped.actionCentres[0]!)).toBeLessThan(1);
  }
  expect(wrapped.actions.top).toBeGreaterThanOrEqual(wrapped.lead.bottom - 1);
  expect(Math.abs(wrapped.actions.right - wrapped.summary.right)).toBeLessThan(
    1,
  );
  expect(wrapped.panelBottom - wrapped.rows.bottom).toBeLessThanOrEqual(
    MAX_SHEET_TAIL_PX,
  );

  // Keep the optional Task action's real chunk in flight until the pointer
  // is down. The anchored close button must stay under the same press when
  // that row becomes available. Nothing actionable is exposed while it waits.
  await taskActionRequested;
  const attachAnswer = answerSheet.getByRole('button', {
    name: 'Add to Task: answer',
    exact: true,
  });
  await expect(attachAnswer).toHaveCount(0);
  const close = answerSheet.getByRole('button', {
    name: 'Close message details',
  });
  const closeBox = await close.boundingBox();
  if (!closeBox)
    throw new Error('Answer details close control is not rendered');
  await page.mouse.move(
    closeBox.x + closeBox.width / 2,
    closeBox.y + closeBox.height / 2,
  );
  await page.mouse.down();
  try {
    releaseTaskAction();
    await expect(attachAnswer).toBeEnabled();
  } finally {
    await page.mouse.up();
  }
  await expect(answerSheet).toBeHidden();

  // At 320px the thumbs-down reason and actions wrap as one group.
  await page.setViewportSize({ width: 320, height: 700 });
  const ratings: string[] = [];
  await page.route('**/api/feedback/rate', (route) => {
    if (route.request().method() !== 'POST') {
      return rejectUnexpectedFixtureRequest(route);
    }
    ratings.push(route.request().postData() ?? '');
    return route.fulfill(json({ success: true }));
  });
  await page
    .getByRole('button', { name: 'Answer details and actions', exact: true })
    .click();
  await expect(
    answerSheet.getByRole('button', { name: 'Provenance' }),
  ).toBeVisible();
  // The sheet's title keeps one line at 320px.
  const titleLines = await answerSheet.evaluate((sheet) => {
    const strong = sheet.querySelector('.responsive-dialog-header strong')!;
    const range = document.createRange();
    range.selectNodeContents(strong);
    return new Set(
      [...range.getClientRects()].map((line) => Math.round(line.top)),
    ).size;
  });
  expect(titleLines).toBe(1);
  await answerSheet.getByRole('button', { name: 'Bad response' }).click();
  await expect(answerSheet.getByPlaceholder('Why? (optional)')).toBeVisible();
  await expect.poll(() => ratings.length).toBe(1);
  // Wait for the width transition to finish before measuring the field.
  const expandedRating = answerSheet.locator('.message__rating-expand');
  await expandedRating.evaluate(async (element) => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    await Promise.allSettled(
      element.getAnimations().map((animation) => animation.finished),
    );
  });
  expect((await expandedRating.boundingBox())!.width).toBeGreaterThan(140);
  const narrow = await answerSheet.evaluate((sheet) => {
    const rect = (node: Element) => node.getBoundingClientRect();
    const rating = rect(sheet.querySelector('.message__rating')!);
    const reason = rect(sheet.querySelector('.message__rating-reason')!);
    const reportBug = rect(sheet.querySelector('.message__rating-bug')!);
    const summary = rect(sheet.querySelector('.message-details__summary')!);
    return {
      rating: { top: rating.top, right: rating.right },
      reason: { left: reason.left, right: reason.right },
      reportBug: { left: reportBug.left, right: reportBug.right },
      summary: { left: summary.left, right: summary.right },
    };
  });
  expect(Math.abs(narrow.rating.right - narrow.summary.right)).toBeLessThan(1);
  expect(narrow.reason.left).toBeGreaterThanOrEqual(narrow.summary.left - 1);
  expect(narrow.reason.right).toBeLessThanOrEqual(narrow.summary.right + 1);
  expect(narrow.reportBug.left).toBeGreaterThanOrEqual(narrow.summary.left - 1);
  expect(narrow.reportBug.right).toBeLessThanOrEqual(narrow.summary.right + 1);

  // Refuse every attempt to load the optional chunk, including preloads.
  // The error state must leave the close target available.
  refuseTaskAction = true;
  await page.reload();
  await page
    .getByRole('button', { name: 'Answer details and actions', exact: true })
    .click();
  const unavailable = answerSheet.locator('.turn-footer__unavailable-note');
  // Asked for four times first.
  await expect(unavailable).toBeVisible({ timeout: 15_000 });
  await expect(unavailable).toHaveText('Add to Task is unavailable.');
  expect(refusedTaskChunkRequests).toBeGreaterThan(0);
  await expect(attachAnswer).toHaveCount(0);
  await close.click();
  await expect(answerSheet).toBeHidden();
}

/** Below the sheet's last row: its 8px body padding, the panel's 1px border
 * and the overlay's 8px safe-area floor, and nothing else. */
const MAX_SHEET_TAIL_PX = 17;

/** One layout read of the answer sheet's summary row (the sheet may still be
 * sliding in, so sequential boundingBox() calls can disagree). */
async function answerSheetLayout(sheet: Locator) {
  return sheet.evaluate((element) => {
    const rect = (node: Element) => {
      const { top, bottom, left, right, height } = node.getBoundingClientRect();
      return { top, bottom, left, right, centre: top + height / 2 };
    };
    const actions = element.querySelector('.message-details__actions')!;
    return {
      summary: rect(element.querySelector('.message-details__summary')!),
      lead: rect(element.querySelector('.message-details__lead')!),
      actions: rect(actions),
      actionCentres: [...actions.querySelectorAll('button')].map(
        (button) => rect(button).centre,
      ),
      // The answer's own rows (Provenance, Add to Task), below the summary.
      rows: rect(element.querySelector('fieldset.message-details__menu')!),
      panelBottom: window.innerHeight,
    };
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`direct-linked mobile Back retains the draft with motion ${reducedMotion}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion });
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        const animation = animate.call(this, keyframes, options);
        const isInbox = this.matches('section[aria-label="Chats"]');
        const content = isInbox
          ? this
          : this.querySelector('textarea[placeholder*="Write a message"]');
        if (content) {
          const view = isInbox ? 'inbox' : 'reader';
          const initialLeft = content.getBoundingClientRect().left;
          performance.mark('mobile-reader-transition');
          void animation.finished.then(
            () =>
              performance.mark('mobile-reader-transition-complete', {
                detail: {
                  view,
                  displacement:
                    initialLeft - content.getBoundingClientRect().left,
                },
              }),
            () => performance.mark('mobile-reader-transition-cancelled'),
          );
        }
        return animation;
      };
    });
    await seedMobileTaskSwitcher(page);
    await page.goto('/?dock=open&maximize=true&chat=conv-running');
    const composer = page.locator('textarea[placeholder*="Write a message"]');
    await expect(composer).toBeVisible();
    await page.reload();
    await expect(composer).toBeVisible();
    await composer.fill('Keep this draft');
    const retainedComposer = await composer.elementHandle();
    await page.evaluate(() => {
      performance.clearMarks('mobile-reader-transition');
      performance.clearMarks('mobile-reader-transition-complete');
    });
    const renderedDisplacement = (view: 'inbox' | 'reader') =>
      page.evaluate((expectedView) => {
        const completed = performance
          .getEntriesByName('mobile-reader-transition-complete')
          .filter(
            (entry): entry is PerformanceMark =>
              entry instanceof PerformanceMark &&
              entry.detail.view === expectedView,
          );
        return completed.at(-1)?.detail.displacement;
      }, view);
    await page.goBack();
    const inbox = page.getByRole('region', { name: 'Chats', exact: true });
    await expect(inbox).toBeVisible();
    expect(new URL(page.url()).searchParams.get('chat')).toBeNull();
    if (reducedMotion === 'no-preference')
      await expect.poll(() => renderedDisplacement('inbox')).toBeLessThan(-1);
    await inbox
      .getByRole('button', { name: /^Station Chat.*Default/i })
      .filter({ hasText: 'Working' })
      .click();
    await expect(inbox).toBeHidden();
    await expect(composer).toHaveValue('Keep this draft');
    await composer.fill('Keep this draft, still responsive');
    await expect(composer).toHaveValue('Keep this draft, still responsive');
    expect(
      await retainedComposer!.evaluate((element) => element.isConnected),
    ).toBe(true);
    expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-running');
    const transitions = await page.evaluate(
      () => performance.getEntriesByName('mobile-reader-transition').length,
    );
    if (reducedMotion === 'reduce') expect(transitions).toBe(0);
    else
      await expect
        .poll(() => renderedDisplacement('reader'))
        .toBeGreaterThan(1);
    await page.goBack();
    await expect(inbox).toBeVisible();
  });
}

/**
 * Escape dismisses the sheet and does nothing else — including after a row
 * selection has rewritten the URL underneath it.
 *
 * Durable cover for archive#3771, which reported that Escape here navigates the
 * app back a history entry, landing on Home with the chat dock unmounted. It
 * does not, on this tree or on the merge base. The A/B it was filed from —
 * `keyboard.press('Escape')` in place of a click on `Close task switcher`, in
 * the journey above — is not one line different in effect: clicking the close
 * button makes Playwright wait for the sheet, and a bare key press does not. So
 * the Escape reached the app before the sheet had rendered, and what the
 * failure snapshot showed was the sheet arriving afterwards, over a shell that
 * had not finished settling. Adding `await expect(menu).toBeVisible()` to that
 * exact A/B makes it pass on a pristine merge-base checkout.
 *
 * (The lag it exposes is real, and its own defect: the project-layout and dock
 * routes sustain a render storm — see the note in
 * `tests/orchestration-provider-picker.spec.ts` — which is what makes a
 * hundreds-of-milliseconds gap between a click and its dialog possible at all.)
 *
 * This test is kept because the journey it covers had none: the note beside the
 * close-button dismissal above promised an expected-failing Escape test that
 * was never written, so the Escape path had no regression cover of any kind.
 * It asserts the whole URL across the keypress, not one param, because a
 * consumed history entry shows up as the address reverting to the chat that was
 * open before the switch.
 */
test('Escape dismisses the mobile task switcher without leaving the chat', async ({
  page,
}) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await seedMobileTaskSwitcher(page);

  await page.goto('/?dock=open&maximize=true&chat=conv-running');

  const switcher = page.getByRole('button', { name: 'Chats', exact: true });
  await expect(switcher).toBeVisible({ timeout: 15_000 });
  const menu = page.getByRole('region', { name: 'Chats', exact: true });

  // Escape straight away: the sheet closes and the route is untouched.
  await switcher.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(switcher).toBeFocused();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-running');

  // And again after a row selection has rewritten the URL while the sheet was
  // open — the case that navigated. The dock must still be mounted afterwards
  // (the failure landed on Home, where it is not) and the switched-to chat
  // must survive: Escape dismisses a sheet, it does not undo a task switch.
  await switcher.click();
  await menu
    .getByRole('button', { name: /^Station Chat.*Default/i })
    .filter({ hasText: 'Needs you' })
    .click();
  await expect(menu).toBeHidden();
  expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-review');

  await switcher.click();
  await expect(menu).toBeVisible();
  // The whole URL, not one param: a history entry consumed by Escape shows up
  // as the address reverting to the chat that was open before the switch.
  const urlBeforeEscape = page.url();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(switcher).toBeVisible();
  await expect(switcher).toBeFocused();
  await expect(page.locator('.chat-dock')).toBeVisible();
  expect(page.url()).toBe(urlBeforeEscape);
  expect(new URL(page.url()).searchParams.get('chat')).toBe('conv-review');
});

test('keeps delegation actions reachable above the mobile keyboard', async ({
  page,
}) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await mockChatShell(page);
  await page.route('**/api/environments/peers/enrollments', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      status: 404,
      json: {
        success: false,
        error:
          'Enable Local task connections in Settings → Advanced → Feature previews.',
        code: 'feature_preview_disabled',
        previewId: 'owner-task-connections',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      },
    });
  });
  // The delegated task must be a real session before `Open task` can reveal
  // it: `SessionsView` only selects a routed session that exists in the
  // read-model. A second session keeps the assertion honest — a detail that
  // named nothing in particular would pass on an auto-selected list of one.
  const delegatedSession = {
    threadId: 'task:mobile-delegation',
    displayTitle: 'Delegated mobile task',
    provider: 'codex',
    model: 'model-selected',
    projectSlug: 'default',
    assignedAgentSlug: 'station',
    delegation: { taskId: 'task:mobile-delegation' },
    controlMode: 'station-owned',
    status: 'ready',
    lifecycleState: 'running',
    createdAt: '2026-07-19T10:07:00Z',
    updatedAt: '2026-07-19T10:07:00Z',
    isLoaded: true,
    isPersisted: true,
    eventCount: 1,
  };
  const otherSession = {
    ...delegatedSession,
    threadId: 'delegated-review',
    displayTitle: 'Other mobile task',
    delegation: { taskId: 'task:delegated-review' },
    lifecycleState: 'needs_input',
  };
  await page.route('**/api/orchestration/sessions/**', (route) => {
    const last = new URL(route.request().url()).pathname
      .split('/')
      .filter(Boolean)
      .at(-1);
    if (last === 'read-model')
      return route.fulfill(
        json({ success: true, data: [otherSession, delegatedSession] }),
      );
    if (last === 'flow-run')
      return route.fulfill(json({ success: true, data: null }));
    return route.fulfill(
      json({ success: true, data: { session: delegatedSession, events: [] } }),
    );
  });
  // Two reads the journey now makes that this fixture never declared:
  // - the launcher reads the Project's prepared portable identity when it
  //   opens, to place the task (#2289, 2026-09-25 — the fixture predates it);
  // - revealing the task opens its conversation's event window.
  // Both are declared with their real shapes rather than answered empty.
  await page.route('**/api/projects/default/identity', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(
          json({
            success: true,
            data: {
              identity: {
                schemaVersion: 1,
                id: 'portable:default',
                repos: [
                  {
                    kind: 'git',
                    id: 'https://git.example.test/default.git',
                    canonicalRemote: 'https://git.example.test/default.git',
                    label: 'default',
                  },
                ],
                executionRoot: {
                  repoId: 'https://git.example.test/default.git',
                  path: '.',
                },
                createdAt: '2026-07-19T10:00:00Z',
                updatedAt: '2026-07-19T10:00:00Z',
              },
              association: {
                portableProjectId: 'portable:default',
                localProjectId: 'project:default',
                localProjectSlug: 'default',
              },
            },
          }),
        )
      : rejectUnexpectedFixtureRequest(route),
  );
  await mockRuntimeConversation(page, {
    id: delegatedSession.threadId,
    agentSlug: 'station',
    title: delegatedSession.displayTitle,
    provider: 'codex',
    model: 'model-selected',
    projectSlug: 'default',
    canContinue: false,
    turns: () => [],
  });
  await openComposer(page, true);
  const parentTaskId = await page.evaluate(() =>
    new URL(location.href).searchParams.get('chat'),
  );
  expect(parentTaskId).toBeTruthy();

  // Delegate collapsed into the composer's grouped "+" menu
  // (docs/design/chat-composer.md §3.2).
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await expect(
    page.getByRole('menu', { name: 'Composer actions' }),
  ).toBeVisible();
  await page.getByRole('menuitem', { name: 'Delegate' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delegate a task' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Child worker of')).toBeVisible();
  await expect(dialog.getByText('New chat')).toBeVisible();
  await expect(dialog).toContainText('Selected Test Model');
  await page.evaluate(() => (window as any).__setChatViewport(344, 180));

  const footer = dialog.locator('.station-dialog__footer');
  await expect
    .poll(async () => {
      const box = await footer.boundingBox();
      return box ? box.y + box.height : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(524);

  const task = dialog.getByRole('textbox', { name: 'Task', exact: true });
  await task.fill('Verify the mobile delegation flow');
  const requestPromise = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === '/api/orchestration/delegations',
  );
  await dialog.getByRole('button', { name: 'Delegate' }).click();
  const request = await requestPromise;
  expect(request.postDataJSON()).toEqual(
    expect.objectContaining({
      prompt: 'Verify the mobile delegation flow',
      parentTaskId,
      target: {
        agent: 'codex',
        environment: { kind: 'current' },
        workspace: { kind: 'project', projectSlug: 'default' },
      },
    }),
  );
  await expect(dialog).toBeHidden();

  /**
   * archive#1259. `onClose` restored focus; the *success* path did not, so
   * completing a delegation — the thing the launcher exists to do — left focus
   * on `<body>` while `onClose` (cancel) was fine. Browser-level because that
   * is the only place a failed `.focus()` is observable: jsdom reports such a
   * failed call as successful.
   */
  await expect
    .poll(() =>
      page.evaluate(
        () => document.activeElement?.getAttribute('aria-label') ?? '',
      ),
    )
    .toBe('Composer actions');

  await expect(page.getByText('Task started on This Station.')).toBeVisible();
  await page.getByRole('button', { name: 'Open task' }).click();
  const conversation = page.getByRole('region', {
    name: 'Conversation',
    exact: true,
  });
  await expect(
    conversation.getByRole('heading', {
      name: 'Delegated mobile task',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    conversation.getByRole('heading', {
      name: 'Other mobile task',
      exact: true,
    }),
  ).toHaveCount(0);
});

/**
 * archive#3309 (SF-2). The worst case for the one-bar header is
 * the MAXIMIZED chat at 320px: maximizing hides the app toolbar, so this bar
 * additionally carries the drawer toggle. Every existing containment test ran
 * un-maximized, so none of them could see it.
 *
 * The scope clear is no longer part of this arithmetic — it moved into the ⋯
 * sheet (pinned in ChatDockMobileHeader.test.tsx), so it costs the bar nothing.
 * archive#3297's always-rendered connection indicator took its slot instead, which is
 * why the count did not improve.
 *
 * With the dock toggle deferred, five 44px icon slots (220px), the measured
 * 53.28125px labelled connection chip, and six 2px gaps consume 285.28125px of
 * the 304px content row, leaving 18.71875px for the flexible identity button.
 * The 44px floor is not negotiable. The ⋯ sheet already carries dock height as
 * named menu items, so this pins all of it: the bar contains what it shows,
 * nothing collides, and the deferred dock-height action stays reachable.
 */
test('the 320px header reserves title space and exposes secondary actions in its sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await mockChatShell(page);
  await openComposer(page, true);
  await page.getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page
    .getByRole('menuitem', { name: 'Full screen', exact: true })
    .click();
  await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
  const header = page.getByTestId('chat-dock-mobile-header');
  await expect(
    header.getByRole('button', {
      name: /^(Restore chat size|Full screen chat)$/,
    }),
  ).toBeVisible();
  await expect(
    header.getByRole('button', { name: 'Chats', exact: true }),
  ).toBeVisible();
  const identity = header.locator('.chat-dock__mobile-identity');
  expect((await identity.boundingBox())!.width).toBeGreaterThanOrEqual(80);
  for (const button of await header.getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  await expect(
    header.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeVisible();
  await header
    .getByRole('button', { name: 'Chat actions', exact: true })
    .click();
  await expect(
    page.getByRole('menuitem', { name: 'Exit full screen', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'New chat', exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('.app-toolbar')).toBeVisible();
  await expect(page.getByTestId('chat-dock-mobile-connection')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close actions menu' }).click();

  const dock = page.locator('#chat-dock');
  const title = await identity.textContent();
  const resize = dock.getByRole('separator', { name: /resize/i });
  for (const snap of ['tall', 'half', 'collapsed']) {
    await resize.press('ArrowDown');
    await expect(resize).toHaveAttribute('aria-valuetext', snap);
  }
  await expect(dock).toHaveClass(/is-collapsed/);
  await expect(identity).toHaveText(title!);
  await expect(
    header.getByRole('button', { name: 'Full screen chat', exact: true }),
  ).toBeVisible();
  await expect(
    header.getByRole('button', { name: 'Chat actions', exact: true }),
  ).toHaveCount(0);
  await header.getByRole('button', { name: /^Open chat:/ }).click();
  await expect(dock).not.toHaveClass(/is-collapsed/);
  await header
    .getByRole('button', { name: 'Chat actions', exact: true })
    .click();
  await expect(page.getByRole('menu', { name: 'Chat actions' })).toBeVisible();
  await page.getByRole('button', { name: 'Close actions menu' }).click();
  await expect(
    dock.getByRole('textbox', { name: 'Message', exact: true }),
  ).toBeVisible();
});

test('desktop chat settings opens the collapsed conversation dock', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockChatShell(page);
  await openComposer(page, true);
  const dock = page.locator('#chat-dock');
  await dock.getByRole('button', { name: 'Hide Chat', exact: true }).click();
  await expect(dock).toHaveClass(/is-collapsed/);
  await dock.getByRole('button', { name: /^More dock actions/ }).press('Enter');
  await expect(dock).not.toHaveClass(/is-collapsed/);
  await expect(
    page.getByRole('menu', { name: 'More dock actions' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await dock.getByRole('button', { name: 'Hide Chat', exact: true }).click();
  await expect(dock).toHaveClass(/is-collapsed/);
  await dock
    .getByRole('button', { name: 'Chat settings', exact: true })
    .click();
  await expect(dock).not.toHaveClass(/is-collapsed/);
  await expect(
    page.getByRole('dialog', { name: /chat settings/i }),
  ).toBeVisible();
});

test('Chat workspace opens the collapsed desktop dock and exposes Chats, Details and side resize', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockChatShell(page);
  await enableChatWorkspacePreview(page);
  await storeConversation(page, false, {
    displayTitle: 'Stored pricing review',
  });
  await openComposer(page, true);
  const dock = page.locator('#chat-dock');
  const more = dock.getByRole('button', { name: 'More', exact: true });

  await dock.getByRole('button', { name: 'Hide chat', exact: true }).click();
  await expect(dock).toHaveClass(/is-collapsed/);
  await more.press('Enter');
  await expect(dock).not.toHaveClass(/is-collapsed/);
  await expect(
    page.getByRole('menuitem', { name: 'Chat settings' }),
  ).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Details', exact: true }).click();
  await expect(
    page
      .getByRole('dialog', { name: 'This chat', exact: true })
      .getByRole('button', { name: 'More in Settings' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');

  const columnResize = dock.getByRole('separator', {
    name: 'Resize chats column',
  });
  await expect(columnResize).toBeVisible();
  await dock.getByRole('button', { name: 'Move the dock' }).click();
  await page.getByRole('menuitemradio', { name: 'Right' }).click();
  await expect(dock).toHaveClass(/chat-dock--right/);
  const dockResize = dock.getByRole('separator', { name: 'Resize chat dock' });
  await expect(dockResize).toBeVisible();
  await expect(
    dock.getByRole('button', {
      name: /^(Maximize|Expand dock region to workspace)$/,
      includeHidden: true,
    }),
  ).toHaveCount(1);
  const chats = dock.getByRole('button', { name: /^Show chats/ });
  const inbox = dock.getByRole('region', { name: 'Chats', exact: true });
  await chats.click();
  await expect(inbox).toBeFocused();
  await expect(dock.getByRole('textbox', { name: 'Message' })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(inbox).toBeHidden();
  await expect(chats).toBeFocused();

  await chats.click();
  await dockResize.press('End');
  await expect(columnResize).toBeVisible();
  await columnResize.press('Home');
  await expect(columnResize).toHaveAttribute('aria-valuenow', '240');
  await dockResize.press('Home');
  await expect(inbox).toBeVisible();
  await dock.getByRole('button', { name: 'Back to chat', exact: true }).click();
  await expect(inbox).toBeHidden();

  const palette = page.getByRole('dialog', { name: 'Open chat' });
  await page.keyboard.press('ControlOrMeta+o');
  await expect(
    palette.getByRole('combobox', { name: 'Search chats' }),
  ).toBeFocused();
  await expect(
    palette.getByRole('option', { name: 'Search messages' }),
  ).toBeVisible();
  await palette
    .getByRole('combobox', { name: 'Search chats' })
    .fill('Stored pricing review');
  await expect(
    palette.getByRole('option', { name: /Stored pricing review/ }),
  ).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(palette).toBeHidden();
  await expect(
    dock.getByText('The stored answer is back on screen.'),
  ).toBeVisible();
  await expect(
    dock.locator('textarea[placeholder*="Write a message"]'),
  ).toBeFocused();
});

for (const preview of [false, true]) {
  test(`the Open chat shortcut selects the ${preview ? 'workspace palette' : 'session picker'}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockChatShell(page);
    await storeConversation(
      page,
      false,
      preview
        ? {
            displayTitle: 'Stored pricing review',
            newerChat: {
              id: 'thread-stored-pricing-notes',
              title: 'Stored pricing notes',
            },
          }
        : undefined,
    );
    if (preview) await enableChatWorkspacePreview(page);
    await openComposer(page, true);
    const dock = page.locator('#chat-dock');
    const composer = dock.locator('textarea[placeholder*="Write a message"]');
    await (preview
      ? composer
      : dock.getByRole('button', { name: 'Chat settings', exact: true })
    ).focus();
    await page.keyboard.press('ControlOrMeta+o');
    const popup = page.getByRole('dialog', { name: 'Open chat' });
    if (!preview) {
      await expect(popup.getByPlaceholder('Search chats…')).toBeFocused();
      await expect(
        popup.getByRole('button', { name: /Stored pricing review/ }),
      ).toBeVisible();
      return;
    }
    const search = popup.getByRole('combobox', { name: 'Search chats' });
    await expect(search).toBeFocused();
    await search.fill('Stored pricing');
    const project = popup.getByRole('group', { name: 'Default' });
    const newest = project.getByRole('option', {
      name: /Stored pricing notes/,
    });
    const selected = project.getByRole('option', {
      name: /Stored pricing review/,
    });
    await expect(newest.locator('mark')).toHaveText('Stored pricing');
    await expect(selected.locator('mark')).toHaveText('Stored pricing');
    await expect(newest).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(popup).toBeHidden();
    await expect(
      dock.getByText('The stored answer is back on screen.'),
    ).toBeVisible();
    await expect(composer).toBeFocused();

    await page.keyboard.press('ControlOrMeta+o');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    await expect(composer).toBeFocused();

    await dock.getByRole('button', { name: 'Hide chat', exact: true }).click();
    await expect(dock).toHaveClass(/is-collapsed/);
    await page.keyboard.press('ControlOrMeta+o');
    await search.fill('Stored pricing review');
    await expect(
      popup.getByRole('option', { name: /Stored pricing review/ }),
    ).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(popup).toBeHidden();
    await expect(dock).not.toHaveClass(/is-collapsed/);
    await expect(
      dock.getByText('The stored answer is back on screen.'),
    ).toBeVisible();
    await expect(composer).toBeFocused();
  });
}

test('Chat workspace phone More opens Details from its sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  await enableChatWorkspacePreview(page);
  await openComposer(page, true);
  await page
    .getByTestId('chat-dock-mobile-header')
    .getByRole('button', { name: 'More', exact: true })
    .click();
  const details = page.getByRole('menuitem', { name: 'Details', exact: true });
  await expect(details).toHaveText('Details');
  await details.click();
  await expect(
    page.getByRole('dialog', { name: 'This chat', exact: true }),
  ).toBeVisible();
});

for (const width of [361, 375, 390, 431, 481]) {
  test(`the maximized phone bar keeps primary context and conversation title legible at ${width}px (#3309 HIGH-1)`, async ({
    page,
  }) => {
    test.setTimeout(45_000);
    await page.setViewportSize({ width, height: 720 });
    await mockChatShell(page);
    await openComposer(page, true);

    await page.getByRole('button', { name: 'Chat actions' }).click();
    await page
      .getByRole('menu', { name: 'Chat actions' })
      .getByRole('menuitem', { name: /^Full screen/ })
      .click();
    await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
    // Global navigation stays above the maximized conversation.
    await expect(
      page.locator('.app-toolbar').getByRole('button', { name: 'Toggle menu' }),
    ).toBeVisible();

    const header = page.locator('.chat-dock__mobile-header');
    for (const selector of [
      '.chat-dock__mobile-eyebrow',
      '.chat-dock__mobile-title',
    ]) {
      const box = await header.locator(selector).boundingBox();
      expect(
        box?.width ?? 0,
        `${selector} width at ${width}px`,
      ).toBeGreaterThan(0);
    }

    await expect(
      header.getByRole('button', {
        name: /^(Restore chat size|Full screen chat)$/,
      }),
    ).toBeVisible();
    await expect(
      header.getByRole('button', { name: 'Chats', exact: true }),
    ).toBeVisible();

    // Everything still inside the viewport, nothing overlapping — the squeeze
    // must be relieved by dropping the avatar, not by pushing a control out.
    const buttons = header.locator('button:visible');
    const count = await buttons.count();
    for (let i = 0; i < count; i += 1) {
      const box = await buttons.nth(i).boundingBox();
      const name =
        (await buttons.nth(i).getAttribute('aria-label')) ?? `button-${i}`;
      expect(box?.x ?? -1, `${name} left edge`).toBeGreaterThanOrEqual(0);
      expect(
        (box?.x ?? 0) + (box?.width ?? 0),
        `${name} right edge`,
      ).toBeLessThanOrEqual(width);
    }

    // And the avatar, if it is shown at all, is inside the control that owns
    // it rather than overflowing it — the overflow was the tell that the block
    // had run out of room.
    const avatar = header.locator(
      '[data-testid="chat-dock-mobile-agent-avatar"]',
    );
    if (await avatar.isVisible().catch(() => false)) {
      const avatarBox = await avatar.boundingBox();
      const identityBox = await header
        .locator('.chat-dock__mobile-identity')
        .boundingBox();
      expect(
        (avatarBox?.x ?? 0) + (avatarBox?.width ?? 0),
        'avatar overflows its own control',
      ).toBeLessThanOrEqual(
        (identityBox?.x ?? 0) + (identityBox?.width ?? 0) + 1,
      );
    }
  });
}

/**
 * The full-screen dock counts the top safe-area inset once. The dock itself
 * starts below the status bar (`--app-toolbar-total-height`, reduced to
 * `--safe-top` in this mode); its header used to pad by the inset as well,
 * which on an edge-to-edge phone left a status-bar-tall empty band between
 * the sheet's grip and the project/chat title. `env(safe-area-inset-top)` is
 * always 0 in headless Chromium, so the inset is written to the token whose
 * only source is that env() — without it this test could not fail.
 */
test('the maximized phone dock header clears the status bar once, not twice', async ({
  page,
}) => {
  const SAFE_TOP_PX = 48;
  await page.addInitScript((inset) => {
    const apply = () =>
      document.documentElement.style.setProperty('--safe-top', `${inset}px`);
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', apply, { once: true });
    } else {
      apply();
    }
  }, SAFE_TOP_PX);
  await page.setViewportSize({ width: 412, height: 915 });
  await mockChatShell(page);
  await openComposer(page, true);
  const header = page.getByTestId('chat-dock-mobile-header');
  const resting = (await header.boundingBox())!;
  const dockBorderTop = () =>
    page
      .locator('.chat-dock')
      .evaluate((element) => getComputedStyle(element).borderTopWidth);
  // The grip band separates the resting dock without shifting its header.
  expect(await dockBorderTop()).toBe('0px');
  await expect(page.locator('.chat-dock')).not.toHaveCSS('box-shadow', 'none');

  await page.getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Full screen/ }).click();
  await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
  await expect(page.getByRole('button', { name: 'Toggle menu' })).toBeVisible();
  const geometry = await page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)!.getBoundingClientRect();
    return {
      toolbarBottom: box('.app-toolbar').bottom,
      dockTop: box('.chat-dock').top,
      headerTop: box('.chat-dock__mobile-header').top,
      headerHeight: box('.chat-dock__mobile-header').height,
      leadingTop: box('.chat-dock__mobile-leading').top,
    };
  });
  // The premise: the dock itself sits below the inset.
  expect(geometry.dockTop).toBeGreaterThanOrEqual(SAFE_TOP_PX);
  // Maximized, nothing is above the sheet for an edge to separate it from:
  // no accent rule under the status bar or under the toolbar's hairline.
  expect(await dockBorderTop()).toBe('0px');
  await expect(page.locator('.chat-dock')).toHaveCSS('box-shadow', 'none');
  // So the header is the same bar it is when not maximized — no second inset.
  expect(
    geometry.headerHeight,
    JSON.stringify({ resting: resting.height, ...geometry }),
  ).toBeLessThanOrEqual(resting.height + 1);
  expect(geometry.leadingTop - geometry.dockTop).toBeLessThan(SAFE_TOP_PX / 2);

  // The centred title takes the bar minus a fixed reserve for each edge
  // (`fit-content`), and the project name is what truncates. At 28% of the
  // bar a long title got ~107px here. The fixture's title is "New chat", so a
  // long one is written into the title node: the track sizing under test is
  // pure CSS, and re-measuring after the text changes exercises exactly it.
  await header.locator('.chat-dock__mobile-title-text').evaluate((element) => {
    element.textContent =
      'Are you running the latest version of the tooling here';
  });
  const identity = (await header
    .locator('.chat-dock__mobile-identity')
    .boundingBox())!;
  expect(identity.width).toBeGreaterThanOrEqual(180);
  const back = (await header
    .getByRole('button', { name: 'Chats', exact: true })
    .boundingBox())!;
  expect(back.width).toBeGreaterThanOrEqual(44);
  expect(back.x + back.width).toBeLessThanOrEqual(identity.x + 1);
  const appToolbar = (await page.locator('.app-toolbar').boundingBox())!;
  expect(
    Math.abs(geometry.dockTop - appToolbar.y - appToolbar.height),
  ).toBeLessThanOrEqual(5);
});

/**
 * iPhone inset contract. A WKWebView with `viewport-fit=cover` reports the
 * Dynamic Island / home indicator / landscape notch through
 * `env(safe-area-inset-*)`, which index.css reads into the `--safe-*` tokens
 * (Android's bridge writes the same tokens). Headless Chromium reports 0 for
 * env(), so the tokens are written directly: each inset must be honoured
 * exactly once by the maximized chat — top by the dock's position, bottom by
 * the composer's padding, and the landscape sides by the sheet's inline
 * padding.
 */
async function writeSafeArea(
  page: Page,
  inset: { top: number; right: number; bottom: number; left: number },
) {
  await page.addInitScript((value) => {
    const apply = () => {
      const style = document.documentElement.style;
      style.setProperty('--safe-top', `${value.top}px`);
      style.setProperty('--safe-right', `${value.right}px`);
      style.setProperty('--safe-bottom', `${value.bottom}px`);
      style.setProperty('--safe-left', `${value.left}px`);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', apply, { once: true });
    } else {
      apply();
    }
  }, inset);
}

async function maximizeChat(page: Page) {
  await page.getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Full screen/ }).click();
  await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
}

const chatGeometry = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`missing ${selector}`);
      return element.getBoundingClientRect();
    };
    const leading = box('.chat-dock__mobile-leading');
    // The bar's last control, at its trailing edge (the size control).
    const actions = box('.chat-dock__mobile-actions');
    const capsule = box('.chat-input__capsule');
    return {
      vw: innerWidth,
      vh: innerHeight,
      toolbarBottom: box('.app-toolbar').bottom,
      dockTop: box('.chat-dock').top,
      headerTop: box('.chat-dock__mobile-header').top,
      headerHeight: box('.chat-dock__mobile-header').height,
      leadingLeft: leading.left,
      actionsRight: actions.right,
      capsuleLeft: capsule.left,
      capsuleRight: capsule.right,
      capsuleBottom: capsule.bottom,
    };
  });

test('an iPhone 15 portrait inset is honoured once by the maximized chat', async ({
  page,
}) => {
  await writeSafeArea(page, { top: 59, right: 0, bottom: 34, left: 0 });
  await page.setViewportSize({ width: 393, height: 852 });
  await mockChatShell(page);
  await openComposer(page, true);
  await maximizeChat(page);
  const g = await chatGeometry(page);
  // Top: the sheet clears the Dynamic Island (plus its 4px toolbar
  // clearance) and its header starts right there, not a second inset lower.
  expect(g.toolbarBottom).toBeGreaterThanOrEqual(59 + 44);
  expect(Math.abs(g.dockTop - g.toolbarBottom)).toBeLessThanOrEqual(4);
  expect(g.headerTop - g.dockTop, JSON.stringify(g)).toBeLessThanOrEqual(2);
  expect(g.headerHeight).toBeLessThan(59);
  // Bottom: the composer ends exactly one home-indicator inset above the edge.
  expect(Math.round(g.vh - g.capsuleBottom), JSON.stringify(g)).toBe(34);
});

test.describe('landscape iPhone (touch, so the phone chrome applies)', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const theme of ['dark', 'light']) {
    test(`landscape typing keeps Composer settings in the send row in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: 852, height: 393 });
      // A live stream: without one the row stays to show Reconnecting, which
      // the next test covers.
      await installMockOrchestrationSse(page, { generalEvents: true });
      await mockChatShell(page);
      const textarea = await openComposer(page, true);
      await waitForMockOrchestrationSse(page);
      await page.evaluate(
        (theme) => document.documentElement.setAttribute('data-theme', theme),
        theme,
      );
      await textarea.fill('Landscape draft');
      const composer = page.locator('.chat-input');
      // The reply trigger opens Agent & model directly (#6559).
      const trigger = composer
        .locator('.chat-controls-row')
        .getByRole('button', { name: /^Agent & model:/ });
      await expect(trigger).toBeVisible();
      await expect(composer.locator('.chat-input__meta')).toBeHidden();
      await expect(composer.locator('.chat-input__meta')).toHaveCSS(
        'display',
        'none',
      );
      await expect(textarea).toBeFocused();
      await page.screenshot({
        path: testInfo.outputPath(`landscape-typing-${theme}.png`),
      });
      await trigger.click();
      const picker = modelPicker(page);
      await expect(picker).toBeVisible();
      await picker.press('Escape');
      await expect(picker).toBeHidden();
      await expect(textarea).toHaveValue('Landscape draft');
    });
  }
  for (const theme of ['dark', 'light']) {
    test(`landscape typing preserves the reconnecting pill in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: 852, height: 393 });
      // mockChatShell aborts /events: exercise the actual outage projection.
      await mockChatShell(page);
      const textarea = await openComposer(page, true);
      await page.evaluate(
        (theme) => document.documentElement.setAttribute('data-theme', theme),
        theme,
      );
      const pill = page.locator('[data-chat-status-pill="reconnecting"]');
      await expect(pill).toBeVisible();
      await textarea.fill('Keep connection status visible while typing');
      await expect(textarea).toBeFocused();
      await expect(pill).toBeVisible();
      await expect(pill).toContainText('Reconnecting');
      const composer = page.locator('.chat-input');
      // The reply trigger opens Agent & model directly (#6559).
      const trigger = composer
        .locator('.chat-controls-row')
        .getByRole('button', { name: /^Agent & model:/ });
      await expect(trigger).toBeVisible();
      const send = composer.getByRole('button', { name: 'Send', exact: true });
      const triggerBox = (await trigger.boundingBox())!;
      const sendBox = (await send.boundingBox())!;
      expect(
        Math.abs(
          triggerBox.y +
            triggerBox.height / 2 -
            (sendBox.y + sendBox.height / 2),
        ),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: testInfo.outputPath(`landscape-pill-${theme}.png`),
      });
      await trigger.click();
      const picker = modelPicker(page);
      await expect(picker).toBeVisible();
      await picker.press('Escape');
      await expect(picker).toBeHidden();
      await expect(textarea).toHaveValue(
        'Keep connection status visible while typing',
      );
      for (const width of [390, 412, 1440]) {
        await page.setViewportSize({ width, height: 915 });
        await textarea.focus();
        await expect(pill).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`typing-pill-${width}-${theme}.png`),
        });
      }
    });
  }
  test('a landscape iPhone keeps the chat clear of its side insets', async ({
    page,
  }) => {
    await writeSafeArea(page, { top: 0, right: 59, bottom: 21, left: 59 });
    await page.setViewportSize({ width: 852, height: 393 });
    await mockChatShell(page);
    await openComposer(page, true);
    // The app toolbar too: its phone rule once re-declared `padding` and
    // dropped the side insets it had been given.
    const toolbar = await page.locator('.app-toolbar').evaluate((element) => {
      const style = getComputedStyle(element);
      const controls = [...element.querySelectorAll('button')]
        .map((button) => button.getBoundingClientRect())
        .filter((rect) => rect.width > 0);
      return {
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        firstLeft: Math.min(...controls.map((rect) => rect.left)),
        lastRight: Math.max(...controls.map((rect) => rect.right)),
      };
    });
    expect(toolbar.paddingLeft, JSON.stringify(toolbar)).toBe('59px');
    expect(toolbar.paddingRight).toBe('59px');
    expect(toolbar.firstLeft).toBeGreaterThanOrEqual(59);
    expect(toolbar.lastRight).toBeLessThanOrEqual(852 - 59);
    await maximizeChat(page);
    const g = await chatGeometry(page);
    expect(g.leadingLeft, JSON.stringify(g)).toBeGreaterThanOrEqual(59);
    expect(g.actionsRight).toBeLessThanOrEqual(g.vw - 59);
    expect(g.capsuleLeft).toBeGreaterThanOrEqual(59);
    expect(g.capsuleRight).toBeLessThanOrEqual(g.vw - 59);
    expect(Math.round(g.vh - g.capsuleBottom), JSON.stringify(g)).toBe(21);
  });
});

test('a narrow reader rests the draft and keeps it editable above the keyboard', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockChatShell(page);
  await enableChatWorkspacePreview(page);
  await installMockOrchestrationSse(page);
  const threadId = 'thread-long-transcript';
  const turns = buildLongSessionTurns({ threadId, turnCount: 10 });
  await mockLongTranscriptConversation(page, {
    threadId,
    title: 'Long transcript',
    turns: () => turns,
  });
  await page.route(
    `**/api/orchestration/sessions/${threadId}/worktree-settlement`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({ success: true, data: { settlement: null, worktree: null } }),
          )
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.goto(`/?dock=open&maximize=true&chat=${threadId}`);

  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  await expect(transcript).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() =>
      transcript.evaluate((node) => node.scrollHeight - node.clientHeight),
    )
    .toBeGreaterThan(320);
  const composer = page.locator('.chat-input');
  const draft = composer.getByRole('textbox', { name: 'Message' });
  const text = 'One line\nTwo lines\nThree lines';
  const draftHeight = async () => (await draft.boundingBox())?.height ?? 0;
  await draft.fill(text);
  await draft.press('End');
  await draft.press('Shift+ArrowLeft');
  const selection = () =>
    draft.evaluate((element: HTMLTextAreaElement) => [
      element.selectionStart,
      element.selectionEnd,
    ]);
  const caret = await selection();
  expect(caret[1] - caret[0]).toBe(1);
  const editingHeight = await draftHeight();
  await draft.press('Tab');
  await expect(draft).not.toBeFocused();
  await transcript.hover();
  await page.mouse.wheel(0, -480);
  await expect(
    page
      .getByRole('region', { name: 'Chat dock', exact: true })
      .getByRole('button', { name: 'Scroll to bottom', exact: true }),
  ).toBeVisible();
  await expect.poll(draftHeight).toBeLessThan(editingHeight - 16);

  await draft.focus();
  await expect.poll(draftHeight).toBeGreaterThanOrEqual(editingHeight - 1);
  expect(await selection()).toEqual(caret);
  await setVisualViewport(page, 440);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(text);
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeVisible();
  for (const control of [draft, send]) {
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(440);
  }
  const sendBox = (await send.boundingBox())!;
  expect(sendBox.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  expect(sendBox.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  for (const region of [transcript, composer]) {
    expect(
      await region.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  await setVisualViewport(page, 844);
  await expect(draft).toHaveValue(text);
  expect(await selection()).toEqual(caret);
});

/**
 * The transcript fades out over its bottom gutter instead of being sliced
 * against the transparent Agent/Model/Mode rail. A solid probe block fills the
 * scroller past its bottom edge; the rendered pixels in the last rows of the
 * scroller must fall back toward the dock background, while rows above the
 * fade stay the probe colour.
 */
test('mobile transcript fades out above the composer rail instead of cutting under it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await mockChatShell(page);
  await openComposer(page, true);
  const messages = page.locator('.chat-messages');
  await expect(messages).toBeVisible();
  await messages.evaluate((element) => {
    const probe = document.createElement('div');
    probe.setAttribute('data-testid', 'fade-probe');
    probe.style.cssText =
      'flex: 0 0 auto; align-self: stretch; height: 2000px; background: rgb(255, 255, 255);';
    element.prepend(probe);
    element.scrollTop = 200;
  });
  const box = (await messages.boundingBox())!;
  // Whatever sits below the scroller (a stream-status line, the rail), the
  // transcript's own bottom edge is where a scrolled line used to be cut.
  const shot = PNG.sync.read(
    await page.screenshot({
      clip: {
        x: box.x + box.width / 2 - 4,
        y: box.y + box.height - 40,
        width: 8,
        height: 40,
      },
    }),
  );
  const brightness = (row: number) => {
    const y = Math.min(shot.height - 1, Math.round((row / 40) * shot.height));
    const offset = (shot.width * y + Math.floor(shot.width / 2)) << 2;
    return (
      (shot.data[offset] + shot.data[offset + 1] + shot.data[offset + 2]) / 3
    );
  };
  // Above the fade the probe paints at full strength...
  expect(brightness(4)).toBeGreaterThan(240);
  // ...and at the rail it has faded to (nearly) nothing.
  expect(brightness(39)).toBeLessThan(80);
});

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
]) {
  test(`keeps the mobile composer stable through keyboard and restore cycles at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    test.setTimeout(20_000);
    await page.setViewportSize(viewport);
    const providerCalls = await mockChatShell(page);
    await page.evaluate((dark) => {
      document.documentElement.setAttribute(
        'data-theme',
        dark ? 'dark' : 'light',
      );
      document.documentElement.style.setProperty(
        '--safe-bottom',
        dark ? '12px' : '0px',
      );
    }, viewport.width === 390);
    const textarea = await openComposer(page);
    await expect(page.locator('.chat-dock__mobile-title-text')).toHaveText(
      'New chat',
    );
    await expect(page.locator('.chat-dock__counter')).toBeHidden();
    await expect(
      page.locator('.chat-dock__header').getByTitle('Agent & model'),
    ).toBeHidden();
    // The dock's tab-action row is desktop-only now; its mobile equivalents are
    // the one-row header's own controls. Same guarantee as before: every session
    // control clears the touch floor and the cluster stays inside the viewport.
    const moreActions = page.getByRole('button', { name: 'Chat actions' });
    await expect(moreActions).toBeVisible();
    const mobileHeader = page.locator('.chat-dock__mobile-header');
    await expect(
      mobileHeader.getByRole('button', {
        name: /^(Restore chat size|Full screen chat)$/,
      }),
    ).toBeVisible();
    await expect(
      mobileHeader.getByRole('button', { name: 'Chats', exact: true }),
    ).toBeVisible();
    for (const control of await mobileHeader.getByRole('button').all()) {
      const box = await control.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    }
    const headerBox = await page
      .locator('.chat-dock__mobile-header')
      .boundingBox();
    expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(viewport.width);
    await expect(
      mobileHeader.getByRole('button', { name: 'New chat', exact: true }),
    ).toBeVisible();
    await moreActions.click();
    const mobileActions = page.getByRole('menu', { name: 'Chat actions' });
    await expect(mobileActions).toBeVisible();
    for (const name of ['Chats', 'Chat settings']) {
      await expect(mobileActions.getByRole('menuitem', { name })).toBeVisible();
    }
    const mobileActionsBox = await mobileActions.boundingBox();
    expect(mobileActionsBox?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect(
      (mobileActionsBox?.x ?? 0) + (mobileActionsBox?.width ?? 0),
    ).toBeLessThanOrEqual(viewport.width);
    const dockClassBeforeEscape = await page
      .locator('.chat-dock')
      .getAttribute('class');
    await page.keyboard.press('Escape');
    await expect(mobileActions).toBeHidden();
    await expect(moreActions).toBeFocused();
    await expect(page.locator('.chat-dock')).toHaveAttribute(
      'class',
      dockClassBeforeEscape ?? '',
    );
    await moreActions.click();
    await mobileActions
      .getByRole('menuitem', { name: 'Chat settings', exact: true })
      .click();
    const settings = page.getByRole('dialog', {
      name: 'Chat settings',
      exact: true,
    });
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(settings).toBeHidden();
    await expandMobileDock(page);
    await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
    // The reply trigger names the model and says it is the agent's default.
    await expect(replyModelTrigger(page)).toHaveAccessibleName(
      /Selected Test Model/,
    );
    await expect(replyModelTrigger(page)).toHaveAccessibleDescription(
      /agent default/i,
    );
    const selectedModelLabel = 'Selected Test Model';
    const activeChatParam = new URL(page.url()).searchParams.get('chat');
    await expect(page.locator('.chat-dock__mobile-title-text')).toHaveText(
      'New chat',
    );
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const scroller = page.locator('.chat-messages');
      // This chat never sends, so the region is the empty-transcript filler
      // (`role="status"`), not the message list. The populated list's
      // `role="log"` contract is asserted by the long-transcript test above.
      await expect(scroller).toHaveAttribute('role', 'status');
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(textarea).toBeEnabled();
      await textarea.fill('one\ntwo\nthree\nfour\nfive\nsix\nseven\neight');
      await textarea.focus();
      const openHeight = Math.round(
        viewport.height * [0.72, 0.58, 0.64][cycle],
      );
      const offsetTop = [0, 17, 8][cycle];
      await page.evaluate(
        ({ height, top }) => (window as any).__setChatViewport(height, top),
        { height: openHeight, top: offsetTop },
      );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(textarea).toBeInViewport();
      const geometry = await textarea.evaluate((element) => {
        const input = element.closest('.chat-input')!.getBoundingClientRect();
        const body = element
          .closest('.chat-dock__body')!
          .getBoundingClientRect();
        const dock = element.closest('.chat-dock')!.getBoundingClientRect();
        const viewport = window.visualViewport!;
        return {
          gap: Math.abs(viewport.offsetTop + viewport.height - input.bottom),
          inputBottom: input.bottom,
          bodyBottom: body.bottom,
          dockBottom: dock.bottom,
          viewportBottom: viewport.offsetTop + viewport.height,
          safeBottom: getComputedStyle(
            document.documentElement,
          ).getPropertyValue('--safe-bottom'),
        };
      });
      expect(
        geometry.gap,
        JSON.stringify({ cycle, ...geometry }),
      ).toBeLessThanOrEqual(2);
      await textarea.blur();
      // The persistent control at the top of a maximized dock must stay
      // tappable above the software keyboard. That used to be the Restore
      // button; it is now the header's Chat actions control, which is what the
      // named restore path lives behind.
      const restoreHitTarget = await moreActions.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          button: { top: rect.top, bottom: rect.bottom },
          hit: hit?.className || hit?.tagName || null,
          ownsHit: !!hit && button.contains(hit),
        };
      });
      expect(restoreHitTarget.ownsHit, JSON.stringify(restoreHitTarget)).toBe(
        true,
      );
      const restoreItem = page
        .getByRole('menu', { name: 'Chat actions' })
        .getByRole('menuitem', { name: /^Exit full screen/ });
      if (cycle === 0) {
        await moreActions.focus();
        await moreActions.press('Enter');
        await restoreItem.click();
      } else {
        await moreActions.click();
        await restoreItem.click();
      }
      await expect(textarea).toHaveValue(
        'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight',
      );
      expect(new URL(page.url()).searchParams.get('chat')).toBe(
        activeChatParam,
      );
      await expect(page.locator('.chat-dock__mobile-title-text')).toHaveText(
        'New chat',
      );
      await expect(replyModelTrigger(page)).toHaveAccessibleName(
        new RegExp(selectedModelLabel),
      );
      // With the keyboard still up the dock can be exactly as tall as the
      // status line plus the composer (149px at 320x568): the transcript has
      // no room and steps aside, so only its presence is asserted here. Its
      // visibility is asserted once the keyboard is gone.
      await expect(scroller).toBeAttached();
      await page.evaluate(
        (height) => (window as any).__setChatViewport(height, 0),
        viewport.height,
      );
      await expandMobileDock(page);
      await expect(scroller).toBeVisible();
    }

    for (const button of await page
      .locator('.chat-input button:visible')
      .all()) {
      const box = await button.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
            document.documentElement.clientWidth &&
          document.documentElement.scrollHeight <=
            document.documentElement.clientHeight,
      ),
    ).toBe(true);
    expect(providerCalls()).toBe(0);
  });
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
]) {
  test(`stacks the composer and contains the session-actions strip at ${viewport.width}x${viewport.height}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(20_000);
    await page.setViewportSize(viewport);
    await mockChatShell(page);
    // The Home summary also reads this delegated session; declare its transcript.
    const delegatedTurns = buildLongSessionTurns({
      threadId: 'delegated-review',
      provider: 'codex',
      turnCount: 1,
      replyText: () => 'Delegated review is ready.',
    });
    await page.route(
      '**/api/orchestration/sessions/delegated-review/event-window**',
      createLongSessionEventWindowHandler({
        threadId: 'delegated-review',
        provider: 'codex',
        availableTurns: () => delegatedTurns,
      }),
    );
    const textarea = await openComposer(page, true);

    // Nothing may widen the document past the viewport with the dock open.
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      ),
    ).toBe(false);

    // One row (#6559): `+`, the draft and the trailing controls share the
    // bar, and every control stays inside the viewport (the reported bug
    // clipped the model/approval/context chips off the right edge).
    const bar = page.locator('.chat-input__capsule');
    const barBox = (await bar.boundingBox())!;
    const textareaBox = (await textarea.boundingBox())!;
    const plus = bar.getByRole('button', { name: 'Composer actions' });
    const plusBox = (await plus.boundingBox())!;
    const controls = page.locator('.chat-controls-row');
    const controlsBox = (await controls.boundingBox())!;
    for (const box of [plusBox, textareaBox, controlsBox]) {
      expect(box.y).toBeGreaterThanOrEqual(barBox.y - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(
        barBox.y + barBox.height + 1,
      );
    }
    expect(plusBox.x + plusBox.width).toBeLessThanOrEqual(textareaBox.x + 1);
    expect(textareaBox.x + textareaBox.width).toBeLessThanOrEqual(
      controlsBox.x + 1,
    );
    expect(barBox.x).toBeGreaterThanOrEqual(0);
    expect(barBox.x + barBox.width).toBeLessThanOrEqual(viewport.width);
    expect(textareaBox.width).toBeGreaterThan(100);

    // Saved drafts is a `+` row; there is no separate draft-options button.
    await expect(
      page.getByRole('button', { name: 'More draft options', exact: true }),
    ).toHaveCount(0);
    await plus.click();
    await page
      .getByRole('menuitem', { name: 'Saved drafts', exact: true })
      .click();
    await expect(
      page.getByRole('dialog', { name: 'Saved drafts' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Close saved drafts' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Saved drafts' }),
    ).toBeHidden();

    // The reply trigger opens Agent & model directly (#6559); on a phone it
    // shows the marks and names the model.
    const modelButton = replyModelTrigger(page);
    await expect(modelButton).toBeVisible();
    await expect(modelButton).toHaveAccessibleName(/Selected Test Model/);
    await expect(
      modelButton.locator('.agent-model-trigger__marks'),
    ).toBeVisible();
    const modelBox = await modelButton.boundingBox();
    expect(modelBox!.x + modelBox!.width).toBeLessThanOrEqual(viewport.width);
    expect(
      await modelButton.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        return hit === button || button.contains(hit);
      }),
    ).toBe(true);
    // The outage is the pane's status pill. On a phone (#3126) it is the first
    // row of the composer's own rail, above the Agent, Model and Approval
    // controls, so it covers neither them nor the draft and moves nothing.
    const reconnectStatus = page.locator(
      '[data-chat-status-pill="reconnecting"]',
    );
    // #3126 shortened the label; the paused-updates sentence is now the
    // pill's disclosed detail rather than its text.
    await expect(reconnectStatus).toContainText('Reconnecting');
    // Compare boxes once the pill has finished entering; its entrance scales it.
    await reconnectStatus.evaluate(async (pill) => {
      await Promise.allSettled(
        pill.getAnimations().map((animation) => animation.finished),
      );
    });
    const reconnectBox = await reconnectStatus.boundingBox();
    const composerBox = await page.locator('.chat-input').boundingBox();
    const railControlBox = await modelButton.boundingBox();
    expect(reconnectBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(railControlBox).not.toBeNull();
    expect(reconnectBox!.y).toBeGreaterThanOrEqual(composerBox!.y);
    expect(reconnectBox!.y + reconnectBox!.height).toBeLessThanOrEqual(
      railControlBox!.y,
    );
    expect(reconnectBox!.x).toBeGreaterThanOrEqual(0);
    expect(reconnectBox!.x + reconnectBox!.width).toBeLessThanOrEqual(
      viewport.width,
    );
    if (viewport.width === 320) {
      const readyEmptyState = page.locator(
        '.chat-messages--empty .chat-empty-state:not([data-testid="chat-empty-state-unconfigured"])',
      );
      const readyHint = readyEmptyState.locator('.empty__description');
      await expect(readyHint).toBeVisible();
      await expect(
        readyHint.getByText('Write a message below to chat with Claude', {
          exact: true,
        }),
      ).toBeVisible();
      const commandHint = readyEmptyState.getByText(
        'Type / to see available commands',
      );
      await expect(commandHint).toHaveCount(1);
      await expect(commandHint).toBeHidden();
      expect(
        await readyHint.evaluate(
          (hint) => hint.scrollWidth <= hint.clientWidth,
        ),
      ).toBe(true);
      const screenshotName = 'short-composer-reconnect-visible.png';
      await page.screenshot({
        path: testInfo.outputPath(screenshotName),
        animations: 'disabled',
      });
      await testInfo.attach('short-composer-reconnect-visible', {
        path: testInfo.outputPath(screenshotName),
        contentType: 'image/png',
      });
      const evidenceRoot = join(
        process.cwd(),
        '.kontourai',
        'chat-563',
        basename(process.env.STATION_E2E_OUTPUT_DIR ?? 'manual'),
      );
      mkdirSync(evidenceRoot, { recursive: true });
      copyFileSync(
        testInfo.outputPath(screenshotName),
        join(evidenceRoot, screenshotName),
      );
    }
    // The picker opens on this chat's Agent.
    await modelButton.click();
    const picker = modelPicker(page);
    await expect(
      picker
        .getByRole('navigation', { name: 'Agents' })
        .getByRole('button', { name: 'Claude', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await picker.press('Escape');
    await expect(picker).toBeHidden();

    // Attach, Delegate and the command launcher are composer actions in `+`
    // (the launcher has no other phone entry point; `/` is the slash menu).
    // The dock's Chat actions menu owns the work panels.
    const actionsMenuTrigger = page.getByRole('button', {
      name: 'Composer actions',
    });
    await expect(actionsMenuTrigger).toBeVisible();
    const triggerBox = await actionsMenuTrigger.boundingBox();
    expect(triggerBox!.x).toBeGreaterThanOrEqual(0);
    expect(triggerBox!.x + triggerBox!.width).toBeLessThanOrEqual(
      viewport.width,
    );
    await actionsMenuTrigger.click();
    const menu = page.getByRole('menu', { name: 'Composer actions' });
    await expect(menu).toBeVisible();

    const delegateItem = menu.getByRole('menuitem', { name: /^Delegate/ });
    await expect(delegateItem).toBeVisible();
    await expect(delegateItem).toBeEnabled();
    await expect(
      menu.getByRole('menuitem', { name: /^Attach files/ }),
    ).toBeEnabled();
    await expect(
      menu.getByRole('menuitem', { name: 'Open command launcher' }),
    ).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page
      .getByRole('button', { name: 'Chat actions', exact: true })
      .click();
    const chatActions = page.getByRole('menu', { name: 'Chat actions' });
    for (const name of [/^Changed files/, /^Task context$/]) {
      const panel = chatActions.getByRole('menuitemcheckbox', { name });
      await expect(panel).toBeVisible();
      await expect(panel).toBeEnabled();
    }
    await page.getByRole('button', { name: 'Close actions menu' }).click();

    // Defense-in-depth: the desktop Active Work aside must not render inside
    // the workspace at phone width.
    await expect(
      page.locator('.chat-dock__workspace > .active-work-frame'),
    ).toBeHidden();
  });
}

test('drags the mobile dock bar between half and full without stealing taps', async ({
  page,
}) => {
  test.setTimeout(20_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  const composer = await openComposer(page);

  const dock = page.locator('.chat-dock');
  const header = page.locator('.chat-dock__header');
  const expectVisibleGeometry = async (includeComposer: boolean) => {
    const dockBox = await dock.boundingBox();
    const headerBox = await header.boundingBox();
    if (!dockBox || !headerBox)
      throw new Error('Mobile dock geometry is not measurable');
    expect(dockBox.y).toBeGreaterThanOrEqual(0);
    expect(dockBox.y + dockBox.height).toBeLessThanOrEqual(844);
    expect(headerBox.y).toBeGreaterThanOrEqual(dockBox.y);
    expect(headerBox.y + headerBox.height).toBeLessThanOrEqual(844);
    if (!includeComposer) return;
    const composerBox = await composer.boundingBox();
    if (!composerBox) throw new Error('Mobile composer is not measurable');
    expect(composerBox.y).toBeGreaterThanOrEqual(dockBox.y);
    expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(844);
  };
  await expect
    .poll(async () => Math.round((await dock.boundingBox())?.height ?? 0))
    .toBe(380);
  await expectVisibleGeometry(true);

  const touchDragControlTo = async (toY: number) => {
    const control = page.locator('.chat-dock__mobile-identity');
    const controlBox = await control.boundingBox();
    if (!controlBox) throw new Error('Conversation context is not measurable');
    const x = controlBox.x + controlBox.width / 2;
    const fromY = controlBox.y + controlBox.height / 2;
    // Synthetic PointerEvents have no browser-owned active-pointer registry,
    // so the test surface supplies the no-op capture that a real touch pointer
    // provides while still exercising the production window listeners.
    await header.evaluate((element) => {
      element.setPointerCapture = () => {};
    });
    const dispatchPointer = async (
      target: 'control' | 'window',
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      clientY: number,
    ) => {
      const init = {
        bubbles: true,
        pointerId: 7,
        pointerType: 'touch',
        isPrimary: true,
        button: type === 'pointerdown' ? 0 : -1,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x,
        clientY,
      };
      if (target === 'control') {
        await control.evaluate(
          (element, event) =>
            element.dispatchEvent(new PointerEvent(event.type, event.init)),
          { type, init },
        );
        return;
      }
      await page.evaluate(
        (event) =>
          window.dispatchEvent(new PointerEvent(event.type, event.init)),
        { type, init },
      );
    };
    await dispatchPointer('control', 'pointerdown', fromY);
    for (let step = 1; step <= 4; step += 1) {
      await dispatchPointer(
        'window',
        'pointermove',
        fromY + ((toY - fromY) * step) / 4,
      );
    }
    await dispatchPointer('window', 'pointerup', toY);
  };

  // Exercise a real touch sequence from the overflow control itself. Android
  // does not emit a compatibility click after a moved touch gesture, which is
  // the exact path that used to leave the next deliberate tap suppressed.
  await touchDragControlTo(120);
  await expect(dock).toHaveClass(/is-maximized/);
  await expect
    .poll(async () => Math.round((await dock.boundingBox())?.height ?? 0))
    .toBeGreaterThanOrEqual(760);
  await expectVisibleGeometry(true);

  // The first independent tap after that drag must open the menu immediately;
  // it must not inherit the prior gesture's click-suppression guard.
  await page.getByRole('button', { name: 'Chat actions' }).click();
  await expect(page.getByRole('menu', { name: 'Chat actions' })).toBeVisible();
  await page.keyboard.press('Escape');

  const fullHeaderBox = await header.boundingBox();
  if (!fullHeaderBox)
    throw new Error('Full mobile dock header is not measurable');
  await page.mouse.move(fullHeaderBox.x + 4, fullHeaderBox.y + 30);
  await page.mouse.down();
  await page.mouse.move(fullHeaderBox.x + 4, 500, { steps: 4 });
  await expect
    .poll(async () => Math.round((await dock.boundingBox())?.height ?? 0))
    .toBeLessThan(700);
  await page.mouse.up();
  await expect(dock).not.toHaveClass(/is-maximized/);
  await expect
    .poll(async () => Math.round((await dock.boundingBox())?.height ?? 0))
    .toBe(380);
  await expectVisibleGeometry(true);

  const beforeTap = await dock.boundingBox();
  const headerBox = await header.boundingBox();
  if (!headerBox) throw new Error('Mobile dock header is not measurable');
  await page.mouse.click(headerBox.x + 4, headerBox.y + 30);
  expect(Math.round((await dock.boundingBox())?.height ?? 0)).toBe(
    Math.round(beforeTap?.height ?? 0),
  );

  // With a conversation open the header's leading slot is Chats, so the
  // dock is put away by its gesture: a slow drag down the header, past the
  // midpoint between the bar and Half. The header is the touch target.
  await expectSettledTouchTargetHeight(header);
  await page.mouse.move(headerBox.x + 4, headerBox.y + 30);
  await page.mouse.down();
  await page.mouse.move(headerBox.x + 4, headerBox.y + 330, { steps: 4 });
  await page.mouse.up();
  await expect(dock).toHaveClass(/is-collapsed/);
  await expectVisibleGeometry(false);

  // Reopening from Collapsed is still a live resize gesture. Crossing the
  // tap threshold must reveal the dock at the pointer's actual height; it
  // must not commit Half (and run the snap transition) until release.
  const collapsedActions = page.locator('.chat-dock__mobile-identity');
  const collapsedActionsBox = await collapsedActions.boundingBox();
  if (!collapsedActionsBox)
    throw new Error('Collapsed Chat actions control is not measurable');
  const collapsedX = collapsedActionsBox.x + collapsedActionsBox.width / 2;
  const collapsedStartY =
    collapsedActionsBox.y + collapsedActionsBox.height / 2;
  const collapsedPreviewY = collapsedStartY - 96;
  const pointerInit = (
    type: 'pointerdown' | 'pointermove' | 'pointerup',
    clientY: number,
  ) => ({
    bubbles: true,
    pointerId: 8,
    pointerType: 'touch',
    isPrimary: true,
    button: type === 'pointerdown' ? 0 : -1,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: collapsedX,
    clientY,
  });
  await collapsedActions.evaluate(
    (element, init) =>
      element.dispatchEvent(new PointerEvent('pointerdown', init)),
    pointerInit('pointerdown', collapsedStartY),
  );
  await page.evaluate(
    (init) => window.dispatchEvent(new PointerEvent('pointermove', init)),
    pointerInit('pointermove', collapsedPreviewY),
  );

  await expect(dock).toHaveClass(/is-dragging/);
  await expect(dock).not.toHaveClass(/is-collapsed/);
  await expect(page.locator('.chat-dock__workspace')).toHaveCount(1);
  await expect
    .poll(async () => Math.round((await dock.boundingBox())?.height ?? 0))
    .toBe(Math.round(844 - collapsedPreviewY));

  await page.evaluate(
    (init) => window.dispatchEvent(new PointerEvent('pointerup', init)),
    pointerInit('pointerup', collapsedPreviewY),
  );
  await expect(dock).not.toHaveClass(/is-dragging|is-collapsed|is-maximized/);
  await expect
    .poll(async () => Math.round((await dock.boundingBox())?.height ?? 0))
    .toBe(380);
  await expectVisibleGeometry(true);
});

test('preserves desktop dock geometry', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChatShell(page);
  await openComposer(page);
  // archive#1048 retired the overlay bottom dock: the dock is always inline in the
  // content column, spanning from the sidebar's right edge to the viewport
  // edge (previously it overlaid the full 1280px viewport width).
  const sidebar = await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .boundingBox();
  if (!sidebar) throw new Error('Sidebar is not measurable');
  const inlineDockWidth = 1280 - (sidebar.x + sidebar.width);
  const dock = await page.locator('.chat-dock').boundingBox();
  expect(dock?.x).toBe(sidebar.x + sidebar.width);
  expect(dock?.width).toBe(inlineDockWidth);
  expect(dock?.height).toBe(320);
  await chooseChatRegionRow(page, 'Maximize');
  // The maximized dock is `height: 100% !important` inside a grid whose first
  // row is the toolbar (`index.css:7340-7346, 7377-7385`), so what it occupies
  // is decided by the LAYOUT, not by the `--app-toolbar-height` token the old
  // expectation derived from — those two disagree by 8.4px on this viewport,
  // and the token version could not tell that apart from the real defect.
  //
  // The two facts worth pinning are the ones a regression actually breaks: the
  // dock starts immediately below the toolbar, and it ends exactly at the
  // bottom of the viewport. A presenting system notice used to floor the
  // content row's minimum height and push the dock's bottom edge 58px past the
  // window; that shows up here as a failed second assertion rather than as an
  // arithmetic mismatch nobody can read.
  const toolbar = await page.locator('.app-toolbar').boundingBox();
  if (!toolbar) throw new Error('App toolbar is not measurable');
  await expect
    .poll(async () => {
      const box = await page.locator('.chat-dock').boundingBox();
      return box ? Math.round(box.y + box.height) : undefined;
    })
    .toBe(800);
  const maximized = await page.locator('.chat-dock').boundingBox();
  expect(Math.round(maximized?.y ?? -1)).toBe(
    Math.round(toolbar.y + toolbar.height),
  );
  // archive#1055: the maximized dock spans the full content column (from the
  // sidebar's right edge to the viewport edge), same geometry invariant as
  // the pre-maximize inline dock above — not a shrink-to-fit right-anchored
  // box.
  const maximizedDock = await page.locator('.chat-dock').boundingBox();
  expect(maximizedDock?.x).toBe(sidebar.x + sidebar.width);
  expect(maximizedDock?.width).toBe(inlineDockWidth);
  await chooseChatRegionRow(page, 'Restore size');
  // Restore returns the dock to where it was before it was maximized (owner
  // decision, 2026-11-25): the height it was opened or dragged at, here 320px,
  // rather than the Half snap's 45% (360px at this 800px viewport).
  await expect
    .poll(async () => (await page.locator('.chat-dock').boundingBox())?.height)
    .toBe(320);
  const resizeHandle = page.getByRole('separator', {
    name: 'Resize chat dock',
  });
  const handleBox = await resizeHandle.boundingBox();
  if (!handleBox) throw new Error('Desktop resize handle is not measurable');
  await page.mouse.move(
    handleBox.x + handleBox.width / 2,
    handleBox.y + handleBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2, 365, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () =>
      Math.round((await page.locator('.chat-dock').boundingBox())?.height ?? 0),
    )
    .toBe(435);
  // Maximized again from that dragged height, Restore brings the height back.
  await chooseChatRegionRow(page, 'Maximize');
  await expect
    .poll(async () =>
      Math.round((await page.locator('.chat-dock').boundingBox())?.height ?? 0),
    )
    .toBeGreaterThan(600);
  await chooseChatRegionRow(page, 'Restore size');
  await expect
    .poll(async () =>
      Math.round((await page.locator('.chat-dock').boundingBox())?.height ?? 0),
    )
    .toBe(435);
});

test('right-dock composer spans the dock width (#1006)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChatShell(page);
  await openComposer(page);
  // Cycle the open dock into right mode with the same keyboard shortcut the
  // dock-mode suite exercises — no reload, the open chat stays mounted.
  const chatDock = page.locator('.chat-dock');
  for (let i = 0; i < 3; i++) {
    const cls = (await chatDock.getAttribute('class')) ?? '';
    if (/chat-dock--right/.test(cls)) break;
    await page.keyboard.press('ControlOrMeta+Shift+M');
    await expect
      .poll(async () => (await chatDock.getAttribute('class')) ?? '')
      .not.toBe(cls);
  }
  await expect(chatDock).toHaveClass(/chat-dock--right/);
  const textarea = page.locator('.chat-dock .chat-input textarea');
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  // archive#1006: a stale pre-archive#972 row override laid the composer's children out in
  // a wrapping row, shrinking the message box to a fraction of the dock. The
  // textarea must span the dock's inner width (padding tolerance).
  const dockBox = (await chatDock.boundingBox())!;
  const textareaBox = (await textarea.boundingBox())!;
  expect(textareaBox.width).toBeGreaterThanOrEqual(dockBox.width - 60);
});

/**
 * archive#992: two mobile sheets shipped with a fully transparent panel — settled,
 * `opacity: 1`, `background-color: rgba(0, 0, 0, 0)` — so their content floated
 * over whatever was behind them. Nothing caught it: the responsive-surface
 * ratchet checks geometry and contract adoption, and jsdom does not run the
 * real cascade over `chat.css` + the theme tokens, so a unit test asserting a
 * computed surface there would pass on the broken CSS. The assertion has to
 * live in a real engine, which is here.
 *
 * Both themes, because the surface is token-driven and a token that resolves in
 * one skin and not the other is the same defect.
 */
const OPAQUE_SHEETS = [
  {
    name: 'header overflow sheet',
    open: async (page: Page) =>
      page.getByRole('button', { name: 'Chat actions' }).click(),
    panel: '.chat-dock__mobile-overflow-panel',
  },
  {
    name: 'Agent & model picker',
    open: async (page: Page) =>
      page
        .locator('.chat-input .chat-controls-row')
        .getByRole('button', { name: /^Agent & model:/ })
        .click(),
    panel: '.agent-model-picker',
  },
  {
    // Approvals open from the picker's footer (#6559).
    name: 'approval-mode sheet',
    open: async (page: Page) => {
      await page
        .locator('.chat-input .chat-controls-row')
        .getByRole('button', { name: /^Agent & model:/ })
        .click();
      await modelPicker(page)
        .getByRole('button', { name: /^Approval mode:/ })
        .click();
    },
    panel: '.composer-mode-sheet',
  },
  {
    name: 'composer actions menu',
    open: async (page: Page) =>
      page.getByRole('button', { name: 'Composer actions' }).click(),
    panel: '.composer-actions-menu__panel',
  },
] as const;

test('mobile model provider filters keep a non-overlapping horizontal rail (#2266)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 540 });
  await mockChatShell(page);
  const rememberedModel = {
    favorites: [],
    recents: ['bedrock-prod\u001fsonnet'],
    hidden: [],
    order: [],
  };
  let preferences: AccountPreferencesView = {
    schemaVersion: 1,
    values: {},
    revision: 'mobile-model-before',
  };
  await page.route('**/api/me/preferences', (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      if (request.headers()['if-match'] !== preferences.revision) {
        return route.fulfill({
          ...json({ error: { code: 'account_preferences_changed' } }),
          status: 409,
        });
      }
      preferences = {
        schemaVersion: 1,
        values: { modelPickerPreferences: rememberedModel },
        revision: 'mobile-model-after',
      };
    } else if (request.method() !== 'GET') {
      return rejectUnexpectedFixtureRequest(route);
    }
    return route.fulfill(json({ success: true, data: preferences }));
  });
  await page.route('**/api/connections/models', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            id: 'bedrock-prod',
            kind: 'model',
            type: 'bedrock',
            name: 'Bedrock Production',
            enabled: true,
            capabilities: ['llm'],
            config: {
              modelOptions: [
                { id: 'sonnet', name: 'Claude Sonnet' },
                { id: 'haiku', name: 'Claude Haiku' },
              ],
            },
            status: 'ready',
            prerequisites: [],
          },
          {
            id: 'vibe-proxy',
            kind: 'model',
            type: 'openai-compatible',
            name: 'VibeProxy (subscriptions)',
            enabled: true,
            capabilities: ['llm'],
            config: {
              modelOptions: [{ id: 'gpt-5.6', name: 'GPT-5.6' }],
            },
            status: 'ready',
            prerequisites: [],
          },
          {
            id: 'ollama-local',
            kind: 'model',
            type: 'ollama',
            name: 'Ollama Local',
            enabled: true,
            capabilities: ['llm'],
            config: {
              modelOptions: [{ id: 'qwen', name: 'Qwen' }],
            },
            status: 'ready',
            prerequisites: [],
          },
        ],
      }),
    ),
  );
  const textarea = await openComposer(page, true, 'station');
  const activeComposer = textarea.locator(
    'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " chat-input ")][1]',
  );
  // The reply trigger opens the shared Agent & model picker (#6559).
  const modelButton = activeComposer
    .locator('.chat-controls-row')
    .getByRole('button', { name: /^Agent & model:/ });
  const modelButtonBox = await modelButton.boundingBox();
  expect(modelButtonBox).not.toBeNull();
  expect(modelButtonBox!.y).toBeGreaterThanOrEqual(0);
  expect(modelButtonBox!.y + modelButtonBox!.height).toBeLessThanOrEqual(540);
  const modelHit = await modelButton.evaluate((button) => {
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    return hit === button || button.contains(hit);
  });
  expect(modelHit).toBe(true);
  await modelButton.click();

  // #2266: the named agent stays above its models even in a short sheet.
  const picker = modelPicker(page);
  const agentRail = picker.getByRole('navigation', { name: 'Agents' });
  const models = picker.getByRole('region', { name: 'Models', exact: true });
  const sonnet = models.getByRole('button', {
    name: 'Claude Sonnet',
    exact: true,
  });
  await expect(agentRail).toBeVisible();
  await expect(sonnet).toBeVisible();
  await settleModelPicker(picker);
  const railBox = (await agentRail.boundingBox())!;
  const modelsBox = (await models.boundingBox())!;
  await expect(agentRail.getByText('Station', { exact: true })).toBeVisible();
  expect(railBox.y + railBox.height).toBeLessThanOrEqual(modelsBox.y + 0.5);
  for (const button of await agentRail.getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(modelsBox.y + 0.5);
  }
  const remembered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/me/preferences' &&
      response.request().method() === 'PATCH',
  );
  await sonnet.click();
  const preferenceReply = await remembered;
  expect(preferenceReply.status()).toBe(200);
  expect(preferenceReply.request().postDataJSON()).toEqual({
    modelPickerPreferences: rememberedModel,
  });
  // A pointer pick on the chat's own route keeps the picker open
  // (docs/design/chat-composer.md); the chosen row is current.
  await expect(sonnet).toHaveAttribute('aria-current', 'true');
  await picker.press('Escape');
  await expect(picker).toBeHidden();
  await expect(modelButton).toHaveAccessibleName(/Claude Sonnet/);
});

for (const theme of ['dark', 'light'] as const) {
  test(`every mobile composer sheet renders an opaque panel surface (${theme}, #992)`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await mockChatShell(page);
    await openComposer(page, true);
    // ThemeToggle is not mounted in the mobile header, so drive the attribute
    // it would otherwise write directly.
    await page.evaluate((value) => {
      document.documentElement.setAttribute('data-theme', value);
    }, theme);
    // ...and confirm it took. Without this the light run silently measures
    // dark values if theming ever moves off `data-theme` — the test keeps
    // passing and its name becomes a lie. This trap already fired once while
    // the fix was being developed.
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--bg-primary')
          .trim(),
      ),
      `${theme} theme is actually applied`,
    ).toBe(theme === 'light' ? '#f5f4ef' : '#0a0e13');

    for (const sheet of OPAQUE_SHEETS) {
      await sheet.open(page);
      const panel = page.locator(sheet.panel);
      await expect(panel, sheet.name).toBeVisible();
      // Settle any open/scrim transition before reading the surface — a
      // mid-transition read would be a different measurement entirely.
      await expect
        .poll(
          async () => panel.evaluate((el) => getComputedStyle(el).opacity),
          { message: `${sheet.name} settles at full opacity` },
        )
        .toBe('1');

      // Any alpha below 1 — a translucent tint or the transparent keyword's
      // own `rgba(0, 0, 0, 0)` — means page content shows through the sheet.
      // Read it through the shared helper: an anchored `^rgba\(…\)$` regex
      // cannot see `color(srgb … / a)`, which is what Chromium serializes for
      // a `color-mix()` surface, so a translucent panel would read as opaque.
      const surface = await backgroundPaint(panel);
      expect(
        surface.alpha,
        `${sheet.name} background-color=${surface.color} (${theme})`,
      ).toBe(1);

      await page.keyboard.press('Escape');
      await expect(panel, sheet.name).toBeHidden();
      // The approval sheet returns to the picker it opened from.
      const picker = modelPicker(page);
      if (await picker.isVisible()) {
        await page.keyboard.press('Escape');
        await expect(picker).toBeHidden();
      }
    }
  });
}

/**
 * archive#992, the model-picker half — its own test because the picker is only
 * reachable on an engine that declares session model selection.
 *
 * The shared loop opens on the default `claude` fixture connection, whose
 * `type: 'claude'` carries no `engineId`, so
 * `resolveEngineCapabilityMatrix` (`packages/contracts/src/engine-capability-matrix.ts:986-991`)
 * misses `ENGINE_CAPABILITY_MATRICES` (the keyed entry is `claude`) and falls to
 * `UNKNOWN_EXTERNAL_ENGINE_MATRIX`, whose `modelSelection` is `unsupported` —
 * `ChatInputArea.tsx:373-380` then renders the trigger DISABLED with "This
 * engine does not support model selection for a chat session." The Station
 * engine is the binding this file already proves the picker on (the archive#2266
 * filter-rail test above), so the picker case moves onto it rather than being
 * dropped. The trigger is asserted ENABLED first: a disabled trigger is a
 * failure here, never a skip.
 */
for (const theme of ['dark', 'light'] as const) {
  test(`the mobile model picker renders an opaque panel surface (${theme}, #992)`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await mockChatShell(page);
    await page.route('**/api/connections/models', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'bedrock-prod',
              kind: 'model',
              type: 'bedrock',
              name: 'Bedrock Production',
              enabled: true,
              capabilities: ['llm'],
              config: {
                modelOptions: [
                  { id: 'sonnet', name: 'Claude Sonnet' },
                  { id: 'haiku', name: 'Claude Haiku' },
                ],
              },
              status: 'ready',
              prerequisites: [],
            },
          ],
        }),
      ),
    );
    // The only model connection here is Bedrock, so that is the provider a
    // Station chat opened from the draft would be bound to.
    await openComposer(page, true, 'station', {
      execution: {
        model: 'sonnet',
        requestedModel: 'sonnet',
        defaultModel: 'sonnet',
        providerId: 'bedrock-prod',
        defaultProviderId: 'bedrock-prod',
        provider: 'bedrock',
      },
    });
    await page.evaluate((value) => {
      document.documentElement.setAttribute('data-theme', value);
    }, theme);
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--bg-primary')
          .trim(),
      ),
      `${theme} theme is actually applied`,
    ).toBe(theme === 'light' ? '#f5f4ef' : '#0a0e13');

    // The reply trigger opens the shared Agent & model picker (#6559).
    const trigger = page
      .locator('.chat-input .chat-controls-row')
      .getByRole('button', { name: /^Agent & model:/ });
    await expect(trigger).toBeEnabled();
    await trigger.click();

    const panel = page.locator('.agent-model-picker');
    await expect(panel, 'model picker').toBeVisible();
    await expect(
      panel.getByRole('button', { name: 'Claude Sonnet', exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => panel.evaluate((el) => getComputedStyle(el).opacity), {
        message: 'model picker settles at full opacity',
      })
      .toBe('1');
    const surface = await backgroundPaint(panel);
    expect(
      surface.alpha,
      `model picker background-color=${surface.color} (${theme})`,
    ).toBe(1);

    await panel.screenshot({
      path: testInfo.outputPath(`station-model-picker-390-${theme}.png`),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await expect(panel, 'model picker').toBeHidden();

    await page.setViewportSize({ width: 1440, height: 900 });
    await trigger.click();
    await expect(panel, 'desktop model picker').toBeVisible();
    await panel.screenshot({
      path: testInfo.outputPath(`station-model-picker-1440-${theme}.png`),
      animations: 'disabled',
    });
  });
}

test('a full-height task switcher keeps its dismiss header visible and tappable above the app toolbar (#1051)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  // Enough chats that the sheet hits its max height and its header sits in
  // the app toolbar's band — the regression was the toolbar (root stacking
  // context, z-index 200) painting over the dock-nested overlay (z-index
  // local to the dock's own context), hiding the Close affordance.
  await seedActiveChats(page, [
    {
      sessionId: 'chat-running',
      conversationId: 'conv-running',
      agentSlug: 'station',
      projectSlug: 'default',
      projectName: 'Default',
      model: 'model-selected',
      orchestrationStatus: 'running',
      ephemeralMessages: [
        {
          role: 'assistant',
          content: 'Working through the current task.',
          timestamp: Date.parse('2026-07-19T10:00:00Z'),
        },
      ],
    },
    ...Array.from({ length: 24 }, (_, i) => ({
      sessionId: `chat-bulk-${i}`,
      conversationId: `conv-bulk-${i}`,
      agentSlug: 'station',
      projectSlug: 'default',
      projectName: 'Default',
      model: 'model-selected',
      ephemeralMessages: [
        {
          role: 'assistant' as const,
          content: `Bulk chat ${i}`,
          timestamp: Date.parse('2026-07-19T10:00:00Z') + i * 1000,
        },
      ],
    })),
  ]);

  // The shell mock's conversation catalog only knows conv-running/conv-review;
  // without this override the active-chats pruner deletes the bulk sessions on
  // load and the sheet never reaches full height.
  await page.route(/\/agents\/station\/conversations(?:\?.*)?$/, (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            id: 'conv-running',
            title: 'Mobile running task',
            agentSlug: 'station',
          },
          ...Array.from({ length: 24 }, (_, i) => ({
            id: `conv-bulk-${i}`,
            title: `Bulk chat ${i}`,
            agentSlug: 'station',
          })),
        ],
      }),
    ),
  );

  await page.goto('/?dock=open&chat=conv-running');

  const switcher = page.getByRole('button', { name: 'Chats', exact: true });
  await expect(switcher).toBeVisible({ timeout: 15_000 });
  await switcher.click();

  const menu = page.getByRole('region', { name: 'Chats', exact: true });
  await expect(menu).toBeVisible();
  // Restored bulk entries currently use the Station Chat display title.
  // Fullness is what matters: enough rows that the sheet hits max height.
  await expect
    .poll(async () =>
      menu.getByRole('button', { name: /^Station Chat/ }).count(),
    )
    .toBeGreaterThan(15);

  await page.getByRole('button', { name: 'Actions for Chats' }).click();
  const close = page.getByRole('menuitem', {
    name: 'Back to chat',
    exact: true,
  });
  await expect(close).toBeVisible();
  // The real assertion: the Close control must actually receive the tap —
  // Playwright refuses the click if another element (the app toolbar)
  // intercepts the pointer at its position.
  await close.click({ timeout: 5_000 });
  await expect(menu).not.toBeVisible();
});

test('dock drag-passthrough surfaces opt out of native touch panning (#1052)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  await seedActiveChats(page, [
    {
      sessionId: 'chat-running',
      conversationId: 'conv-running',
      agentSlug: 'station',
      projectSlug: 'default',
      projectName: 'Default',
      model: 'model-selected',
      ephemeralMessages: [
        {
          role: 'assistant',
          content: 'Working through the current task.',
          timestamp: Date.parse('2026-07-19T10:00:00Z'),
        },
      ],
    },
  ]);
  await page.goto('/?dock=open&chat=conv-running');

  const identity = page.locator('.chat-dock__mobile-identity');
  await expect(identity).toBeVisible({ timeout: 15_000 });
  // touch-action does not inherit from the header bar; if a passthrough
  // control reverts to `auto`, real devices pointercancel the resize drag the
  // moment the browser claims the pan (scroll / pull-to-refresh).
  await expect
    .poll(() => identity.evaluate((el) => getComputedStyle(el).touchAction))
    .toBe('none');
});

test('keeps primary context controls draggable and navigation actions tap-only (#1052)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  await seedActiveChats(page, [
    {
      sessionId: 'chat-running',
      conversationId: 'conv-running',
      agentSlug: 'station',
      projectSlug: 'default',
      projectName: 'Default',
      model: 'model-selected',
      ephemeralMessages: [
        {
          role: 'assistant',
          content: 'Working through the current task.',
          timestamp: Date.parse('2026-07-19T10:00:00Z'),
        },
      ],
    },
  ]);
  // Maximized so the app toolbar folds away and the header renders its drawer
  // toggle too — otherwise that control never appears in this fixture and the
  // sweep below would silently skip it (isMobileChatFullscreen gates it).
  await page.goto('/?dock=open&maximize=true&chat=conv-running');

  const header = page.getByTestId('chat-dock-mobile-header');
  await expect(header).toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator('.app-toolbar').getByRole('button', { name: 'Toggle menu' }),
  ).toBeVisible();

  await expect(header.locator('.chat-dock__mobile-identity')).toHaveAttribute(
    'data-dock-drag-passthrough',
    '',
  );
  const navigation = header.getByRole('button');
  expect(await navigation.count()).toBeGreaterThanOrEqual(3);
  for (const control of await navigation.all()) {
    await expect(control).toHaveAttribute('data-no-dock-drag', '');
  }
});

async function settleModelPicker(picker: Locator) {
  await expect(picker).toBeVisible();
  await picker.evaluate(async (dialog) => {
    await Promise.allSettled(
      dialog.getAnimations().map((animation) => animation.finished),
    );
  });
}

for (const width of [320, 390, 600]) {
  test(`composer control rail contains its controls at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mockChatShell(page);
    await openComposer(page);
    const composer = page.locator('.chat-input');
    const rail = composer.locator('.chat-controls-row');
    // The reply trigger opens Agent & model directly (#6559): its Agent rail,
    // the selected model and Approvals stay inside the picker at touch size.
    const trigger = composerModelTrigger(
      composer,
      'Agent & model: Claude, Selected Test Model',
    );
    await expect(trigger).toBeVisible();
    await trigger.click();
    const picker = modelPicker(page);
    const controls = [
      picker.getByRole('navigation', { name: 'Agents' }).getByRole('button', {
        name: 'Claude',
        exact: true,
      }),
      picker.getByRole('button', { name: 'Selected Test Model', exact: true }),
      picker.getByRole('button', { name: /^Approval mode:/ }),
    ];
    await settleModelPicker(picker);
    const railBox = (await picker.boundingBox())!;
    for (const control of controls) {
      await expect(control).toBeVisible();
      const box = (await control.boundingBox())!;
      const name = String(await control.getAttribute('aria-label'));
      expect(box.width, name).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box.height, name).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box.x).toBeGreaterThanOrEqual(railBox.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(
        railBox.x + railBox.width + 1,
      );
    }
    await picker.press('Escape');
    await expect(picker).toBeHidden();
    expect(
      await rail.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
  });
}

for (const destination of ['inbox', 'another chat'] as const) {
  test(`a delayed send admission keeps the mobile reader in ${destination}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installMockOrchestrationSse(page);
    await mockChatShell(page);
    const sessionId = 'station:1760000000000';
    const conversationId = 'draft-send-conversation';
    await page.route(
      '**/agents/station/conversations/delegated-review/messages',
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill(
              json({
                success: true,
                data: [
                  {
                    role: 'user',
                    parts: [{ type: 'text', text: 'Review this task.' }],
                  },
                  {
                    role: 'assistant',
                    parts: [
                      { type: 'text', text: 'Delegated review is ready.' },
                    ],
                  },
                ],
              }),
            )
          : rejectUnexpectedFixtureRequest(route),
    );
    await mockRuntimeConversation(page, {
      id: conversationId,
      agentSlug: 'station',
      title: 'Accepted background send',
      provider: 'station-agent',
      model: 'test-model',
      canContinue: true,
      turns: () => [],
    });
    let releaseSend!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const requests: Record<string, unknown>[] = [];
    await page.route(
      `**/api/orchestration/conversations/${encodeURIComponent(sessionId)}/turn-deliveries/*`,
      async (route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        const clientTurnId = new URL(route.request().url()).pathname
          .split('/')
          .at(-1)!;
        expect(clientTurnId).toBe(requests[0]?.clientTurnId);
        const data: TurnDeliveryInspection = {
          outcome: 'received',
          conversationId: sessionId,
          clientTurnId,
        };
        await route.fulfill(json({ success: true, data }));
      },
    );
    await page.route('**/api/orchestration/chat', async (route) => {
      if (route.request().method() !== 'POST')
        return rejectUnexpectedFixtureRequest(route);
      requests.push(route.request().postDataJSON() as Record<string, unknown>);
      await held;
      await route.fulfill(
        json(foregroundMessageReceiptEnvelope({ conversationId })),
      );
    });
    try {
      const originalComposer = await openComposer(page, false, 'station');
      await originalComposer.fill('Send without moving the reader.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => requests.length).toBe(1);
      expect(requests[0]).toMatchObject({
        conversationId: sessionId,
        message: 'Send without moving the reader.',
      });
      await expect(
        page.locator('.message-delivery__glyph[data-glyph="sending"]'),
      ).toBeVisible();
      await page
        .getByRole('region', { name: 'Chat dock', exact: true })
        .getByRole('button', { name: 'Chats', exact: true })
        .click();
      const inbox = page.getByRole('region', { name: 'Chats', exact: true });
      await expect(inbox).toBeVisible();
      if (destination === 'another chat') {
        await inbox
          .getByRole('button', {
            name: /^Worker task · delegated review(?:\s|$)/i,
          })
          .click();
        await expect(inbox).toBeHidden();
        await expect(
          page.getByRole('log', { name: 'Conversation transcript' }),
        ).toContainText('Delegated review is ready.');
        await expect
          .poll(() => new URL(page.url()).searchParams.get('chat'))
          .toBe('delegated-review');
        await closeRunSetup(page);
        await page
          .getByRole('textbox', { name: 'Message', exact: true })
          .fill('Keep this other draft.');
      }
      const readerUrl = page.url();
      releaseSend();
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const chats: {
              sessionId: string;
              conversationId?: string;
              currentSessionId?: string;
            }[] = JSON.parse(sessionStorage.getItem('activeChats') ?? '[]');
            const sent = chats.find((chat) => chat.sessionId === id);
            return {
              conversationId: sent?.conversationId,
              currentSessionId: sent?.currentSessionId,
            };
          }, sessionId),
        )
        .toEqual({ conversationId, currentSessionId: conversationId });
      await expect(page).toHaveURL(readerUrl);
      expect(requests).toHaveLength(1);
      if (destination === 'inbox') {
        await expect(inbox).toBeVisible();
      } else {
        await expect(inbox).toBeHidden();
        await expect(
          page.getByRole('log', { name: 'Conversation transcript' }),
        ).toContainText('Delegated review is ready.');
        await expect(
          page.getByRole('textbox', { name: 'Message', exact: true }),
        ).toHaveValue('Keep this other draft.');
      }
    } finally {
      releaseSend();
    }
  });
}

test('mobile chat link Back restores the source message and draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      if (this.classList.contains('chat-dock__conversation-surface')) {
        const initialLeft = this.getBoundingClientRect().left;
        performance.mark('linked-reader-transition');
        void animation.finished.then(
          () =>
            performance.mark('linked-reader-transition-complete', {
              detail: initialLeft - this.getBoundingClientRect().left,
            }),
          () => {},
        );
      }
      return animation;
    };
  });
  const displacement = () =>
    page.evaluate(() => {
      const entry = performance
        .getEntriesByName('linked-reader-transition-complete')
        .at(-1);
      return entry instanceof PerformanceMark ? entry.detail : null;
    });
  await seedMobileTaskSwitcher(page);
  await installMockOrchestrationSse(page, { generalEvents: true });
  for (const id of ['conv-running', 'conv-review']) {
    const turns = buildLongSessionTurns({
      threadId: id,
      provider: 'codex',
      turnCount: 8,
      replyText: (index) =>
        id === 'conv-running' && index === 5
          ? '[Open review chat](/activity?session=conv-review)'
          : `${id} answer ${index}. ${'More transcript text. '.repeat(18)}`,
    });
    await mockRuntimeConversation(page, {
      id,
      agentSlug: 'station',
      title: 'Station Chat',
      provider: 'codex',
      model: 'model-selected',
      projectSlug: 'default',
      canContinue: true,
      turns: () => turns,
    });
    await page.route(
      `**/api/orchestration/sessions/${id}/event-window?*`,
      (route) =>
        route.request().method() === 'GET'
          ? createLongSessionEventWindowHandler({
              threadId: id,
              provider: 'codex',
              availableTurns: () => turns,
            })(route)
          : rejectUnexpectedFixtureRequest(route),
    );
    await page.route(`**/api/orchestration/sessions/${id}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({
              success: true,
              data: {
                session: {
                  threadId: id,
                  provider: 'codex',
                  model: 'model-selected',
                  assignedAgentSlug: agentId('station'),
                  projectSlug: 'default',
                  status: 'ready',
                  controlMode: 'station-owned',
                  answerability: { answerable: true },
                  isLoaded: true,
                  isPersisted: true,
                  updatedAt: '2026-07-19T10:05:00Z',
                  createdAt: '2026-07-19T10:00:00Z',
                  eventCount: turns.flat().length,
                } satisfies OrchestrationSessionDetail['session'],
                events: turns.flat(),
              },
            }),
          )
        : rejectUnexpectedFixtureRequest(route),
    );
  }

  await page.goto('/?dock=open&maximize=true&chat=conv-running');
  const composer = page.locator('textarea[placeholder*="Write a message"]');
  await composer.fill('Draft in the originating chat');
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  const link = transcript.getByRole('link', { name: 'Open review chat' });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeInViewport();
  const offset = (await link.boundingBox())!.y;
  await link.click();
  await expect(transcript.getByText(/^conv-review answer 7/)).toBeInViewport();
  await expect.poll(displacement).toBeGreaterThan(1);

  await page.goBack();
  await expect.poll(displacement).toBeLessThan(-1);
  await expect(composer).toHaveValue('Draft in the originating chat');
  await expect(link).toBeInViewport();
  await expect
    .poll(async () => {
      const position = await link.boundingBox();
      return position ? Math.abs(position.y - offset) : Infinity;
    })
    .toBeLessThanOrEqual(24);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => performance.clearMarks('linked-reader-transition'));
  await page.goForward();
  await expect(transcript.getByText(/^conv-review answer 7/)).toBeInViewport();
  expect(
    await page.evaluate(
      () => performance.getEntriesByName('linked-reader-transition').length,
    ),
  ).toBe(0);
});

for (const history of [
  'newest window',
  'newest window after a reply completes behind Inbox',
  'newest window after the live session exits',
  'newest window after the live session exits behind Inbox',
  'newest window after the live session exits behind Inbox without the saved row',
  'older virtualized page after the live session exits behind Inbox',
  'older virtualized page',
  'older page replaced by Inbox prefetch',
  'older page interrupted by reply completion',
  'older page after leaving during its first read',
  'older page after covering its first read with Inbox',
  'older page after Back from a pending message link',
  'older page when a linked message arrives behind Inbox',
  'older page after a failed cursor read',
] as const) {
  const liveSessionExits = history.includes('after the live session exits');
  const exitBehindInbox = history.includes('exits behind Inbox');
  const exitWithoutSavedRow = history.endsWith('without the saved row');
  const journey = exitWithoutSavedRow
    ? 'mobile chat shows retained replies in the'
    : liveSessionExits
      ? 'mobile chat keeps the reading row in the'
      : 'switching mobile chats restores the reading row in the';
  test(`${journey} ${history}`, async ({ page }) => {
    const olderPage = !history.startsWith('newest window');
    const replyCompletesBehindInbox =
      history === 'newest window after a reply completes behind Inbox';
    const interrupted =
      history === 'older page interrupted by reply completion';
    const pendingMessageLink =
      history === 'older page after Back from a pending message link';
    const linkArrivesInInbox =
      history === 'older page when a linked message arrives behind Inbox';
    const coverDuringRead =
      history === 'older page after covering its first read with Inbox';
    const leaveDuringRead =
      history === 'older page after leaving during its first read' ||
      coverDuringRead ||
      pendingMessageLink;
    const failedRead = history === 'older page after a failed cursor read';
    const prefetchNewest =
      history === 'older page replaced by Inbox prefetch' ||
      interrupted ||
      leaveDuringRead ||
      failedRead;
    const turnCount = olderPage ? 60 : 30;
    const olderReads: string[] = [];
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (prefetchNewest && !interrupted)
      await page.addInitScript(() => {
        Reflect.deleteProperty(AbortSignal, 'any');
      });
    await seedMobileTaskSwitcher(page);
    await installMockOrchestrationSse(page, { generalEvents: true });
    const summarySourceId = pendingMessageLink
      ? 'turn-1-started:user'
      : linkArrivesInInbox
        ? 'turn-34-started:user'
        : 'turn-54-started:user';
    if (
      history === 'older virtualized page' ||
      pendingMessageLink ||
      linkArrivesInInbox
    ) {
      const sourceRange = {
        fromMessageId: summarySourceId,
        throughMessageId: summarySourceId,
        messageCount: 1,
      };
      await page.route(
        '**/agents/station/conversations/conv-running/summary',
        (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                version: 2,
                text: 'Summary of the Running conversation',
                overview: 'Summary of the Running conversation',
                goals: [],
                constraints: [],
                progress: [],
                nextSteps: [],
                reportedCompletion: [],
                relatedEvidenceRefs: [],
                verificationRefs: [],
                model: 'model-selected',
                generatedAt: '2026-07-19T10:05:00.000Z',
                sourceRange,
                sourceRanges: [sourceRange],
                sourceRevision: 'running-summary-history',
                sourceMessageCount: turnCount * 2,
                partialMessageIncluded: false,
                contextBoundaryCount: 0,
                contextBoundaries: [],
                generationUsage: { state: 'unknown' },
                stale: false,
              },
            },
          }),
      );
    }
    const completionTurn = buildLongSessionTurns({
      threadId: 'conv-running',
      provider: 'codex',
      turnCount: 1,
      baseTimestamp: '2026-07-19T10:06:00.000Z',
      promptText: () => 'Question sent while reading another chat',
      replyText: () => 'Reply completed during reopen',
    })[0]!.map((event) => ({
      ...event,
      eventId: `${event.eventId}-during-reopen`,
      turnId: 'turn-during-reopen',
    }));
    let replyPersisted = false;
    let runningTurns: ReturnType<typeof buildLongSessionTurns> = [];
    for (const [id, label] of [
      ['conv-running', 'Running'],
      ['conv-review', 'Review'],
    ] as const) {
      const turns = buildLongSessionTurns({
        threadId: id,
        provider: 'codex',
        turnCount,
        replyText: (index) =>
          `${label} answer ${index}. ${'The recorded answer explains how the work arrived at this result. '.repeat(8)}`,
      });
      if (id === 'conv-running') runningTurns = turns;
      await mockRuntimeConversation(page, {
        id,
        agentSlug: 'station',
        title: 'Station Chat',
        provider: 'codex',
        model: 'model-selected',
        projectSlug: 'default',
        canContinue: true,
        turns: () =>
          id === 'conv-running' && replyPersisted
            ? [...turns, completionTurn]
            : turns,
        onWindow: (url) => {
          if (id === 'conv-running' && new URL(url).searchParams.has('cursor'))
            olderReads.push(url);
        },
      });
    }

    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    const position = (stableFrames = 0) =>
      transcript.evaluate(async (element, frameCount) => {
        const read = () => {
          const bounds = element.getBoundingClientRect();
          const firstVisible = [
            ...element.querySelectorAll<HTMLElement>('[data-chat-message-key]'),
          ].find((row) => {
            const rect = row.getBoundingClientRect();
            return rect.bottom > bounds.top && rect.top < bounds.bottom;
          });
          return {
            row: firstVisible?.dataset.chatMessageKey,
            offset: firstVisible
              ? firstVisible.getBoundingClientRect().top - bounds.top
              : null,
            distance:
              element.scrollHeight - element.clientHeight - element.scrollTop,
          };
        };
        const initial = read();
        for (let frame = 0; frame < frameCount; frame += 1) {
          await new Promise<number>((resolve) =>
            requestAnimationFrame(resolve),
          );
          const current = read();
          if (
            current.row !== initial.row ||
            current.offset !== initial.offset ||
            current.distance !== initial.distance
          ) {
            return { ...current, stable: false };
          }
        }
        return { ...initial, stable: true };
      }, stableFrames);
    const chatRow = (state: string) =>
      page
        .getByRole('region', { name: 'Chats', exact: true })
        .getByRole('button', { name: /^Station Chat.*Default/i })
        .filter({ hasText: state });
    const chooseChat = async (state: string, id: string) => {
      await chatRow(state).click();
      await page.waitForURL((url) => url.searchParams.get('chat') === id);
    };
    const openChatSwitcher = () =>
      page.getByRole('button', { name: 'Chats', exact: true }).click();
    const selectChat = async (state: string, id: string, label: string) => {
      await openChatSwitcher();
      await chooseChat(state, id);
      await expect(
        transcript.getByText(new RegExp(`^${label} answer \\d+\\.`)).first(),
      ).toBeAttached();
    };

    await page.goto('/?dock=open&maximize=true&chat=conv-running');
    const lastAnswer = (label: string) =>
      transcript.getByText(new RegExp(`^${label} answer ${turnCount - 1}\\.`));
    await expect(lastAnswer('Running')).toBeVisible();
    if (liveSessionExits) {
      for (const event of runningTurns
        .slice(exitWithoutSavedRow ? -1 : -10)
        .flat()) {
        await emitMockOrchestrationEvent(page, 'orchestration:event', {
          event,
        });
      }
      await expect(lastAnswer('Running')).toBeVisible();
    }
    await expect
      .poll(async () => (await position()).distance)
      .toBeLessThanOrEqual(32);
    const tail = await position();
    if (linkArrivesInInbox) {
      const cursorRead =
        /\/conversations\/conv-running\/event-window\?.*\bcursor=/;
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(
        cursorRead,
        async (route) => {
          await released;
          await route.fallback();
        },
        { times: 1 },
      );
      const linked = transcript.getByText('Transcript fixture 34: prompt.', {
        exact: true,
      });
      try {
        const response = page.waitForResponse((reply) =>
          cursorRead.test(reply.url()),
        );
        const earlier = transcript.getByRole('button', {
          name: 'Earlier messages',
        });
        await earlier.evaluate((button) =>
          button.focus({ preventScroll: true }),
        );
        await page.keyboard.press('Enter');
        await expect(
          transcript.getByRole('button', { name: 'Loading earlier messages…' }),
        ).toBeAttached();
        await page
          .getByRole('link', {
            name: `Messages ${summarySourceId} through ${summarySourceId}`,
          })
          .click();
        await expect(page).toHaveURL(/chat=conv-running.*#station-message=/);
        await expect(linked).toHaveCount(0);
        await openChatSwitcher();
        await expect(transcript).toBeHidden();
        await expect(page).toHaveURL(/#station-message=/);
        release();
        expect((await response).ok()).toBe(true);
        await expect(
          page.getByTestId('virtualized-transcript-spacer'),
        ).toBeAttached();
        await page.getByRole('button', { name: 'Actions for Chats' }).click();
        await page.getByRole('menuitem', { name: 'Back to chat' }).click();
        await expect(page).toHaveURL(/chat=conv-running.*#station-message=/);
        await expect(linked).toBeInViewport();
        await expect
          .poll(async () => {
            const current = await position(8);
            return (
              current.stable && Boolean(current.row) && current.row !== tail.row
            );
          })
          .toBe(true);
        await expect(linked).toBeInViewport();
      } finally {
        release();
      }
      return;
    }
    if (olderPage) {
      const earlier = transcript.getByRole('button', {
        name: 'Earlier messages',
      });
      await expect(earlier).toBeAttached();
      await earlier.evaluate((button) => button.focus({ preventScroll: true }));
      await page.keyboard.press('Enter');
      await expect.poll(() => olderReads.length).toBe(1);
      await expect(
        page.getByTestId('virtualized-transcript-spacer'),
      ).toBeAttached();
    }
    await transcript.hover();
    await page.mouse.wheel(0, olderPage && !liveSessionExits ? -4_300 : -520);
    await expect
      .poll(async () => (await position()).distance)
      .toBeGreaterThan(350);
    if (olderPage && !liveSessionExits) {
      await expect
        .poll(async () => (await position()).row)
        .toMatch(/turn-(?:3[2-9]|4\d)-/);
    }
    let saved = tail;
    await expect
      .poll(async () => {
        saved = await position(8);
        return saved.stable && Boolean(saved.row) && saved.row !== tail.row;
      })
      .toBe(true);
    if (liveSessionExits) {
      const reading = transcript.getByText(
        new RegExp(`^Running answer ${turnCount - 2}\\.`),
      );
      await expect(reading).toBeInViewport();
      const topBeforeExit = (await reading.boundingBox())!.y;
      const expectSameReadingOffset = async () => {
        await expect
          .poll(async () => {
            const current = await position(8);
            const bounds = await reading.boundingBox();
            return current.stable && bounds
              ? Math.abs(bounds.y - topBeforeExit)
              : Infinity;
          })
          .toBeLessThanOrEqual(32);
        await expect(reading).toBeInViewport();
      };
      const earlier = transcript.getByRole('button', {
        name: 'Earlier messages',
      });
      await expect(earlier).toBeAttached();
      if (olderPage) {
        await selectChat('Needs you', 'conv-review', 'Review');
        await selectChat('Working', 'conv-running', 'Running');
        await expect(
          page.getByTestId('virtualized-transcript-spacer'),
        ).toBeAttached();
        await expect(reading).toBeInViewport();
      }
      const readsBeforeExit = olderReads.length;
      const readingRowTop = await reading.evaluate(
        (node) =>
          node
            .closest('.chat-message-anchor[data-chat-message-key]')
            ?.getBoundingClientRect().top,
      );
      if (exitBehindInbox) {
        await openChatSwitcher();
        await expect(transcript).toBeHidden();
      }
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          method: 'session.exited',
          provider: 'codex',
          threadId: 'conv-running',
          createdAt: '2026-07-19T10:06:00.000Z',
          exitCode: 0,
        },
      });
      await expect(earlier).toHaveCount(0);
      if (exitBehindInbox) {
        // The Inbox hides the transcript, so the reload is awaited there.
        const covered = page.getByRole('log', {
          name: 'Conversation transcript',
          includeHidden: true,
        });
        await expect(
          covered.getByRole('button', {
            name: 'Earlier messages',
            includeHidden: true,
          }),
        ).toHaveCount(0);
        // Every frame that shows the reader again has the reading row where
        // it was, not only the frame a settled read lands on. The reload
        // gave it a new row, so its key is read from the reloaded rows.
        const painted = exitWithoutSavedRow
          ? undefined
          : await recordPaintedRowTops(
              page,
              await transcriptRowKey(
                covered.getByText(
                  new RegExp(`^Running answer ${turnCount - 2}\\.`),
                ),
              ),
            );
        await page.getByRole('button', { name: 'Actions for Chats' }).click();
        await page.getByRole('menuitem', { name: 'Back to chat' }).click();
        if (painted) {
          const shown = (await painted.stop()).filter(
            (top): top is number => top !== null,
          );
          expect(
            Math.max(...shown.map((top) => Math.abs(top - readingRowTop!))),
            `reading row top per frame: ${shown.join(', ')}; before ${readingRowTop}`,
          ).toBeLessThanOrEqual(2);
        }
      }
      await expect(lastAnswer('Running')).toBeAttached();
      expect(olderReads).toHaveLength(readsBeforeExit);
      if (exitWithoutSavedRow) {
        await expect(lastAnswer('Running')).toBeInViewport();
        await expect(reading).toHaveCount(0);
        return;
      }
      await expectSameReadingOffset();
      if (olderPage) {
        await expect(
          page.getByTestId('virtualized-transcript-spacer'),
        ).toHaveCount(0);
        await selectChat('Needs you', 'conv-review', 'Review');
        await selectChat('Working', 'conv-running', 'Running');
        await expectSameReadingOffset();
      }
      return;
    }
    await openChatSwitcher();

    if (replyCompletesBehindInbox) {
      await expect(transcript).toBeHidden();
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: completionTurn[0],
      });
      replyPersisted = true;
      const refreshed = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname ===
            '/api/orchestration/conversations/conv-running/event-window' &&
          !url.searchParams.has('cursor')
        );
      });
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: completionTurn[1],
      });
      const response = await refreshed;
      expect(response.ok()).toBe(true);
      expect(await response.finished()).toBeNull();
      await expect(
        page
          .getByRole('region', { name: 'Chat dock' })
          .getByText('Reply completed during reopen', { exact: true }),
      ).toBeAttached();
    }
    await chooseChat('Needs you', 'conv-review');
    await expect(lastAnswer('Review')).toBeVisible();
    await expect
      .poll(async () => (await position()).distance)
      .toBeLessThanOrEqual(32);
    let reviewPosition: Awaited<ReturnType<typeof position>> | undefined;
    if (history === 'older virtualized page') {
      await transcript.hover();
      await page.mouse.wheel(0, -760);
      await expect
        .poll(async () => {
          const current = await position(8);
          if (!current.stable || !current.row || current.distance < 350)
            return false;
          reviewPosition = current;
          return true;
        })
        .toBe(true);
    }
    const readsBeforeReopen = olderReads.length;
    if (prefetchNewest) {
      const now = await page.evaluate(() => Date.now());
      await page.clock.setFixedTime(now + 60_000);
      await openChatSwitcher();
      const prefetched = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname ===
            '/api/orchestration/conversations/conv-running/event-window' &&
          url.searchParams.get('turnLimit') === '10' &&
          !url.searchParams.has('cursor')
        );
      });
      await chatRow('Working').hover();
      const response = await prefetched;
      expect(response.ok()).toBe(true);
      expect(await response.finished()).toBeNull();
      const cursorRead =
        /\/conversations\/conv-running\/event-window\?.*\bcursor=/;
      if (failedRead) {
        await page.route(
          cursorRead,
          (route) => route.fulfill({ status: 503 }),
          {
            times: 1,
          },
        );
        const failed = page.waitForResponse((reply) =>
          cursorRead.test(reply.url()),
        );
        await chooseChat('Working', 'conv-running');
        expect((await failed).status()).toBe(503);
        await expect(lastAnswer('Running')).toBeVisible();
        await transcript.click();
        await expect
          .poll(async () => (await position()).distance)
          .toBeLessThanOrEqual(32);
        await selectChat('Needs you', 'conv-review', 'Review');
        await openChatSwitcher();
        await chooseChat('Working', 'conv-running');
      } else if (leaveDuringRead) {
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(
          cursorRead,
          async (route) => {
            await released;
            await route.abort();
          },
          { times: 1 },
        );
        try {
          const pending = page.waitForRequest((request) =>
            cursorRead.test(request.url()),
          );
          await chooseChat('Working', 'conv-running');
          const outgoing = await pending;
          const canceled = page.waitForEvent('requestfailed', {
            predicate: (request) => request === outgoing,
          });
          if (pendingMessageLink) {
            await page
              .getByRole('link', {
                name: `Messages ${summarySourceId} through ${summarySourceId}`,
              })
              .click();
            await expect(page).toHaveURL(
              /chat=conv-running.*#station-message=/,
            );
            await expect(
              transcript.getByText(/^Running answer 1\./),
            ).toHaveCount(0);
            await page.goBack();
            await expect(
              page.getByRole('region', { name: 'Chats', exact: true }),
            ).toBeVisible();
            expect(new URL(page.url()).searchParams.get('chat')).toBeNull();
          } else if (coverDuringRead) {
            await openChatSwitcher();
            await expect(transcript).toBeHidden();
          } else {
            await selectChat('Needs you', 'conv-review', 'Review');
            expect(new URL(page.url()).searchParams.get('chat')).toBe(
              'conv-review',
            );
          }
          expect((await canceled).failure()?.errorText).toBe(
            'net::ERR_ABORTED',
          );
        } finally {
          release();
        }
        if (coverDuringRead) {
          await page.getByRole('button', { name: 'Actions for Chats' }).click();
          await page.getByRole('menuitem', { name: 'Back to chat' }).click();
        } else {
          if (!pendingMessageLink) await openChatSwitcher();
          await chooseChat('Working', 'conv-running');
        }
      } else if (interrupted) {
        let markHeld!: () => void;
        const held = new Promise<void>((resolve) => {
          markHeld = resolve;
        });
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(
          cursorRead,
          async (route) => {
            markHeld();
            await released;
            await route.abort();
          },
          { times: 1 },
        );
        try {
          await chooseChat('Working', 'conv-running');
          await held;
          await emitMockOrchestrationEvent(page, 'orchestration:event', {
            event: completionTurn[0],
          });
          replyPersisted = true;
          const refreshed = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              url.pathname ===
                '/api/orchestration/conversations/conv-running/event-window' &&
              !url.searchParams.has('cursor')
            );
          });
          await emitMockOrchestrationEvent(page, 'orchestration:event', {
            event: completionTurn[1],
          });
          expect((await refreshed).ok()).toBe(true);
        } finally {
          release();
        }
      } else {
        await chooseChat('Working', 'conv-running');
      }
    } else {
      await selectChat('Working', 'conv-running', 'Running');
    }
    await expect
      .poll(
        async () => {
          const returned = await position(pendingMessageLink ? 8 : 0);
          return {
            row: returned.row,
            offsetError:
              returned.offset !== null && saved.offset !== null
                ? Math.round(Math.abs(returned.offset - saved.offset) * 10) / 10
                : null,
            aligned:
              returned.stable &&
              returned.offset !== null &&
              saved.offset !== null &&
              Math.abs(returned.offset - saved.offset) <= 2,
          };
        },
        {
          message: `Expected to return to ${saved.row} at ${saved.offset}px`,
        },
      )
      .toMatchObject({ row: saved.row, aligned: true });
    expect(olderReads).toHaveLength(readsBeforeReopen + Number(prefetchNewest));
    if (pendingMessageLink) {
      await transcript.hover();
      await page.mouse.wheel(0, 640);
      let moved = saved;
      await expect
        .poll(
          async () => {
            moved = await position(8);
            return {
              rowChanged: Boolean(moved.row) && moved.row !== saved.row,
              movedTowardTail: saved.distance - moved.distance > 200,
              stable: moved.stable,
            };
          },
          { message: `Expected the first scroll to move past ${saved.row}` },
        )
        .toEqual({ rowChanged: true, movedTowardTail: true, stable: true });
      await page
        .getByRole('link', {
          name: `Messages ${summarySourceId} through ${summarySourceId}`,
        })
        .click();
      await expect(page).toHaveURL(/chat=conv-running.*#station-message=/);
      await expect(transcript.getByText(/^Running answer 1\./)).toHaveCount(0);
      await page.goBack();
      await expect(
        page.getByRole('region', { name: 'Chats', exact: true }),
      ).toBeVisible();
      await chooseChat('Working', 'conv-running');
      await expect
        .poll(async () => {
          const returned = await position(8);
          return {
            row: returned.row,
            aligned:
              returned.stable &&
              returned.offset !== null &&
              moved.offset !== null &&
              Math.abs(returned.offset - moved.offset) <= 2,
          };
        })
        .toEqual({ row: moved.row, aligned: true });
    }
    if (history === 'older virtualized page') {
      const linked = transcript.getByText('Transcript fixture 54: prompt.', {
        exact: true,
      });
      const summaryLink = page.getByRole('link', {
        name: `Messages ${summarySourceId} through ${summarySourceId}`,
      });
      await expect(linked).toHaveCount(0);
      await summaryLink.dblclick({ delay: 16 });
      await expect(page).toHaveURL(/chat=conv-running.*#station-message=/);
      await expect(linked).toBeInViewport();
      let linkedPosition = saved;
      await expect
        .poll(async () => {
          linkedPosition = await position(8);
          return linkedPosition.stable && linkedPosition.row !== saved.row;
        })
        .toBe(true);
      await selectChat('Needs you', 'conv-review', 'Review');
      await openChatSwitcher();
      await chooseChat('Working', 'conv-running');
      await expect(linked).toBeInViewport();
      await summaryLink.click();
      await openChatSwitcher();
      await page.getByRole('button', { name: 'Actions for Chats' }).click();
      await page
        .getByRole('menuitem', { name: 'Back to chat', exact: true })
        .click();
      await expect(page).toHaveURL(/chat=conv-running.*#station-message=/);
      await expect(linked).toBeInViewport();
      await expect
        .poll(async () => {
          const current = await position(8);
          return (
            current.stable &&
            current.row === linkedPosition.row &&
            current.offset !== null &&
            linkedPosition.offset !== null &&
            Math.abs(current.offset - linkedPosition.offset) <= 2
          );
        })
        .toBe(true);
      await page.goBack();
      await expect(
        page.getByRole('region', { name: 'Chats', exact: true }),
      ).toBeVisible();
      expect(new URL(page.url()).searchParams.get('chat')).toBeNull();
      await chooseChat('Working', 'conv-running');
      const expectLinkedPosition = async () => {
        await expect(linked).toBeInViewport();
        await expect
          .poll(async () => {
            const current = await position(8);
            return {
              row: current.row,
              aligned:
                current.stable &&
                current.offset !== null &&
                linkedPosition.offset !== null &&
                Math.abs(current.offset - linkedPosition.offset) <= 2,
            };
          })
          .toEqual({ row: linkedPosition.row, aligned: true });
      };
      await expectLinkedPosition();
      await summaryLink.click();
      await expect(page).toHaveURL(/chat=conv-running.*#station-message=/);
      await expectLinkedPosition();
      await selectChat('Needs you', 'conv-review', 'Review');
      expect(reviewPosition).toBeDefined();
      await expect
        .poll(async () => {
          const current = await position(8);
          return {
            row: current.row,
            aligned:
              current.stable &&
              current.offset !== null &&
              reviewPosition?.offset != null &&
              Math.abs(current.offset - reviewPosition.offset) <= 2,
          };
        })
        .toEqual({ row: reviewPosition?.row, aligned: true });
      expect(new URL(page.url()).hash).toBe('');
      await selectChat('Working', 'conv-running', 'Running');
      await expectLinkedPosition();
    }
    await page.getByRole('button', { name: 'Scroll to bottom' }).click();
    if (interrupted)
      await expect(
        transcript.getByText('Reply completed during reopen'),
      ).toBeVisible();
    await expect(lastAnswer('Running')).toBeVisible();
    await expect
      .poll(async () => (await position()).distance)
      .toBeLessThanOrEqual(32);
    const readsBeforePinnedOpen = olderReads.length;
    await selectChat('Needs you', 'conv-review', 'Review');
    await selectChat('Working', 'conv-running', 'Running');
    await expect(lastAnswer('Running')).toBeVisible();
    await expect
      .poll(async () => (await position()).distance)
      .toBeLessThanOrEqual(32);
    expect(olderReads).toHaveLength(readsBeforePinnedOpen);
  });
}

if (process.env.STATION_JOURNEY_PROFILE_DIR) {
  test('profiles reply typing during five simultaneous streams', async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    await mockStationChatShell(page);
    await mockMobileReadContracts(
      page,
      new Set([...mobileFixtureConversations, ...replayThreads]),
    );
    await profileFiveStreams(page, info);
  });
}

test('profiles switching between authoritative conversations', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installJourneyProfile(page);
  await seedMobileTaskSwitcher(page);
  await installMockOrchestrationSse(page, { generalEvents: true });
  await page.goto('/?dock=open&chat=conv-running');
  const switcher = page.getByRole('button', { name: 'Chats', exact: true });
  const menu = page.getByRole('region', { name: 'Chats', exact: true });
  const textarea = page.locator('textarea[placeholder*="Write a message"]');
  await expect(switcher).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const chats: { conversationId?: string; currentSessionId?: string }[] =
          JSON.parse(sessionStorage.getItem('activeChats') ?? '[]');
        return chats.find((chat) => chat.conversationId === 'conv-running')
          ?.currentSessionId;
      }),
    )
    .toBe('conv-running');
  await expect(textarea).toBeEnabled();
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Working through the current task.');
  await waitForMockOrchestrationSse(page);
  const recoveryStatus = page.locator(
    '[data-chat-status-pill="reconnecting"], [data-chat-status-pill="catching-up"], [data-chat-status-pill="blocked"], [data-chat-status-pill="restored"]',
  );
  await emitMockOrchestrationEvent(page, 'ping', undefined);
  await expect(
    page.locator('[data-chat-status-pill="catching-up"]'),
  ).toBeVisible();
  await emitMockOrchestrationEvent(page, 'orchestration:caughtUp', {});
  await expect(recoveryStatus).toHaveCount(0);
  await profileJourney(
    page,
    testInfo,
    'conversation-switch',
    { conversations: 2, caughtUpMarkers: 1, keepaliveFrames: 1 },
    async () => {
      for (const state of ['Needs you', 'Working', 'Needs you']) {
        await switcher.click();
        await menu
          .getByRole('button', { name: /^Station Chat.*Default/i })
          .filter({ hasText: state })
          .click();
        await expect(menu).toBeHidden();
        await expect
          .poll(() => new URL(page.url()).searchParams.get('chat'))
          .toBe(state === 'Working' ? 'conv-running' : 'conv-review');
        await expect(
          page.getByRole('log', { name: 'Conversation transcript' }),
        ).toContainText(
          state === 'Working'
            ? 'Working through the current task.'
            : 'Review needed before continuing.',
        );
        await expect(recoveryStatus).toHaveCount(0);
        if (state === 'Needs you') {
          await expect(textarea).toBeEnabled();
          await closeRunSetup(page);
          await textarea.fill('profile draft');
        }
      }
      await expect(textarea).toHaveValue('profile draft');
      await expect
        .poll(() => new URL(page.url()).searchParams.get('chat'))
        .toBe('conv-review');
      await expect(recoveryStatus).toHaveCount(0);
    },
  );
});

for (const savedFirst of [true, false]) {
  test(`two open tabs keep the saved prompt and the other chat's draft after reload (saved first: ${savedFirst})`, async ({
    page,
  }) => {
    const other = await page.context().newPage();
    const sends: string[] = [];
    try {
      for (const tab of [page, other]) {
        await tab.setViewportSize({ width: 1440, height: 844 });
        await mockChatShell(tab);
        await tab.route('**/api/orchestration/chat{,/background}', (route) => {
          sends.push(route.request().method());
          return rejectUnexpectedFixtureRequest(route);
        });
      }
      const first = await openComposer(page, false, 'station');
      const second = await openComposer(other, false, 'claude');
      const stored = (tab: Page, agent: string) =>
        tab.evaluate((id) => {
          const drafts = JSON.parse(
            localStorage.getItem('station:chat-drafts:v1') ?? '{}',
          );
          return drafts.sessions?.[id]?.text;
        }, `${agent}:1760000000000`);
      // Finish the first tab's automatic write before testing either order.
      await first.fill('Review the design');
      await expect
        .poll(() => stored(page, 'station'))
        .toBe('Review the design');
      const trigger = page.getByRole('button', { name: 'Drafts', exact: true });
      const dialog = page.getByRole('dialog', { name: 'Saved drafts' });
      const saved = dialog.getByRole('button', { name: /Project prompt/ });
      const image = page.getByRole('button', { name: 'Preview diagram.png' });
      const save = async () => {
        await page.locator('#chat-dock .attachment-input').setInputFiles({
          name: 'diagram.png',
          mimeType: 'image/png',
          buffer: PNG.sync.write(new PNG({ width: 2, height: 2 })),
        });
        await expect(image).toBeVisible();
        await trigger.click();
        await dialog
          .getByRole('textbox', { name: /Draft name/ })
          .fill('Project prompt');
        await dialog
          .getByRole('button', { name: 'Save current prompt' })
          .click();
        await expect(saved).toHaveCount(1);
        await dialog
          .getByRole('button', { name: 'Close saved drafts' })
          .click();
      };
      if (savedFirst) await save();
      await second.fill('Explain the chart');
      await expect
        .poll(() => stored(other, 'claude'))
        .toBe('Explain the chart');
      if (!savedFirst) {
        const otherTrigger = other.getByRole('button', {
          name: 'Drafts',
          exact: true,
        });
        const otherDialog = other.getByRole('dialog', { name: 'Saved drafts' });
        const close = otherDialog.getByRole('button', {
          name: 'Close saved drafts',
        });
        await otherTrigger.press('Enter');
        await expect(
          otherDialog.getByText('Save prompts for later'),
        ).toBeVisible();
        await close.click();
        await save();
        await otherTrigger.press('Enter');
        await expect(otherDialog).toBeVisible();
        await expect
          .soft(otherDialog.getByRole('button', { name: /Project prompt/ }))
          .toBeVisible();
        await other.keyboard.press('Escape');
        await expect(otherDialog).toBeHidden();
        await expect(second).toHaveValue('Explain the chart');
      }
      await page.getByRole('button', { name: 'Remove diagram.png' }).click();
      await expect(image).toHaveCount(0);

      // openComposer seeds an empty active chat on each reload. Neither tab
      // can recover from its old textarea or sessionStorage.
      await Promise.all([page.reload(), other.reload()]);
      await expect(second).toBeEditable();
      await expect.soft(second).toHaveValue('Explain the chart');
      expect.soft(await stored(other, 'claude')).toBe('Explain the chart');
      await expect(first).toBeEditable();
      expect.soft(await stored(page, 'station')).toBe('Review the design');
      await expect(image).toHaveCount(0);
      await first.fill('Replace this message');
      await trigger.click();
      await expect(saved).toHaveCount(1);
      await saved.click();
      await expect(first).toHaveValue('Review the design');
      await expect(image).toBeVisible();
      // Both tabs loaded the second draft. A newer write to the first chat
      // must not restore the second chat's explicitly discarded message.
      await second.fill('');
      await expect.poll(() => stored(other, 'claude')).toBeUndefined();
      await first.fill('New work after clearing the other chat');
      await expect
        .poll(() => stored(page, 'station'))
        .toBe('New work after clearing the other chat');
      await other.reload();
      await expect(second).toBeEditable();
      await expect(second).toHaveValue('');
      expect(await stored(other, 'claude')).toBeUndefined();
      expect(sends).toEqual([]);
    } finally {
      await other.close();
    }
  });
}

for (const width of [390, 1440]) {
  test.describe(`Saved drafts at ${width}px`, () => {
    const phone = width === 390;
    test.use({ viewport: { width, height: 844 }, hasTouch: phone });

    test('retry a refused image save and restore one complete prompt after reload', async ({
      page,
    }, testInfo) => {
      await mockChatShell(page);
      const sends: string[] = [];
      await page.route('**/api/orchestration/chat{,/background}', (route) => {
        sends.push(route.request().method());
        return rejectUnexpectedFixtureRequest(route);
      });
      const textarea = await openComposer(page, false, 'station');
      const openDrafts = async () => {
        if (phone) {
          await page
            .getByRole('button', { name: 'Composer actions', exact: true })
            .tap();
          await page
            .getByRole('menuitem', { name: 'Saved drafts', exact: true })
            .tap();
        } else {
          await page
            .getByRole('button', { name: 'Drafts', exact: true })
            .press('Enter');
        }
      };
      await textarea.fill('Explain the diagram');
      await page.locator('#chat-dock .attachment-input').setInputFiles({
        name: 'diagram.png',
        mimeType: 'image/png',
        buffer: PNG.sync.write(new PNG({ width: 2, height: 2 })),
      });
      const image = page.getByRole('button', { name: 'Preview diagram.png' });
      await expect(image).toBeVisible();
      await openDrafts();
      const dialog = page.getByRole('dialog', { name: 'Saved drafts' });
      const name = dialog.getByRole('textbox', { name: /Draft name/ });
      const save = dialog.getByRole('button', { name: 'Save current prompt' });
      const saved = dialog.getByRole('button', { name: /Design review/ });
      await name.fill('Design review');
      // Refuse only the first write containing the image. A text-only
      // partial write would appear to succeed and leave a duplicate on retry.
      await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (
            key === 'station:chat-drafts:v1' &&
            value.includes('diagram.png')
          ) {
            Storage.prototype.setItem = write;
            throw new DOMException('Storage full', 'QuotaExceededError');
          }
          write.call(this, key, value);
        };
      });
      const submit = () => (phone ? save.tap() : save.press('Enter'));
      await submit();
      const status = dialog.getByRole('status').filter({ hasText: /Draft/ });
      await expect(status).toBeVisible();
      const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
      if (directory) {
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme });
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            colorScheme,
          );
          const file = `draft-save-${width}-${colorScheme}.png`;
          await page.screenshot({
            path: testInfo.outputPath(file),
            animations: 'disabled',
          });
          await copyFile(testInfo.outputPath(file), join(directory, file));
        }
      }
      await expect(status).toContainText('Draft not saved');
      await expect(saved).toHaveCount(0);
      await expect(name).toHaveValue('Design review');
      await expect(save).toBeEnabled();
      await expect(textarea).toHaveValue('Explain the diagram');
      await submit();
      await expect(status).toContainText('Draft saved');
      await expect(saved).toHaveCount(1);
      await dialog.getByRole('button', { name: 'Close saved drafts' }).click();
      await expect(image).toBeVisible();
      await page.getByRole('button', { name: 'Remove diagram.png' }).click();
      await textarea.fill('Another message');
      await page.reload();
      await expect(textarea).toBeEditable();
      await expect(image).toHaveCount(0);
      await textarea.fill('Replace this text');
      await openDrafts();
      await expect(saved).toHaveCount(1);
      await saved.click();
      await expect(textarea).toHaveValue('Explain the diagram');
      await expect(image).toBeVisible();
      expect(sends).toEqual([]);
    });
  });
}

for (const width of [320, 390, 1280]) {
  for (const theme of ['dark', 'light']) {
    test(`value-only composer selectors at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await mockChatShell(page);
      const textarea = await openComposer(page);
      await page.evaluate(
        (theme) => document.documentElement.setAttribute('data-theme', theme),
        theme,
      );
      await closeRunSetup(page);
      await textarea.fill('Ask a question or describe a task…');
      await expect(
        page.getByRole('button', { name: 'Send', exact: true }),
      ).toBeEnabled();
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await expect(send).toHaveCSS('opacity', '1');
      expect((await backgroundPaint(send)).alpha).toBe(1);
      await expect.poll(() => contrastRatio(send)).toBeGreaterThanOrEqual(4.5);
      // Phones reach the draft actions from the bar's leading `+`, beside
      // the draft (#6559); wider composers keep Drafts below it.
      const drafts =
        width < 768
          ? page
              .locator('.chat-input__capsule')
              .getByRole('button', { name: 'Composer actions', exact: true })
          : page
              .locator('.chat-controls-row')
              .getByRole('button', { name: 'Drafts', exact: true });
      const inputBox = (await textarea.boundingBox())!;
      const draftsBox = (await drafts.boundingBox())!;
      if (width < 768)
        expect(draftsBox.x + draftsBox.width).toBeLessThanOrEqual(
          inputBox.x + 1,
        );
      else
        expect(draftsBox.y).toBeGreaterThanOrEqual(
          inputBox.y + inputBox.height,
        );

      const activeComposer = textarea.locator(
        'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " chat-input ")][1]',
      );
      const model = composerModelTrigger(
        activeComposer,
        'Agent & model: Claude, Selected Test Model',
      );
      await expect(model.locator('.agent-model-trigger__model')).toHaveText(
        'Selected Test Model',
      );
      await expect(model).toHaveAccessibleDescription(/agent default/i);
      await model.click();
      const picker = modelPicker(page);
      await settleModelPicker(picker);
      const bounds = (await picker.boundingBox())!;
      const agent = picker.getByRole('button', { name: 'Claude', exact: true });
      const selected = picker.getByRole('button', {
        name: 'Selected Test Model',
        exact: true,
      });
      await expect(selected).toHaveAttribute('aria-current', 'true');
      for (const control of [agent, selected]) {
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(
          width < 769 ? MIN_TOUCH_TARGET_PX : 32,
        );
        expect(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect(box.x + box.width).toBeLessThanOrEqual(
          bounds.x + bounds.width + 1,
        );
        expect(await contrastRatio(control)).toBeGreaterThanOrEqual(4.5);
      }
      await picker.press('Escape');
      if (width < 768) await drafts.click();
      const clear = page.getByRole(width < 768 ? 'menuitem' : 'button', {
        name: 'Clear message',
        exact: true,
      });
      await expect(clear).toBeVisible();
      if (width === 1280) {
        const clearBox = (await clear.boundingBox())!;
        const sendBox = (await send.boundingBox())!;
        expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(sendBox.x);
        expect(
          Math.min(clearBox.y + clearBox.height, sendBox.y + sendBox.height) -
            Math.max(clearBox.y, sendBox.y),
        ).toBeGreaterThan(0);
      }
      if (width < 768) await page.keyboard.press('Escape');
      await textarea.focus();
      await expect(textarea).toHaveCSS('outline-style', 'none');
      const capsule = page.locator('.chat-input__capsule');
      await expect(capsule).toHaveCSS('outline-style', 'solid');
      await expect(capsule).toHaveCSS('outline-width', '2px');
      await page.locator('.chat-input').screenshot({
        path: testInfo.outputPath(`composer-${width}-${theme}.png`),
      });
      await model.click();
      await expect(picker).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      // A pointer-opened picker returns focus to the draft that was active.
      await expect(textarea).toBeFocused();
      await model.focus();
      await model.press('Enter');
      await expect(picker).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      await expect(model).toBeFocused();
      expect(
        await model.evaluate((element) =>
          Number.parseFloat(getComputedStyle(element).outlineWidth),
        ),
      ).toBeGreaterThanOrEqual(2);

      await closeRunSetup(page);
      await drafts.click();
      if (width < 768)
        await page
          .getByRole('menuitem', { name: 'Saved drafts', exact: true })
          .click();
      const draftsDialog = page.getByRole('dialog', {
        name: 'Saved drafts',
      });
      await expect(draftsDialog).toBeVisible();
      await draftsDialog
        .getByRole('button', { name: 'Close saved drafts' })
        .click();
      await expect(draftsDialog).toBeHidden();
      await expect(textarea).toHaveValue('Ask a question or describe a task…');
      if (width < 768) await drafts.click();
      await clear.click();
      await expect(textarea).toHaveValue('');
      await expect(clear).toBeHidden();
    });
  }
}

test('the mobile Inbox lists chats beyond the first rows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedMobileTaskSwitcher(page, true);
  await page.goto('/?chat=conv-running');
  await page.getByRole('button', { name: 'Toggle menu', exact: true }).click();
  const navigation = page.getByRole('navigation', {
    name: 'Mobile navigation',
  });
  await expect(navigation).toBeVisible();
  await navigation.getByRole('button', { name: 'Close navigation' }).click();
  await expect(navigation).toBeHidden();
  const chatActions = page.getByRole('button', {
    name: 'Chat actions',
    exact: true,
  });
  const menu = page.getByRole('menu', { name: 'Chat actions' });
  await page.getByRole('button', { name: 'Chats', exact: true }).click();
  const sheet = page.getByRole('region', { name: 'Chats', exact: true });
  await expect(sheet).toBeVisible();
  await expect(navigation).not.toBeVisible();
  await expect(
    sheet.getByText('Overflow conversation 0', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Actions for Chats' }).click();
  await page
    .getByRole('menuitem', { name: 'Back to chat', exact: true })
    .click();
  await expect(sheet).not.toBeVisible();

  await chatActions.click();
  await menu
    .getByRole('menuitem', { name: 'Browse all conversations' })
    .click();
  const closeHistory = page
    .locator('.conversation-history')
    .getByRole('button', { name: 'Close history' });
  await expect(closeHistory).toBeVisible();
  await closeHistory.click();
  await expect(closeHistory).toBeHidden();
});

for (const width of [320, 431]) {
  test(`chat layout audit reserves the space between navigation and actions for its title and keeps slash commands usable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockChatShell(page);
    const input = await openComposer(page);
    const header = page.getByTestId('chat-dock-mobile-header');
    const back = (await header
      .getByRole('button', { name: 'Chats', exact: true })
      .boundingBox())!;
    const actions = (await header
      .locator('.chat-dock__mobile-actions')
      .boundingBox())!;
    const identity = (await header
      .locator('.chat-dock__mobile-identity')
      .boundingBox())!;
    expect(identity.x).toBeGreaterThanOrEqual(back.x + back.width);
    expect(identity.x + identity.width).toBeLessThanOrEqual(actions.x + 1);
    const title = (await header
      .locator('.chat-dock__mobile-title-text')
      .boundingBox())!;
    expect(title.width).toBeGreaterThan(0);
    await closeRunSetup(page);
    await input.fill('/');
    const menu = page.getByRole('listbox', { name: 'Suggestions' });
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(160);
    expect(box.y).toBeGreaterThanOrEqual(8);
    const first = menu.getByRole('option').first();
    const firstBox = (await first.boundingBox())!;
    expect(firstBox.y).toBeGreaterThanOrEqual(box.y);
    expect(
      await first.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        );
      }),
    ).toBe(true);
    await closeRunSetup(page);
    await input.fill('/usage');
    const usage = menu.getByRole('option', { name: /^\/usage\b/ });
    await expect(usage.getByText('Platform', { exact: true })).toBeVisible();
    await usage.click();
    await expect(page).toHaveURL(
      (url) => url.pathname === '/usage' && !url.searchParams.has('chat'),
    );
    const main = page.getByRole('main');
    await expect(
      main.getByRole('region', { name: 'Chats', exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole('tabpanel', { name: 'Usage', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText('No conversation ID available.')).toHaveCount(
      0,
    );
  });
}

// After a refused send the half dock holds the attachment chips, the block
// line and the draft. The controls row used to paint over the draft (0px
// visible at 375x667). The draft keeps a two-line floor and nothing overlaps
// it; the banner and the transcript give way instead.
test('a refused send keeps a two-line draft clear of every row in a 375x667 half dock above the keyboard', async ({
  page,
}, testInfo) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 375, height: 667 });
  await installMockOrchestrationSse(page);
  await mockChatShell(page);
  await page.route('**/api/orchestration/chat', (route) =>
    route.fulfill({
      status: 400,
      // Station marks every JSON body it writes; an unmarked one from an
      // origin that has marked others is a proxy's, not Station's refusal.
      headers: { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE },
      contentType: 'application/json',
      body: JSON.stringify({
        success: false,
        error: 'This engine did not advertise image attachment support.',
        code: 'attachment_input_unsupported',
        retryable: false,
      }),
    }),
  );

  const textarea = await openComposer(page, false, 'station');
  await closeRunSetup(page);
  await textarea.fill(
    'Terrible styling also after I accepted one the approval was still showing up.\nSecond line of the draft here.\nThird line should stay visible.',
  );
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Q5q9WQAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.locator('#chat-dock .attachment-input').setInputFiles([
    { name: 'shot-one.png', mimeType: 'image/png', buffer: png },
    { name: 'shot-two.png', mimeType: 'image/png', buffer: png },
  ]);
  await expect(page.locator('.composer-attachments__chip')).toHaveCount(2);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  // The refusal is recorded (the send notice). In a half dock too short for
  // transcript + composer, the transcript steps aside instead of the draft
  // being squeezed under the controls.
  // The transcript is stepped aside here, so the reason must be on screen in
  // the composer itself: restored chips, a restored draft and an enabled Send
  // with no visible reason would read as a dead button. (`getByText` also
  // matches the hidden transcript copy, hence the visibility assertion.)
  const failureLine = page.locator('.chat-input__send-failure');
  await expect(failureLine).toHaveText(
    "This engine can't take these attachments",
  );
  await setVisualViewport(page, 465);
  await expect(failureLine).toBeVisible();
  await expect(page.locator('.chat-messages')).toBeHidden();
  await expect(page.locator('.chat-input__attachment-error')).toHaveCount(0);
  await expect(page.locator('.chat-input__attachment-notice')).toHaveCount(0);
  await expect(page.locator('.composer-attachments__chip')).toHaveCount(2);
  await expect(
    page.locator('.composer-attachments__chip').first(),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('refused-half-dock.png') });

  // The send's "Working" pill leaves over a moment, and while it does its 44px
  // row is part of the composer. Judge the layout once that has settled.
  const sampleGeometry = () =>
    textarea.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const line =
        Number.parseFloat(style.lineHeight) ||
        Number.parseFloat(style.fontSize) * 1.2;
      const chrome =
        Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom);
      const others = [
        ...document.querySelectorAll(
          '.composer-attachments__chip, .chat-input__attachment-error, .chat-input__attachment-notice, .chat-controls-row, [data-testid="chat-dock-session-failure"], .chat-input__meta',
        ),
      ].map((other) => {
        const rect = other.getBoundingClientRect();
        return {
          name: other.className || other.getAttribute('data-testid'),
          overlaps:
            rect.height > 0 &&
            rect.top < box.bottom - 0.5 &&
            rect.bottom > box.top + 0.5 &&
            rect.left < box.right &&
            rect.right > box.left,
        };
      });
      const root = element.closest('.chat-input') as HTMLElement;
      const body = root?.parentElement as HTMLElement;
      const debug = {
        ta: [
          box.top,
          box.bottom,
          element.style.height,
          element.style.minHeight,
        ],
        root: [
          root.getBoundingClientRect().top,
          root.getBoundingClientRect().bottom,
          root.style.minHeight,
          root.scrollHeight,
          getComputedStyle(root).maxHeight,
        ],
        body: [
          body.className,
          body.getBoundingClientRect().top,
          body.getBoundingClientRect().bottom,
        ],
        kids: [...body.children].map(
          (k) =>
            `${k.className}:${Math.round(k.getBoundingClientRect().height)}`,
        ),
      };
      return {
        debug,
        visibleContent: box.height - chrome,
        twoLines: 2 * line,
        inViewport:
          box.top >= (window.visualViewport?.offsetTop ?? 0) &&
          box.bottom <=
            (window.visualViewport?.offsetTop ?? 0) +
              (window.visualViewport?.height ?? innerHeight),
        overlapping: others
          .filter((other) => other.overlaps)
          .map((o) => o.name),
      };
    });
  await expect
    .poll(async () => {
      const geometry = await sampleGeometry();
      const problems: string[] = [];
      if (geometry.overlapping.length > 0)
        problems.push(`overlapping ${geometry.overlapping.join(', ')}`);
      if (!geometry.inViewport) problems.push('draft outside the viewport');
      if (geometry.visibleContent < geometry.twoLines - 1)
        problems.push(
          `visible ${geometry.visibleContent} < two lines ${geometry.twoLines}`,
        );
      return problems.length > 0
        ? `${problems.join('; ')} ${JSON.stringify(geometry.debug)}`
        : 'clear';
    })
    .toBe('clear');
});

/**
 * The state the reviewer measured, set up once for the journeys that need it:
 * a reload after a refused first send, so the failure banner, the restored
 * attachment chips and their block line (with its "Remove attachments" fix)
 * are on screen. The caller owns the viewport.
 */
async function openReloadedRefusedFirstSend(
  page: Page,
  options: { capacityFull?: boolean } = {},
) {
  await installMockOrchestrationSse(page);
  await mockChatShell(page);
  const id = 'refused-first-send';
  await mockRuntimeConversation(page, {
    id,
    agentSlug: 'station',
    title: 'Refused send',
    provider: 'station-agent',
    model: 'model-selected',
    projectSlug: 'default',
    canContinue: true,
    turns: () => [],
  });
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            threadId: id,
            provider: 'station-agent',
            model: 'model-selected',
            projectSlug: 'default',
            assignedAgentSlug: 'station',
            status: 'ready',
            lifecycleState: 'idle',
            blockedReason: 'Station refused the send before it started.',
            terminalAttribution: {
              kind: 'send_refused',
              detail: 'Station refused the send before it started.',
            },
            createdAt: '2026-08-25T12:00:00.000Z',
            updatedAt: '2026-08-25T12:00:01.000Z',
            isLoaded: true,
            isPersisted: true,
            eventCount: 1,
          },
        ],
      }),
    ),
  );
  await page.route(
    `**/api/orchestration/conversations/${id}/event-window**`,
    (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            protocolVersion: 1,
            conversationId: id,
            currentSessionId: id,
            sessionLineage: [
              {
                sessionId: id,
                agentSlug: 'station',
                agentDisplayName: 'Station',
              },
            ],
            handoffs: [],
            contextBoundaries: [],
            events: [],
            hasMore: false,
            watermark: 0,
          },
        }),
      ),
  );
  await page.route(/\/agents\/station\/conversations(?:\?.*)?$/, (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            id,
            title: 'Refused send',
            agentSlug: 'station',
            updatedAt: '2026-08-25T12:00:01.000Z',
          },
        ],
      }),
    ),
  );
  const stage = (name: string) => ({
    clientAttachmentId: name,
    name,
    mimeType: 'image/png',
    size: 3,
    state: 'complete',
    progress: 1,
    delivery: 'staged',
    // The upload quota is the block whose only fix is removing the files, which
    // is what puts "Remove attachments" on the line.
    ...(options.capacityFull ? { capacityFull: true } : {}),
  });
  await seedActiveChats(page, [
    {
      sessionId: id,
      conversationId: id,
      agentSlug: 'station',
      projectSlug: 'default',
      projectName: 'Default',
      model: 'model-selected',
      title: 'Refused send',
      provider: 'bedrock',
      orchestrationSessionStarted: true,
      ephemeralMessages: [],
      attachmentStages: [stage('shot-one.png'), stage('shot-two.png')],
    },
  ]);
  await page.addInitScript((sessionId) => {
    localStorage.setItem(
      'station:chat-drafts:v1',
      JSON.stringify({
        sessions: {
          [sessionId]: {
            text: 'Terrible styling also after I accepted one the approval was still showing up.\nSecond line of the draft here.\nThird line should stay visible.',
            updatedAt: Date.now(),
          },
        },
        portable: [],
      }),
    );
  }, id);

  await page.goto(`/?dock=open&chat=${id}`);
  const textarea = page.locator('.chat-input textarea').last();
  await expect(textarea).toHaveValue(/Third line should stay visible/);
  await expect(page.locator('.composer-attachments__chip')).toHaveCount(2);
  // In a dock this short the failed-session banner steps aside for the
  // composer (it is still mounted); the composer's own block line is what
  // keeps the reason on screen.
  await expect(page.getByTestId('chat-dock-session-failure')).toHaveCount(1);
  await expect(page.locator('.chat-input__attachment-error')).toBeVisible();
  return { textarea };
}

// The state the reviewer measured: a reload after a refused first send. The
// failure banner, the restored attachment chips (they lost their bytes, so
// they ask for the file again), their block line and a three-line draft all
// compete for a 375x667 half dock. The controls row used to paint over the
// draft (0px visible).
test('after a reload with the failure banner, a 375x667 half dock keeps a two-line draft clear', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 375, height: 667 });
  const { textarea } = await openReloadedRefusedFirstSend(page);

  const geometry = await textarea.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const line =
      Number.parseFloat(style.lineHeight) ||
      Number.parseFloat(style.fontSize) * 1.2;
    const chrome =
      Number.parseFloat(style.paddingTop) +
      Number.parseFloat(style.paddingBottom);
    const overlapping = [
      ...document.querySelectorAll(
        '.composer-attachments__chip, .chat-input__attachment-error, .chat-controls-row, [data-testid="chat-dock-session-failure"], .chat-input__meta',
      ),
    ]
      .filter((other) => {
        const rect = other.getBoundingClientRect();
        return (
          rect.height > 0 &&
          rect.top < box.bottom - 0.5 &&
          rect.bottom > box.top + 0.5 &&
          rect.left < box.right &&
          rect.right > box.left
        );
      })
      .map((other) => other.className);
    return {
      overlapping,
      box: [box.top, box.bottom],
      visibleContent: box.height - chrome,
      twoLines: 2 * line,
      inViewport: box.top >= 0 && box.bottom <= innerHeight,
    };
  });
  expect(geometry.overlapping, JSON.stringify(geometry)).toEqual([]);
  expect(geometry.inViewport, JSON.stringify(geometry)).toBe(true);
  expect(
    geometry.visibleContent,
    JSON.stringify(geometry),
  ).toBeGreaterThanOrEqual(geometry.twoLines - 1);
});

/**
 * A control's laid-out box is at least 44px each way and wholly on screen.
 * Polled, because a viewport change re-lays the dock out over a few frames.
 */
async function expectTouchTarget(page: Page, control: Locator) {
  await expect(control).toBeVisible();
  await expect
    .poll(async () => {
      const box = await control.boundingBox();
      const viewport = page.viewportSize();
      if (!box || !viewport) return 'no box';
      const problems: string[] = [];
      if (box.width < 44) problems.push(`width ${box.width}`);
      if (box.height < 44) problems.push(`height ${box.height}`);
      if (box.x < 0 || box.x + box.width > viewport.width)
        problems.push(`x ${box.x}..${box.x + box.width} of ${viewport.width}`);
      if (box.y < 0 || box.y + box.height > viewport.height)
        problems.push(
          `y ${box.y}..${box.y + box.height} of ${viewport.height}`,
        );
      return problems.join(', ') || 'ok';
    })
    .toBe('ok');
}

// The send-blocked line's one fix is a button whose 44px floor is INHERITED
// from the shared `__actions` rule in index.css, so it is measured here rather
// than assumed: on a 390px phone it is a touch target wholly inside the screen.
test('the refused-send line keeps a 44px Remove attachments button inside a 390px screen', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openReloadedRefusedFirstSend(page, { capacityFull: true });
  await expectTouchTarget(
    page,
    page.getByRole('button', { name: 'Remove attachments' }),
  );
});

test.describe('on a touch tablet wider than the phone breakpoint', () => {
  // 820x1180 is taller than 540px and wider than 768px, so the shared mobile
  // query does not match; the device is still a touch one.
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: true,
  });

  test('the refused-send line keeps a 44px Remove attachments button', async ({
    page,
  }) => {
    test.setTimeout(45_000);
    await openReloadedRefusedFirstSend(page, { capacityFull: true });
    // The precondition that makes this a different case from the phone one:
    // the width-gated mobile rules are NOT in force, the pointer is touch.
    expect(
      await page.evaluate(() => ({
        sharedMobileQuery: matchMedia(
          '(max-width: 768px), (max-height: 540px) and (pointer: coarse)',
        ).matches,
        coarse: matchMedia('(pointer: coarse)').matches,
        noHover: matchMedia('(hover: none)').matches,
      })),
    ).toEqual({ sharedMobileQuery: false, coarse: true, noHover: true });
    await expectTouchTarget(
      page,
      page.getByRole('button', { name: 'Remove attachments' }),
    );
    // Known gap, not intended behaviour: other `__actions`-family rows (the
    // dock header's) have no touch floor at this width yet; this test does
    // not pin their size either way.
  });
});

async function openPendingQueue(page: Page, name: string | RegExp) {
  await page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Queue', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

// A send whose delivery is not confirmed is queued and retried by itself: that
// is not a failure, so the composer does not repeat it as one. Its notice and
// its one action, Discard, sit in the transcript, which a short dock shrinks
// to nothing. The composer therefore carries the notice and Discard itself.
async function queueSendForRetry(
  page: Page,
  viewport: { width: number; height: number },
  options: {
    maximize?: boolean;
    withHistory?: boolean;
    /** Station's own program files stop arriving too, as in a real outage. */
    withoutFiles?: boolean;
  } = {},
) {
  await page.setViewportSize(viewport);
  await installMockOrchestrationSse(page);
  await mockChatShell(page);
  const textarea = page.locator('textarea[placeholder*="Write a message"]');
  if (options.withHistory) {
    const threadId = retryHistoryId;
    const turns = buildLongSessionTurns({ threadId, turnCount: 8 });
    await mockLongTranscriptConversation(page, {
      threadId,
      title: 'Retry with history',
      turns: () => turns,
    });
    await page.goto(`/?dock=open&chat=${threadId}`);
    await expect(
      page.getByText('Transcript fixture 7: prompt.', {
        exact: true,
      }),
    ).toBeVisible();
  } else {
    await openComposer(page, false, 'station');
  }
  // Station stops answering: the send and the queue's replays never arrive,
  // and the connection check fails. A queued send is replayed the moment the
  // connection reads as healthy, so the state under test (queued, waiting)
  // exists only once the app has noticed the outage.
  let away = true;
  const outage = (route: Route) => (away ? route.abort() : route.fallback());
  await page.route('**/api/orchestration/chat{,/background}', outage);
  await page.route(
    /\/api\/orchestration\/conversations\/[^/]+\/turn-deliveries\/[^/?]+(?:\?|$)/,
    (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      if (away) return route.abort();
      // Station is back and cannot tell either, so the row keeps its flag.
      const [, conversationId, clientTurnId] =
        /\/conversations\/([^/]+)\/turn-deliveries\/([^/?]+)/.exec(
          route.request().url(),
        )!;
      return route.fulfill({
        json: {
          success: true,
          data: { outcome: 'indeterminate', conversationId, clientTurnId },
        },
      });
    },
  );
  for (const health of [
    '**/api/system/status',
    '**/api/system/identity',
    '**/.well-known/station/v1',
  ])
    await page.route(health, outage);
  if (options.withoutFiles) await page.route('**/assets/**', outage);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(
    page.getByRole('button', { name: STATION_CHIP_NAME }),
  ).toHaveAttribute('aria-label', /Offline/, { timeout: 30_000 });
  if (options.maximize) await expandMobileDock(page);
  await closeRunSetup(page);
  await textarea.fill('Message that has to be retried');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  // The transcript keeps the notice whether or not a short dock shows it.
  await expect(
    page
      .locator('.chat-messages')
      .getByText("Send wasn't confirmed — queued to retry automatically"),
  ).toHaveCount(1);
  const stationReturns = () => {
    away = false;
  };
  // The queue's list is one of the files that do not come.
  if (options.withoutFiles) return { textarea, stationReturns };
  // Measure the settled state: the queue has listed the message (a send with
  // no answer waits for Station to confirm it never arrived before it is
  // sent again, #3652) and the send's "Working" pill has left.
  const pending = await openPendingQueue(page, 'Queue · 1 pending');
  await expect(
    pending.locator('.message-delivery__label').filter({
      hasText: /^No answer yet\. Resends only if it never arrived\.$/,
    }),
  ).toBeVisible();
  await pending.getByRole('button', { name: 'Close queue' }).click();
  await expect(pending).toBeHidden();
  await expect(page.locator('.chat-status-pill')).toHaveCount(0);
  return { textarea, stationReturns };
}

// A row's flag for a message without an answer is loaded when a chat first has
// one. Somebody who sends while Station is away therefore needs a file that
// cannot come, on Home and in the dock's chat list at once.
test.describe('the flag of a message sent while Station is away', () => {
  // The worker would serve the file past the route that holds it back.
  test.use({ serviceWorkers: 'block' });
  test('comes by itself on Home and in the chat list when Station returns', async ({
    page,
  }) => {
    const { stationReturns } = await queueSendForRetry(
      page,
      { width: 1440, height: 1000 },
      // A chat somebody has read, so only the flag itself was never needed.
      { withoutFiles: true, withHistory: true },
    );
    const places = [
      page.getByRole('region', { name: 'Continue', exact: true }),
      page.getByRole('complementary', { name: 'Chats' }),
    ];
    // Only the arrived file has a button, whatever the button is called.
    const check = (place: Locator) =>
      place.getByTestId('inbox-row-unconfirmed-flag').getByRole('button');
    for (const place of places) {
      // The row still says what matters, in the flag's own words.
      await expect(
        place.getByText('Last message may not have arrived'),
      ).toBeVisible();
      await expect(place.getByText(/^Couldn't load/)).toHaveCount(0);
      await expect(check(place)).toHaveCount(0);
    }
    const heights = () =>
      Promise.all(
        places.map(async (place) => {
          const row = place.locator('.inbox-row', {
            hasText: 'Last message may not have arrived',
          });
          // To the tenth: the same height comes back with a rounding error.
          return Math.round(((await row.boundingBox())?.height ?? 0) * 10) / 10;
        }),
      );
    const before = await heights();
    for (const height of before) expect(height).toBeGreaterThan(0);

    // Nothing is pressed, and no browser event announces the return.
    stationReturns();
    const returned = Date.now();
    for (const place of places)
      await expect(check(place)).toBeVisible({
        timeout: 30_000,
      });
    // The button takes the place that was held for it.
    expect(await heights()).toEqual(before);
    test.info().annotations.push({
      type: 'back after',
      description: `${Date.now() - returned} ms`,
    });
  });
});

/**
 * Every Discard button the page has, with where it sits. The transcript's copy
 * stays in the DOM when a short dock shrinks the transcript to nothing, so a
 * button merely existing says nothing; one counts when it is wholly on screen,
 * at least 44px each way and the topmost element at its own centre.
 */
/** The queued notice's Discard…, in the transcript notice and the composer. */
function noticeDiscards(page: Page) {
  return page
    .locator('.chat-input, .ephemeral-message')
    .getByRole('button', { name: 'Discard…', exact: true });
}

async function discardButtonReport(page: Page) {
  return noticeDiscards(page).evaluateAll((buttons) =>
    buttons.map((button, index) => {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      const corners = [rect.left + 4, rect.right - 4].flatMap((x) =>
        [rect.top + 4, rect.bottom - 4].map((y) =>
          document.elementFromPoint(x, y),
        ),
      );
      const unobstructed = corners.every(
        (corner) => corner !== null && button.contains(corner),
      );
      const cornerCover = corners.find(
        (corner) => corner === null || !button.contains(corner),
      );
      const visualTop = visualViewport?.offsetTop ?? 0;
      const visualBottom = visualTop + (visualViewport?.height ?? innerHeight);
      const onScreen =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.left >= 0 &&
        rect.top >= visualTop &&
        rect.right <= innerWidth &&
        rect.bottom <= visualBottom;
      return {
        index,
        inComposer: button.closest('.chat-input') !== null,
        box: [rect.left, rect.top, rect.width, rect.height].map(Math.round),
        viewport: [innerWidth, visualTop, visualBottom],
        onScreen,
        touchTarget: rect.width >= 43.99 && rect.height >= 43.99,
        topmost: Boolean(hit && button.contains(hit) && unobstructed),
        coveredBy:
          hit && !button.contains(hit)
            ? `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 60)}`
            : null,
        cornerCoveredBy: cornerCover
          ? `${cornerCover.tagName.toLowerCase()}.${String(cornerCover.className).slice(0, 60)}`
          : cornerCover === null && !unobstructed
            ? 'nothing'
            : null,
      };
    }),
  );
}

/**
 * What a tall keyboard leaves visible of a 375x667 half dock. The dock holds
 * its minimum height and runs past the top of the screen, where the
 * transcript's own Discard is hidden, so the composer must carry it. (The
 * one-row phone bar leaves the transcript room for Discard at any taller
 * height.)
 */
const HALF_DOCK_KEYBOARD_VIEWPORT = 130;

for (const [name, viewport, maximize] of [
  ['a 375x667 half dock', { width: 375, height: 667 }, false],
  ['a maximized 375x667 dock', { width: 375, height: 667 }, true],
  ['a maximized 390x844 dock', { width: 390, height: 844 }, true],
] as const) {
  test(`a message queued for retry keeps a 44px Discard on screen and uncovered in ${name}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    const { textarea } = await queueSendForRetry(page, viewport, {
      maximize,
      withHistory: !maximize,
    });
    // Short enough that the transcript cannot show its own Discard, so the
    // composer carries it. The Station button alone says that Station is away,
    // so no notice covers the top of the transcript.
    if (!maximize) {
      await expect(page.getByTestId('toast-card')).toHaveCount(0);
      await setVisualViewport(page, HALF_DOCK_KEYBOARD_VIEWPORT);
    }
    await expect
      .poll(async () => {
        const reports = await discardButtonReport(page);
        return reports.some(
          (report) =>
            (maximize || report.inComposer) &&
            report.onScreen &&
            report.touchTarget &&
            report.topmost,
        )
          ? 'reachable'
          : JSON.stringify({
              reports,
              layout: await page.evaluate(() => {
                const r = (sel: string) => {
                  const e = document.querySelector(sel);
                  if (!e) return null;
                  const b = e.getBoundingClientRect();
                  return [Math.round(b.top), Math.round(b.bottom)];
                };
                return {
                  vv: visualViewport?.height,
                  dock: r('.chat-dock'),
                  body: r('.chat-dock__body'),
                  messages: r('.chat-messages'),
                  input: r('.chat-input'),
                  bar: r('.chat-input__capsule'),
                  attrs: [
                    ...(document.querySelector('.chat-dock__body')
                      ?.attributes ?? []),
                  ]
                    .map((a) => a.name)
                    .filter((n) => n.startsWith('data-')),
                };
              }),
            });
      })
      .toBe('reachable');
    await page.screenshot({
      path: testInfo.outputPath('queued-retry.png'),
      animations: 'disabled',
    });
    const priority =
      (await page.locator('.chat-dock__body[data-composer-priority]').count()) >
      0;
    if (!maximize) {
      expect(
        priority,
        'a transcript too short for Discard can still keep its own layout',
      ).toBe(false);
      const transcript = page.getByRole('log', {
        name: 'Conversation transcript',
      });
      const scrollPosition = () =>
        transcript.evaluate((element) => element.scrollTop);
      await expect.poll(scrollPosition).toBeGreaterThan(120);
      await transcript.hover();
      const bottom = await scrollPosition();
      await page.mouse.wheel(0, -120);
      await expect
        .poll(scrollPosition, {
          message:
            'the reader can still scroll back while compact Discard is present',
        })
        .toBeLessThan(bottom - 60);
    }
    const hasComposerDiscard = !maximize || priority;
    if (hasComposerDiscard) {
      // The composer carries Discard. It takes no room of its own: it sits in
      // the controls row, which stays one touch row, so the composer needs no
      // more height than before and the draft's reservation is unchanged.
      const controlsRow = await page
        .locator('.chat-controls-row')
        .boundingBox();
      expect(controlsRow!.height).toBeLessThanOrEqual(44.5);
      // Send is concealed from the accessibility tree while the draft is
      // empty, so it is found by its group rather than by role. An empty
      // draft collapses it entirely, leaving nothing for Discard to cover.
      const send = await page
        .locator('.chat-input__submit-controls')
        .boundingBox();
      const carried = (await discardButtonReport(page)).find(
        (report) => report.inComposer,
      );
      expect(carried, 'the composer carries a Discard').toBeDefined();
      if (send)
        expect(
          carried!.box[0] + carried!.box[2],
          'Discard stays clear of Send',
        ).toBeLessThanOrEqual(send.x + 0.5);
    } else {
      // Not short enough to engage the composer's priority: the transcript's
      // own Discard serves (the composer does not repeat it), and the draft
      // keeps its full two-line floor.
      const repeated = (await discardButtonReport(page)).filter(
        (report) => report.inComposer && report.box[2] > 0,
      );
      expect(
        repeated,
        'the composer repeats Discard only in a short dock',
      ).toEqual([]);
      // An empty phone draft rests at one line; the floor is room for two
      // once there are two.
      await textarea.fill('first line\nsecond line');
      const geometry = await textarea.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const line =
          Number.parseFloat(style.lineHeight) ||
          Number.parseFloat(style.fontSize) * 1.2;
        const chrome =
          Number.parseFloat(style.paddingTop) +
          Number.parseFloat(style.paddingBottom);
        return {
          visibleContent: box.height - chrome,
          twoLines: 2 * line,
          inViewport: box.top >= 0 && box.bottom <= innerHeight,
        };
      });
      expect(geometry.inViewport, JSON.stringify(geometry)).toBe(true);
      expect(
        geometry.visibleContent,
        JSON.stringify(geometry),
      ).toBeGreaterThanOrEqual(geometry.twoLines - 1);
    }
    const reachable = (await discardButtonReport(page)).find(
      (report) =>
        report.inComposer === hasComposerDiscard &&
        report.onScreen &&
        report.touchTarget &&
        report.topmost,
    );
    const discard = noticeDiscards(page).nth(reachable!.index);
    const notice = page
      .locator('.chat-messages')
      .getByText("Send wasn't confirmed — queued to retry automatically");
    if (maximize) {
      await discard.focus();
      await expect(discard).toBeFocused();
      await page.keyboard.press('Enter');
    } else {
      await discard.click();
      await expect(notice).toHaveCount(1);
      await setVisualViewport(page, viewport.height);
      await expect(
        page.locator('.chat-dock__body[data-composer-retry-action]'),
      ).toHaveCount(0);
      const composerDiscard = page
        .locator('.chat-input')
        .getByRole('button', { name: 'Discard…', exact: true });
      const keep = page.getByRole('button', { name: 'Keep it' });
      await expect(keep).toBeFocused();
      await keep.click();
      await expect(composerDiscard).toBeFocused();
      await expect(notice).toHaveCount(1);
      await setVisualViewport(page, HALF_DOCK_KEYBOARD_VIEWPORT);
      await composerDiscard.click();
    }
    const confirm = page.getByRole('button', { name: 'I checked, discard it' });
    if (maximize) {
      await confirm.focus();
      await page.keyboard.press('Enter');
    } else {
      await confirm.click();
    }
    await expect(noticeDiscards(page)).toHaveCount(0);
    await expect(notice).toHaveCount(0);
  });
}

/**
 * Adds rows to this browser's outbox beside the one a queued send wrote (same
 * chat and Station), then tells the app the queue changed, as another window
 * would. A window still running holds its renderer lock; a closed one does not.
 */
async function seedOutboxRows(page: Page, longText: string) {
  await page.evaluate(async (pendingText) => {
    await new Promise<void>((granted) => {
      void navigator.locks.request(
        'station-outbound-renderer:e2e-running-window',
        () =>
          new Promise<void>((release) => {
            (
              window as { e2eCloseRunningWindow?: () => void }
            ).e2eCloseRunningWindow = release;
            granted();
          }),
      );
    });
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('station-outbound-queue');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => resolve(open.result);
    });
    await new Promise<void>((resolve, reject) => {
      const store = database
        .transaction('queue', 'readwrite')
        .objectStore('queue');
      const read = store.get('station-outbound-queue-v1');
      read.onerror = () => reject(read.error);
      read.onsuccess = () => {
        const record = read.result as {
          turns: Array<Record<string, unknown>>;
        };
        const written = record.turns[0]!;
        const now = Date.now();
        const base = {
          sessionId: written.sessionId,
          conversationId: written.conversationId,
          agentSlug: written.agentSlug,
          ...(written.projectSlug ? { projectSlug: written.projectSlug } : {}),
          ...(written.station ? { station: written.station } : {}),
          createdAt: now,
        };
        const write = store.put(
          {
            ...record,
            turns: [
              ...record.turns,
              {
                ...base,
                clientTurnId: 'e2e-pending',
                content: pendingText,
                attempts: 0,
                status: 'pending',
              },
              {
                ...base,
                clientTurnId: 'e2e-accepted',
                content: 'Accepted message the agent is working on',
                attempts: 1,
                status: 'accepted',
                providerTurnId: 'e2e-provider-turn',
              },
              {
                ...base,
                clientTurnId: 'e2e-running',
                content: 'Sent from a window that is still open',
                attempts: 1,
                status: 'invoking',
                dispatchBootId: 'e2e-running-window',
                claimedAt: now,
                lastAttemptAt: now,
              },
              {
                ...base,
                clientTurnId: 'e2e-closed',
                content: 'Sent from a window that has closed',
                attempts: 1,
                status: 'invoking',
                dispatchBootId: 'e2e-closed-window',
                claimedAt: now,
                lastAttemptAt: now,
              },
            ],
          },
          'station-outbound-queue-v1',
        );
        write.onerror = () => reject(write.error);
        write.onsuccess = () => resolve();
      };
    });
    database.close();
    const channel = new BroadcastChannel('station-outbound-queue');
    channel.postMessage('station-outbound-queue');
    channel.close();
  }, longText);
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
]) {
  test(`outbox rows at ${viewport.width}px: long text has a four-line preview, accepted stays settled, and Sending holds only while its window runs`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // A full-height dock, so the list shows every row rather than the
    // three-row window a composer-priority dock keeps.
    const phone = viewport.width < 768;
    await queueSendForRetry(page, viewport, { maximize: phone });
    if (!phone) await chooseChatRegionRow(page, 'Maximize');
    const longText = `A long follow-up kept on this device ${'that keeps on going '.repeat(30)}until the end`;
    await seedOutboxRows(page, longText);
    const pendingMessages = await openPendingQueue(
      page,
      /^Queue · \d+ pending$/,
    );
    const list = pendingMessages.locator('.queued-messages--outbox');
    const row = (text: string) =>
      list.locator('.queued-message', { hasText: text });

    // Another window still running: its send is under way, with no Check.
    const running = row('Sent from a window that is still open');
    const sending = running.locator(
      '.message-delivery__glyph[data-glyph="sending"]',
    );
    await expect(sending).toHaveAccessibleName(
      'Sending. Kept on this device if the app closes.',
    );
    await expect(running.getByRole('button', { name: 'Check' })).toHaveCount(0);
    // A closed window's claim reads as its bubble does, with Check.
    const closed = row('Sent from a window that has closed');
    await expect(
      closed.locator('.message-delivery__label').filter({
        hasText: /^No answer yet\. Resends only if it never arrived\.$/,
      }),
    ).toBeVisible();
    await expect(closed.getByRole('button', { name: 'Check' })).toBeVisible();
    // Its window is gone, so it can be withdrawn like an unanswered send;
    // the open window's send cannot.
    await expect(
      closed.getByRole('button', { name: 'Discard…' }),
    ).toBeVisible();
    await expect(running.getByRole('button', { name: 'Discard…' })).toHaveCount(
      0,
    );
    await expect(list.locator('[data-delivery-state="sending"]')).toHaveCount(
      1,
    );

    // Acceptance settles this row. It cannot be checked again or discarded
    // as unanswered, and its text keeps the available width.
    const accepted = row('Accepted message the agent is working on');
    await expect(accepted).toBeVisible();
    await expect(accepted.getByRole('button')).toHaveCount(0);
    await expect(accepted.locator('[data-delivery-state]')).toHaveCount(0);
    const acceptedLayout = await accepted.evaluate((element) => ({
      rowWidth: element.getBoundingClientRect().width,
      textWidth: element
        .querySelector('.queued-message__text')!
        .getBoundingClientRect().width,
    }));
    expect(acceptedLayout.textWidth).toBeGreaterThan(
      acceptedLayout.rowWidth * 0.8,
    );

    // A long pending message wraps across the row with a four-line preview.
    const pending = row('A long follow-up kept on this device');
    const pendingLayout = await pending.evaluate((element) => {
      const text = element.querySelector('.queued-message__text')!;
      const body = element.querySelector('.queued-message__body')!;
      // One line of the same text box, measured beside it.
      const oneLine = body.cloneNode() as HTMLElement;
      oneLine.textContent = 'x';
      text.appendChild(oneLine);
      const lineHeight = oneLine.getBoundingClientRect().height;
      oneLine.remove();
      return {
        rowWidth: element.getBoundingClientRect().width,
        textWidth: text.getBoundingClientRect().width,
        lines: Math.round(body.getBoundingClientRect().height / lineHeight),
        title: text.getAttribute('title'),
      };
    });
    expect(pendingLayout.lines).toBe(4);
    expect(pendingLayout.title).toBe(longText);
    if (phone)
      expect(pendingLayout.textWidth).toBeGreaterThan(
        pendingLayout.rowWidth * 0.8,
      );

    // That window closes. Nothing announces it, yet its send stops reading
    // as under way.
    await page.evaluate(() =>
      (
        window as { e2eCloseRunningWindow?: () => void }
      ).e2eCloseRunningWindow?.(),
    );
    await expect(
      running.locator('.message-delivery__label').filter({
        hasText: /^No answer yet\. Resends only if it never arrived\.$/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(sending).toHaveCount(0);
  });
}

// The queue panel's Discard… (confirmed with "I checked, discard it") discards
// the same turn as the notice's Discard. It must leave the same state: no stale
// "queued to retry" notice, and no Discard for a turn that is gone.
test('deleting the queued message from the queue panel clears its queued-retry notice', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await queueSendForRetry(page, { width: 375, height: 667 });
  const notice = page
    .locator('.chat-messages')
    .getByText("Send wasn't confirmed — queued to retry automatically");
  await expect(notice).toHaveCount(1);
  // The message may already have reached Station (no answer came back), so
  // the panel withdraws it only through the explicit, risk-stated discard.
  const pending = await openPendingQueue(page, 'Queue · 1 pending');
  await pending.getByRole('button', { name: 'Discard…' }).click();
  await page.getByRole('button', { name: 'I checked, discard it' }).click();
  await expect(
    pending.locator('.message-delivery__label').filter({
      hasText: /^No answer yet\. Resends only if it never arrived\.$/,
    }),
  ).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect(noticeDiscards(page)).toHaveCount(0);
});
