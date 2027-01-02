import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import {
  CONVERSATION_HANDOFF_CARRIED_FIELDS,
  CONVERSATION_HANDOFF_DISCLOSURE_LABELS,
  CONVERSATION_HANDOFF_RESET_FIELDS,
  type ConversationInboxEntry,
} from '@kontourai/station-contracts/orchestration';
import { buildThreadUsageTree } from '@kontourai/station-shared/thread-usage-tree';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { createDailyDriverScenarioObservation } from '../scripts/lib/daily-driver-scenario-observation.mjs';
import {
  completeDispatchedTurn,
  expectSettled,
  type ShellAgentPath,
  seedDailyDriverChats,
  seedDailyDriverShell,
  transcriptLocator,
} from './helpers/daily-driver-shell';
import { foregroundMessageReceipt } from './helpers/execution-receipt';
import { test } from './helpers/fixture-audit';
import { composerModelTrigger, modelPicker } from './helpers/model-picker';
import { waitForMockOrchestrationSse } from './helpers/orchestration';
import { closeRunSetup } from './helpers/run-setup';

/**
 * Mid-conversation switching journeys (archive#3307, mechanism map from the
 * issue's "what the mechanism should assert" section):
 *
 * 1. In-place model switch: the composer's model picker sets a per-turn
 *    override, the next dispatch carries it, and the switched turn's
 *    provenance card reports the new model. The deterministic backend stamps
 *    `effectiveModel`/`reportedModel` event metadata FROM THE CAPTURED
 *    DISPATCH REQUEST, and the card renders through the real shared
 *    provenance fold (`turn-provenance-fold.ts`) — so a UI that fails to
 *    carry the switch produces a card naming the old model and the test
 *    reds. Server-side `resolveModelLaunchPlan` enforcement is covered by
 *    `execution-target-execution.test.ts`; this spec binds the browser half:
 *    picker → dispatch payload → event metadata → rendered provenance.
 *
 * 2. Agent/engine handoff: the actual composer action opens the Continue-with
 *    dialog, discloses carried/reset state, confirms a configured target,
 *    dispatches the explicit handoff route, keeps the conversation identity,
 *    and renders the durable boundary returned by the conversation event
 *    window. Fork remains a separate feature and is not credited here.
 */

const MODEL_ALPHA = 'claude-sonnet-4-20250514';
const MODEL_BRAVO = 'claude-haiku-mid-switch';

const SWITCH_CONVERSATION = 'dd-switch-model';
const HANDOFF_CONVERSATION = 'dd-agent-handoff';
const FORK_CONVERSATION = 'dd-fork-source';
const RESEND_CONVERSATION = 'dd-resend-source';
const HANDOFF_SESSION = 'dd-agent-handoff:session:1';
const OBSERVATION_DIR_ENV = 'STATION_DAILY_DRIVER_SCENARIO_OBSERVATION_DIR';
const WRAPPER_ENV = 'STATION_DAILY_DRIVER_SCENARIO_OBSERVATION_WRAPPER';
const SOURCE_REVISION_ENV = 'STATION_DAILY_DRIVER_SCENARIO_SOURCE_REVISION';

async function attachHandoffObservation(
  testInfo: TestInfo,
  observation: Record<string, unknown>,
) {
  const artifact = createDailyDriverScenarioObservation({
    sourceRevision: process.env[SOURCE_REVISION_ENV] ?? 'unverified',
    observations: [observation],
  });
  const serialized = JSON.stringify(artifact);
  await testInfo.attach('daily-driver-scenario-agent-engine-handoff', {
    body: serialized,
    contentType: 'application/json',
  });
  const directory = process.env[OBSERVATION_DIR_ENV];
  if (process.env[WRAPPER_ENV] === '1' && directory)
    writeFileSync(join(directory, 'agent-engine-handoff.json'), serialized, {
      encoding: 'utf8',
      flag: 'wx',
    });
}

const SHELL_AGENTS = [
  {
    agentSlug: 'claude',
    provider: 'claude',
    runtimeName: 'Claude Runtime',
    connectionId: 'claude',
    models: [
      { id: MODEL_ALPHA, name: 'Claude Sonnet 4' },
      { id: MODEL_BRAVO, name: 'Claude Haiku Mid Switch' },
    ],
    defaultModel: MODEL_ALPHA,
  },
  {
    agentSlug: 'codex',
    provider: 'codex',
    runtimeName: 'Codex Runtime',
    connectionId: 'codex',
    models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex' }],
    defaultModel: 'gpt-5-codex',
  },
];

const SHELL_CONVERSATIONS = [
  { id: SWITCH_CONVERSATION, title: 'Model switch chat', agentSlug: 'claude' },
  {
    id: HANDOFF_CONVERSATION,
    title: 'Agent handoff chat',
    agentSlug: 'claude',
  },
  { id: FORK_CONVERSATION, title: 'Fork source chat', agentSlug: 'claude' },
];

async function openChat(page: Page, conversationId: string) {
  await page.goto(`/?dock=open&maximize=true&chat=${conversationId}`);
  await waitForMockOrchestrationSse(page);
}

function provenanceCardForTurn(page: Page, turnId: string) {
  return page.locator(
    `section[aria-label="Answer provenance for turn ${turnId}"]`,
  );
}

async function expectCardReportsModel(
  page: Page,
  turnId: string,
  model: string,
  answer: string,
) {
  const turn = transcriptLocator(page)
    .getByRole('article')
    .filter({
      has: page.getByText(answer, { exact: true }),
    });
  await turn.locator('.turn-footer').hover();
  await turn.getByRole('button', { name: 'More answer actions' }).click();
  await page.getByRole('menuitem', { name: 'Answer details' }).click();
  const card = provenanceCardForTurn(page, turnId);
  await expect(card).toBeVisible({ timeout: 10_000 });
  const reportedRow = card.locator('.turn-provenance__row', {
    hasText: 'Model reported by engine',
  });
  await expect(
    reportedRow,
    `TurnProvenanceCard for '${turnId}' must report the model the dispatch actually carried`,
  ).toContainText(model);
  const requestedRow = card.locator('.turn-provenance__row', {
    hasText: 'Model requested',
  });
  await expect(requestedRow).toContainText(model);
  await page.getByRole('button', { name: 'Close provenance' }).click();
}

/** Picks a model through the composer's real picker. */
async function selectComposerModel(
  page: Page,
  currentName: string,
  optionName: RegExp,
) {
  const modelButton = composerModelTrigger(
    page.locator('.chat-dock'),
    currentName,
  );
  await expect(modelButton).toBeEnabled({ timeout: 10_000 });
  await modelButton.click();
  const picker = modelPicker(page);
  await expect(picker).toBeVisible({ timeout: 5_000 });
  await picker.getByRole('button', { name: optionName }).click();
  await expect(picker).toBeVisible();
  await picker.press('Escape');
  await expect(picker).toBeHidden();
}

/**
 * `TurnActionsMenu.tsx` renders "Fork from here…" as a `menuitem` behind the
 * per-turn "More answer actions" overflow trigger — there is no directly
 * clickable button by this name (`MessageBubble.sessionLineageIdentity.
 * test.tsx:179` asserts exactly that negative). Open the overflow first.
 */
async function forkFromHere(page: Page) {
  await page
    .locator('.turn-footer')
    .filter({ has: page.getByRole('button', { name: 'More answer actions' }) })
    .hover();
  await page.getByRole('button', { name: 'More answer actions' }).click();
  await page.getByRole('menuitem', { name: 'Fork from here' }).click();
}

