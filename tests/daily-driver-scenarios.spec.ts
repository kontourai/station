import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ConversationInboxEntry,
  ConversationInboxQueuedReceipt,
  OrchestrationSessionSummary,
} from '@kontourai/station-contracts/orchestration';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { createDailyDriverScenarioObservation } from '../scripts/lib/daily-driver-scenario-observation.mjs';
import {
  buildLongSessionTurns,
  createLongSessionEventWindowHandler,
  LONG_SESSION_TURN_COUNT,
} from './fixtures/long-session';
import {
  completeDispatchedTurn,
  type ExecutionRequest,
  emitTurnEvent,
  expectSettled,
  loadedTranscriptRows,
  mountedTranscriptRows,
  nextEmittedEventId,
  readSettled,
  seedDailyDriverChats,
  seedDailyDriverShell,
  transcriptLocator,
} from './helpers/daily-driver-shell';
import { test } from './helpers/fixture-audit';
import {
  emitMockOrchestrationEvent,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';

/**
 * Daily-driver qualification scenario producer (archive#3307).
 *
 * Browser-layer evidence for the three declared-but-previously-unimplemented
 * scenarios: `conversation-agreement`, `transcript-stability`, and
 * `performance-stress`. Each test drives the real UI product path (composer →
 * `POST /api/orchestration/chat` dispatch → orchestration SSE → transcript)
 * against a deterministic engine-shaped backend, then writes a bounded
 * scenario observation artifact the qualification bridge
 * (`scripts/daily-driver-scenario-qualification.mjs`) ingests.
 *
 * `liveness-settlement` resumes by re-navigating the same tab, and the resumed
 * page really does carry archive#3300's precondition — the persisted chat
 * keeps `orchestrationStatus: 'running'` (confirmed in sessionStorage at the
 * moment the assertions run) while `orchestrationTurnOpen`/`status`, which
 * are not persisted, come back unset over a transcript whose turn has already
 * closed. Two things are required for a resumed page to have a chat at all,
 * and both are properties of the fixture rather than of the product: the
 * conversation must be in the `/api/conversations` inventory, and its session
 * must be in the serving Station's session read-model. Without the latter the
 * rehydrate path drops the chat as dead and the resumed page renders "No
 * active session" with the composer text demoted to an unsent draft.
 *
 * WHAT THIS SCENARIO NETS, both halves proven against a build carrying the
 * genuine defects archive#3330 fixed:
 * - archive#3299 — the banner-ownership arbitration. Without it,
 *   `failureRenderings` reds: "the recorded cause appeared 2 times".
 * - archive#3300 — the settled-turn suppression. Without it,
 *   `liveRowsAfterResume` reds: "a settled turn must not reconstruct a
 *   live-work row after a resume; 1 live row(s) rendered" — the settled
 *   answer with a live "Working…" row beneath it, the reported symptom.
 *   Note for whoever reproduces this next: a single-symbol revert of
 *   `isTurnStreamLive` alone into a HEAD tree does NOT reproduce it, so the
 *   suppression is over-determined across the files archive#3330 moved
 *   together. Reproduce this one against a historical bundle, not by
 *   reverting one derivation.
 *
 * The resume's power comes from the fixture prerequisites above: without the
 * session read-model entry the resumed page has no chat at all, and the
 * assertion passes over an empty surface.
 *
 * The deterministic backend follows the two-layer rule in
 * docs/strategy/daily-driver-qualification.md: an engine-shaped fake whose
 * reply derives ONLY from the accumulated per-conversation history it
 * observed through the dispatch seam — so context carry-over passes only when
 * the product genuinely threads one conversation across turns.
 */

const OBSERVATION_DIR_ENV = 'STATION_DAILY_DRIVER_SCENARIO_OBSERVATION_DIR';
const WRAPPER_ENV = 'STATION_DAILY_DRIVER_SCENARIO_OBSERVATION_WRAPPER';
const SOURCE_REVISION_ENV = 'STATION_DAILY_DRIVER_SCENARIO_SOURCE_REVISION';

/** Budget cap from docs/strategy/daily-driver-qualification.md. */
const MOUNTED_ROW_CAP = 200;

const PROFILE_PATHS = [
  {
    profile: 'claude-default' as const,
    agentSlug: 'claude',
    provider: 'claude',
    runtimeName: 'Claude Runtime',
    connectionId: 'claude',
    model: 'claude-sonnet-4-20250514',
    conversationId: 'dd-agree-claude',
    contextToken: 'CARRY-7391',
  },
  {
    profile: 'codex-default' as const,
    agentSlug: 'codex',
    provider: 'codex',
    runtimeName: 'Codex Runtime',
    connectionId: 'codex',
    model: 'gpt-5-codex',
    conversationId: 'dd-agree-codex',
    contextToken: 'CARRY-8412',
  },
];

const SHELL_AGENTS = PROFILE_PATHS.map((path) => ({
  agentSlug: path.agentSlug,
  provider: path.provider,
  runtimeName: path.runtimeName,
  connectionId: path.connectionId,
  models: [{ id: path.model, name: path.model }],
  defaultModel: path.model,
}));

const STABILITY_THREADS: Record<string, string> = {
  'claude-default': 'dd-stability-claude',
  'codex-default': 'dd-stability-codex',
};
const STRESS_THREADS: Record<string, string> = {
  'claude-default': 'dd-stress-claude',
  'codex-default': 'dd-stress-codex',
};
const STRESS_SIBLING_THREAD = 'dd-stress-sibling';
const STRESS_SIBLING_REPLY = 'This answer belongs to the sibling chat.';
const SETTLE_THREADS: Record<string, string> = {
  'claude-default': 'dd-settle-claude',
  'codex-default': 'dd-settle-codex',
};
const FAILURE_THREADS: Record<string, string> = {
  'claude-default': 'dd-failure-claude',
  'codex-default': 'dd-failure-codex',
};

/**
 * The exact raw text archive#3299 found rendered to users as a headline. It
 * is a browser/parser internal, so the product must not present it as the
 * explanation — and it must present the failure ONCE.
 */
const RAW_STREAM_FAILURE =
  "Failed to execute 'close' on 'ReadableStreamDefaultController': Unexpected end of JSON input";

const SHELL_CONVERSATIONS = [
  ...PROFILE_PATHS.map((path) => ({
    id: path.conversationId,
    title: `${path.runtimeName} agreement`,
    agentSlug: path.agentSlug,
  })),
  ...PROFILE_PATHS.map((path) => ({
    id: STABILITY_THREADS[path.profile]!,
    title: `${path.runtimeName} stability`,
    agentSlug: path.agentSlug,
  })),
  ...PROFILE_PATHS.map((path) => ({
    id: STRESS_THREADS[path.profile]!,
    title: `${path.runtimeName} stress`,
    agentSlug: path.agentSlug,
  })),
  ...PROFILE_PATHS.map((path) => ({
    id: SETTLE_THREADS[path.profile]!,
    title: `${path.runtimeName} settlement`,
    agentSlug: path.agentSlug,
  })),
  ...PROFILE_PATHS.map((path) => ({
    id: FAILURE_THREADS[path.profile]!,
    title: `${path.runtimeName} failure`,
    agentSlug: path.agentSlug,
  })),
  { id: STRESS_SIBLING_THREAD, title: 'Stress sibling', agentSlug: 'claude' },
];

/**
 * Engine-shaped deterministic reply: derives its answer exclusively from the
 * FIRST message of the accumulated history plus the history length. A
 * dispatch that arrives on a fresh or different conversation cannot recall
 * the token, so only real carry-over produces a `Recalled <token> turns=N`
 * reply.
 */
function agreementReply(history: string[]): string {
  const match = /CARRY-[0-9]+/.exec(history[0] ?? '');
  return match
    ? `Recalled ${match[0]} turns=${history.length}`
    : 'CONTEXT_MISSING';
}

/**
 * Attaches an observation carrying evidence fields ONLY. This producer never
 * authors a `classification`: the contract derives it from that evidence, so
 * there is no second expression here to drift from the derivation the
 * qualification report re-checks.
 */
async function attachScenarioObservation(
  testInfo: TestInfo,
  scenario: string,
  observations: Array<Record<string, unknown>>,
) {
  const artifact = createDailyDriverScenarioObservation({
    sourceRevision: process.env[SOURCE_REVISION_ENV] ?? 'unverified',
    observations,
  });
  const serialized = JSON.stringify(artifact);
  await testInfo.attach(`daily-driver-scenario-${scenario}`, {
    body: serialized,
    contentType: 'application/json',
  });
  const directory = process.env[OBSERVATION_DIR_ENV];
  if (process.env[WRAPPER_ENV] === '1' && directory)
    writeFileSync(join(directory, `${scenario}.json`), serialized, {
      encoding: 'utf8',
      flag: 'wx',
    });
}

/**
 * Pages history with keyboard activation until the transcript MODEL holds more rows than
 * the mounted-row budget allows, and reports the loaded count and the largest
 * mounted count seen on the way. Both scenarios that assert the budget need
 * this: a cap assertion over a transcript that never loaded that many rows is
 * unfalsifiable.
 */
async function pageEarlierBeyondCap(
  page: Page,
  seedMountedRows = 0,
): Promise<{ loadedRows: number; maxMountedRows: number }> {
  const earlier = page.getByRole('button', {
    name: 'Earlier messages',
    exact: true,
  });
  await expect(earlier).toBeVisible({ timeout: 10_000 });
  let loadedRows = await loadedTranscriptRows(page);
  let maxMountedRows = Math.max(
    seedMountedRows,
    await mountedTranscriptRows(page),
  );
  for (
    let pageIndex = 0;
    pageIndex < 40 && loadedRows <= MOUNTED_ROW_CAP;
    pageIndex += 1
  ) {
    await expect(earlier).toBeEnabled();
    await earlier.press('Enter');
    await expect
      .poll(() => loadedTranscriptRows(page), { timeout: 10_000 })
      .toBeGreaterThan(loadedRows);
    loadedRows = await loadedTranscriptRows(page);
    maxMountedRows = Math.max(
      maxMountedRows,
      await mountedTranscriptRows(page),
    );
  }
  return { loadedRows, maxMountedRows };
}

async function inboxConversation(page: Page, title: string) {
  const dock = page.locator('#chat-dock');
  const backToChats = dock
    .getByTestId('chat-dock-mobile-header')
    .getByRole('button', { name: 'Chats', exact: true });
  const desktopChats = dock.getByRole('complementary', {
    name: 'Chats',
    exact: true,
  });
  await expect(backToChats.or(desktopChats)).toBeVisible({ timeout: 10_000 });
  if (await backToChats.isVisible()) await backToChats.click();
  const chatList = desktopChats.or(
    dock.getByRole('region', { name: 'Chats', exact: true }),
  );
  const row = chatList.getByRole('button').filter({
    has: page.getByText(title, { exact: true }),
  });
  await expect(row).toBeVisible({ timeout: 10_000 });
  return row;
}

async function expectChatSelected(page: Page, conversationId: string) {
  await expect
    .poll(() => new URL(page.url()).searchParams.get('chat'))
    .toBe(conversationId);
}

async function expectChatExecutionBound(
  page: Page,
  conversationId: string,
  executionSessionId: string,
  orchestrationStatus?: 'exited',
) {
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const chats: Array<{
          conversationId?: string;
          currentSessionId?: string;
          orchestrationStatus?: string;
        }> = JSON.parse(sessionStorage.getItem('activeChats') ?? '[]');
        return chats.find((chat) => chat.conversationId === id);
      }, conversationId),
    )
    .toMatchObject({
      currentSessionId: executionSessionId,
      ...(orchestrationStatus ? { orchestrationStatus } : {}),
    });
}

async function mockSiblingTranscript(page: Page) {
  const turns = buildLongSessionTurns({
    threadId: STRESS_SIBLING_THREAD,
    provider: 'claude',
    turnCount: 1,
    replyText: () => STRESS_SIBLING_REPLY,
  });
  await page.route(
    `**/api/orchestration/conversations/${STRESS_SIBLING_THREAD}/event-window**`,
    createLongSessionEventWindowHandler({
      threadId: STRESS_SIBLING_THREAD,
      conversationId: STRESS_SIBLING_THREAD,
      provider: 'claude',
      availableTurns: () => turns,
    }),
  );
}

async function openSiblingConversation(
  page: Page,
  title: string,
  conversationId: string,
) {
  await (await inboxConversation(page, title)).click();
  await expectChatSelected(page, conversationId);
}

async function openScenarioChat(page: Page, conversationId: string) {
  await page.goto(`/?dock=open&maximize=true&chat=${conversationId}`);
  await waitForMockOrchestrationSse(page);
}

/** Occurrences of `needle` in the rendered chat surface. */
function occurrences(page: Page, needle: string) {
  return page
    .locator('.chat-dock, .chat-workspace-pane, body')
    .first()
    .evaluate(
      (element, text) => (element.textContent ?? '').split(text).length - 1,
      needle,
    );
}