test.describe('daily-driver mid-conversation switching (station#3307)', () => {
  test('in-place model switch: the switched turn dispatches and reports the new model in one conversation', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const shell = await seedDailyDriverShell(page, {
      agents: SHELL_AGENTS,
      conversations: SHELL_CONVERSATIONS,
    });
    await seedDailyDriverChats(page, [
      {
        conversationId: SWITCH_CONVERSATION,
        agentSlug: 'claude',
        connectionId: 'claude',
        title: 'Model switch chat',
        model: MODEL_ALPHA,
      },
    ]);
    await openChat(page, SWITCH_CONVERSATION);
    const textarea = page.locator('textarea[placeholder*="Write a message"]');
    await expect(textarea).toBeVisible({ timeout: 15_000 });
    const transcript = transcriptLocator(page);

    // Turn 1 runs on a model this test picked through the same picker the
    // switch will use. Establishing the pre-switch model explicitly (rather
    // than inheriting whatever the reopened session resolved) keeps the
    // before/after comparison a fact about the switch.
    await selectComposerModel(
      page,
      'Agent & model: Claude Runtime, Claude Sonnet 4',
      /^Claude Sonnet 4/,
    );
    await closeRunSetup(page);
    await textarea.fill('First turn on the picked model.');
    await closeRunSetup(page);
    await textarea.press('Enter');
    await expect
      .poll(() => shell.executionRequests.length, { timeout: 10_000 })
      .toBe(1);
    const firstRequest = shell.executionRequests[0]!;
    expect(
      firstRequest.target?.model?.override,
      'turn 1 must dispatch the model picked before the switch',
    ).toBe(MODEL_ALPHA);
    const firstModel = firstRequest.target?.model?.override ?? '';
    await completeDispatchedTurn(page, {
      threadId: SWITCH_CONVERSATION,
      turnId: 'dd-switch-turn-1',
      provider: 'claude',
      userText: 'First turn on the picked model.',
      reply: 'First reply before the switch.',
      metadata: { effectiveModel: firstModel, reportedModel: firstModel },
    });
    await expect(
      transcript.getByText('First reply before the switch.', { exact: true }),
    ).toBeVisible({ timeout: 5_000 });
    await expectSettled(page);
    await expectCardReportsModel(
      page,
      'dd-switch-turn-1',
      MODEL_ALPHA,
      'First reply before the switch.',
    );
    // The shared shell's dispatch table (`daily-driver-shell.ts`) mirrors the
    // real product's one-Session-per-turn continuation contract: it 409s
    // ("Current Session is not terminal") a second dispatch on the same
    // conversation until the prior turn's Session is marked terminal, exactly
    // the transition `conversation-agreement` and `performance-stress` drive
    // explicitly after every turn. Switching models in place still dispatches
    // the next turn as a continuation, so it needs the same step.
    await shell.markCurrentSessionTerminal(SWITCH_CONVERSATION);

    // Switch the model IN PLACE through the composer's model picker.
    await selectComposerModel(
      page,
      'Agent & model: Claude Runtime, Claude Sonnet 4',
      /^Claude Haiku Mid Switch/,
    );
    // The composer names the switched model, so the switch is visible session
    // state rather than a silent per-turn side effect.
    await expect(
      composerModelTrigger(
        page.locator('.chat-dock'),
        'Agent & model: Claude Runtime, Claude Haiku Mid Switch',
      ),
      'the composer must name the model the next turn will ask for',
    ).toHaveAccessibleName(
      'Agent & model: Claude Runtime, Claude Haiku Mid Switch',
      {
        timeout: 5_000,
      },
    );

    // Turn 2 in the SAME conversation must dispatch the new model, and the
    // switched turn's provenance card must report it.
    await closeRunSetup(page);
    await textarea.fill('Second turn after the switch.');
    await closeRunSetup(page);
    await textarea.press('Enter');
    await expect
      .poll(() => shell.executionRequests.length, { timeout: 10_000 })
      .toBe(2);
    const secondRequest = shell.executionRequests[1]!;
    expect(
      secondRequest.conversationId,
      'the model switch must stay in the same conversation',
    ).toBe(SWITCH_CONVERSATION);
    expect(
      secondRequest.target?.model?.override,
      'turn 2 must dispatch the switched model override',
    ).toBe(MODEL_BRAVO);
    const secondModel = secondRequest.target?.model?.override ?? '';
    // Continuation assigns a NEW child Session id (the shell's dispatch
    // table never reuses the predecessor's), so turn 2's events must be
    // stamped with that id — not the terminal turn-1 Session — or they
    // target a Session the currently-open tab no longer points at.
    const secondSessionId = shell.sessionIds(SWITCH_CONVERSATION).at(-1);
    if (!secondSessionId)
      throw new Error('model-switch dispatch returned no child Session');
    await completeDispatchedTurn(page, {
      threadId: secondSessionId,
      turnId: 'dd-switch-turn-2',
      provider: 'claude',
      userText: 'Second turn after the switch.',
      reply: 'Second reply after the switch.',
      metadata: { effectiveModel: secondModel, reportedModel: secondModel },
    });
    await expect(
      transcript.getByText('Second reply after the switch.', { exact: true }),
    ).toBeVisible({ timeout: 5_000 });
    await expectSettled(page);
    await expectCardReportsModel(
      page,
      'dd-switch-turn-2',
      MODEL_BRAVO,
      'Second reply after the switch.',
    );
    // The earlier turn's provenance still names the model IT ran on — a
    // switch must not rewrite history.
    await expectCardReportsModel(
      page,
      'dd-switch-turn-1',
      MODEL_ALPHA,
      'First reply before the switch.',
    );
  });

  test('a reply that arrives before the receipt for its message still shows', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const original = window.fetch;
      window.fetch = async (...call) => {
        const response = await original(...call);
        const { url, method } = new Request(...call);
        if (method === 'POST' && url.endsWith('/api/orchestration/chat'))
          await new Promise<void>((resolve) => {
            (
              window as Window & { deliverReceipt?: () => void }
            ).deliverReceipt = resolve;
          });
        return response;
      };
    });
    const shell = await seedDailyDriverShell(page, {
      agents: SHELL_AGENTS,
      conversations: SHELL_CONVERSATIONS,
    });
    await seedDailyDriverChats(page, [
      {
        conversationId: SWITCH_CONVERSATION,
        agentSlug: 'claude',
        connectionId: 'claude',
        title: 'Model switch chat',
        model: MODEL_ALPHA,
      },
    ]);
    await openChat(page, SWITCH_CONVERSATION);
    const textarea = page.locator('textarea[placeholder*="Write a message"]');
    const deliverReceipt = () =>
      page.evaluate(() =>
        (window as Window & { deliverReceipt?: () => void }).deliverReceipt?.(),
      );
    // The second message starts a new Session, which only its receipt or
    // Station's own announcement can name.
    for (const turn of [1, 2]) {
      await textarea.fill(`Message ${turn}`);
      await textarea.press('Enter');
      await expect.poll(() => shell.executionRequests.length).toBe(turn);
      await completeDispatchedTurn(page, {
        threadId: shell.sessionIds(SWITCH_CONVERSATION).at(-1)!,
        turnId: `dd-early-${turn}`,
        provider: 'claude',
        userText: `Message ${turn}`,
        reply: `Reply ${turn}`,
      });
      await expect(
        transcriptLocator(page).getByText(`Reply ${turn}`, { exact: true }),
      ).toBeVisible({ timeout: 5_000 });
      await deliverReceipt();
      await expectSettled(page);
      await shell.markCurrentSessionTerminal(SWITCH_CONVERSATION);
    }
    await expect(
      transcriptLocator(page).getByText('Reply 2', { exact: true }),
    ).toHaveCount(1);
  });

  test.describe('the phone bar while its file loads', () => {
    test.use({
      serviceWorkers: 'block',
      viewport: { width: 390, height: 844 },
    });

    test('names the chat and goes back at once, and nothing moves when it arrives', async ({
      page,
    }, testInfo) => {
      const barFile = /\/ChatDockMobileHeader(?:-[\w-]+\.js|\.tsx)(?:\?.*)?$/;
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(barFile, async (route) => {
        await released;
        await route.continue();
      });
      await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: SHELL_CONVERSATIONS,
      });
      await seedDailyDriverChats(page, [
        {
          conversationId: SWITCH_CONVERSATION,
          agentSlug: 'claude',
          connectionId: 'claude',
          title: 'Model switch chat',
          model: MODEL_ALPHA,
        },
      ]);
      const bar = page.locator('.chat-dock__mobile-header');
      const title = bar.locator('.chat-dock__mobile-title-text');
      const under = bar.locator('.chat-dock__mobile-eyebrow');
      const back = bar.getByRole('button', { name: 'Chats', exact: true });
      const menu = bar.getByRole('button', { name: 'Chat actions' });
      const picture = async (name: string) => {
        const directory = process.env.STATION_UI_EVIDENCE_DIR;
        if (!directory) return;
        mkdirSync(directory, { recursive: true });
        for (const theme of ['dark', 'light'] as const) {
          await page.emulateMedia({ colorScheme: theme });
          const file = `bar-${name}-${theme}.png`;
          const image = await page.screenshot({
            path: testInfo.outputPath(file),
            animations: 'disabled',
          });
          writeFileSync(join(directory, file), image);
        }
      };
      try {
        await openChat(page, SWITCH_CONVERSATION);
        await expect(title).toHaveText('Model switch chat');
        await expect(menu).toHaveCount(0);
        const text = await under.textContent();
        const box = (target: typeof title) =>
          target.evaluate((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return [x, y, width, height].map(Math.round);
          });
        const places = () =>
          Promise.all([box(bar), box(title), box(under), box(back)]);
        const waiting = await places();
        const target = (await back.boundingBox())!;
        expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(
          44,
        );
        await picture('waiting');
        release();
        await expect(menu).toBeVisible();
        expect(await under.textContent()).toBe(text);
        expect(await places()).toEqual(waiting);
        await picture('loaded');
      } finally {
        release();
      }
    });

    test('Back works before the bar has loaded', async ({ page }) => {
      const barFile = /\/ChatDockMobileHeader(?:-[\w-]+\.js|\.tsx)(?:\?.*)?$/;
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(barFile, async (route) => {
        await released;
        await route.continue();
      });
      await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: SHELL_CONVERSATIONS,
      });
      await seedDailyDriverChats(page, [
        {
          conversationId: SWITCH_CONVERSATION,
          agentSlug: 'claude',
          connectionId: 'claude',
          title: 'Model switch chat',
          model: MODEL_ALPHA,
        },
      ]);
      try {
        await openChat(page, SWITCH_CONVERSATION);
        const bar = page.locator('.chat-dock__mobile-header');
        await bar.getByRole('button', { name: 'Chats', exact: true }).click();
        await expect(bar.locator('.chat-dock__mobile-title-text')).toHaveText(
          'Chats',
        );
        await expect(
          page.locator('.chat-dock').getByText('Agent handoff chat'),
        ).toBeVisible();
      } finally {
        release();
      }
    });
  });

  test.describe('the model a person chose', () => {
    const OPUS = 'claude-opus-5-6';
    const SONNET = 'claude-sonnet-5-6';
    const seed = async (
      page: Page,
      claude: Partial<ShellAgentPath>,
      chosen: string,
    ) => {
      const shell = await seedDailyDriverShell(page, {
        agents: [
          { ...SHELL_AGENTS[0]!, defaultModel: SONNET, ...claude },
          SHELL_AGENTS[1]!,
        ],
        conversations: SHELL_CONVERSATIONS,
      });
      await seedDailyDriverChats(page, [
        {
          conversationId: SWITCH_CONVERSATION,
          agentSlug: 'claude',
          connectionId: 'claude',
          title: 'Model switch chat',
          model: chosen,
        },
      ]);
      return shell;
    };
    const composer = (page: Page) =>
      page.locator('textarea[placeholder*="Write a message"]');

    async function picture(page: Page, testInfo: TestInfo, name: string) {
      const directory = process.env.STATION_UI_EVIDENCE_DIR;
      if (!directory) return;
      mkdirSync(directory, { recursive: true });
      for (const width of [1440, 390])
        for (const theme of ['dark', 'light'] as const) {
          await page.setViewportSize({
            width,
            height: width < 769 ? 844 : 900,
          });
          await page.emulateMedia({ colorScheme: theme });
          await expect(composer(page)).toBeInViewport();
          const file = `${name}-${width}-${theme}.png`;
          const image = await page.screenshot({
            path: testInfo.outputPath(file),
            animations: 'disabled',
          });
          writeFileSync(join(directory, file), image);
        }
    }

    test('says once that another model answered', async ({
      page,
    }, testInfo) => {
      test.setTimeout(120_000);
      const shell = await seed(
        page,
        {
          models: [
            { id: SONNET, name: 'Claude Sonnet 5.6' },
            { id: 'opus', name: 'Claude Opus', resolvedModel: OPUS },
          ],
        },
        'opus',
      );
      await openChat(page, SWITCH_CONVERSATION);
      await expect(composer(page)).toBeVisible({ timeout: 15_000 });
      const said = page.locator('.transcript-change__pill');
      const send = async (turn: number, text: string, by: string) => {
        await closeRunSetup(page);
        await composer(page).fill(text);
        await closeRunSetup(page);
        await composer(page).press('Enter');
        await expect
          .poll(() => shell.executionRequests.length, { timeout: 10_000 })
          .toBe(turn);
        await completeDispatchedTurn(page, {
          threadId: shell.sessionIds(SWITCH_CONVERSATION).at(-1)!,
          turnId: `dd-answered-${turn}`,
          provider: 'claude',
          userText: text,
          reply: `Answer ${turn}: the tide table lists four high waters.`,
          metadata: { effectiveModel: 'opus', reportedModel: by },
        });
        await expect(
          transcriptLocator(page).getByText(`Answer ${turn}:`),
        ).toBeVisible({ timeout: 5_000 });
        await expectSettled(page);
        await shell.markCurrentSessionTerminal(SWITCH_CONVERSATION);
      };
      await send(1, 'When is high water on Friday?', OPUS);
      await expect(said).toHaveCount(0);
      await send(2, 'And on Saturday?', SONNET);
      await expect(said).toHaveText([
        'Asked for Claude Opus 5.6, Claude Sonnet 5.6 answered',
      ]);
      await send(3, 'And on Sunday?', SONNET);
      await expect(said).toHaveText([
        'Asked for Claude Opus 5.6, Claude Sonnet 5.6 answered',
      ]);
      await picture(page, testInfo, 'answered');
    });

    test('keeps the choice when the engine cannot list its models', async ({
      page,
    }, testInfo) => {
      const shell = await seed(
        page,
        { catalogSource: 'none', models: [] },
        OPUS,
      );
      await openChat(page, SWITCH_CONVERSATION);
      await expect(
        page.getByText('Couldn’t check the model list. Your choice is kept.'),
      ).toBeVisible({ timeout: 15_000 });
      await picture(page, testInfo, 'unchecked');
      await closeRunSetup(page);
      await composer(page).fill('Which model is this?');
      await composer(page).press('Enter');
      await expect.poll(() => shell.executionRequests.length).toBe(1);
      expect(shell.executionRequests[0]!.target?.model?.override).toBe(OPUS);
    });

    test('says when the chosen model is gone and what is used instead', async ({
      page,
    }, testInfo) => {
      await seed(
        page,
        { models: [{ id: SONNET, name: 'Claude Sonnet 5.6' }] },
        'claude-opus-4-1',
      );
      await openChat(page, SWITCH_CONVERSATION);
      const gone = page.getByText(
        'Claude Opus 4.1 is no longer offered. Using Claude Sonnet 5.6.',
      );
      await expect(gone).toBeVisible({ timeout: 15_000 });
      await picture(page, testInfo, 'gone');
      await page.reload();
      await expect(gone).toBeVisible({ timeout: 15_000 });
    });
  });

  test('a queue held on a gone model says so, keeps new messages behind it, and goes on with one pick', async ({
    page,
  }, testInfo) => {
    const entry = (
      key: string,
      message: string,
      patch: Partial<ConversationInboxEntry>,
    ): ConversationInboxEntry => ({
      conversationId: SWITCH_CONVERSATION,
      clientTurnId: key,
      kind: 'follow-up',
      ownedByCaller: true,
      state: 'queued',
      message,
      createdAt: '2026-08-18T12:00:02.000Z',
      updatedAt: '2026-08-18T12:00:02.000Z',
      ...patch,
    });
    const gone = 'claude-opus-4-1';
    let queue = [
      entry('one', 'List the tide times for Friday.', {
        position: 1,
        model: gone,
        heldModel: gone,
      }),
      entry('two', 'Then compare them with Saturday.', {
        position: 2,
        model: gone,
      }),
      entry('three', 'Write both up for the harbour notice.', {
        position: 3,
        model: 'claude-haiku-5-5',
      }),
    ];
    const answers: unknown[] = [];
    await seedDailyDriverShell(page, {
      agents: [
        {
          ...SHELL_AGENTS[0]!,
          defaultModel: 'claude-sonnet-5-6',
          models: [
            { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
            { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
          ],
        },
        SHELL_AGENTS[1]!,
      ],
      conversations: SHELL_CONVERSATIONS,
      queued: (id) => (id === SWITCH_CONVERSATION ? queue : []),
      extraRoutes: async (path, route) => {
        if (
          route.request().method() !== 'POST' ||
          !path.endsWith(`/conversations/${SWITCH_CONVERSATION}/inbox`)
        )
          return false;
        answers.push(route.request().postDataJSON());
        queue = [];
        await route.fulfill({ json: { success: true } });
        return true;
      },
    });
    await seedDailyDriverChats(page, [
      {
        conversationId: SWITCH_CONVERSATION,
        agentSlug: 'claude',
        connectionId: 'claude',
        title: 'Harbour tides',
      },
    ]);
    await openChat(page, SWITCH_CONVERSATION);
    // The chat's status says it, and leads to the same list as the count in
    // the message box.
    const status = page.getByRole('button', {
      name: '3 messages waiting. Claude Opus 4.1 is no longer offered. Choose a model',
      exact: true,
    });
    const count = page.getByRole('button', { name: 'Waiting · 3' });
    const list = page.getByRole('dialog', { name: 'Waiting messages' });
    const question = list.getByRole('group', {
      name: 'Claude Opus 4.1 is no longer offered. Which model should answer?',
      exact: true,
    });
    const all = list.getByRole('button', { name: 'Use for all 3' });
    await expect(status).toBeVisible({ timeout: 15_000 });
    const directory = process.env.STATION_UI_EVIDENCE_DIR;
    if (directory) mkdirSync(directory, { recursive: true });
    const shot = async (file: string) => {
      const image = await page.screenshot({
        path: testInfo.outputPath(file),
        animations: 'disabled',
      });
      if (directory) writeFileSync(join(directory, file), image);
    };
    for (const width of [1440, 390])
      for (const theme of ['dark', 'light'] as const) {
        await page.setViewportSize({ width, height: width < 769 ? 844 : 900 });
        await page.emulateMedia({ colorScheme: theme });
        const box = page.locator('.chat-input__capsule').last();
        const place = await box.boundingBox();
        await expect(status).toBeInViewport({ ratio: 1 });
        await shot(`held-${width}-${theme}.png`);
        for (const way of [status, count]) {
          await way.click();
          await expect(question).toBeVisible();
          await expect(all).toBeInViewport({ ratio: 1 });
          await expect(list.getByRole('radio').first()).toBeChecked();
          if (way === status) await shot(`held-list-${width}-${theme}.png`);
          await page.keyboard.press('Escape');
          await expect(list).toHaveCount(0);
        }
        // Looking changes nothing, and the box to write in never moved.
        expect(await box.boundingBox()).toEqual(place);
        expect(answers).toEqual([]);
      }
    await page.reload();
    await status.click({ timeout: 15_000 });
    for (const control of [
      all,
      list.getByRole('button', { name: 'Only the first' }),
    ])
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await list.getByRole('radio', { name: 'Haiku 5.5' }).click();
    await all.click();
    await expect(list).toHaveCount(0);
    await expect(status).toHaveCount(0);
    expect(answers).toEqual([
      {
        kind: 'choose-model',
        key: 'one',
        held: gone,
        model: 'claude-haiku-5-5',
        all: true,
      },
    ]);
  });

  test.describe('first-use Fork', () => {
    test.use({ serviceWorkers: 'block' });

    test('closing the source chat retires a Fork whose picker is still loading', async ({
      page,
    }) => {
      const shell = await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: SHELL_CONVERSATIONS,
      });
      await seedDailyDriverChats(page, [
        {
          conversationId: FORK_CONVERSATION,
          agentSlug: 'claude',
          connectionId: 'claude',
          title: 'Fork source chat',
          model: MODEL_BRAVO,
        },
      ]);
      const pickerModule =
        /\/ConversationBoundaryDialogs(?:-[\w-]+\.js|\.tsx)(?:\?.*)?$/;
      let markHeld!: (url: string) => void;
      const held = new Promise<string>((resolve) => {
        markHeld = resolve;
      });
      let release!: () => void;
      const waitForRelease = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(pickerModule, async (route) => {
        markHeld(route.request().url());
        await waitForRelease;
        await route.continue();
      });
      const forkRequests: string[] = [];
      page.on('request', (request) => {
        if (
          request.method() === 'POST' &&
          new URL(request.url()).pathname.endsWith('/fork')
        )
          forkRequests.push(request.url());
      });
      await openChat(page, FORK_CONVERSATION);
      const textarea = page.locator('textarea[placeholder*="Write a message"]');
      await closeRunSetup(page);
      await textarea.fill('Parent branch prompt.');
      await closeRunSetup(page);
      await textarea.press('Enter');
      await expect.poll(() => shell.executionRequests.length).toBe(1);
      const answer = 'Parent branch answer.';
      await completeDispatchedTurn(page, {
        threadId: FORK_CONVERSATION,
        turnId: 'dd-fork-source-turn',
        provider: 'claude',
        userText: 'Parent branch prompt.',
        reply: answer,
        metadata: { effectiveModel: MODEL_BRAVO, reportedModel: MODEL_BRAVO },
      });
      await expectSettled(page);
      const source = transcriptLocator(page).getByText(answer, { exact: true });
      const dialog = page.getByRole('dialog', { name: 'Fork from here' });
      const close = page
        .getByRole('button', { name: 'Close chat', exact: true })
        .filter({ visible: true });
      const pickerResponse = page.waitForResponse(pickerModule);
      try {
        await expect(source).toBeVisible();
        expect(new URL(page.url()).searchParams.get('chat')).toBe(
          FORK_CONVERSATION,
        );
        await forkFromHere(page);
        const url = await held;
        await expect(dialog).toHaveCount(0);
        await close.focus();
        await expect(close).toBeFocused();
        await page.keyboard.press('Enter');
        await expect
          .poll(() => new URL(page.url()).searchParams.get('chat'))
          .toBeNull();
        await expect(source).toHaveCount(0);
        await expect(close).toHaveCount(0);
        release();
        expect((await pickerResponse).ok()).toBe(true);
        await page.evaluate(async (moduleUrl) => {
          await import(/* @vite-ignore */ moduleUrl);
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        }, url);
        await expect(dialog).toHaveCount(0);
        expect(forkRequests).toEqual([]);
      } finally {
        release();
      }
    });
  });

  test('same-provider fork retries idempotently, opens one child, and then diverges without replacing its parent', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const childId = 'dd-fork-child-same-provider';
    const conversations = [...SHELL_CONVERSATIONS];
    const forkBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;
    const shell = await seedDailyDriverShell(page, {
      agents: SHELL_AGENTS,
      conversations,
      extraRoutes: async (path, route) => {
        if (
          path ===
            `/api/agents/claude/conversations/${FORK_CONVERSATION}/fork` &&
          route.request().method() === 'POST'
        ) {
          forkBodies.push(route.request().postDataJSON());
          attempt += 1;
          shell.recordFork(
            FORK_CONVERSATION,
            { id: childId, title: 'Same-provider child', agentSlug: 'claude' },
            'dd-fork-source-turn',
          );
          if (attempt === 1) {
            // The server committed the deterministic child, but the response
            // was lost. Retrying must reuse the same key and resolve that one
            // child rather than create another.
            await route.abort('failed');
            return true;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                conversationId: childId,
                branchPointTurnId: 'dd-fork-source-turn',
                continuation: 'replay-seed',
                disclosure:
                  'Station replay carries the selected transcript only. Engine cursor, tool state, and approval state do not carry.',
                idempotent: true,
              },
            }),
          });
          return true;
        }
        return false;
      },
    });
    await seedDailyDriverChats(page, [
      {
        conversationId: FORK_CONVERSATION,
        agentSlug: 'claude',
        connectionId: 'claude',
        title: 'Fork source chat',
        model: MODEL_BRAVO,
      },
    ]);
    await openChat(page, FORK_CONVERSATION);
    const textarea = page.locator('textarea[placeholder*="Write a message"]');
    await closeRunSetup(page);
    await textarea.fill('Parent branch prompt.');
    await closeRunSetup(page);
    await textarea.press('Enter');
    await expect.poll(() => shell.executionRequests.length).toBe(1);
    await completeDispatchedTurn(page, {
      threadId: FORK_CONVERSATION,
      turnId: 'dd-fork-source-turn',
      provider: 'claude',
      userText: 'Parent branch prompt.',
      reply: 'Parent branch answer.',
      metadata: { effectiveModel: MODEL_BRAVO, reportedModel: MODEL_BRAVO },
    });
    await expectSettled(page);

    await forkFromHere(page);
    const dialog = page.getByRole('dialog', { name: 'Fork from here' });
    await expect(dialog).toContainText(
      'Opens a new chat from here. This chat stays as it is.',
    );
    const sourceAgent = dialog.getByRole('button', {
      name: /^Agent & model: Claude/,
    });
    await expect(sourceAgent).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await forkFromHere(page);
    await expect(sourceAgent).toBeVisible();
    const forkWithSource = dialog.getByRole('button', {
      name: /^Fork with Claude/,
    });
    await forkWithSource.click();
    await expect(dialog.getByRole('alert')).toContainText(
      /Could not reach Station/i,
    );
    await forkWithSource.click();

    await expect
      .poll(() => new URL(page.url()).searchParams.get('chat'))
      .toBe(childId);
    expect(forkBodies).toHaveLength(2);
    expect(forkBodies[0]?.idempotencyKey).toBe(forkBodies[1]?.idempotencyKey);
    expect(forkBodies[1]).toMatchObject({
      targetAgent: 'claude',
      branchPointTurnId: 'dd-fork-source-turn',
    });
    await expect(
      transcriptLocator(page).getByText('Parent branch answer.', {
        exact: true,
      }),
    ).toBeVisible();

    await closeRunSetup(page);
    const childSession = () =>
      page.evaluate((conversationId) => {
        const chats = JSON.parse(
          sessionStorage.getItem('activeChats') ?? '[]',
        ) as Array<{ conversationId?: string; currentSessionId?: string }>;
        const chat = chats.find(
          (entry) => entry.conversationId === conversationId,
        );
        return chat
          ? { currentSessionId: chat.currentSessionId ?? null }
          : undefined;
      }, childId);
    await expect.poll(childSession).toEqual({ currentSessionId: null });
    await textarea.fill('Child-only divergent turn.');
    await closeRunSetup(page);
    await textarea.press('Enter');
    await expect.poll(() => shell.executionRequests.length).toBe(2);
    expect(shell.executionRequests[1]?.conversationId).toBe(childId);
    await expect.poll(childSession).toEqual({ currentSessionId: childId });
    expect(shell.executionRequests[1]?.target?.model?.override).toBe(
      MODEL_BRAVO,
    );
    expect(shell.executionRequests[0]?.conversationId).toBe(FORK_CONVERSATION);
    await page.goto(`/?dock=open&maximize=true&chat=${FORK_CONVERSATION}`);
    await expect(
      transcriptLocator(page).getByText('Parent branch answer.', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test('alternate-Agent fork is explicitly replay fallback and opens the returned child', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const childId = 'dd-fork-child-alternate';
    const conversations = [...SHELL_CONVERSATIONS];
    const forkBodies: Array<Record<string, unknown>> = [];
    const shell = await seedDailyDriverShell(page, {
      agents: SHELL_AGENTS,
      conversations,
      extraRoutes: async (path, route) => {
        if (
          path === `/api/agents/claude/conversations/${FORK_CONVERSATION}/fork`
        ) {
          forkBodies.push(route.request().postDataJSON());
          shell.recordFork(
            FORK_CONVERSATION,
            { id: childId, title: 'Alternate-Agent child', agentSlug: 'codex' },
            'dd-alternate-fork-turn',
          );
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                conversationId: childId,
                continuation: 'replay-seed',
                disclosure:
                  'Station replay carries the selected transcript only. Engine cursor, tool state, and approval state do not carry.',
                idempotent: false,
              },
            }),
          });
          return true;
        }
        return false;
      },
    });
    await seedDailyDriverChats(page, [
      {
        conversationId: FORK_CONVERSATION,
        agentSlug: 'claude',
        connectionId: 'claude',
        title: 'Fork source chat',
        model: MODEL_ALPHA,
      },
    ]);
    await openChat(page, FORK_CONVERSATION);
    const textarea = page.locator('textarea[placeholder*="Write a message"]');
    await closeRunSetup(page);
    await textarea.fill('Cross-engine parent.');
    await closeRunSetup(page);
    await textarea.press('Enter');
    await expect.poll(() => shell.executionRequests.length).toBe(1);
    await completeDispatchedTurn(page, {
      threadId: FORK_CONVERSATION,
      turnId: 'dd-alternate-fork-turn',
      provider: 'claude',
      userText: 'Cross-engine parent.',
      reply: 'Cross-engine answer.',
    });
    await expectSettled(page);
    await forkFromHere(page);
    const dialog = page.getByRole('dialog', { name: 'Fork from here' });
    await dialog.getByRole('button', { name: /^Agent & model:/ }).click();
    const picker = modelPicker(page);
    await picker
      .getByRole('button', { name: 'Codex Runtime', exact: true })
      .click();
    await picker
      .getByRole('button', { name: 'GPT-5 Codex', exact: true })
      .press('Enter');
    await expect(picker).toBeHidden();
    await dialog.getByRole('button', { name: /^Fork with Codex/ }).click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('chat'))
      .toBe(childId);
    expect(forkBodies[0]).toMatchObject({
      targetAgent: 'codex',
      branchPointTurnId: 'dd-alternate-fork-turn',
    });
  });

  test('Agent handoff uses the Continue-with dialog, reset disclosure, explicit route, and durable boundary', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const conversations = SHELL_CONVERSATIONS.map((conversation) => ({
      ...conversation,
    }));
    const handoffRequests: Array<Record<string, unknown>> = [];
    let handoffAccepted = false;
    let idempotencyKey = '';
    let acceptedSessionId = '';
    const shell = await seedDailyDriverShell(page, {
      agents: SHELL_AGENTS,
      conversations,
      conversationLineageWindow: false,
      extraRoutes: async (path, route) => {
        if (
          path ===
            `/api/orchestration/conversations/${HANDOFF_CONVERSATION}/handoff` &&
          route.request().method() === 'POST'
        ) {
          const body = route.request().postDataJSON() as Record<
            string,
            unknown
          >;
          handoffRequests.push(body);
          idempotencyKey = String(body.idempotencyKey);
          handoffAccepted = true;
          const receipt = foregroundMessageReceipt({
            conversationId: HANDOFF_CONVERSATION,
            sessionId: HANDOFF_SESSION,
            providerTurnId: 'dd-handoff-turn',
            agent: 'codex',
            resolution: {
              environmentId: environmentId(
                '11111111-1111-4111-8111-111111111111',
              ),
              engine: {
                kind: 'connection',
                connectionId: engineConnectionId('codex'),
              },
              provider: 'codex',
            },
          });
          acceptedSessionId = receipt.sessionId;
          shell.recordHandoff(HANDOFF_CONVERSATION, 'codex', receipt.sessionId);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                ...receipt,
                handoff: {
                  predecessorSessionId: HANDOFF_CONVERSATION,
                  sessionId: HANDOFF_SESSION,
                  currentSessionId: HANDOFF_SESSION,
                  outcome: 'created',
                  target: {
                    agentId: 'codex',
                    engine: {
                      kind: 'connection',
                      connectionId: 'codex',
                    },
                    modelId: 'gpt-5-codex',
                  },
                  carried: [...CONVERSATION_HANDOFF_CARRIED_FIELDS],
                  reset: [...CONVERSATION_HANDOFF_RESET_FIELDS],
                },
              },
            }),
          });
          return true;
        }
        if (
          path.startsWith(
            `/api/orchestration/conversations/${HANDOFF_CONVERSATION}/event-window`,
          )
        ) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                protocolVersion: 1,
                conversationId: HANDOFF_CONVERSATION,
                currentSessionId: handoffAccepted
                  ? HANDOFF_SESSION
                  : HANDOFF_CONVERSATION,
                // An accepted switch starts its catch-up turn in the new
                // Session; the transcript draws the switch row only once a
                // turn ran there (chat-24).
                events: handoffAccepted
                  ? [
                      {
                        sequence: 1,
                        event: {
                          eventId: 'dd-handoff-catch-up-start',
                          provider: 'codex',
                          threadId: HANDOFF_SESSION,
                          turnId: 'dd-handoff-catch-up',
                          createdAt: '2026-08-24T00:00:01.000Z',
                          method: 'turn.started',
                          prompt: 'Catch up.',
                          metadata: { effectiveModel: 'gpt-5-codex' },
                        },
                      },
                    ]
                  : [],
                handoffs: handoffAccepted
                  ? [
                      {
                        predecessorSessionId: HANDOFF_CONVERSATION,
                        sessionId: HANDOFF_SESSION,
                        idempotencyKey,
                        targetAgentId: 'codex',
                        targetConnectionId: 'codex',
                        targetModelId: 'gpt-5-codex',
                        createdAt: '2026-08-24T00:00:00.000Z',
                        carried: [...CONVERSATION_HANDOFF_CARRIED_FIELDS],
                        reset: [...CONVERSATION_HANDOFF_RESET_FIELDS],
                      },
                    ]
                  : [],
                hasMore: false,
                watermark: handoffAccepted ? 1 : 0,
              },
            }),
          });
          return true;
        }
        return false;
      },
    });
    await seedDailyDriverChats(page, [
      {
        conversationId: HANDOFF_CONVERSATION,
        agentSlug: 'claude',
        connectionId: 'claude',
        title: 'Agent handoff chat',
        model: MODEL_ALPHA,
      },
    ]);
    await openChat(page, HANDOFF_CONVERSATION);

    const modelTrigger = page
      .locator('#chat-dock')
      .getByRole('button', { name: /^Agent & model: Claude Runtime,/ });
    await modelTrigger.press('Enter');
    const picker = modelPicker(page);
    await picker
      .getByRole('button', { name: 'Codex Runtime', exact: true })
      .click();
    await picker
      .getByRole('button', { name: 'GPT-5 Codex', exact: true })
      .click();
    await picker.getByRole('button', { name: 'Details', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Switch agent' });
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(
      dialog.getByRole('radio', { name: /Codex Runtime/ }),
    ).toBeChecked();
    // What carries over is under Details, not on the main path.
    // What carries over is under Details, in plain words.
    await expect(dialog).not.toContainText('Recent messages');
    await dialog.getByRole('button', { name: 'Details' }).click();
    await expect(dialog).toContainText(
      'Recent messages, the workspace, and the agent and model you chose.',
    );
    await expect(dialog).toContainText('approvals given in this chat');
    // No message to write: with an empty composer the handoff opens with
    // its catch-up turn.
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await dialog
      .getByRole('button', { name: /Continue with Codex Runtime/ })
      .click();

    await expect
      .poll(() => handoffRequests.length, { timeout: 10_000 })
      .toBe(1);
    expect(handoffRequests[0]).toMatchObject({
      // The dialog's catch-up turn (`HANDOFF_CATCH_UP_MESSAGE`), as sent.
      message:
        'You are taking over this conversation. Briefly summarize where things stand and what you would do next, then wait for my reply.',
      target: {
        environment: { kind: 'current' },
        agent: 'codex',
      },
    });
    expect(handoffRequests[0]?.idempotencyKey).toEqual(expect.any(String));

    // chat-24: the switch row is plain text in reading order, not a region.
    const boundary = page
      .locator('.transcript-change--engine')
      .filter({ hasText: /Switched to Codex Runtime/ });
    await expect(boundary).toBeVisible({ timeout: 10_000 });
    await expect(
      page.locator('#chat-dock').getByRole('button', {
        name: /^Agent & model: Codex Runtime,/,
      }),
    ).toBeVisible();
    await boundary.getByText('What carried and reset').click();
    await expect(boundary).toContainText(
      CONVERSATION_HANDOFF_DISCLOSURE_LABELS.authorizedTranscript,
    );
    await expect(boundary).toContainText('Provider-native cursor');
    const disclosureLabels = [
      ...CONVERSATION_HANDOFF_CARRIED_FIELDS,
      ...CONVERSATION_HANDOFF_RESET_FIELDS,
    ].map((field) => CONVERSATION_HANDOFF_DISCLOSURE_LABELS[field]);
    const disclosureComplete = (
      await Promise.all(
        disclosureLabels.map((label) =>
          boundary.getByText(label, { exact: true }).isVisible(),
        ),
      )
    ).every(Boolean);
    const evidence = {
      explicitRouteUsed: handoffRequests.length === 1,
      conversationStable:
        new URL(page.url()).searchParams.get('chat') === HANDOFF_CONVERSATION,
      targetSessionDistinct: acceptedSessionId !== HANDOFF_CONVERSATION,
      disclosureComplete,
      targetAgentApplied:
        (handoffRequests[0]?.target as { agent?: string })?.agent === 'codex',
      persistedMarker: await boundary.isVisible(),
      markerExactlyOnce: (await boundary.count()) === 1,
    };
    await attachHandoffObservation(testInfo, {
      profile: 'claude-default',
      surface: 'ui',
      scenario: 'agent-engine-handoff',
      capability: 'agent-engine-handoff',
      repetition: 1,
      targetProfile: 'codex-default',
      ...evidence,
    });
    // The artifact records a false field as an unmet expectation without
    // throwing, so the test itself must refuse one.
    expect(evidence).toEqual({
      explicitRouteUsed: true,
      conversationStable: true,
      targetSessionDistinct: true,
      disclosureComplete: true,
      targetAgentApplied: true,
      persistedMarker: true,
      markerExactlyOnce: true,
    });
  });

  test('Chat workspace keeps the chat when switching to an Agent on another engine', async ({
    page,
  }) => {
    const handoffs: unknown[] = [];
    let settled = false;
    let conversationResolution = false;
    let workStateReads = 0;
    const shell = await seedDailyDriverShell(page, {
      agents: SHELL_AGENTS.map((agent) => ({
        ...agent,
        executionDefault: true,
      })),
      conversations: SHELL_CONVERSATIONS.map((conversation) => ({
        ...conversation,
      })),
      // With Chat workspace, Details' Work reads the chat's inventory; this
      // journey is about Setup, so Work shows its unavailable state.
      workspaceInventoryUnavailable: true,
      extraRoutes: async (path, route) => {
        const method = route.request().method();
        // Setup's Account row, for an operator (`engineAccountUsageSchema`).
        if (
          path === '/api/connections/agent/claude/account-usage' &&
          method === 'GET'
        ) {
          await route.fulfill({
            json: {
              success: true,
              data: {
                status: 'ok',
                fetchedAt: '2026-12-05T10:00:00.000Z',
                planLabel: 'Team',
                windows: [{ id: 'weekly', label: 'Weekly', usedPercent: 27 }],
                exhausted: false,
              },
            },
          });
          return true;
        }
        if (
          path ===
            `/api/orchestration/conversations/${HANDOFF_CONVERSATION}/usage-tree` &&
          method === 'GET'
        ) {
          await route.fulfill({
            json: {
              success: true,
              data: buildThreadUsageTree({
                conversationId: HANDOFF_CONVERSATION,
                threadId: HANDOFF_SESSION,
                provider: 'claude',
                receipts: [],
                subagents: [],
                delegates: [],
              }),
            },
          });
          return true;
        }
        if (path === '/api/feature-previews' && method === 'GET') {
          await route.fulfill({
            json: {
              success: true,
              data: [
                {
                  id: 'chat-workspace',
                  label: 'Chat workspace',
                  enabled: true,
                },
                {
                  id: 'conversation-resolution',
                  label: 'Open and Settled inbox',
                  enabled: conversationResolution,
                },
              ],
            },
          });
          return true;
        }
        if (path === '/api/conversations/work-state' && method === 'GET') {
          workStateReads++;
          await route.fulfill({
            json: {
              success: true,
              data: {
                settled: settled
                  ? { [HANDOFF_CONVERSATION]: '2026-08-24T00:00:00.000Z' }
                  : {},
              },
            },
          });
          return true;
        }
        if (
          path === `/api/conversations/${HANDOFF_CONVERSATION}/work-state` &&
          method === 'PUT'
        ) {
          const body = route.request().postDataJSON() as { settled: boolean };
          settled = body.settled;
          await route.fulfill({ json: { success: true } });
          return true;
        }
        if (
          path !==
            `/api/orchestration/conversations/${HANDOFF_CONVERSATION}/handoff` ||
          method !== 'POST'
        )
          return false;
        handoffs.push(route.request().postDataJSON());
        const receipt = foregroundMessageReceipt({
          conversationId: HANDOFF_CONVERSATION,
          sessionId: HANDOFF_SESSION,
          providerTurnId: 'dd-workspace-handoff-turn',
          agent: 'codex',
          resolution: {
            environmentId: environmentId(
              '11111111-1111-4111-8111-111111111111',
            ),
            engine: {
              kind: 'connection',
              connectionId: engineConnectionId('codex'),
            },
            provider: 'codex',
          },
        });
        shell.recordHandoff(
          HANDOFF_CONVERSATION,
          'codex',
          receipt.sessionId,
          'codex',
        );
        await route.fulfill({
          json: {
            success: true,
            data: {
              ...receipt,
              handoff: {
                predecessorSessionId: HANDOFF_CONVERSATION,
                sessionId: receipt.sessionId,
                currentSessionId: receipt.sessionId,
                outcome: 'created',
                target: {
                  agentId: 'codex',
                  engine: { kind: 'connection', connectionId: 'codex' },
                  modelId: 'gpt-5-codex',
                },
                carried: [...CONVERSATION_HANDOFF_CARRIED_FIELDS],
                reset: [...CONVERSATION_HANDOFF_RESET_FIELDS],
              },
            },
          },
        });
        return true;
      },
    });
    await seedDailyDriverChats(page, [
      {
        conversationId: HANDOFF_CONVERSATION,
        agentSlug: 'claude',
        connectionId: 'claude',
        title: 'Agent handoff chat',
        model: MODEL_ALPHA,
      },
    ]);
    await openChat(page, HANDOFF_CONVERSATION);
    const composer = page.getByPlaceholder(/^Write a message/);
    await composer.fill('Review the migration plan.');
    await composer.press('Enter');
    await expect.poll(() => shell.executionRequests.length).toBe(1);
    const header = page.locator('.chat-workspace-header');
    const more = header.getByRole('button', { name: 'More', exact: true });
    const openMenuItem = async (name: string) => {
      const item = page.getByRole('menuitem', { name, exact: true });
      await expect(async () => {
        // The overflow closes when a loaded row changes the menu's height.
        if ((await more.getAttribute('aria-expanded')) !== 'true')
          await more.click();
        await expect(item).toBeVisible({ timeout: 1_000 });
      }).toPass({ timeout: 10_000 });
      return item;
    };
    const replyPicker = modelPicker(page);
    await page
      .locator('#chat-dock')
      .getByRole('button', { name: /^Agent & model: Claude Runtime,/ })
      .click();
    await replyPicker
      .getByRole('button', { name: 'Codex Runtime', exact: true })
      .click();
    await expect(
      replyPicker.getByRole('button', { name: /^GPT-5 Codex Wait for/ }),
    ).toBeDisabled();
    await expect(replyPicker).toContainText(
      'Wait for the current turn to finish.',
    );
    await replyPicker.press('Escape');

    const reply = 'The migration can run in two steps.';
    await completeDispatchedTurn(page, {
      threadId: HANDOFF_CONVERSATION,
      turnId: 'dd-workspace-source-turn',
      provider: 'claude',
      userText: 'Review the migration plan.',
      reply,
    });
    await expectSettled(page);
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Details' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Mark done' })).toHaveCount(
      0,
    );
    expect(workStateReads).toBe(0);

    await page.getByRole('menuitem', { name: 'Jump to a turn…' }).click();
    const turnBrowser = page.getByRole('dialog', { name: 'Browse turns' });
    await expect(
      turnBrowser.getByRole('button', { name: /Review the migration plan/ }),
    ).toBeVisible();
    await turnBrowser
      .getByRole('button', { name: 'Close turn browser' })
      .click();

    // With Chat workspace, New chat from here is the answer's own row (N-14);
    // the chat menu keeps only the palette's "New chat from latest answer".
    const answer = page.getByRole('button', { name: 'More answer actions' });
    await answer.last().hover();
    await answer.last().click();
    await page.getByRole('menuitem', { name: 'New chat from here' }).click();
    const fork = page.getByRole('dialog', { name: 'Fork from here' });
    await expect(fork).toBeVisible();
    await fork.getByRole('button', { name: 'Cancel fork' }).click();
    await expect(fork).toBeHidden();

    const reloadWithResolution = async () => {
      const workStateReady = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            '/api/conversations/work-state' &&
          response.request().method() === 'GET' &&
          response.ok(),
      );
      await page.reload();
      await workStateReady;
      await expect(transcriptLocator(page)).toContainText(reply);
    };
    conversationResolution = true;
    await reloadWithResolution();
    const markDone = await openMenuItem('Mark done');
    await expect(
      page.getByRole('menuitem', { name: 'Chat settings' }),
    ).toHaveCount(0);
    await markDone.click();
    await (await openMenuItem('Reopen')).click();
    await more.click();
    await page.getByRole('menuitem', { name: 'Details' }).click();
    const details = page.getByRole('dialog', { name: 'Details' });
    const setup = details.getByRole('button', { name: 'Setup', exact: true });
    // Details opens short; unfolding Setup is remembered on this device.
    await expect(setup).toHaveAttribute('aria-expanded', 'false');
    await expect(
      details.getByRole('button', { name: 'Change model' }),
    ).toBeHidden();
    await setup.press('Space');
    await expect(setup).toHaveAttribute('aria-expanded', 'true');
    await expect(
      details.getByRole('button', { name: 'Usage', exact: true }),
    ).toBeVisible();
    await expect(
      details.getByRole('button', { name: 'Work', exact: true }),
    ).toBeVisible();
    await reloadWithResolution();
    await (await openMenuItem('Details')).click();
    await expect(setup).toHaveAttribute('aria-expanded', 'true');
    // Setup's Model row opens the model picker (Runs on › Model).
    await details.getByRole('button', { name: 'Change model' }).click();
    const picker = modelPicker(page);
    await expect(
      picker.getByRole('button', { name: 'Claude Runtime' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await picker.press('Escape');
    const dock = page.locator('#chat-dock');
    const claudeModelName = 'Agent & model: Claude Runtime, Claude Sonnet 4';
    const modelTrigger = dock.getByRole('button', {
      name: claudeModelName,
      exact: true,
    });
    await expect(modelTrigger).toBeFocused();

    // With Chat workspace, the chat menu's Switch agent opens the Switch
    // agent dialog; the composer's model control opens the picker below.
    await (await openMenuItem('Switch agent…')).click();
    const switchAgent = page.getByRole('dialog', { name: /Switch agent/ });
    await expect(switchAgent).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(switchAgent).toBeHidden();

    const chooseCodex = async () => {
      await picker
        .getByRole('button', { name: 'Codex Runtime', exact: true })
        .click();
      await picker
        .getByRole('button', { name: 'GPT-5 Codex', exact: true })
        .click();
      await expect(picker).toContainText('The transcript carries over.');
    };
    await modelTrigger.click();
    await expect(
      picker.getByRole('button', { name: 'Claude Sonnet 4', exact: true }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(
      picker.getByRole('button', { name: 'Claude Runtime', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await chooseCodex();
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(handoffs).toHaveLength(0);
    await expect(modelTrigger).toHaveAccessibleName(claudeModelName);

    await chooseCodex();
    await picker.getByRole('button', { name: 'Switch', exact: true }).click();
    await expect.poll(() => handoffs.length).toBe(1);
    expect(handoffs[0]).toMatchObject({
      target: {
        agent: 'codex',
        model: { override: 'gpt-5-codex' },
      },
    });
    await expect(picker).toBeHidden();
    await expect(
      dock.getByRole('button', {
        name: 'Agent & model: Codex Runtime, GPT-5 Codex',
        exact: true,
      }),
    ).toBeVisible();
    await expect(transcriptLocator(page)).toContainText(reply);
    expect(new URL(page.url()).searchParams.get('chat')).toBe(
      HANDOFF_CONVERSATION,
    );
  });

  for (const action of ['Regenerate', 'Edit and resend'] as const) {
    test(`${action} forks before the asking message and keeps the original answer (#4406)`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const childId = `dd-resend-child-${action === 'Regenerate' ? 'regenerate' : 'edit'}`;
      const forkBodies: Array<Record<string, unknown>> = [];
      const shell = await seedDailyDriverShell(page, {
        agents: SHELL_AGENTS,
        conversations: [
          ...SHELL_CONVERSATIONS,
          {
            id: RESEND_CONVERSATION,
            title: 'Resend source chat',
            agentSlug: 'claude',
          },
        ],
        extraRoutes: async (path, route) => {
          if (
            path !==
              `/api/agents/claude/conversations/${RESEND_CONVERSATION}/fork` ||
            route.request().method() !== 'POST'
          )
            return false;
          forkBodies.push(route.request().postDataJSON());
          shell.recordFork(
            RESEND_CONVERSATION,
            { id: childId, title: 'Resend child', agentSlug: 'claude' },
            'dd-resend-turn-1',
          );
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                conversationId: childId,
                branchPointTurnId: 'dd-resend-turn-1',
                continuation: 'replay-seed',
                disclosure:
                  'Station replay carries the selected transcript only. Engine cursor, tool state, and approval state do not carry.',
                idempotent: false,
              },
            }),
          });
          return true;
        },
      });
      await seedDailyDriverChats(page, [
        {
          conversationId: RESEND_CONVERSATION,
          agentSlug: 'claude',
          connectionId: 'claude',
          title: 'Resend source chat',
          model: MODEL_ALPHA,
        },
      ]);
      await openChat(page, RESEND_CONVERSATION);
      const textarea = page.locator('textarea[placeholder*="Write a message"]');
      const transcript = transcriptLocator(page);
      await textarea.fill('First prompt.');
      await textarea.press('Enter');
      await expect.poll(() => shell.executionRequests.length).toBe(1);
      await completeDispatchedTurn(page, {
        threadId: RESEND_CONVERSATION,
        turnId: 'dd-resend-turn-1',
        provider: 'claude',
        userText: 'First prompt.',
        reply: 'First reply.',
      });
      await expectSettled(page);
      await shell.markCurrentSessionTerminal(RESEND_CONVERSATION);
      await textarea.fill('Second prompt.');
      await textarea.press('Enter');
      await expect.poll(() => shell.executionRequests.length).toBe(2);
      const secondSessionId = shell.sessionIds(RESEND_CONVERSATION).at(-1);
      if (!secondSessionId) throw new Error('second dispatch has no Session');
      await completeDispatchedTurn(page, {
        threadId: secondSessionId,
        turnId: 'dd-resend-turn-2',
        provider: 'claude',
        userText: 'Second prompt.',
        reply: 'Second reply.',
      });
      await expect(
        transcript.getByText('Second reply.', { exact: true }),
      ).toBeVisible({ timeout: 5_000 });
      await expectSettled(page);

      const answerAction = action === 'Regenerate';
      const text = answerAction ? 'Second reply.' : 'Second prompt.';
      const turn = transcript.getByRole('article').filter({
        has: page.getByText(text, { exact: true }),
      });
      const actions = turn.getByRole('button', {
        name: answerAction ? 'More answer actions' : 'More message actions',
        exact: true,
      });
      const menuItem = page.getByRole('menuitem', {
        name: action,
        exact: true,
      });
      await expect(actions).toBeVisible();
      await turn.getByText(text, { exact: true }).click({ button: 'right' });
      await expect(menuItem).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menuItem).toHaveCount(0);
      await actions.press('Enter');
      await menuItem.click();

      await expect
        .poll(() => new URL(page.url()).searchParams.get('chat'))
        .toBe(childId);
      expect(forkBodies).toHaveLength(1);
      // Forked just before "Second prompt.": the first exchange carries over.
      expect(forkBodies[0]).toMatchObject({
        targetAgent: 'claude',
        branchPointTurnId: 'dd-resend-turn-1',
      });
      await expect(
        transcript.getByText('First reply.', { exact: true }),
      ).toBeVisible({ timeout: 10_000 });
      if (action === 'Regenerate') {
        await expect.poll(() => shell.executionRequests.length).toBe(3);
        expect(shell.executionRequests[2]).toMatchObject({
          conversationId: childId,
          message: 'Second prompt.',
        });
      } else {
        await expect(textarea).toHaveValue('Second prompt.');
        await expect(textarea).toBeFocused();
        expect(shell.executionRequests).toHaveLength(2);
      }
      await expect(
        transcript.getByText('Second reply.', { exact: true }),
      ).toHaveCount(0);

      await page.goto(`/?dock=open&maximize=true&chat=${RESEND_CONVERSATION}`);
      await expect(
        transcript.getByText('Second reply.', { exact: true }),
      ).toBeVisible({ timeout: 10_000 });
    });
  }
});