test.describe('daily-driver scenario qualification (station#3307)', () => {
  for (const path of PROFILE_PATHS)
    test(`liveness-settlement (${path.profile}): a settled turn stays settled across a resume, and one failure renders once`, async ({
      page,
    }, testInfo) => {
      // archive#3769: a failure replayed from the durable event window is a
      // visible failure surface, so the banner defers to it exactly as it does
      // to the live `[CHAT_ERROR]` marker — the projection stamps
      // `runtimeError: true` on the row it writes and `rendersAsFailureSurface`
      // matches that flag rather than the `⚠️` its display copy starts with.
      test.setTimeout(180_000);
      const settleThread = SETTLE_THREADS[path.profile]!;
      const failureThread = FAILURE_THREADS[path.profile]!;
      const settledAnswer = `Settled answer for ${path.profile}.`;
      // Use the ordinary declared Session records until the failure phase
      // supplies the failed record archive#3213's banner exists for.
      // Typed against the SDK's own summary rather than a bag of fields: a
      // rename on the server's serializer then breaks typecheck here instead
      // of leaving this scenario green on a shape the product stopped
      // emitting. It does not pin field SEMANTICS — only the shape.
      let sessionReadModel: OrchestrationSessionSummary[] | undefined;
      const shell = await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: SHELL_CONVERSATIONS,
        extraRoutes: async (routePath, route) => {
          if (
            routePath !== '/api/orchestration/sessions/read-model' ||
            sessionReadModel === undefined
          )
            return false;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: sessionReadModel }),
          });
          return true;
        },
      });

      // ── archive#3300 precondition: open a turn, persist 'running', and
      // let it settle unseen so the resume restores a stale live flag ──
      await openScenarioChat(page, settleThread);
      const transcript = transcriptLocator(page);
      const textarea = page.locator('textarea[placeholder*="Type a message"]');
      await expect(textarea).toBeVisible({ timeout: 15_000 });
      const requestsBefore = shell.executionRequests.length;
      await textarea.fill('Do the long thing.');
      await textarea.press('Enter');
      await expect
        .poll(() => shell.executionRequests.length, { timeout: 10_000 })
        .toBe(requestsBefore + 1);
      const settleTurnId = `dd-settle-${path.profile}-turn`;
      await emitTurnEvent(page, {
        threadId: settleThread,
        turnId: settleTurnId,
        provider: path.provider,
        method: 'turn.started',
        extra: { prompt: 'Do the long thing.' },
      });
      // Negative control for every assertion below: while the turn really IS
      // open, the live-work row renders. A resume that renders nothing at all
      // would otherwise satisfy "no flash" by rendering nothing.
      await expect(page.locator('.streaming-message')).toHaveCount(1, {
        timeout: 10_000,
      });
      // The archive#3300 precondition, built exactly: `orchestrationStatus`
      // reaches sessionStorage as 'running' while the turn is open, and the
      // turn then settles while this app cannot see it — so the reload
      // restores a stale 'running' flag over a transcript whose turn is
      // already closed. `orchestrationTurnOpen` and `status` are not
      // persisted, which is what let the two derivations disagree.
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              (sessionStorage.getItem('activeChats') ?? '').includes(
                '"orchestrationStatus":"running"',
              ),
            ),
          { timeout: 10_000 },
        )
        .toBe(true);
      // A resumed page rehydrates its open chats against the serving
      // Station's own session list; a chat whose session that list does not
      // carry is dropped as dead. The settled session is recorded here for
      // exactly that reason.
      sessionReadModel = [
        {
          threadId: settleThread,
          provider: path.provider,
          // The serving Station still believes this session is running: the
          // turn settled after its last lifecycle write. That is the shape
          // archive#3300 was reported against — a resumed page whose stale
          // 'running' flag has nothing to correct it.
          lifecycleState: 'running',
          status: 'running',
          controlMode: 'station-owned',
          answerability: { answerable: true },
          isLoaded: true,
          isPersisted: true,
          eventCount: 2,
          createdAt: '2026-08-19T09:00:00Z',
          updatedAt: '2026-08-19T09:00:05Z',
        },
      ];
      await page.route(
        // `useActiveChatTranscript` reads a resumed chat's history through
        // the CONVERSATION-scoped window (`useSessionEventWindow` is
        // deliberately "conversation-shaped" per its own doc comment) — the
        // session-scoped route this used to mock is never queried once the
        // conversation route resolves (station-worktrees/audit-dd found it
        // reads `sessionIds=[settleThread]` and answers 200 with no events,
        // so the legacy session-route fallback in `readConversationWindow`
        // never triggers either).
        `**/api/orchestration/conversations/${settleThread}/event-window**`,
        (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                protocolVersion: 1,
                conversationId: settleThread,
                currentSessionId: settleThread,
                handoffs: [],
                contextBoundaries: [],
                session: {
                  threadId: settleThread,
                  provider: path.provider,
                  status: 'idle',
                },
                events: [
                  {
                    sequence: 1,
                    event: {
                      eventId: `${settleTurnId}-started`,
                      method: 'turn.started',
                      provider: path.provider,
                      threadId: settleThread,
                      turnId: settleTurnId,
                      createdAt: '2026-08-19T09:00:00Z',
                      prompt: 'Do the long thing.',
                    },
                  },
                  {
                    sequence: 2,
                    event: {
                      eventId: `${settleTurnId}-completed`,
                      method: 'turn.completed',
                      provider: path.provider,
                      threadId: settleThread,
                      turnId: settleTurnId,
                      createdAt: '2026-08-19T09:00:05Z',
                      outputText: settledAnswer,
                    },
                  },
                ],
                hasMore: false,
                watermark: 2,
              },
            }),
          }),
      );
      // The resume itself: a fresh document on the same tab, so the persisted
      // chat state survives while every in-memory flag is rebuilt.
      await openScenarioChat(page, settleThread);
      await expect(
        transcript.getByText(settledAnswer, { exact: true }).first(),
      ).toBeVisible({ timeout: 20_000 });
      const answerRenderings = await occurrences(page, settledAnswer);
      const liveRowsAfterResume = await page
        .locator('.streaming-message')
        .count();
      expect(
        answerRenderings,
        `liveness-settlement (${path.profile}): a settled answer must render exactly once after a resume; rendered ${answerRenderings} times`,
      ).toBe(1);
      expect(
        liveRowsAfterResume,
        `liveness-settlement (${path.profile}): a settled turn must not reconstruct a live-work row after a resume; ${liveRowsAfterResume} live row(s) rendered under the settled answer`,
      ).toBe(0);
      await expectSettled(page, 10_000);

      // ── archive#3299: one failure, one surface, in product words ──
      sessionReadModel = [
        {
          threadId: failureThread,
          provider: path.provider,
          lifecycleState: 'failed',
          status: 'error',
          controlMode: 'station-owned',
          blockedReason: RAW_STREAM_FAILURE,
          answerability: { answerable: true },
          isLoaded: true,
          isPersisted: true,
          eventCount: 3,
          createdAt: '2026-08-19T09:10:00Z',
          updatedAt: '2026-08-19T09:10:05Z',
        },
      ];
      await page.route(
        // See the settle-thread route above: the transcript reads a resumed
        // or cold-opened chat's history through the CONVERSATION-scoped
        // window, never the session-scoped one.
        `**/api/orchestration/conversations/${failureThread}/event-window**`,
        (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                protocolVersion: 1,
                conversationId: failureThread,
                currentSessionId: failureThread,
                handoffs: [],
                contextBoundaries: [],
                session: {
                  threadId: failureThread,
                  provider: path.provider,
                  status: 'error',
                },
                events: [
                  {
                    sequence: 1,
                    event: {
                      eventId: 'failure-started',
                      method: 'turn.started',
                      provider: path.provider,
                      threadId: failureThread,
                      turnId: 'failure-turn',
                      createdAt: '2026-08-19T09:10:00Z',
                      prompt: 'Summarize this repo.',
                    },
                  },
                  {
                    sequence: 2,
                    event: {
                      eventId: 'failure-error',
                      method: 'runtime.error',
                      provider: path.provider,
                      threadId: failureThread,
                      createdAt: '2026-08-19T09:10:04Z',
                      message: RAW_STREAM_FAILURE,
                    },
                  },
                  {
                    sequence: 3,
                    event: {
                      eventId: 'failure-aborted',
                      method: 'turn.aborted',
                      provider: path.provider,
                      threadId: failureThread,
                      turnId: 'failure-turn',
                      createdAt: '2026-08-19T09:10:05Z',
                    },
                  },
                ],
                hasMore: false,
                watermark: 3,
              },
            }),
          }),
      );
      await openScenarioChat(page, failureThread);
      await expect
        .poll(() => occurrences(page, RAW_STREAM_FAILURE), { timeout: 20_000 })
        .toBeGreaterThan(0);
      const failureRenderings = await occurrences(page, RAW_STREAM_FAILURE);
      const failureBanners = await page
        .locator('[data-testid="chat-dock-session-failure"]')
        .count();
      expect(
        failureRenderings,
        `liveness-settlement (${path.profile}): one stream failure must render once; the recorded cause appeared ${failureRenderings} times`,
      ).toBe(1);
      expect(
        failureBanners,
        `liveness-settlement (${path.profile}): the session banner must defer to the turn-adjacent surface that already carries this failure`,
      ).toBe(0);

      await attachScenarioObservation(
        testInfo,
        `liveness-settlement-${path.profile}`,
        [
          {
            profile: path.profile,
            surface: 'ui',
            scenario: 'liveness-settlement',
            capability: 'liveness-settlement',
            repetition: 1,
            answerRenderings,
            liveRowsAfterResume,
            failureRenderings,
            failureBanners,
          },
        ],
      );
    });

  for (const path of PROFILE_PATHS)
    test(`conversation-agreement (${path.profile}): three completed turns in one conversation carry turn-1 context to turn 3`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(120_000);
      const shell = await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: SHELL_CONVERSATIONS,
      });
      await seedDailyDriverChats(page, [
        {
          conversationId: path.conversationId,
          agentSlug: path.agentSlug,
          connectionId: path.connectionId,
          title: `${path.runtimeName} agreement`,
          model: path.model,
        },
      ]);

      await openScenarioChat(page, path.conversationId);
      const textarea = page.locator('textarea[placeholder*="Type a message"]');
      await expect(textarea).toBeVisible({ timeout: 15_000 });
      const transcript = transcriptLocator(page);

      const turnTexts = [
        `Remember the exact token ${path.contextToken}.`,
        'Continue without repeating the token.',
        'Recall the token from the first turn.',
      ];
      const requestsBefore = shell.executionRequests.length;
      let completedTurns = 0;
      let lastReply = '';
      for (const [index, userText] of turnTexts.entries()) {
        await textarea.fill(userText);
        await textarea.press('Enter');
        await expect
          .poll(() => shell.executionRequests.length - requestsBefore, {
            timeout: 10_000,
          })
          .toBe(index + 1);
        const history =
          shell.historyByConversation.get(path.conversationId) ?? [];
        lastReply = agreementReply(history);
        const currentSessionId = shell.sessionIds(path.conversationId).at(-1);
        if (!currentSessionId)
          throw new Error('daily-driver dispatch returned no child Session');
        await completeDispatchedTurn(page, {
          threadId: currentSessionId,
          turnId: `dd-agree-${path.profile}-turn-${index + 1}`,
          provider: path.provider,
          userText,
          reply: lastReply,
        });
        await shell.markCurrentSessionTerminal(path.conversationId);
        // `.first()`: this step only establishes that the turn's reply
        // arrived. Whether it arrived ONCE is the carry-over assertion's
        // business below — a history-blind engine repeats one reply, and a
        // strict-mode violation here would hide the assertion that names the
        // real defect.
        await expect(
          transcript.getByText(lastReply, { exact: true }).first(),
        ).toBeVisible({ timeout: 5_000 });
        await expectSettled(page);
        completedTurns += 1;
      }

      const submitted = shell.executionRequests.slice(requestsBefore);
      const conversationStable =
        submitted.length === 3 &&
        submitted.every(
          (request) => request.conversationId === path.conversationId,
        );
      expect(
        conversationStable,
        `conversation-agreement (${path.profile}): all three dispatches must carry the same conversationId — got ${JSON.stringify(submitted.map((request) => request.conversationId))}`,
      ).toBe(true);
      const sessionIds = shell.sessionIds(path.conversationId);
      const continuationRouteUsed =
        submitted[0]?.route === 'start' &&
        submitted.slice(1).every((request) => request.route === 'continue');
      const distinctSessionCount = new Set(sessionIds).size;
      const terminalPredecessorCount = shell.terminalPredecessorCount(
        path.conversationId,
      );
      const terminalReuseRefused = await shell.attemptTerminalSessionReuse(
        path.conversationId,
      );
      expect(continuationRouteUsed).toBe(true);
      expect(distinctSessionCount).toBe(3);
      expect(terminalPredecessorCount).toBe(2);
      expect(terminalReuseRefused).toBe(true);
      const persistedLineage = await shell.restorePersistedLineage(
        path.conversationId,
      );
      await openScenarioChat(page, path.conversationId);
      await expect(
        transcript.getByText(lastReply, { exact: true }).first(),
      ).toBeVisible({ timeout: 10_000 });
      const reloadExactlyOnce = (await occurrences(page, lastReply)) === 1;
      expect(reloadExactlyOnce).toBe(true);
      expect(persistedLineage).toBe(true);
      expect(shell.sessionIds(path.conversationId)).toEqual(sessionIds);

      // The core carry-over binding: the deterministic engine can only say
      // `Recalled <token> turns=3` when the dispatch seam accumulated the
      // first turn's token under this conversation. A history-blind or
      // conversation-splitting regression yields CONTEXT_MISSING here.
      const carryOverBound =
        lastReply === `Recalled ${path.contextToken} turns=3`;
      expect(
        carryOverBound,
        `conversation-agreement (${path.profile}): turn 3 reply must derive the ${path.contextToken} token from turn 1 history; engine replied '${lastReply}'`,
      ).toBe(true);
      await expect(
        transcript.getByText(`Recalled ${path.contextToken} turns=3`, {
          exact: true,
        }),
      ).toBeVisible();

      await attachScenarioObservation(
        testInfo,
        `conversation-agreement-${path.profile}`,
        [
          {
            profile: path.profile,
            surface: 'ui',
            scenario: 'conversation-agreement',
            capability: 'conversation-agreement',
            repetition: 1,
            completedTurns,
            conversationStable,
            carryOverBound,
            continuationRouteUsed,
            distinctSessionCount,
            terminalPredecessorCount,
            terminalReuseRefused,
            persistedLineage,
            reloadExactlyOnce,
            settled: await readSettled(page),
          },
        ],
      );
      await page.evaluate(
        (key) => localStorage.removeItem(key),
        `station-dd-lineage:${path.conversationId}`,
      );
      expect(
        await shell.restorePersistedLineage(path.conversationId),
        'conversation-agreement persistence negative control: clearing the durable snapshot must make a memory-cleared restore fail',
      ).toBe(false);
    });

  for (const path of PROFILE_PATHS)
    test(`transcript-stability (${path.profile}): 10k-turn restore stays inside the mounted-row budget with stable order`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(180_000);
      const threadId = STABILITY_THREADS[path.profile]!;
      const stabilityTitle = `${path.runtimeName} stability`;
      const turns = buildLongSessionTurns({
        threadId,
        provider: path.provider,
      });
      await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: SHELL_CONVERSATIONS,
        workspaceInventoryUnavailable: true,
      });
      await page.route(
        // `useActiveChatTranscript` reads history through the CONVERSATION-
        // scoped window exclusively; the shared shell's own conversation
        // route (`installMockOrchestrationConversationEventWindow`) already
        // answers 200 with no events for a known conversationId, so a
        // session-scoped route here would never be reached.
        `**/api/orchestration/conversations/${threadId}/event-window**`,
        createLongSessionEventWindowHandler({
          threadId,
          provider: path.provider,
          availableTurns: () => turns,
          conversationId: threadId,
        }),
      );
      // Every sample restores the 10k conversation INTO A RUNNING APP, from a
      // sibling conversation, through the product's own task switcher. The
      // budget names a restored transcript, so a cold navigation — whose
      // elapsed time is dominated by SPA boot — cannot be the measurement.
      await mockSiblingTranscript(page);
      await openScenarioChat(page, STRESS_SIBLING_THREAD);

      const transcript = transcriptLocator(page);
      const tailMarker = `Transcript fixture ${LONG_SESSION_TURN_COUNT - 1}: retained content for selection.`;
      const restoreSamplesMs: number[] = [];
      let maxMountedRows = 0;
      for (let index = 0; index < 3; index += 1) {
        await expect(
          transcript.getByText(STRESS_SIBLING_REPLY, { exact: true }),
        ).toBeVisible();
        await expect(
          transcript.getByText(tailMarker, { exact: true }),
        ).toHaveCount(0);
        const row = await inboxConversation(page, stabilityTitle);
        // Started before the row click: the span runs from just before the
        // gesture to the frame in which the restored tail is part of the
        // transcript DOM. The driver's dispatch latency lands inside the
        // span, so the sample over-reports rather than flattering the budget.
        const measurement = page.evaluate(
          (marker) =>
            new Promise<number>((resolve, reject) => {
              const start = performance.now();
              const deadline = start + 30_000;
              const check = () => {
                if (
                  document
                    .querySelector('.chat-messages')
                    ?.textContent?.includes(marker)
                )
                  return resolve(Math.round(performance.now() - start));
                if (performance.now() > deadline)
                  return reject(
                    new Error(`10k transcript tail '${marker}' never restored`),
                  );
                requestAnimationFrame(check);
              };
              check();
            }),
          tailMarker,
        );
        await row.click();
        restoreSamplesMs.push(await measurement);
        await expectChatSelected(page, threadId);
        maxMountedRows = Math.max(
          maxMountedRows,
          await mountedTranscriptRows(page),
        );
        if (index < 2)
          await openSiblingConversation(
            page,
            'Stress sibling',
            STRESS_SIBLING_THREAD,
          );
      }

      // #2111: these two are claims about the RESTORE, so they are measured on
      // the restored transcript — before `pageEarlierBeyondCap` walks the
      // reader backwards through it.
      //
      // They used to run after that walk and failed deterministically,
      // reporting `{"prompt":-1,"reply":-1}`: "Earlier messages" prepends
      // older rows and leaves the reader among them, which is what the control
      // is for, and a mounted-row budget then evicts the tail. Measured here:
      // before paging `hasTail: true` at `tailDistance: 0`; after 40 pages,
      // `hasTail: false` at `tailDistance: 21611`. So the old placement asked
      // the transcript to have paged earlier and still be showing its tail,
      // and a red there named neither of the things this test is about.
      const order = await transcript.evaluate((element, marker) => {
        const text = element.textContent ?? '';
        return {
          prompt: text.indexOf(
            marker.replace(': retained content for selection.', ': prompt.'),
          ),
          reply: text.indexOf(marker),
        };
      }, tailMarker);
      const orderStable =
        order.prompt >= 0 && order.reply >= 0 && order.prompt < order.reply;
      expect(
        orderStable,
        `transcript-stability (${path.profile}): tail turn must restore user-then-assistant in order; got ${JSON.stringify(order)}`,
      ).toBe(true);

      const tailDistance = await transcript.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      );
      const tailBound = tailDistance <= 400;

      // Paging earlier exists only to prove the loaded row count outgrows the
      // mounted budget; without it the budget assertion below compares two
      // numbers that were never in tension.
      const paged = await pageEarlierBeyondCap(page, maxMountedRows);
      const loadedRows = paged.loadedRows;
      maxMountedRows = paged.maxMountedRows;

      expect(
        loadedRows,
        `transcript-stability (${path.profile}): the restored transcript must hold more rows than the ${MOUNTED_ROW_CAP}-row mounted budget, or the budget assertion proves nothing; loaded ${loadedRows}`,
      ).toBeGreaterThan(MOUNTED_ROW_CAP);
      expect(
        maxMountedRows,
        `transcript-stability (${path.profile}): mounted transcript rows must stay at or under the documented ${MOUNTED_ROW_CAP}-row budget for a 10,000-turn restore; observed ${maxMountedRows} mounted of ${loadedRows} loaded`,
      ).toBeLessThanOrEqual(MOUNTED_ROW_CAP);

      await attachScenarioObservation(
        testInfo,
        `transcript-stability-${path.profile}`,
        [
          {
            profile: path.profile,
            surface: 'ui',
            scenario: 'transcript-stability',
            capability: 'transcript-stability',
            repetition: 1,
            fixtureTurnCount: turns.length,
            mountedRowCap: MOUNTED_ROW_CAP,
            maxMountedRows,
            loadedRows,
            orderStable,
            tailBound,
            restoreSamplesMs,
          },
        ],
      );
    });

  for (const path of PROFILE_PATHS)
    test(`performance-stress (${path.profile}): preserve the reader, switch chats, and show a Station-held follow-up on a successor Session`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(180_000);
      const threadId = STRESS_THREADS[path.profile]!;
      const stressTitle = `${path.runtimeName} stress`;
      const heldMessage = 'Queued follow-up probe.';
      const heldRequests: Array<ExecutionRequest & { conversationId: string }> =
        [];
      let sendAttempts = 0;
      let heldEntry: ConversationInboxEntry | undefined;
      const shell = await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: SHELL_CONVERSATIONS,
        workspaceInventoryUnavailable: true,
        async extraRoutes(pathname, route) {
          const method = route.request().method();
          if (
            method === 'POST' &&
            (/^\/api\/orchestration\/chat(?:\/[^/]+\/continue)?$/.test(
              pathname,
            ) ||
              /^\/api\/orchestration\/sessions\/[^/]+\/send-turn$/.test(
                pathname,
              ))
          )
            sendAttempts += 1;
          if (method === 'POST' && pathname === '/api/orchestration/chat') {
            const body = route.request().postDataJSON() as Omit<
              ExecutionRequest,
              'route'
            > & {
              whenBusy?: string;
            };
            if (
              body.conversationId !== threadId ||
              body.message !== heldMessage
            )
              return false;
            heldRequests.push({
              ...body,
              conversationId: threadId,
              route: 'continue',
            });
            if (
              body.whenBusy !== 'queue' ||
              !body.clientTurnId ||
              heldRequests.length !== 1
            )
              return false;
            const createdAt = '2026-07-19T11:15:00Z';
            heldEntry = {
              conversationId: threadId,
              clientTurnId: body.clientTurnId,
              kind: 'follow-up',
              state: 'queued',
              position: 1,
              ownedByCaller: true,
              message: body.message,
              createdAt,
              updatedAt: createdAt,
            };
            const data: ConversationInboxQueuedReceipt = {
              outcome: 'queued',
              conversationId: threadId,
              clientTurnId: body.clientTurnId,
              entry: heldEntry,
            };
            await route.fulfill({ status: 202, json: { success: true, data } });
            return true;
          }
          if (
            method === 'GET' &&
            pathname === `/api/orchestration/conversations/${threadId}/inbox`
          ) {
            await route.fulfill({
              json: {
                success: true,
                data: { entries: heldEntry ? [heldEntry] : [] },
              },
            });
            return true;
          }
          return false;
        },
      });
      await seedDailyDriverChats(page, [
        {
          conversationId: threadId,
          agentSlug: path.agentSlug,
          connectionId: path.connectionId,
          title: stressTitle,
          model: path.model,
        },
        {
          conversationId: STRESS_SIBLING_THREAD,
          agentSlug: 'claude',
          connectionId: 'claude',
          title: 'Stress sibling',
        },
      ]);
      const turns = buildLongSessionTurns({
        threadId,
        provider: path.provider,
        turnCount: 1_000,
      });
      await page.route(
        `**/api/orchestration/conversations/${threadId}/event-window**`,
        createLongSessionEventWindowHandler({
          threadId,
          conversationId: threadId,
          provider: path.provider,
          availableTurns: () => turns,
          currentSessionId: () => shell.sessionIds(threadId).at(-1) ?? threadId,
        }),
      );
      await mockSiblingTranscript(page);
      await openScenarioChat(page, threadId);
      const transcript = transcriptLocator(page);
      await expect(
        transcript.getByText('Transcript fixture 999: prompt.', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 30_000 });
      // Load past the mounted-row budget BEFORE anything is measured over
      // this transcript: an initial window holds ~20 rows, so a cap claim
      // taken there could not fail whatever the product did.
      const { loadedRows } = await pageEarlierBeyondCap(page);
      expect(
        loadedRows,
        `performance-stress (${path.profile}): the transcript must hold more rows than the ${MOUNTED_ROW_CAP}-row mounted budget before the stream is measured over it; loaded ${loadedRows}`,
      ).toBeGreaterThan(MOUNTED_ROW_CAP);

      // 1. Stream while scrolled up: an incoming turn must not hijack the
      // reader's scroll position, and mounted rows must stay bounded.
      await transcript.hover();
      const wheelDelta = await transcript.evaluate(
        (element) =>
          Math.floor(element.scrollHeight / 2) -
          element.clientHeight -
          element.scrollTop,
      );
      const wheelSettlement = await transcript.evaluateHandle((element) => {
        let startOffset: number | undefined;
        const settlement = { moved: false };
        element.addEventListener(
          'wheel',
          (event) => {
            if (event.isTrusted) startOffset = element.scrollTop;
          },
          { passive: true, once: true },
        );
        const onScrollEnd = (event: Event) => {
          if (
            !event.isTrusted ||
            startOffset === undefined ||
            Math.abs(element.scrollTop - startOffset) <= 1
          )
            return;
          settlement.moved = true;
          element.removeEventListener('scrollend', onScrollEnd);
        };
        element.addEventListener('scrollend', onScrollEnd);
        return settlement;
      });
      await page.mouse.wheel(0, wheelDelta || -1);
      await expect
        .poll(
          () => wheelSettlement.evaluate((settlement) => settlement.moved),
          { message: 'wheel input did not move and settle the transcript' },
        )
        .toBe(true);
      await wheelSettlement.dispose();
      const settled: { anchor: { id: string; offset: number } | null } = {
        anchor: null,
      };
      let stableSamples = 0;
      await expect
        .poll(
          async () => {
            const current = await transcript.evaluate((element) => {
              const bounds = element.getBoundingClientRect();
              const row = [
                ...element.querySelectorAll<HTMLElement>(
                  '[data-transcript-row]',
                ),
              ].find((node) => {
                const rect = node.getBoundingClientRect();
                return rect.bottom > bounds.top && rect.top < bounds.bottom;
              });
              return row
                ? {
                    id: row.dataset.transcriptRow!,
                    offset: row.getBoundingClientRect().top - bounds.top,
                  }
                : null;
            });
            stableSamples =
              current &&
              settled.anchor?.id === current.id &&
              Math.abs(settled.anchor.offset - current.offset) <= 1
                ? stableSamples + 1
                : 0;
            settled.anchor = current;
            return stableSamples;
          },
          { message: 'reader anchor did not settle after wheel input' },
        )
        .toBeGreaterThanOrEqual(2);
      if (!settled.anchor) throw new Error('No settled reader anchor');
      const jumpToLatest = page.getByRole('button', {
        name: 'Scroll to bottom',
        exact: true,
      });
      await expect(jumpToLatest).toBeVisible();
      const anchorMonitor = await transcript.evaluateHandle(
        (element, saved) => {
          let maxDrift = 0;
          let frames = 0;
          let frameId = 0;
          const sample = () => {
            const row = Array.from(
              element.querySelectorAll<HTMLElement>('[data-transcript-row]'),
            ).find((node) => node.dataset.transcriptRow === saved.id);
            const drift = row
              ? Math.abs(
                  row.getBoundingClientRect().top -
                    element.getBoundingClientRect().top -
                    saved.offset,
                )
              : Number.POSITIVE_INFINITY;
            maxDrift = Math.max(maxDrift, drift);
            frames += 1;
            frameId = requestAnimationFrame(sample);
          };
          frameId = requestAnimationFrame(sample);
          return {
            async stop() {
              await new Promise(requestAnimationFrame);
              cancelAnimationFrame(frameId);
              return { maxDrift, frames };
            },
          };
        },
        settled.anchor,
      );
      const scrolledTurnId = `dd-stress-${path.profile}-scrolled`;
      const scrolledText = `Scrolled-up stream for ${path.profile}.`;
      await emitTurnEvent(page, {
        threadId,
        turnId: scrolledTurnId,
        provider: path.provider,
        method: 'turn.started',
        extra: { prompt: 'External stress turn' },
      });
      const scrolledDeltas = [scrolledText, ' Second chunk.', ' Third chunk.'];
      for (const delta of scrolledDeltas) {
        await emitTurnEvent(page, {
          threadId,
          turnId: scrolledTurnId,
          provider: path.provider,
          method: 'content.text-delta',
          extra: { itemId: scrolledTurnId, delta },
        });
        await expect(
          transcript.getByText(delta.trim(), { exact: false }),
        ).toBeVisible();
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      const { maxDrift, frames } = await anchorMonitor.evaluate((monitor) =>
        monitor.stop(),
      );
      await anchorMonitor.dispose();
      expect(frames).toBeGreaterThanOrEqual(scrolledDeltas.length);
      const scrollHeldDuringStream = maxDrift <= 2;
      expect(
        maxDrift,
        `performance-stress (${path.profile}): a rendered stream frame moved the reader anchor`,
      ).toBeLessThanOrEqual(2);
      const mountedRowsDuringStream = await mountedTranscriptRows(page);
      await emitTurnEvent(page, {
        threadId,
        turnId: scrolledTurnId,
        provider: path.provider,
        method: 'turn.completed',
        extra: {
          outputText: scrolledDeltas.join(''),
        },
      });
      await jumpToLatest.click();
      await expect(
        transcript.getByText(scrolledText, { exact: false }),
      ).toBeInViewport();

      // 2. Task switch during stream: start a dispatched turn, switch to a
      // sibling conversation mid-stream, come back, and the streamed content
      // must be present exactly once.
      const textarea = page
        .getByRole('group', { name: 'Message composer', exact: true })
        .getByRole('textbox');
      await expect(textarea).toBeVisible({ timeout: 10_000 });
      const requestsBefore = shell.executionRequests.length;
      await textarea.fill('Start the switch turn.');
      await textarea.press('Enter');
      await expect
        .poll(() => shell.executionRequests.length, { timeout: 10_000 })
        .toBe(requestsBefore + 1);
      const switchSessionId = shell.sessionIds(threadId).at(-1);
      if (!switchSessionId)
        throw new Error('Switch turn has no execution Session');
      await expectChatExecutionBound(page, threadId, switchSessionId);
      const switchTurnId = `dd-stress-${path.profile}-switch`;
      const switchMarker = `Switch stream marker for ${path.profile}`;
      await emitTurnEvent(page, {
        threadId: switchSessionId,
        turnId: switchTurnId,
        provider: path.provider,
        method: 'turn.started',
        extra: { prompt: 'Start the switch turn.' },
      });
      await emitTurnEvent(page, {
        threadId: switchSessionId,
        turnId: switchTurnId,
        provider: path.provider,
        method: 'content.text-delta',
        extra: { itemId: switchTurnId, delta: switchMarker },
      });
      await expect(transcript.getByText(switchMarker)).toBeVisible({
        timeout: 5_000,
      });

      await openSiblingConversation(
        page,
        'Stress sibling',
        STRESS_SIBLING_THREAD,
      );
      await expect(
        transcript.getByText(STRESS_SIBLING_REPLY, { exact: true }),
      ).toBeVisible();
      await expect(transcript.getByText(switchMarker)).toHaveCount(0, {
        timeout: 10_000,
      });
      // The turn settles while the reader is away, so the session's own event
      // log carries it — the fixture window grows the same way the server's
      // does, otherwise coming back would only prove the fixture forgot.
      turns.push([
        {
          eventId: `${switchTurnId}-started`,
          method: 'turn.started',
          provider: path.provider,
          threadId: switchSessionId,
          turnId: switchTurnId,
          createdAt: '2026-07-19T11:00:00Z',
          prompt: 'Start the switch turn.',
        },
        {
          eventId: `${switchTurnId}-completed`,
          method: 'turn.completed',
          provider: path.provider,
          threadId: switchSessionId,
          turnId: switchTurnId,
          createdAt: '2026-07-19T11:00:00Z',
          outputText: switchMarker,
        },
      ]);
      await emitTurnEvent(page, {
        threadId: switchSessionId,
        turnId: switchTurnId,
        provider: path.provider,
        method: 'turn.completed',
        extra: { outputText: switchMarker },
      });
      await shell.markCurrentSessionTerminal(threadId);
      await openSiblingConversation(page, stressTitle, threadId);
      await expect(transcript.getByText(switchMarker).first()).toBeVisible({
        timeout: 10_000,
      });
      const markerOccurrences = () =>
        transcript.evaluate(
          (element, marker) =>
            (element.textContent ?? '').split(marker).length - 1,
          switchMarker,
        );
      await expect
        .poll(markerOccurrences, { timeout: 10_000 })
        .toBeGreaterThan(0);
      const taskSwitchStable = (await markerOccurrences()) === 1;
      expect(
        taskSwitchStable,
        `performance-stress (${path.profile}): streamed content must survive a task switch exactly once — '${switchMarker}' occurred ${await markerOccurrences()} time(s)`,
      ).toBe(true);

      const drainRequestsBefore = shell.executionRequests.length;
      const drainAttemptsBefore = sendAttempts;
      await textarea.fill('Open the drain turn.');
      await textarea.press('Enter');
      await expect
        .poll(() => shell.executionRequests.length, { timeout: 10_000 })
        .toBe(drainRequestsBefore + 1);
      const drainSessionId = shell.sessionIds(threadId).at(-1);
      if (!drainSessionId)
        throw new Error('performance drain dispatch returned no child Session');
      await expectChatExecutionBound(page, threadId, drainSessionId);
      const drainTurnId = `dd-stress-${path.profile}-drain`;
      await emitTurnEvent(page, {
        threadId: drainSessionId,
        turnId: drainTurnId,
        provider: path.provider,
        method: 'turn.started',
        extra: { prompt: 'Open the drain turn.' },
      });
      const openDrainMarker = 'Drain turn is streaming.';
      await emitTurnEvent(page, {
        threadId: drainSessionId,
        turnId: drainTurnId,
        provider: path.provider,
        method: 'content.text-delta',
        extra: { itemId: drainTurnId, delta: openDrainMarker },
      });
      await expect(
        transcript.getByText(openDrainMarker, { exact: true }),
      ).toBeVisible();
      await textarea.fill(heldMessage);
      await textarea.press('Enter');
      const queueButton = page.getByRole('button', {
        name: 'Queue · 1 pending',
        exact: true,
      });
      await queueButton.click();
      const queue = page.getByRole('dialog', { name: 'Queue', exact: true });
      const queuedFollowUp = queue.getByText(heldMessage, { exact: true });
      await expect(queuedFollowUp).toBeVisible();
      expect(heldRequests).toHaveLength(1);
      expect(shell.executionRequests.length).toBe(drainRequestsBefore + 1);
      expect(sendAttempts).toBe(drainAttemptsBefore + 2);
      expect(shell.sessionIds(threadId).at(-1)).toBe(drainSessionId);
      await shell.markCurrentSessionTerminal(threadId);
      await emitTurnEvent(page, {
        threadId: drainSessionId,
        turnId: drainTurnId,
        provider: path.provider,
        method: 'turn.completed',
        extra: { outputText: 'Drain turn complete.' },
      });
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          eventId: nextEmittedEventId(),
          threadId: drainSessionId,
          sessionId: drainSessionId,
          provider: path.provider,
          method: 'session.exited',
          exitCode: 0,
          createdAt: new Date().toISOString(),
        },
      });
      await expectChatExecutionBound(page, threadId, drainSessionId, 'exited');
      await expect(queuedFollowUp).toBeVisible();
      const accepted = heldRequests[0];
      if (!accepted || heldEntry?.state !== 'queued')
        throw new Error('Station fixture did not hold the follow-up');
      const paintTurnId = `dd-stress-${path.profile}-paint`;
      const paintSessionId = shell.startHeldFollowUp(accepted);
      const { position: _position, ...queuedEntry } = heldEntry;
      heldEntry = {
        ...queuedEntry,
        state: 'sent',
        sessionId: paintSessionId,
        turnId: paintTurnId,
      };
      expect(paintSessionId).not.toBe(drainSessionId);
      await emitMockOrchestrationEvent(page, 'orchestration:inbox-changed', {
        conversationId: threadId,
      });
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          eventId: nextEmittedEventId(),
          threadId: paintSessionId,
          sessionId: paintSessionId,
          provider: path.provider,
          method: 'session.started',
          createdAt: new Date().toISOString(),
        },
        conversation: {
          conversationId: threadId,
          currentSessionId: paintSessionId,
        },
      });
      await expect(
        queue.getByText('Queue is empty', { exact: true }),
      ).toBeVisible();
      await expect(queuedFollowUp).toHaveCount(0);
      await queue
        .getByRole('button', { name: 'Close queue', exact: true })
        .click();
      await expectChatExecutionBound(page, threadId, paintSessionId);

      // 4. Delta-to-paint samples on the drained turn, measured in-page at
      // requestAnimationFrame resolution from SSE emit to the frame in which
      // the delta text is part of the transcript DOM.
      await emitTurnEvent(page, {
        threadId: paintSessionId,
        turnId: paintTurnId,
        provider: path.provider,
        method: 'turn.started',
        extra: { prompt: heldMessage, clientTurnId: accepted.clientTurnId },
      });
      await expect(
        transcript.getByText(heldMessage, { exact: true }),
      ).toBeVisible();
      const deltaPaintSamplesMs: number[] = [];
      const paintMarkers: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        const marker = `PAINTMARK${index}X`;
        paintMarkers.push(marker);
        const sample = await page.evaluate(
          async ({ event, marker: target }) => {
            const start = performance.now();
            (
              window as unknown as {
                __mockOrchestrationSse: {
                  emit: (type: string, payload: unknown) => void;
                };
              }
            ).__mockOrchestrationSse.emit('orchestration:event', { event });
            await new Promise<void>((resolve, reject) => {
              const deadline = start + 5_000;
              const check = () => {
                if (
                  document
                    .querySelector('.chat-messages')
                    ?.textContent?.includes(target)
                )
                  return resolve();
                if (performance.now() > deadline)
                  return reject(new Error(`delta '${target}' never painted`));
                requestAnimationFrame(check);
              };
              check();
            });
            return Math.round(performance.now() - start);
          },
          {
            event: {
              eventId: nextEmittedEventId(),
              provider: path.provider,
              threadId: paintSessionId,
              turnId: paintTurnId,
              createdAt: new Date().toISOString(),
              method: 'content.text-delta',
              itemId: paintTurnId,
              delta: `${marker} `,
            },
            marker,
          },
        );
        deltaPaintSamplesMs.push(sample);
      }
      await emitTurnEvent(page, {
        threadId: paintSessionId,
        turnId: paintTurnId,
        provider: path.provider,
        method: 'turn.completed',
        extra: { outputText: `${paintMarkers.join(' ')} ` },
      });
      await expectSettled(page, 2_000);
      await expectChatSelected(page, threadId);
      await expect(
        page.getByRole('button', { name: /^Queue · \d+ pending$/ }),
      ).toHaveCount(0);
      const queueDrained =
        heldRequests.length === 1 &&
        sendAttempts === drainAttemptsBefore + 2 &&
        shell.executionRequests.length === drainRequestsBefore + 1;
      expect(
        queueDrained,
        'the browser must not resend a Station-held follow-up',
      ).toBe(true);

      await attachScenarioObservation(
        testInfo,
        `performance-stress-${path.profile}`,
        [
          {
            profile: path.profile,
            surface: 'ui',
            scenario: 'performance-stress',
            capability: 'performance-stress',
            repetition: 1,
            scrollHeldDuringStream,
            taskSwitchStable,
            queueDrained,
            mountedRowsDuringStream,
            loadedRows,
            mountedRowCap: MOUNTED_ROW_CAP,
            settled: await readSettled(page),
            deltaPaintSamplesMs,
          },
        ],
      );
    });
});
