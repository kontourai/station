import { writeFileSync } from 'node:fs';
import type {
  AccountPreferencesPatch,
  AccountPreferencesView,
} from '@kontourai/station-contracts/account-preferences';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { devices, expect, type Locator, type Page } from '@playwright/test';
import { ensureChatDockOpen } from './helpers/agents-journey';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  installJourneyProfile,
  profileJourney,
} from './helpers/journey-profile';
import { modelPicker } from './helpers/model-picker';
import {
  measureNavigationHop,
  type NavigationHopObservation,
  summarizeNavigationHops,
} from './helpers/navigation-hop-probe';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { chooseChatRegionRow } from './helpers/region-placement';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';
import {
  type HomeHistoryRefresh,
  json,
  mockTaskFirstHome,
  openComposerModelPicker,
  rawJson,
} from './helpers/task-first-home';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import { installVisualViewportFixture } from './helpers/visual-viewport';

/**
 * Opens the dock's start composer through the dock's own New chat action
 * (the collapsed bar's icon, the open dock's New, or a phone header's): the
 * same composer Home renders inline. It opens on the remembered Agent and
 * project; choosing an Agent, Model or project never starts an engine, only
 * Start does.
 */
async function openNewChatDraft(page: Page) {
  await page
    .locator(
      '.chat-dock__header, .chat-dock__tab-actions, .chat-dock__no-chat, .chat-dock__mobile-header',
    )
    .getByRole('button', { name: 'New chat', exact: true })
    .first()
    .click();
  const dialog = page.getByRole('region', { name: 'New chat', exact: true });
  await expect(dialog).toBeVisible();
  return {
    dialog,
    draft: dialog.getByRole('form', { name: 'Start work' }),
  };
}

/** The dock remembers `slug`, as opening that project's page leaves it. */
async function seedDockBinding(page: Page, slug: string) {
  await page.addInitScript((bound) => {
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({
        version: 2,
        values: { chatDockProjectSlug: bound },
      }),
    );
  }, slug);
}

/** Chooses a project through a composer's project chip. */
async function chooseProject(page: Page, composer: Locator, slug: string) {
  await composer.getByRole('button', { name: /^Project: / }).click();
  const menu = page.getByRole('dialog', { name: 'Choose project' });
  await expect(menu).toBeVisible();
  await menu.locator(`[data-context-value="${slug}"]`).click();
  await expect(menu).toHaveCount(0);
}

/** Opens the draft and scopes it to the Station project (not yet sent). */
async function openProjectDraft(page: Page) {
  const opened = await openNewChatDraft(page);
  await expect(
    opened.draft.getByRole('button', {
      name: 'Project: No project',
    }),
  ).toBeVisible();
  await chooseProject(page, opened.draft, 'station');
  await expect(
    opened.draft.getByRole('button', { name: 'Project: Station' }),
  ).toBeVisible();
  return opened;
}

/** Starts the draft's message; the dialog closes into the dock's chat. */
async function sendDraft(
  { dialog, draft }: Awaited<ReturnType<typeof openNewChatDraft>>,
  message: string,
) {
  await closeRunSetup(draft);
  await draft
    .getByRole('textbox', { name: 'What would you like done?', exact: true })
    .fill(message);
  await draft.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/**
 * Completes the turn Send started so the dock's chat is idle. A started turn
 * keeps the chat "sending" (no command launcher, queued follow-ups) until the
 * engine reports it finished; the fixture's engine does that here. Needs
 * `installMockOrchestrationSse(page)` before the page loads.
 */
async function completeStartedTurn(
  page: Page,
  prompt: string,
  provider = 'codex',
  outputText = 'Ready.',
) {
  await waitForMockOrchestrationSse(page);
  const event = (
    sequence: number,
    suffix: string,
    method: string,
    extra = {},
  ) =>
    emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          eventId: `task-first-home-start-${suffix}`,
          provider,
          threadId: 'task-first-home',
          turnId: 'task-first-home-start',
          createdAt: '2026-07-13T00:00:02Z',
          method,
          ...extra,
        },
      },
      { sequence },
    );
  await event(1, 'started', 'turn.started', { prompt });
  await event(2, 'completed', 'turn.completed', {
    outputText,
    finishReason: 'stop',
  });
  await expect(page.locator('.chat-dock textarea')).toHaveAttribute(
    'placeholder',
    /^Write a message/,
  );
}

async function startProjectTask(
  page: Page,
  options: { settle?: boolean } = {},
) {
  const prompt = 'Start the project task.';
  const sent = page.waitForResponse(
    (response) =>
      response.url().includes('/api/orchestration/chat') &&
      response.request().method() === 'POST',
  );
  await sendDraft(await openProjectDraft(page), prompt);
  await sent;
  const chatHeader = page.locator('.chat-dock__header');
  await expect(chatHeader).toBeVisible();
  await expect(chatHeader).toContainText(prompt);
  if (options.settle) await completeStartedTurn(page, prompt);
}

/** Closes the dock as a person does: its button, or on a phone its handle. */
async function closeChatDock(page: Page) {
  const dock = page.locator('#chat-dock');
  const restore = dock.getByRole('button', { name: 'Restore chat size' });
  if (await restore.isVisible()) await restore.click();
  await expect(dock).not.toHaveClass(/is-maximized/);
  const close = dock
    .getByRole('button', { name: /^(?:Hide Chat|Collapse chat)$/ })
    .filter({ visible: true })
    .first();
  if (await close.isVisible()) await close.click();
  else {
    // `hover` waits until the dock has stopped moving; a box read during its
    // animation is somewhere else when the button goes down.
    const handle = dock.getByRole('separator', { name: 'Resize chat dock' });
    await handle.hover();
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.down();
    await page.mouse.move(x, page.viewportSize()!.height - 2, { steps: 12 });
    await page.mouse.up();
  }
  await expect(dock).toHaveClass(/is-collapsed/);
}

async function mockStationModelProviders(
  page: Page,
  options: { commands?: Array<Record<string, unknown>> } = {},
) {
  await mockTaskFirstHome(page, {
    ...options,
    nativeExecution: { model: 'shared-model' },
  });
  let preferences: AccountPreferencesView = {
    schemaVersion: 1,
    values: {},
    revision: 'home-model-0',
  };
  let preferenceRevision = 0;
  await page.route('**/api/me/preferences', (route) => {
    const method = route.request().method();
    if (method === 'PATCH') {
      const patch = route.request().postDataJSON() as AccountPreferencesPatch;
      if (Object.keys(patch).length !== 1 || !patch.modelPickerPreferences)
        return rejectUnexpectedFixtureRequest(route);
      preferences = {
        ...preferences,
        values: {
          ...preferences.values,
          modelPickerPreferences: patch.modelPickerPreferences,
        },
        revision: `home-model-${++preferenceRevision}`,
      };
    } else if (method !== 'GET') return rejectUnexpectedFixtureRequest(route);
    return route.fulfill(json(preferences));
  });
  await page.route('**/api/agents', (route) =>
    route.fulfill(
      json([
        {
          slug: 'codex-agent',
          name: 'Station Agent',
          model: 'shared-model',
          execution: {
            agentConnectionId: 'station-runtime',
            runtimeOptions: {
              executionMode: 'station',
              providerId: 'codex-work',
              providerKind: 'codex',
              displayModel: 'shared-model',
            },
          },
        },
      ]),
    ),
  );
  await page.route('**/api/connections/agents', (route) =>
    route.fulfill(
      json([
        agentConnectionFixture({
          id: 'station-runtime',
          kind: 'agent',
          type: 'station',
          name: 'Station',
          enabled: true,
          capabilities: ['agent-runtime'],
          config: { engineId: 'station' },
          status: 'ready',
          prerequisites: [],
        }),
      ]),
    ),
  );
  await page.route('**/api/connections/models', (route) =>
    route.fulfill(
      json([
        {
          id: 'codex-work',
          kind: 'model',
          type: 'codex',
          name: 'Codex · Work',
          enabled: true,
          capabilities: ['llm'],
          config: {
            defaultModel: 'shared-model',
            modelOptions: [
              {
                id: 'shared-model',
                name: 'Shared model',
                capabilities: {
                  supportsEffort: true,
                  supportedEffortLevels: ['low', 'high'],
                },
              },
            ],
          },
          status: 'ready',
          prerequisites: [],
        },
        {
          id: 'bedrock-prod',
          kind: 'model',
          type: 'bedrock',
          name: 'Bedrock · Prod',
          enabled: true,
          capabilities: ['llm'],
          config: {
            defaultModel: 'shared-model',
            modelOptions: [
              { id: 'shared-model', name: 'Shared model' },
              { id: 'sonnet', name: 'Claude Sonnet' },
            ],
          },
          status: 'ready',
          prerequisites: [],
        },
        {
          id: 'litellm-local',
          kind: 'model',
          type: 'openai-compat',
          name: 'LiteLLM · Local',
          enabled: false,
          capabilities: ['llm'],
          config: {},
          status: 'missing_prerequisites',
          prerequisites: [],
        },
      ]),
    ),
  );
}

/**
 * The chat Start opened, in the dock, runs on `agent` and `model`: its own
 * Agent and Model controls name them. The composer qualifies each ("Agent:
 * Codex. Wait for…", "Model: Codex Runtime — gpt-5.4 (project default)"), so
 * each is matched as a whole name segment, not a substring, and only inside
 * the dock holding the started chat's transcript.
 */
async function expectStartedChatRuns(
  page: Page,
  prompt: string,
  agent: string | undefined,
  model: string | undefined,
) {
  const literal = (text = '') => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const chat = page
    .getByRole('region', { name: 'Chat dock', exact: true })
    .filter({
      has: page.getByRole('log', { name: 'Conversation transcript' }),
    });
  await expect(
    chat.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText(prompt);
  // The reply trigger names the chat's Agent and Model (#6559).
  await expect(
    chat.locator('.chat-controls-row').getByRole('button', {
      name: new RegExp(
        `^Agent & model: ${literal(agent)},.*${literal(model)}$`,
      ),
    }),
  ).toBeVisible();
}

async function mockEmptyHome(page: Page) {
  await page.route(
    (url) =>
      url.pathname === '/api/projects' ||
      url.pathname === '/api/orchestration/sessions/read-model',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(json([]))
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/api/setup-imports/sources', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json([{ id: 'codex-prompts', available: false }]))
      : rejectUnexpectedFixtureRequest(route),
  );
}

async function holdHomeHistory(page: Page) {
  let releaseHistory!: () => void;
  const historyReleased = new Promise<void>((resolve) => {
    releaseHistory = resolve;
  });
  await page.route(
    (url) => url.pathname === '/api/orchestration/sessions/read-model',
    async (route) => {
      await historyReleased;
      await route.fallback();
    },
  );
  return releaseHistory;
}

async function mockNoHomeAgents(page: Page) {
  await page.route(
    (url) =>
      ['/api/agents', '/api/connections', '/api/connections/agents'].includes(
        url.pathname,
      ),
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(json([]))
        : rejectUnexpectedFixtureRequest(route),
  );
}

/** The chat dock's reply Agent & model trigger, named for its selection. */
function replyModelTrigger(page: Page, selection: string) {
  return page
    .locator('.chat-dock .chat-controls-row')
    .getByRole('button', { name: `Agent & model: ${selection}`, exact: true });
}

test.describe('Task-first Home (#332, mocked)', () => {
  for (const { width, firstRun } of [
    { width: 1440, firstRun: false },
    { width: 390, firstRun: false },
    { width: 1440, firstRun: true },
    { width: 390, firstRun: true },
  ]) {
    test(`starts the draft on pointer release when ${firstRun ? 'empty history settles' : 'history arrives'} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const commands: Record<string, unknown>[] = [];
      await mockTaskFirstHome(page, { commands, historyCount: 1000 });
      if (firstRun) await mockEmptyHome(page);
      const releaseHistory = await holdHomeHistory(page);
      try {
        await page.goto('/');
        const draft = 'Keep this draft as work loads';
        const form = page.getByRole('form', { name: 'Start work' });
        const start = form.getByRole('button', { name: 'Start', exact: true });
        const loading = page.getByRole('status', {
          name: 'Loading recent work',
        });
        const history = page
          .getByText('History session 0', { exact: true })
          .first();
        const composer = form.getByRole('textbox', {
          name: 'What would you like done?',
        });
        await composer.click();
        await page.keyboard.type(draft);
        await start.click({ trial: true });
        await expect(composer).toHaveValue(draft);
        await expect(loading).toHaveCount(1);
        await expect(history).toHaveCount(0);
        const bounds = await start.boundingBox();
        if (!bounds) throw new Error('Start has no hit target');
        const point = {
          x: bounds.x + bounds.width / 2,
          y: bounds.y + bounds.height / 2,
        };
        const press = await start.evaluateHandle((button) => {
          const observation = { trusted: false };
          button.addEventListener(
            'pointerdown',
            (event) => {
              observation.trusted = event.isTrusted;
            },
            { once: true },
          );
          return observation;
        });
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        try {
          expect((await press.jsonValue()).trusted).toBe(true);
          releaseHistory();
          await expect(loading).toHaveCount(0);
          if (firstRun) {
            const home = page.getByRole('region', {
              name: 'Home',
              exact: true,
            });
            await expect(
              home.getByText('Nothing here yet', { exact: true }),
            ).toBeVisible();
          } else {
            await expect(history).toBeVisible();
          }
          expect(
            await start.evaluate(
              (button, point) =>
                button.contains(document.elementFromPoint(point.x, point.y)),
              point,
            ),
            'Start must remain under the pressed pointer after history settles',
          ).toBe(true);
        } finally {
          await page.mouse.up();
        }
        await expect
          .poll(() =>
            commands.filter(
              (command) => command.type === 'sendExecutionMessage',
            ),
          )
          .toMatchObject([{ input: { message: draft } }]);
      } finally {
        releaseHistory();
      }
    });
  }

  test('shows the first-run welcome when empty Home loads before anyone uses the composer', async ({
    page,
  }) => {
    await mockTaskFirstHome(page);
    await mockEmptyHome(page);
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Start your first conversation' }),
    ).toBeVisible();
  });

  test('keeps the draft editable but waits for first-run setup before allowing Start without an agent', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockTaskFirstHome(page);
    await mockEmptyHome(page);
    await mockNoHomeAgents(page);
    const releaseHistory = await holdHomeHistory(page);
    try {
      await page.goto('/');
      const form = page.getByRole('form', { name: 'Start work' });
      const composer = form.getByRole('textbox', {
        name: 'What would you like done?',
      });
      const start = form.getByRole('button', { name: 'Start', exact: true });
      const draft = 'Keep this draft until setup is ready';
      await composer.fill(draft);
      await expect(
        form.getByRole('button', { name: 'Choose agent' }),
      ).toBeEnabled();
      await expect(
        page.getByRole('status', { name: 'Loading recent work' }),
      ).toBeVisible();
      await expect(start).toBeDisabled();
      releaseHistory();
      await expect(start).toHaveAccessibleDescription(
        /Choose an engine above to start/,
      );
      await expect(start).toBeDisabled();
      await expect(composer).toHaveValue(draft);
      await expect(composer).toBeFocused();
    } finally {
      releaseHistory();
    }
  });

  test('does not offer Start from a restored engine row before live detection checks it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockTaskFirstHome(page);
    await mockEmptyHome(page);
    await mockNoHomeAgents(page);
    const engineName = 'Codex detected on the previous visit';
    let liveStatusPending = false;
    let releaseStatus!: () => void;
    const statusReleased = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    await page.route('**/api/system/status', async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      const isReload = liveStatusPending;
      if (isReload) await statusReleased;
      return route.fulfill(
        rawJson({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: {},
          },
          capabilities: { chat: { ready: true, source: 'codex' } },
          externalEngines: isReload
            ? []
            : [
                {
                  engineId: 'codex',
                  name: engineName,
                  detected: true,
                  ready: false,
                  source: 'cli',
                  reason: 'sign_in_required',
                },
              ],
        }),
      );
    });
    try {
      await page.goto('/');
      const foundEngine = page.getByRole('button', {
        name: `Add ${engineName}`,
      });
      await expect(foundEngine).toBeVisible();
      await expect
        .poll(async () =>
          JSON.stringify(
            await page.context().storageState({ indexedDB: true }),
          ),
        )
        .toContain(engineName);
      liveStatusPending = true;
      const reloadStatus = page.waitForRequest(
        (request) => new URL(request.url()).pathname === '/api/system/status',
      );
      await page.reload({ waitUntil: 'domcontentloaded' });
      await reloadStatus;
      await expect(foundEngine).toBeVisible();
      const form = page.getByRole('form', { name: 'Start work' });
      const composer = form.getByRole('textbox', {
        name: 'What would you like done?',
      });
      const start = form.getByRole('button', { name: 'Start', exact: true });
      const draft = 'Keep this while Station checks which engine is installed';
      await composer.fill(draft);
      // An engine that is only found has to be added first, so there is no
      // agent to choose yet.
      await expect(
        form.getByText('Add an engine below to start'),
      ).toBeVisible();
      await expect(
        form.getByRole('button', { name: 'Choose agent' }),
      ).toHaveCount(0);
      await expect(start).toBeDisabled();
      releaseStatus();
      await expect(start).toHaveAccessibleDescription(
        /Choose an engine above to start/,
      );
      await expect(composer).toHaveValue(draft);
    } finally {
      releaseStatus();
    }
  });

  test('offers sign-in for the agent picked before first-run Home settles', async ({
    page,
  }) => {
    await mockTaskFirstHome(page);
    await mockEmptyHome(page);
    const agents = [
      {
        slug: 'codex-agent',
        name: 'Codex',
        model: 'gpt-5.3-codex',
        available: true,
        execution: { agentConnectionId: 'codex' },
      },
      {
        slug: 'claude',
        name: 'Claude Code',
        model: 'opus',
        available: false,
        unavailableReason: 'Sign in to Claude Code.',
        execution: { agentConnectionId: 'claude' },
      },
    ];
    const connections = [
      agentConnectionFixture({
        id: 'codex',
        type: 'codex',
        name: 'Codex Runtime',
      }),
      agentConnectionFixture({
        id: 'claude',
        name: 'Claude Code',
        status: 'error',
        prerequisites: [
          {
            id: 'claude-cli',
            name: 'Claude Code',
            description: 'Claude Code is installed.',
            status: 'installed',
            category: 'required',
          },
          {
            id: 'claude-auth',
            name: 'Claude sign-in',
            description: 'Sign in to Claude Code.',
            status: 'missing',
            category: 'required',
          },
        ],
      }),
    ];
    await page.route(
      (url) =>
        ['/api/agents', '/api/connections', '/api/connections/agents'].includes(
          url.pathname,
        ),
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill(
              json(
                new URL(route.request().url()).pathname === '/api/agents'
                  ? agents
                  : connections,
              ),
            )
          : rejectUnexpectedFixtureRequest(route),
    );
    const releaseHistory = await holdHomeHistory(page);
    try {
      await page.goto('/');
      const form = page.getByRole('form', { name: 'Start work' });
      const composer = form.getByRole('textbox', {
        name: 'What would you like done?',
      });
      const draft = 'Start this with the agent I picked';
      await composer.fill(draft);
      const agentControl = await runSetupControl(form, (panel) =>
        panel.getByRole('button', { name: /^Agent: Codex/ }),
      );
      await agentControl.click();
      const picker = page.getByRole('dialog', { name: 'Choose agent' });
      await picker.getByRole('button', { name: /^Claude Code/ }).click();
      await expect(picker).toHaveCount(0);
      await closeRunSetup(page);
      const loading = page.getByRole('status', { name: 'Loading recent work' });
      await expect(loading).toBeVisible();
      await expect(
        form.getByRole('button', { name: 'Start', exact: true }),
      ).toBeDisabled();
      releaseHistory();
      await expect(loading).toHaveCount(0);
      await expect(
        form.getByRole('button', { name: 'Sign in and start' }),
      ).toBeEnabled();
      await expect(composer).toHaveValue(draft);
    } finally {
      releaseHistory();
    }
  });

  test('starts a written goal with working defaults and no configuration choices', async ({
    page,
  }) => {
    const commands: Record<string, unknown>[] = [];
    await mockTaskFirstHome(page, { commands });
    await page.goto('/');
    const prompt = 'Reply exactly GOAL READY. Use no tools.';
    // With work on the page Home's start composer is the compact one, and
    // its Agent chip names the Agent and Model Start will run on. What it
    // advertises is what the started chat runs on, read back below.
    const form = page.getByRole('form', { name: 'Start work' });
    await expect(form).toHaveClass(/start-composer--compact/);
    const start = form.getByRole('button', { name: 'Start', exact: true });
    const advertised = await runSetupControl(form, (panel) =>
      panel.getByRole('button', {
        name: 'Agent: Codex · GPT 5.3 Codex',
        exact: true,
      }),
    );
    await expect(advertised).toBeVisible();
    // The composer is Home's only start: no second "New chat" beside it.
    await expect(
      form.getByRole('button', { name: 'New chat', exact: true }),
    ).toHaveCount(0);
    const [advertisedAgent, advertisedModel] = (
      (await advertised.getAttribute('aria-label')) ?? ''
    )
      .replace(/^Agent: /, '')
      .split(' · ');
    await closeRunSetup(page);
    await page
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill(prompt);
    await start.click();
    await expect
      .poll(() =>
        commands.some((command) => command.type === 'sendExecutionMessage'),
      )
      .toBe(true);
    const sent = commands.find(
      (command) => command.type === 'sendExecutionMessage',
    );
    expect(sent?.input).toMatchObject({
      message: prompt,
      target: { agent: 'codex-agent' },
    });
    await expect(
      page.getByRole('region', { name: 'New chat', exact: true }),
    ).toHaveCount(0);
    // The started chat's own Agent and Model controls name the advertised
    // ones.
    await expectStartedChatRuns(page, prompt, advertisedAgent, advertisedModel);
    // No project is bound to the dock, so the chat names no workspace: the
    // global context the advertised identity was resolved in.
    expect(
      (sent?.input as { target?: { workspace?: unknown } } | undefined)?.target
        ?.workspace,
    ).toBeUndefined();
  });

  // #5392: opening a project rebinds the dock silently. A chat from Home
  // goes where Home's chip says, No project until the person picks one, so
  // the global default applies (`gpt-5.3-codex`, the agent default), not the
  // bound project's own default (`gpt-5.4`).
  test('starts in No project when the dock remembers a project Home does not show', async ({
    page,
  }) => {
    const commands: Record<string, unknown>[] = [];
    await mockTaskFirstHome(page, { commands, projectDefaultModel: 'gpt-5.4' });
    await seedDockBinding(page, 'station');
    await page.goto('/');
    const prompt = 'Reply exactly NO PROJECT READY. Use no tools.';
    const form = page.getByRole('form', { name: 'Start work' });
    const start = form.getByRole('button', { name: 'Start', exact: true });
    await expect(
      form.getByRole('button', { name: 'Project: No project', exact: true }),
    ).toBeVisible();
    await expect(
      await runSetupControl(form, (panel) =>
        panel.getByRole('button', {
          name: 'Agent: Codex · GPT 5.3 Codex',
          exact: true,
        }),
      ),
    ).toBeVisible();
    await closeRunSetup(page);
    await page
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill(prompt);
    await start.click();
    await expect
      .poll(() =>
        commands.some((command) => command.type === 'sendExecutionMessage'),
      )
      .toBe(true);
    const sent = commands.find(
      (command) => command.type === 'sendExecutionMessage',
    );
    expect(sent?.input).toMatchObject({
      message: prompt,
      target: { agent: 'codex-agent' },
    });
    expect(
      (sent?.input as { target?: { workspace?: unknown } } | undefined)?.target
        ?.workspace,
    ).toBeUndefined();
    await expectStartedChatRuns(page, prompt, 'Codex', 'GPT 5.3 Codex');
  });

  // The project the person picks on Home's chip is where Start goes, with
  // that project's default Model.
  test('starts in the project picked on Home and names its default', async ({
    page,
  }) => {
    const commands: Record<string, unknown>[] = [];
    await mockTaskFirstHome(page, { commands, projectDefaultModel: 'gpt-5.4' });
    await seedDockBinding(page, 'station');
    await page.goto('/');
    const prompt = 'Reply exactly PROJECT READY. Use no tools.';
    const form = page.getByRole('form', { name: 'Start work' });
    const start = form.getByRole('button', { name: 'Start', exact: true });
    await chooseProject(page, form, 'station');
    await expect(
      form.getByRole('button', { name: 'Project: Station', exact: true }),
    ).toBeVisible();
    await expect(
      await runSetupControl(form, (panel) =>
        panel.getByRole('button', {
          name: 'Agent: Codex · GPT 5.4',
          exact: true,
        }),
      ),
    ).toBeVisible();
    await closeRunSetup(page);
    await page
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill(prompt);
    await start.click();
    await expect
      .poll(() =>
        commands.some((command) => command.type === 'sendExecutionMessage'),
      )
      .toBe(true);
    const sent = commands.find(
      (command) => command.type === 'sendExecutionMessage',
    );
    expect(sent?.input).toMatchObject({
      message: prompt,
      target: {
        agent: 'codex-agent',
        model: { override: 'gpt-5.4' },
        workspace: { kind: 'project', projectSlug: 'station' },
      },
    });
    await expectStartedChatRuns(page, prompt, 'Codex', 'GPT 5.4');
  });

  test('keeps sidebar, project-chat, help launch, and explicit maximize transitions connected', async ({
    page,
  }) => {
    const commands: Array<Record<string, unknown>> = [];
    await mockTaskFirstHome(page, { commands, assistant: true });
    await page.goto('/');
    // No chrome banner belongs in this fixture: `BannerHost` renders nothing
    // when its stack is empty, so a regressed fixture (or an unrouted endpoint
    // reaching the live host) fails HERE rather than silently covering a header
    // menu forty lines later.
    await expect(page.getByTestId('banner-host')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Dismiss engine picker' }),
    ).toHaveCount(0);

    await page.getByRole('button', { name: 'Collapse workspace map' }).click();
    await expect(page.locator('.sidebar')).toHaveClass(/sidebar--collapsed/);
    await expect(
      page.getByRole('button', { name: 'Expand workspace map' }),
    ).toBeVisible();
    // The quiet sidebar keeps every row on the rail as an icon: Chats,
    // Automations, Customize and Settings are rows of their own, with no utilities button.
    const rail = page.getByRole('navigation', { name: 'Primary navigation' });
    for (const name of [
      /^Chats/,
      /^Automations$/,
      /^Customize(, needs attention)?$/,
      /^Settings$/,
    ])
      await expect(rail.getByRole('button', { name })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Sidebar utilities' }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Expand workspace map' }).click();

    // archive#1629 removed the sidebar's "Project chats" pill (and its
    // `station:open-project-chats` dispatch) — ChatDock's listener for that
    // event stays wired, and the project page's "New here?" CTA is now its
    // caller (`requestProjectChat`), but nothing on THIS route dispatches
    // it. Reroute through the dock's "New chat" action, which opens the
    // start composer in its intentionally task-free "No project" state, then drive
    // the dock's own Maximize control explicitly — proving the maximize
    // transition through its real affordance instead of as a residual side
    // effect of the removed dispatch. Every downstream assertion below is
    // unchanged; only the entry step and the order of the first maximize
    // assertion (now after an explicit click, not implicit) moved.
    const { dialog: newChat } = await openNewChatDraft(page);
    await expect(
      newChat.getByRole('button', {
        name: 'Project: No project',
      }),
    ).toBeVisible();
    await expect(
      newChat.getByRole('textbox', { name: 'What would you like done?' }),
    ).toBeFocused();
    await newChat.press('Escape');
    await expect(newChat).toHaveCount(0);

    // "Maximize chat dock" / "Restore chat dock" left the UI in 6ff89e600
    // (#928 step 2, PR #992) — `git log -S` puts that well before this lane, and
    // both names are absent at its base — so this timed out ten lines before the
    // help-menu line #1552 D1 had to retarget, and that retarget could not be
    // verified until this was current. The control is the same one; only its
    // name moved to the region vocabulary.
    // Chat's region commands are rows of its More menu (`RegionMenu`).
    const maximize = { click: () => chooseChatRegionRow(page, 'Maximize') };
    const restore = { click: () => chooseChatRegionRow(page, 'Restore size') };
    const dock = page.locator('#chat-dock');
    await expect(dock).toHaveClass(/is-collapsed/);
    await dock.getByRole('button', { name: /^More dock actions/ }).click();
    const moreMenu = page.getByRole('menu', { name: 'More dock actions' });
    await expect(
      newChat.getByRole('textbox', { name: 'What would you like done?' }),
    ).toBeVisible();
    await expect(moreMenu).toBeVisible();
    await expect(moreMenu.getByRole('menuitem').first()).toBeFocused();
    await moreMenu
      .getByRole('menuitem', { name: 'Maximize', exact: true })
      .click();
    await expect(moreMenu).toBeHidden();
    await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
    expect(new URL(page.url()).searchParams.get('maximize')).toBe('true');
    await restore.click();
    await expect(page.locator('.chat-dock')).not.toHaveClass(/is-maximized/);
    await maximize.click();
    await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
    await restore.click();
    await expect(page.locator('.chat-dock')).not.toHaveClass(/is-maximized/);

    await page.goto('/projects/station');
    await page.getByRole('button', { name: /^Profile and settings:/ }).click();
    await page.getByRole('menuitem', { name: 'Ask Station for help' }).click();
    const prompt =
      'Use list_active_work and read_conversation to summarize work visible to this conversation. Report whether its scope includes project "station"; do not imply a Station-wide inventory.';
    await page
      .getByRole('button', { name: 'What is happening in this project?' })
      .click();

    await expect
      .poll(() => commands.map((command) => command.type))
      .toEqual(['sendExecutionMessage']);
    expect(commands[0]?.input).toMatchObject({
      message: prompt,
      target: {
        agent: 'station',
        workspace: { kind: 'project', projectSlug: 'station' },
      },
    });
    await expect(page.locator('.chat-messages .message.user')).toContainText(
      prompt,
    );
    expect(new URL(page.url()).searchParams.get('dock')).toBe('open');
    expect(new URL(page.url()).searchParams.get('chat')).toBeTruthy();
  });

  test.describe('Help chunk outage recovery', () => {
    test.use({ serviceWorkers: 'block' });

    for (const width of [1280, 390]) {
      for (const colorScheme of ['light', 'dark'] as const) {
        test(`recovers cold Help loading at ${width}px in ${colorScheme}`, async ({
          page,
        }, testInfo) => {
          await page.setViewportSize({ width, height: 900 });
          await page.emulateMedia({ colorScheme });
          const commands: Array<Record<string, unknown>> = [];
          await mockTaskFirstHome(page, { commands, assistant: true });
          let unavailable = true;
          let blockedRequests = 0;
          await page.route('**/*HelpMenuController*', async (route) => {
            if (unavailable) {
              blockedRequests += 1;
              await route.abort('failed');
            } else await route.continue();
          });
          await page.goto('/projects/station');
          if (width < 700) {
            await page
              .getByRole('button', { name: 'More actions', exact: true })
              .click();
            await page
              .getByRole('button', { name: 'Help', exact: true })
              .click();
          } else {
            await page
              .getByRole('button', { name: /^Profile and settings:/ })
              .click();
            await page
              .getByRole('menuitem', { name: 'Ask Station for help' })
              .click();
          }
          await expect.poll(() => blockedRequests).toBeGreaterThan(0);
          const error = page
            .getByRole('alert')
            .filter({ hasText: "Couldn't load this part of Station." });
          await expect(error).toBeVisible();
          await page.screenshot({
            path: testInfo.outputPath('help-unavailable.png'),
          });
          unavailable = false;
          const retry = error.getByRole('button', {
            name: 'Retry',
            exact: true,
          });
          await expect(retry).toBeFocused();
          if (colorScheme === 'dark') await retry.press('Enter');
          else await retry.click();
          const prompt = page.getByRole('button', {
            name: 'What is happening in this project?',
          });
          await expect(prompt).toBeVisible();
          await expect(prompt).toBeFocused();
          await expect(error).toBeHidden();
          await page.screenshot({
            path: testInfo.outputPath('help-recovered.png'),
          });
          await prompt.click();
          await expect
            .poll(() => commands.map((command) => command.type))
            .toEqual(['sendExecutionMessage']);
          expect(commands[0]?.input).toMatchObject({
            target: {
              agent: 'station',
              workspace: { kind: 'project', projectSlug: 'station' },
            },
          });
          await expect(
            page.locator('.chat-messages .message.user'),
          ).toContainText('Use list_active_work and read_conversation');
          await expect(error).toBeHidden();
        });
      }
    }
  });

  test('without Station Assistant, Help opens Engines and asks no other Agent', async ({
    page,
  }) => {
    const commands: Array<Record<string, unknown>> = [];
    await mockTaskFirstHome(page, { commands });
    // Engines asks what the listed engine's account has left.
    await page.route(
      '**/api/connections/agent/codex/account-usage?**',
      (route) =>
        route.fulfill({
          json: {
            success: true,
            data: {
              status: 'unknown',
              fetchedAt: '2026-12-04T12:00:00.000Z',
              reason: 'Codex has not reported it.',
            },
          },
        }),
    );
    await page.goto('/projects/station');
    await page.getByRole('button', { name: /^Profile and settings:/ }).click();
    await page.getByRole('menuitem', { name: 'Ask Station for help' }).click();
    await page
      .getByRole('button', { name: 'What is happening in this project?' })
      .click();

    await expect(
      page.getByRole('heading', { level: 1, name: 'Engines' }),
    ).toBeVisible();
    // Codex is listed and could answer; the question still isn't its to get.
    await expect(
      page.getByText('Codex Runtime', { exact: true }),
    ).toBeVisible();
    expect(commands).toEqual([]);
    await expect(page.locator('.chat-messages .message.user')).toHaveCount(0);
  });

  test('carries a provider/model chosen in the draft through Send', async ({
    page,
  }) => {
    const commands: Array<Record<string, unknown>> = [];
    await mockStationModelProviders(page, { commands });
    await page.goto('/');
    // Choosing a Model in the New chat draft never starts an engine (#3201):
    // the choice rides along with Send.
    const opened = await openProjectDraft(page);
    const { draft } = opened;

    // The draft's Agent chip names the Agent and Model; the provider is read
    // in the picker's selection and, after Start, on the dock's qualified
    // chip. The picker is the Agent list's Model control for that Agent.
    const agentChip = await runSetupControl(draft, (panel) =>
      panel.getByRole('button', {
        name: 'Agent: Station Agent · Shared model',
        exact: true,
      }),
    );
    await expect(agentChip).toBeVisible();
    const openPicker = async () => openComposerModelPicker(page, draft);
    // Choosing or resetting a Model closes the draft's picker, as the dock's
    // in-chat picker does, and focus returns to the Agent chip (the Agent
    // list closed for the picker; the first opening also loads the picker
    // chunk behind a loading frame, which must not take the return target
    // with it).
    const expectPickerClosed = async (picker: Locator) => {
      await expect(picker).toHaveCount(0);
      await expect(
        await runSetupControl(draft, (panel) =>
          panel.getByRole('button', { name: /^Agent: / }),
        ),
      ).toBeFocused();
    };
    // The shared picker groups an Agent's models by provider (#6559).
    const bedrockOption = (picker: Locator) =>
      picker
        .getByRole('region', { name: 'Bedrock · Prod', exact: true })
        .getByRole('button', { name: 'Shared model', exact: true });

    const picker = await openPicker();
    // The draft offers only providers this Agent can use; the provider the
    // dock's in-chat picker lists as disabled is not offered at all.
    await expect(
      picker.getByRole('region', { name: 'LiteLLM · Local' }),
    ).toHaveCount(0);
    await expect(bedrockOption(picker)).toHaveAttribute(
      'aria-current',
      'false',
    );
    await bedrockOption(picker).click();
    await expectPickerClosed(picker);
    expect(commands).toEqual([]);

    const chosen = await openPicker();
    await expect(bedrockOption(chosen)).toHaveAttribute('aria-current', 'true');
    // The reset names the default it restores, never the choice it clears
    // ("Use session override"): here, the Agent's default.
    // In the compact sheet the reset sits in the collapsed Run options drawer.
    const runOptions = chosen.getByRole('button', { name: 'Run options' });
    if ((await runOptions.count()) > 0)
      await expect(runOptions).toHaveAttribute('aria-expanded', 'false');
    if ((await runOptions.count()) > 0) await runOptions.click();
    await chosen
      .getByRole('button', { name: 'Use agent default', exact: true })
      .click();
    await expectPickerClosed(chosen);

    const cleared = await openPicker();
    await expect(bedrockOption(cleared)).toHaveAttribute(
      'aria-current',
      'false',
    );
    await bedrockOption(cleared).click();
    await expectPickerClosed(cleared);

    // A Model chosen on the chip is remembered (owner decision): the chip
    // still names it after the picker closed.
    await expect(agentChip).toBeVisible();
    await sendDraft(opened, 'Send with the chosen model.');
    await ensureChatDockOpen(page);
    await expect
      .poll(() =>
        commands.some((command) => command.type === 'sendExecutionMessage'),
      )
      .toBe(true);
    expect(
      commands.find((command) => command.type === 'sendExecutionMessage')
        ?.input,
    ).toMatchObject({
      message: 'Send with the chosen model.',
      target: {
        agent: 'codex-agent',
        model: { override: 'shared-model' },
        workspace: { kind: 'project', projectSlug: 'station' },
      },
    });
    await expect(
      replyModelTrigger(page, 'Station Agent, Bedrock · Prod, Shared model'),
    ).toBeVisible();
  });

  test('switches an exact provider/model from the composer and restores focus', async ({
    page,
  }) => {
    await installMockOrchestrationSse(page);
    await mockStationModelProviders(page);
    await page.goto('/');
    await startProjectTask(page);
    await ensureChatDockOpen(page);
    await completeStartedTurn(page, 'Start the project task.', 'station-agent');

    // The reply trigger opens the shared Agent & model picker (#6559),
    // grouped by provider. A provider this Agent cannot use is not offered,
    // as in the New chat draft.
    const modelButton = replyModelTrigger(
      page,
      'Station Agent, Codex · Work, Shared model',
    );
    // First by mouse: the message box has the focus and keeps it.
    const draft = page.locator('.chat-dock textarea');
    await expect(draft).toBeFocused();
    await modelButton.click();
    const picker = modelPicker(page);
    await expect(picker).toBeVisible();
    await expect(
      picker.getByRole('region', { name: 'Codex · Work', exact: true }),
    ).toBeVisible();
    await expect(
      picker.getByRole('region', { name: 'LiteLLM · Local' }),
    ).toHaveCount(0);
    await picker
      .getByRole('region', { name: 'Bedrock · Prod', exact: true })
      .getByRole('button', { name: 'Shared model', exact: true })
      .press('Enter');

    // Enter chooses and closes. The message box had the focus, so it gets it
    // back; opened from the trigger with the keyboard, the trigger does.
    const chosen = replyModelTrigger(
      page,
      'Station Agent, Bedrock · Prod, Shared model',
    );
    await expect(chosen).toBeVisible();
    await expect(draft).toBeFocused();
    await chosen.focus();
    await chosen.press('Enter');
    await modelPicker(page)
      .getByRole('button', { name: 'Use agent default' })
      .press('Enter');
    await expect(
      replyModelTrigger(page, 'Station Agent, Codex · Work, Shared model'),
    ).toBeFocused();
  });

  for (const newerDraft of [false, true]) {
    test(`a delayed desktop continuation ${newerDraft ? 'preserves a newer same-URL New chat draft' : 'completes cold chat focus'}`, async ({
      page,
    }) => {
      await mockTaskFirstHome(page);
      const now = Date.now();
      await page.clock.setFixedTime(now);
      const initialLayouts = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/projects/station/layouts',
      );
      await page.goto('/');
      expect(await (await initialLayouts).finished()).toBeNull();
      const continuation = page
        .getByRole('region', { name: 'Continue', exact: true })
        .getByRole('button', {
          name: /^Worker task · task first home\b/,
        });
      await expect(continuation).toBeVisible();
      await page.clock.setFixedTime(now + 61_000);
      let releaseLayouts!: () => void;
      const layoutsReleased = new Promise<void>((resolve) => {
        releaseLayouts = resolve;
      });
      await page.route('**/api/projects/station/layouts', async (route) => {
        await layoutsReleased;
        await route.fulfill(
          json([{ id: 'l1', slug: 'coding', name: 'Coding', type: 'coding' }]),
        );
      });
      try {
        const layoutsRequested = page.waitForRequest(
          (request) =>
            new URL(request.url()).pathname === '/api/projects/station/layouts',
        );
        await continuation.click();
        await layoutsRequested;
        await expect
          .poll(() => new URL(page.url()).searchParams.get('chat'))
          .toBe('task-first-home');
        expect(new URL(page.url()).pathname).toBe('/');
        if (!newerDraft) {
          releaseLayouts();
          await expect
            .poll(() => new URL(page.url()).pathname)
            .toBe('/projects/station');
          await expect(
            page
              .getByRole('region', { name: 'Chat dock', exact: true })
              .getByRole('button', {
                name: /^Worker task · task first home\b/,
              }),
          ).toHaveAttribute('aria-current', 'true');
          return;
        }
        const focusedUrl = page.url();
        await page
          .getByRole('region', { name: 'Dock', exact: true })
          .getByRole('button', { name: 'New chat', exact: true })
          .click();
        const draft = page
          .getByRole('region', { name: 'New chat', exact: true })
          .getByRole('form', { name: 'Start work' });
        await expect(draft).toBeVisible();
        await expect(page).toHaveURL(focusedUrl);
        const input = draft.getByRole('textbox', {
          name: 'What would you like done?',
        });
        await input.fill('Keep this newer draft');
        const layoutsReceived = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
            '/api/projects/station/layouts',
        );
        releaseLayouts();
        const response = await layoutsReceived;
        expect(await response.finished()).toBeNull();
        expect(await response.json()).toEqual({
          success: true,
          data: [{ id: 'l1', slug: 'coding', name: 'Coding', type: 'coding' }],
        });
        await page.evaluate(async () => {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        });
        await expect(page).toHaveURL(focusedUrl);
        await expect(input).toBeFocused();
        await expect(input).toHaveValue('Keep this newer draft');
        await input.press('End');
        await input.pressSequentially(' and keep typing');
        await expect(input).toHaveValue(
          'Keep this newer draft and keep typing',
        );
      } finally {
        releaseLayouts();
      }
    });
  }

  test('desktop prioritizes continuation, guided actions, concrete identity, and customization deep links', async ({
    page,
  }) => {
    await mockTaskFirstHome(page);
    await page.route('**/api/projects/creation-requests', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data: { available: false } } })
        : rejectUnexpectedFixtureRequest(route),
    );
    await page.goto('/');

    await expect(page).toHaveURL(/\/$/);
    // With work on the page Home leads with the start form and the work; the
    // "What's next?" heading is an empty Station's (design round 2026-10, V1).
    await expect(page.getByRole('form', { name: 'Start work' })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: "What's next?" }),
    ).toHaveCount(0);
    // The card is labelled exactly "Continue", and it is the work row itself,
    // reading like the inbox's: the work's agent and project (owner, 2026-10).
    const continueCard = page.getByRole('region', {
      name: 'Continue',
      exact: true,
    });
    const continuation = continueCard.getByRole('button', {
      name: /^Worker task · task first home .+ Idle · Station Codex$/,
    });
    await expect(continuation).toBeVisible();
    // With work on the page the start composer is the compact one: no
    // "Using …" caption (design round 2026-10, V1); the Agent chip names
    // what Start will use. It is the one the dock's draft opens with,
    // asserted below. Home has no second "New chat" start.
    const homeComposer = page.getByRole('form', { name: 'Start work' });
    await expect(
      homeComposer.getByRole('button', {
        name: 'Project: No project',
        exact: true,
      }),
    ).toBeVisible();
    await expect(homeComposer).toHaveClass(/start-composer--compact/);
    const advertised = await runSetupControl(homeComposer, (panel) =>
      panel.getByRole('button', {
        name: 'Agent: Codex · GPT 5.3 Codex',
        exact: true,
      }),
    );
    await expect(advertised).toBeVisible();
    await closeRunSetup(homeComposer);
    await expect(page.getByText(/^Using /)).toHaveCount(0);
    await expect(
      page
        .locator('.home-view')
        .getByRole('button', { name: 'New chat', exact: true }),
    ).toHaveCount(0);
    const newProject = page
      .getByRole('region', { name: 'Work actions', exact: true })
      .getByRole('button', {
        name: 'Project New Project Repository, folder, documents or tools',
        exact: true,
      });
    await expect(newProject).toBeVisible();
    await expect(page.getByText('Default Model')).toHaveCount(0);

    // A desktop continuation of project work opens the chat where it lives.
    // A stored built-in Coding layout now leads to the Project with that chat
    // open in the dock (`legacyCodingChatPath`).
    await continuation.click();
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe('/projects/station');
    await expect
      .poll(() => new URL(page.url()).searchParams.get('chat'))
      .toBe('task-first-home');
    // And the dock shows that chat: its inbox row is the current one, not
    // merely named in the URL.
    const dockChat = page.getByRole('region', {
      name: 'Chat dock',
      exact: true,
    });
    await expect(
      dockChat.getByRole('button', {
        name: /^Worker task · task first home Station Codex Idle .+$/,
      }),
    ).toHaveAttribute('aria-current', 'true');

    // Back on Home with the dock open and no chat in it: the dock shows its
    // own New chat draft, ready to type, instead of a "No chat open" card
    // (#5592), and Home's composer steps aside for it.
    await page.goto('/?dock=open');
    await expect
      .poll(() => new URL(page.url()).searchParams.get('chat'))
      .toBeNull();
    await expect(page.getByText('No chat open')).toHaveCount(0);
    const dialog = page.getByRole('region', { name: 'New chat', exact: true });
    await expect(dialog).toBeVisible();
    const draft = dialog.getByRole('form', { name: 'Start work' });
    await expect(
      page.locator('.home-view').getByRole('form', { name: 'Start work' }),
    ).toHaveCount(0);

    // The selection Home's chips named is the one the dock's draft opens
    // with: the same chips, the same words. Opening the project's work bound
    // the dock to it, so the draft opens on Station.
    await expect(
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', {
          name: 'Agent: Codex · GPT 5.3 Codex',
          exact: true,
        }),
      ),
    ).toBeVisible();
    await expect(
      draft.getByRole('button', {
        name: 'Project: Station',
        exact: true,
      }),
    ).toBeVisible();
    // Dismissing a draft the dock opened on its own folds the dock to its
    // toolbar: there is no chat behind it to return to.
    await closeRunSetup(draft);
    await expect(
      page.getByRole('dialog', { name: 'Run settings', exact: true }),
    ).toHaveCount(0);
    const draftInput = draft.getByRole('textbox', {
      name: 'What would you like done?',
      exact: true,
    });
    await draftInput.focus();
    await expect(draftInput).toBeFocused();
    await draftInput.press('Escape');
    await expect(dialog).toHaveCount(0);
    // #5478 gives Home its own Project selection. Reopening a Project chat
    // binds the dock to Station without changing the Home draft's No project.
    const homeAgain = page.getByRole('form', { name: 'Start work' });
    await expect(homeAgain).toBeVisible();
    await expect(
      await runSetupControl(homeAgain, (panel) =>
        panel.getByRole('button', {
          name: 'Agent: Codex · GPT 5.3 Codex',
          exact: true,
        }),
      ),
    ).toBeVisible();
    await expect(
      homeAgain.getByRole('button', {
        name: 'Project: No project',
        exact: true,
      }),
    ).toBeVisible();

    await closeRunSetup(homeAgain);
    await newProject.click();
    await expect(
      page.getByRole('heading', { name: 'New Project' }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Close new project', exact: true })
      .click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/');
    await expect
      .poll(() => new URL(page.url()).searchParams.get('chat'))
      .toBeNull();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('dock'))
      .not.toBe('open');

    // station#settings-revamp slice 5: the dead `/providers` alias is
    // removed. An old Connections address still lands on its Customize item.
    //
    // #2059: Connections left the panel for Settings' Manage group, so the
    // panel no longer highlights it — the panel lists places, and the row
    // that used to wear `sidebar__nav-btn--active` here is gone. What this
    // still proves is the round trip: the canonical deep link resolves, and
    // the advertised control reaches the same route from a cold start.
    await page.goto('/connections/providers');
    await expect(page).toHaveURL(/\/customize\/providers/);
    await expect(
      page
        .getByRole('navigation', { name: 'Primary navigation' })
        .getByRole('button', { name: 'Connections', exact: true }),
    ).toHaveCount(0);
    // The advertised path from here is the footer's Customize button, whose
    // page lists Providers. The journey that presses through it is
    // project-architecture.spec.ts ("the Engines item renders from the
    // Customize list"), whose fixtures model the destination, not this one:
    // `mockTaskFirstHome` models Home, and routing this test through Settings
    // made it issue five API reads the fixture has no shape for, which is the
    // audit failure this comment replaces rather than papers over. Here only
    // the trigger is asserted to be on screen from a cold start.
    await page.goto('/');
    await expect(
      page
        .getByRole('navigation', { name: 'Primary navigation' })
        .getByRole('button', { name: 'Customize', exact: true }),
    ).toBeVisible();
  });

  test('keeps direct chat task-free until a project task is active', async ({
    page,
  }) => {
    await mockTaskFirstHome(page);
    await page.goto('/');

    await expect(page.getByRole('button', { name: /^Files/ })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Open command launcher' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Task context' }),
    ).toHaveCount(0);

    const opened = await openNewChatDraft(page);
    await expect(
      opened.draft.getByRole('button', {
        name: 'Project: No project',
      }),
    ).toBeVisible();
    await sendDraft(opened, 'Start a direct chat.');
    await expect(page.locator('.chat-dock')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Files/ })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Open command launcher' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Task context' }),
    ).toHaveCount(0);
    await expect(page.getByText('task:task-first-home')).toHaveCount(0);
    await expect(page.getByText('No task selected')).toHaveCount(0);
  });

  test('active project command launcher previews real context and cancels without sending', async ({
    page,
  }) => {
    // archive#3767: "a modal is open" is derived from `[aria-modal="true"]`
    // again rather than claimed by the one surface that remembered to, so the
    // launcher — which hand-rolls its own overlay — suppresses global chords
    // like every other modal.
    const sentIntents: string[] = [];
    await installMockOrchestrationSse(page);
    await mockTaskFirstHome(page);
    await page.route('**/api/agents', (route) =>
      route.fulfill(
        json([
          {
            slug: 'codex-agent',
            name: 'Codex',
            model: 'gpt-5.3-codex',
            execution: { agentConnectionId: 'bedrock-runtime' },
          },
        ]),
      ),
    );
    await page.route('**/api/connections/agents', (route) =>
      route.fulfill(
        json([
          agentConnectionFixture({
            id: 'bedrock-runtime',
            kind: 'agent',
            type: 'bedrock-runtime',
            name: 'Bedrock Runtime',
            enabled: true,
            capabilities: ['agent-runtime', 'file-input'],
            config: { executionClass: 'managed', provider: 'bedrock' },
            status: 'ready',
            runtimeCatalog: {
              source: 'live',
              models: [
                {
                  id: 'gpt-5.3-codex',
                  name: 'gpt-5.3-codex',
                  originalId: 'gpt-5.3-codex',
                },
              ],
              builtInModels: [],
            },
            prerequisites: [],
          }),
        ]),
      ),
    );
    await page.route('**/api/orchestration/chat', async (route) => {
      const body = route.request().postData() ?? '';
      if (body.includes('Review the current work')) sentIntents.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          foregroundMessageReceiptEnvelope({
            conversationId: 'task-first-home',
            providerTurnId: 'task-first-home-start',
            agent: 'codex-agent',
          }),
        ),
      });
    });
    // mockTaskFirstHome's `**/api/**` catch-all answers any path it doesn't
    // know with `json([])` — a 200, not a 404 — so this endpoint never falls
    // into the capability client's 404/legacy-handshake branch and instead
    // parses as an unrecognized shape ({state: 'unknown'}), which the queue
    // treats as a hard failure and refuses to stage the attachment at all.
    // Answer the real capability/prepare/upload seam explicitly (station#890;
    // shape proven by mobile-chat-composer.spec.ts's staged-attachment test)
    // so the attachment actually reaches 'complete' and Send has something to
    // dispatch. Unlike this file's own `json()` helper, these three routes
    // are NOT wrapped in a `{success,data}` envelope — the real server
    // (`createAttachmentStagingRoutes`) answers them raw, and the client
    // (`packages/sdk/src/client/attachment-staging.ts`) reads the body
    // directly with no envelope-unwrapping.
    const stageId = 'stage_task-first-home-launcher-context';
    let prepared: Record<string, unknown> | undefined;
    await page.route(
      /\/api\/orchestration\/attachment-staging(?:\/.*)?$/u,
      async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/capability'))
          return route.fulfill(
            rawJson({
              state: 'supported',
              version: 1,
              maxConcurrentUploads: 3,
            }),
          );
        if (path.endsWith('/prepare')) {
          prepared = request.postDataJSON() as Record<string, unknown>;
          return route.fulfill(
            rawJson({
              ...prepared,
              stageId,
              uploadGrant: 'a'.repeat(43),
              expiresAt: '2030-01-01T00:00:00.000Z',
            }),
          );
        }
        if (path.endsWith(`/${stageId}`) && request.method() === 'PUT')
          return route.fulfill(
            rawJson({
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
    await page.goto('/');
    await startProjectTask(page);
    await ensureChatDockOpen(page);
    await completeStartedTurn(page, 'Start the project task.');

    await page.locator('.chat-input .attachment-input').setInputFiles({
      name: 'launcher-context.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Launcher context'),
    });
    const attachments = page.getByRole('list', { name: 'Attached files' });
    const attachment = attachments.getByRole('listitem');
    await expect(attachment).toHaveCount(1);
    await expect(
      attachment.getByText('launcher-context.md', { exact: true }),
    ).toBeVisible();
    await expect(attachment.getByRole('status')).toHaveText('Ready');

    // Commands lives inside the composer's grouped "+" menu now
    // (docs/design/chat-composer.md §3.2) — the "+" trigger is the
    // persistent, keyboard-reachable anchor; the launcher itself opens via
    // its keyboard shortcut independent of the menu's own open state.
    const trigger = page.getByRole('button', { name: 'Composer actions' });
    await expect(trigger).toBeVisible();
    expect((await trigger.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
      44,
    );

    const launcherShortcut =
      process.platform === 'darwin' ? 'Meta+Shift+L' : 'Control+Shift+L';
    const dockShortcut = process.platform === 'darwin' ? 'Meta+D' : 'Control+D';
    await page.keyboard.press(launcherShortcut);
    const launcher = page.getByRole('dialog', { name: 'Command launcher' });
    await expect(launcher).toBeVisible();
    await page.keyboard.press(launcherShortcut);
    await expect(launcher).toHaveCount(1);
    await expect(
      launcher.getByLabel('What should the agent do?'),
    ).toBeFocused();
    const preview = launcher.getByRole('region', { name: 'Command preview' });
    await expect(preview).toContainText('Station');
    await expect(preview).toContainText('Codex');
    await expect(preview).toContainText('GPT 5.3 Codex');
    await expect(preview).toContainText('bottom');
    await expect(preview).toContainText('1: launcher-context.md');

    await launcher.getByRole('button', { name: 'Review current work' }).click();
    const suggestedIntent =
      'Review the current work and report actionable findings.';
    await expect(preview).toContainText(suggestedIntent);
    await launcher
      .getByLabel('What should the agent do?')
      .fill(suggestedIntent);
    await expect(preview).toContainText(suggestedIntent);
    await launcher.getByLabel('What should the agent do?').press(dockShortcut);
    await launcher.getByLabel('What should the agent do?').press('Control+c');
    await expect(launcher).toBeVisible();
    await expect(page.locator('.chat-dock')).not.toHaveClass(/is-collapsed/);
    await launcher.getByRole('button', { name: 'Cancel' }).click();
    await expect(launcher).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page.locator('.chat-dock textarea')).toHaveValue('');
    expect(sentIntents).toHaveLength(0);
    await page.keyboard.press(dockShortcut);
    await expect(page.locator('.chat-dock')).toHaveClass(/is-collapsed/);
    await page.keyboard.press(dockShortcut);
    await expect(page.locator('.chat-dock')).not.toHaveClass(/is-collapsed/);

    await page.keyboard.press(launcherShortcut);
    await expect(launcher).toBeVisible();
    await launcher
      .getByLabel('What should the agent do?')
      .fill(suggestedIntent);
    await launcher.getByRole('button', { name: 'Confirm and send' }).click();
    await expect(launcher).toHaveCount(0);
    await expect.poll(() => sentIntents.length).toBe(1);
    // The composer's capability negotiation reports `supported` (the shape a
    // real Station server always advertises — station#890), so completed
    // staging dispatches an opaque `attachmentRefs` entry, never a raw
    // `attachments[].dataUrl` (that shape is `legacy-inline` only, for a peer
    // that predates this endpoint entirely).
    const sentPayload = JSON.parse(sentIntents[0]) as {
      attachmentRefs: Array<{
        stageId: string;
        clientAttachmentId: string;
        source: string;
        kind: string;
        name: string;
        mimeType: string;
        size: number;
        digest: string;
        expiresAt: string;
      }>;
    };
    const sentFile = sentPayload.attachmentRefs.find(
      (attachment) => attachment.kind === 'file',
    );
    expect(sentFile).toEqual({
      stageId: 'stage_task-first-home-launcher-context',
      clientAttachmentId: expect.any(String),
      source: 'current-composer',
      kind: 'file',
      name: 'launcher-context.md',
      mimeType: 'text/markdown',
      size: 18,
      digest: `sha256-${'a'.repeat(64)}`,
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
  });

  // The chat a person started has to come back the way they left it: from
  // another page, and after they closed the dock.
  for (const [device, viewport] of [
    ['desktop', { width: 1440, height: 900 }],
    ['phone', { width: 390, height: 844 }],
  ] as const) {
    test(`a chat started at Home comes back on another page after the dock was closed (${device})`, async ({
      page,
    }, testInfo) => {
      const prompt = 'Start the project task.';
      const picture = (name: string) =>
        page.screenshot({
          path: testInfo.outputPath(`chat-back-${device}-${name}.png`),
          animations: 'disabled',
        });
      await page.setViewportSize(viewport);
      await installMockOrchestrationSse(page);
      await mockTaskFirstHome(page);
      // The Automations page reads its runs.
      await page.route('**/api/runs', (route) => route.fulfill(json([])));
      await page.goto('/');
      await startProjectTask(page);
      const dock = page.locator('#chat-dock');
      const transcript = dock.getByRole('log', {
        name: 'Conversation transcript',
      });
      await ensureChatDockOpen(page);
      await completeStartedTurn(page, prompt);
      await expect(transcript).toContainText(prompt);
      await picture('1-started');

      await closeChatDock(page);
      await expect(transcript).toBeHidden();
      await picture('2-closed');

      if (device === 'phone')
        await page.getByRole('button', { name: 'Toggle menu' }).click();
      await page
        .getByRole('navigation', {
          name: device === 'phone' ? 'Mobile navigation' : 'Primary navigation',
        })
        .getByRole('button', { name: 'Automations', exact: true })
        .click();
      await expect(page).toHaveURL(/\/automations/);
      await expect(transcript).toBeHidden();
      await picture('3-other-page');

      await ensureChatDockOpen(page);
      await expect(transcript).toBeVisible();
      await expect(transcript).toContainText(prompt);
      await expect(page.locator('.chat-dock textarea')).toBeEditable();
      await expect(page).toHaveURL(/\/automations/);
      await expect(
        dock.locator('.chat-dock__header, .chat-dock__mobile-header').first(),
      ).toContainText(prompt);
      await picture('4-back');
    });
  }

  test('desktop active work reveals real files and task context beside usable chat', async ({
    page,
  }, testInfo) => {
    await installJourneyProfile(page);
    await installMockOrchestrationSse(page);
    await mockTaskFirstHome(page);
    await page.goto('/');
    await startProjectTask(page);
    await ensureChatDockOpen(page);
    await completeStartedTurn(page, 'Start the project task.');

    await profileJourney(
      page,
      testInfo,
      'desktop-workspace',
      { files: 1, taskContexts: 1 },
      async () => {
        const actionsMenuTrigger = page.getByRole('button', {
          name: 'More dock actions',
        });
        await expect(actionsMenuTrigger).toBeVisible();

        await actionsMenuTrigger.click();
        const menu = page.getByRole('menu', { name: 'More dock actions' });
        await expect(menu).toBeVisible();
        const filesTrigger = menu.getByRole('menuitemcheckbox', {
          name: 'Changed files (1)',
        });
        await expect(filesTrigger).toBeVisible();
        await filesTrigger.click();
        await expect(
          page.getByRole('complementary', { name: 'Active work files' }),
        ).toBeVisible();
        await expect(page.locator('.chat-dock textarea')).toBeVisible();

        // Task context replaces the files panel beside the same usable chat.
        await actionsMenuTrigger.click();
        await expect(menu).toBeVisible();
        await menu
          .getByRole('menuitemcheckbox', { name: 'Task context' })
          .click();
        const context = page.getByRole('complementary', {
          name: 'Task context',
        });
        await expect(context).toContainText('feat/contextual-active-work');
        await expect(context).toContainText('Checks');
        await expect(context).toContainText('Unavailable');
        await expect(page.locator('.chat-dock textarea')).toBeVisible();

        const geometry = await page
          .locator('.chat-dock__workspace')
          .evaluate((el) => ({
            clientWidth: el.clientWidth,
            scrollWidth: el.scrollWidth,
            clientHeight: el.clientHeight,
            scrollHeight: el.scrollHeight,
          }));
        expect(geometry.scrollWidth).toBeLessThanOrEqual(
          geometry.clientWidth + 1,
        );
        expect(geometry.scrollHeight).toBeLessThanOrEqual(
          geometry.clientHeight + 1,
        );

        // A changed file opens beside the chat, where the same composer is
        // still the usable surface. The page under them does not change.
        const pageBefore = new URL(page.url()).pathname;
        await actionsMenuTrigger.click();
        await expect(menu).toBeVisible();
        await filesTrigger.click();
        // The opened file's pane reads its changes against HEAD (#3365). Wait
        // for that read so the test, not teardown timing, decides it ran.
        const changesRead = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              '/api/projects/station/file-preview/changes' &&
            response.request().method() === 'POST',
        );
        await page
          .getByRole('button', { name: 'Open src-ui/src/App.tsx', exact: true })
          .click();
        const changes = await changesRead;
        expect(changes.status()).toBe(200);
        // The pane asked for the file it opened.
        expect(changes.request().postDataJSON()).toMatchObject({
          path: 'src-ui/src/App.tsx',
        });
        // The opened preview shows the file and consumed the read: the Changes
        // toggle counts the declared patch's one changed line.
        await expect(page.getByText('export function App() {}')).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Changes vs HEAD, 1 changed line' }),
        ).toBeVisible();
        expect(new URL(page.url()).pathname).toBe(pageBefore);
        await expect(
          page.getByRole('textbox', { name: 'Message', exact: true }),
        ).toBeVisible();
      },
    );
  });

  test('the delegation launcher survives crossing the mobile breakpoint underneath it', async ({
    page,
  }) => {
    await installVisualViewportFixture(page);
    await mockTaskFirstHome(page, { delegatedConversation: true });
    await page.goto('/?surface=activity&session=task-first-home');
    await page
      .getByTestId('session-detail')
      .getByRole('button', { name: 'More session actions', exact: true })
      .click();
    await page
      .getByRole('menuitem', { name: 'Delegate subtask', exact: true })
      .click();
    const launcher = page.getByRole('dialog', { name: 'Delegate a task' });
    await expect(launcher).toBeVisible();
    await expect(
      launcher.getByRole('textbox', { name: 'Task', exact: true }),
    ).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(launcher).toBeVisible();

    await launcher.getByRole('textbox', { name: 'Task', exact: true }).focus();
    await expect(
      launcher.getByRole('textbox', { name: 'Task', exact: true }),
    ).toBeFocused();
    await launcher.getByRole('button', { name: 'Cancel' }).click();
    await expect(launcher).toHaveCount(0);
  });

  test.describe('Pixel 7', () => {
    const { defaultBrowserType: _defaultBrowserType, ...pixel7 } =
      devices['Pixel 7'];
    test.use(pixel7);

    for (const portrait of [
      { width: 375, height: 667 },
      { width: 412, height: 915 },
    ]) {
      test(`phone chat opens full, restores to where it was, and keeps its snap after rotation at ${portrait.width}px`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize(portrait);
        await mockTaskFirstHome(page);
        const reads: ReadonlyArray<[string, unknown, number?]> = [
          [
            '/api/orchestration/agent-schedule/task-first-home',
            {
              success: true,
              data: { wakeUps: [], jobProposals: [], jobs: [] },
            },
          ],
          [
            '/api/orchestration/conversations/task-first-home/inbox',
            {
              success: true,
              data: { entries: [] },
            },
          ],
          [
            '/api/orchestration/session-reads/task-first-home/turn-directory',
            {
              success: false,
              code: 'session_not_found',
              error: 'Session not found',
            },
            404,
          ],
          [
            '/api/terminal/runs',
            {
              success: true,
              data: { runs: [] },
            },
          ],
        ];
        for (const [path, json, status] of reads) {
          await page.route(
            (url) => url.pathname === path,
            (route) => {
              const request = route.request();
              if (request.method() !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              if (
                path === '/api/terminal/runs' &&
                new URL(request.url()).searchParams.get('conversationId') !==
                  'task-first-home'
              ) {
                return rejectUnexpectedFixtureRequest(route);
              }
              return route.fulfill({ json, status });
            },
          );
        }
        await page.goto('/');
        const form = page.getByRole('form', { name: 'Start work' });
        const prompt = 'Prepare the release summary';
        await form
          .getByRole('textbox', { name: 'What would you like done?' })
          .fill(prompt);
        await form.getByRole('button', { name: 'Start', exact: true }).click();

        const dock = page.locator('#chat-dock');
        const transcript = dock.getByRole('log', {
          name: 'Conversation transcript',
        });
        await expect(transcript).toContainText(prompt);
        await expect(dock).toHaveClass(/is-maximized/);
        const restore = dock.getByRole('button', { name: 'Restore chat size' });
        await expect(restore).toBeVisible();
        const restoreBounds = await restore.boundingBox();
        expect(restoreBounds?.width ?? 0).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );
        expect(restoreBounds?.height ?? 0).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );

        const draft =
          'Follow up on the checklist.\nKeep these two steps.\nCheck the title.';
        const composer = dock.getByRole('textbox', {
          name: 'Message',
          exact: true,
        });
        await composer.fill(draft);

        // #6062 restores the last open dock level. A new chat opened full
        // from Home returns to Half with its draft.
        const snap = () =>
          page.evaluate(() => localStorage.getItem('station.chatDock.snap'));
        const dockHeight = async () =>
          Math.round((await dock.boundingBox())?.height ?? 0);
        await restore.click();
        await expect(dock).not.toHaveClass(/is-maximized/);
        await expect(dock).not.toHaveClass(/is-collapsed/);
        await expect.poll(snap).toBe('half');
        await expect(
          page.getByRole('region', { name: 'Home', exact: true }),
        ).toBeInViewport();

        await expect(composer).toHaveValue(draft);

        const geometry = [];
        for (const viewport of [
          portrait,
          { width: 915, height: 412 },
          { width: 430, height: 932 },
          { width: 915, height: 412 },
          { width: 768, height: 1024 },
          portrait,
        ]) {
          await page.setViewportSize(viewport);
          // A short window shows an open dock at its full height. Otherwise
          // Half is 45% of the viewport and never under 380px on a phone.
          const expectedHeight =
            viewport.height <= 540
              ? viewport.height
              : Math.max(380, Math.round(viewport.height * 0.45));
          await expect
            .poll(async () =>
              page.evaluate(() =>
                localStorage.getItem('station.chatDock.snap'),
              ),
            )
            .toBe('half');

          await expect
            .poll(async () =>
              Math.round((await dock.boundingBox())?.height ?? 0),
            )
            .toBe(expectedHeight);
          await expect(composer).toHaveValue(draft);
          await expect(transcript).toContainText(prompt);
          const transcriptBox = await transcript.boundingBox();
          expect(transcriptBox?.height ?? 0).toBeGreaterThanOrEqual(44);
          const bounds = await dock.boundingBox();
          expect(bounds?.y ?? -1).toBeGreaterThanOrEqual(0);
          expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(
            viewport.height + 1,
          );
          geometry.push({
            viewport,
            expectedHeight,
            transcriptHeight: transcriptBox?.height,
          });
        }

        // Resting evidence for review: each level in both themes at this width.
        const dataTheme = await page.evaluate(() =>
          document.documentElement.getAttribute('data-theme'),
        );
        const attachView = async (name: string) => {
          for (const theme of ['dark', 'light'] as const) {
            await page.evaluate((value) => {
              document.documentElement.setAttribute('data-theme', value);
            }, theme);
            await testInfo.attach(`${name}, ${theme}`, {
              body: await page.screenshot(),
              contentType: 'image/png',
            });
          }
          await page.evaluate((value) => {
            if (value)
              document.documentElement.setAttribute('data-theme', value);
            else document.documentElement.removeAttribute('data-theme');
          }, dataTheme);
        };
        await attachView('phone chat at Half');

        // Tall is the level between Half and Full: most of the screen for the
        // conversation, with the page behind still in view. A slow drag up
        // from Half lands on it, and Restore then returns to it.
        const tallHeight = Math.round(portrait.height * 0.75);
        const halfTranscript =
          geometry[geometry.length - 1]?.transcriptHeight ?? 0;
        const headerBox = await dock
          .getByTestId('chat-dock-mobile-header')
          .boundingBox();
        if (!headerBox) throw new Error('Mobile dock header is not measurable');
        await page.mouse.move(headerBox.x + 4, headerBox.y + 30);
        await page.mouse.down();
        await page.mouse.move(
          headerBox.x + 4,
          portrait.height - tallHeight + 30,
          { steps: 4 },
        );
        await page.mouse.up();
        await expect.poll(snap).toBe('tall');
        await expect.poll(dockHeight).toBe(tallHeight);
        const tallTranscript = (await transcript.boundingBox())?.height ?? 0;
        expect(tallTranscript).toBeGreaterThan(halfTranscript);
        expect((await dock.boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(100);
        await attachView('phone chat at Tall');

        await dock.getByRole('button', { name: 'Full screen chat' }).click();
        await expect(dock).toHaveClass(/is-maximized/);
        await expect(composer).toHaveValue(draft);
        await restore.click();
        await expect(dock).not.toHaveClass(/is-maximized/);
        await expect.poll(snap).toBe('tall');
        await expect.poll(dockHeight).toBe(tallHeight);

        await dock.getByRole('button', { name: 'Full screen chat' }).click();
        await expect(dock).toHaveClass(/is-maximized/);
        await expect(composer).toHaveValue(draft);
        // The drawer toggle is the app toolbar's; the dock header carries none.
        await page.getByRole('button', { name: 'Toggle menu' }).click();
        await page
          .getByRole('navigation', { name: 'Mobile navigation' })
          .getByRole('button', { name: 'Home', exact: true })
          .click();
        await expect(dock).not.toHaveClass(/is-maximized/);
        const home = page.getByRole('region', { name: 'Home', exact: true });
        const draftedChat = home.getByRole('button', {
          name: /Prepare the release summary.*unsent draft/,
        });
        await expect(draftedChat).toBeInViewport();
        await draftedChat.click();
        await expect(composer).toHaveValue(draft);
        await testInfo.attach('phone chat geometry', {
          body: JSON.stringify(geometry),
          contentType: 'application/json',
        });
      });
    }

    test('keeps provider/model selection contained and touch-friendly', async ({
      page,
    }) => {
      const expectContainedAndTouchFriendly = async (picker: Locator) => {
        // Focus moves into the sheet. On a phone it lands on the sheet itself
        // rather than search, so the keyboard waits for a tap (#6559).
        await expect
          .poll(() =>
            picker.evaluate((element) =>
              element.contains(document.activeElement),
            ),
          )
          .toBe(true);
        const rail = picker.getByRole('navigation', { name: 'Agents' });
        for (const target of [
          rail.getByRole('button', { name: 'Favorites', exact: true }),
          rail.getByRole('button', { name: 'Station Agent', exact: true }),
          picker
            .getByRole('region', { name: 'Bedrock · Prod', exact: true })
            .getByRole('button', { name: 'Shared model', exact: true }),
          picker.getByRole('button', { name: 'Done', exact: true }),
        ]) {
          const bounds = await target.boundingBox();
          expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(
            MIN_TOUCH_TARGET_PX,
          );
        }
        const geometry = await picker.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            viewportWidth: window.innerWidth,
          };
        });
        expect(geometry.left).toBeGreaterThanOrEqual(0);
        expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth + 1);
      };

      await installMockOrchestrationSse(page);
      await mockTaskFirstHome(page);
      await mockStationModelProviders(page);
      await page.goto('/');

      // The picker is first reached from the draft's Agent list, that
      // Agent's Model control.
      const opened = await openProjectDraft(page);
      const draftPicker = await openComposerModelPicker(page, opened.draft);
      await expectContainedAndTouchFriendly(draftPicker);
      await draftPicker
        .getByRole('button', { name: 'Done', exact: true })
        .click();
      await expect(draftPicker).toHaveCount(0);

      // After Send it is reached from the dock composer's Model control, and
      // closing it returns focus there.
      const prompt = 'Start the project task.';
      const sent = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/orchestration/chat' &&
          response.request().method() === 'POST',
      );
      await sendDraft(opened, prompt);
      expect((await sent).ok()).toBe(true);
      await expect(
        page.getByRole('button', {
          name: 'Stop the current turn',
          exact: true,
        }),
      ).toBeVisible();
      await completeStartedTurn(page, prompt);
      const modelButton = replyModelTrigger(
        page,
        'Station Agent, Codex · Work, Shared model',
      );
      await modelButton.focus();
      await expect(modelButton).toBeFocused();
      await modelButton.press('Enter');
      const picker = modelPicker(page);
      await expect(picker).toBeVisible();
      await expectContainedAndTouchFriendly(picker);
      await picker.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(modelButton).toBeFocused();
    });

    // #2059 (design record D3), as the quiet sidebar draws it (#5412): the
    // mobile drawer lists PLACES (New chat, Home, Chats, Automations), and the
    // configuration destinations it used to group under `Customize`/`System`
    // are the labelled Customize and Settings rows at its foot, with the
    // account menu beside Settings. This is the same accessibility contract as
    // before — every advertised navigation control a thumb must hit clears the
    // 44px floor, and nothing overflows the viewport horizontally — re-aimed
    // at the surfaces that carry it now rather than deleted with the groups.
    test('lists places in the mobile drawer and reaches configuration through a touch-safe footer', async ({
      page,
    }) => {
      await mockTaskFirstHome(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Toggle menu' }).click();
      const navigation = page.getByRole('navigation', {
        name: 'Mobile navigation',
      });
      await expect(
        navigation.getByRole('button', { name: 'Advanced' }),
      ).toHaveCount(0);

      // The panel's places: New chat, Home, Chats and Automations (the old drawer
      // listed Activity and Schedule, which the quiet sidebar no longer has
      // as rows; Automations is Schedule's current name), all at the touch
      // floor. `exact` because the drawer header's own control is "Station
      // home", which a substring match also resolves.
      for (const label of ['New chat', 'Home', /^Chats/, 'Automations']) {
        const item = navigation.getByRole('button', {
          name: label,
          exact: true,
        });
        await expect(item).toBeVisible();
        expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );
      }

      // Neither group header survives, and neither do the rows they held.
      for (const gone of [
        'System',
        'Agents',
        'Connections',
        'Skills',
        'Registry',
        'Plugins',
        'Developer',
      ]) {
        await expect(
          navigation.getByRole('button', { name: gone, exact: true }),
        ).toHaveCount(0);
      }

      // The footer's controls are the drawer's only remaining destination
      // affordances, so they carry the floor the rows used to: the labelled
      // Customize row (its name gains ", needs attention" when its dot shows)
      // and Settings row, Updates, and the account control. The account
      // control is matched by its own name: a bare /settings/ substring would
      // also be satisfied by the Settings row, which is how a removed account
      // control could keep passing here.
      for (const name of [
        /^Customize(, needs attention)?$/,
        /^Settings$/,
        /^Updates(: .+)?$/,
        /^Profile and settings:/,
      ]) {
        const control = navigation.getByRole('button', { name });
        await expect(control).toBeVisible();
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }

      // The Manage group Settings opens on carries the other half of this
      // contract — its entries are thumb-sized too — and it is asserted in
      // settings.spec.ts, whose fixture models the Settings page. This one
      // owns the drawer.

      expect(
        await page.evaluate(() =>
          Math.max(
            document.documentElement.scrollWidth,
            document.body.scrollWidth,
          ),
        ),
      ).toBeLessThanOrEqual(page.viewportSize()!.width);
    });

    test('shows one task surface with composer, dock controls, reachable navigation, and safe geometry', async ({
      page,
    }) => {
      // archive#3768: the pulse-count links carry the same 44px floor every
      // other Home control does, and the twelve-column activity chart — which
      // cannot hold twelve 44px targets in a phone-width row — renders as a
      // picture on a coarse pointer instead of as twelve unhittable buttons.
      // The assertion NAMES any offender so the failure text is diagnosable.
      await mockTaskFirstHome(page);
      await page.goto('/');

      await expect(page.locator('.home-view')).toBeVisible();
      // Home has no setup card, wizard or tour to scan: what is on screen is
      // the page's own work.
      await expect(page.getByTestId('first-run-home-card')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.locator('.sidebar')).not.toBeVisible();
      await page.getByRole('button', { name: 'Toggle menu' }).click();
      await expect(page.locator('.sidebar--expanded')).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Home', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Home', exact: true }).click();

      await sendDraft(await openNewChatDraft(page), 'Start from a phone.');
      const dock = page.locator('#chat-dock');
      const restore = dock.getByRole('button', {
        name: 'Restore chat size',
        exact: true,
      });
      await expect(dock).toHaveClass(/is-maximized/);
      await restore.click();
      await expect(dock).not.toHaveClass(/is-maximized/);
      await dock
        .getByRole('button', { name: 'Full screen chat', exact: true })
        .click();
      await expect(dock).toHaveClass(/is-maximized/);
      await expect(
        dock.getByRole('textbox', { name: 'Message' }),
      ).toBeVisible();
      await page.evaluate(() =>
        (window as any).__setTaskFirstViewport(520, 260),
      );
      await expect(dock).toBeVisible();
      await restore.click();
      await expect(dock).not.toHaveClass(/is-maximized/);

      const geometry = await page.evaluate(() => {
        const visibleButtons = Array.from(
          document.querySelectorAll(
            '.home-view button, .sidebar--expanded button',
          ),
        ).filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          // Named, not counted: a bare number tells whoever reads the failure
          // nothing about which control shrank.
          small: visibleButtons
            .filter((element) => {
              const rect = element.getBoundingClientRect();
              return rect.width < 44 || rect.height < 44;
            })
            .map((element) => {
              const rect = element.getBoundingClientRect();
              return `${element.className || element.tagName} "${
                element.getAttribute('aria-label') ??
                element.textContent?.trim()
              }" ${Math.round(rect.width)}x${Math.round(rect.height)}`;
            }),
        };
      });
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      expect(geometry.small).toEqual([]);
    });

    test('keeps delegated task follow-up and approval controls reachable above the keyboard', async ({
      page,
    }) => {
      const commands: Array<Record<string, unknown>> = [];
      const reference = {
        threadId: 'task-first-home',
        requestId: 'request-private-identifier',
        requestEventId: 'request-open-1',
      };
      // The server states which answers a request takes. Without them the row
      // offers a link instead of Answer.
      const allowedDecisions = approvalDecisions({ singleCallApproval: true });
      await mockTaskFirstHome(page, {
        commands,
        delegatedConversation: true,
        sessionEvents: [
          {
            eventId: 'request-open-1',
            provider: 'codex',
            threadId: 'task-first-home',
            createdAt: '2026-07-13T00:00:01Z',
            method: 'request.opened',
            requestId: 'request-private-identifier',
            requestType: 'approval',
            allowedDecisions,
            title: 'Allow shell command',
          },
        ],
      });
      await page.route(
        '**/api/orchestration/sessions/task-first-home/requests/request-private-identifier?eventId=request-open-1',
        (route) =>
          route.request().method() === 'GET'
            ? route.fulfill(
                json({
                  state: 'open',
                  reference,
                  requestType: 'approval',
                  allowedDecisions,
                  provider: 'codex',
                  title: 'Allow shell command',
                  openedAt: '2026-07-13T00:00:01Z',
                  answerability: { answerable: true },
                  canRespond: true,
                }),
              )
            : rejectUnexpectedFixtureRequest(route),
      );
      await page.goto('/?surface=activity&session=task-first-home');

      const detail = page.getByTestId('session-detail');
      await expect(detail).toBeVisible();
      const request = detail.getByTestId('session-transcript');
      await expect(request).toContainText('Allow shell command');
      await expect(request).not.toContainText('request-private-identifier');
      const approval = page.getByRole('dialog', {
        name: 'Needs approval',
        exact: true,
      });
      await approval
        .getByRole('button', { name: 'Close and answer later', exact: true })
        .click();
      await expect(approval).toBeHidden();

      const composer = detail.getByRole('textbox', {
        name: 'Message',
        exact: true,
      });
      await composer.focus();
      await expect(composer).toBeFocused();
      await page.evaluate(() =>
        (window as any).__setTaskFirstViewport(420, 280),
      );
      await expect(detail).toHaveClass(/sessions-detail--viewport-compact/);
      const geometry = await detail.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          bottom: rect.bottom,
          visualBottom:
            (window.visualViewport?.offsetTop ?? 0) +
            (window.visualViewport?.height ?? window.innerHeight),
          overflows: element.scrollWidth > element.clientWidth,
        };
      });
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.visualBottom + 1);
      expect(geometry.overflows).toBe(false);

      await closeRunSetup(page);
      await composer.fill('Continue from my phone');
      const continueButton = page
        .getByTestId('session-detail')
        .getByRole('button', { name: 'Send', exact: true });
      const continueBounds = await continueButton.boundingBox();
      expect(continueBounds).not.toBeNull();
      expect(continueBounds?.width ?? 0).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      expect(continueBounds?.height ?? 0).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );

      await continueButton.click();
      await expect.poll(() => commands.length).toBe(1);
      expect(commands[0]).toEqual({
        type: 'continueExecutionMessage',
        threadId: 'task-first-home',
        input: {
          clientTurnId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
          ),
          environment: { kind: 'current' },
          message: 'Continue from my phone',
        },
      });
      const answer = request.getByRole('button', {
        name: 'Answer',
        exact: true,
      });
      await answer.focus();
      await expect(answer).toBeFocused();
      await answer.press('Enter');
      const approveButton = approval.getByRole('button', {
        name: 'Allow once',
        exact: true,
      });
      const declineButton = approval.getByRole('button', {
        name: 'Deny',
        exact: true,
      });
      for (const control of [approveButton, declineButton]) {
        const bounds = await control.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(
          geometry.visualBottom + 1,
        );
      }

      await approveButton.click();
      await expect.poll(() => commands.length).toBe(2);
      expect(commands[1]).toEqual({
        type: 'respondToRequest',
        threadId: 'task-first-home',
        requestId: 'request-private-identifier',
        expectedRequestEventId: 'request-open-1',
        decision: 'accept',
      });
    });

    test('wraps canonical workflow step and long open gate ids without phone overflow', async ({
      page,
    }) => {
      const longGateId =
        'verify-gate-with-a-deliberately-long-provider-scoped-identifier';
      await mockTaskFirstHome(page, {
        delegatedConversation: true,
        workflowTasks: [
          {
            taskSlug: 'kontourai-station-592',
            status: 'in_progress',
            phase: 'verification',
            updatedAt: '2026-07-20T19:00:00Z',
            nextAction: { status: 'continue', summary: 'Verify the work.' },
            workItemRefs: ['kontourai/station#592'],
            flowRun: {
              run_id: 'kontourai-station-592',
              definition_id: 'builder.build',
              definition_version: '1.1',
              status: 'active',
              current_step: 'verify',
              run_ref: '.kontourai/flow/runs/kontourai-station-592',
              open_gate_ids: [longGateId],
            },
            hasHandoff: true,
            path: '.kontourai/flow-agents/kontourai-station-592',
          },
        ],
      });
      await page.goto('/?surface=activity&session=task-first-home');

      // Project workflows are evidence: they live in the detail's collapsed
      // Details disclosure, which the reader opens.
      const detail = page.getByTestId('session-detail');
      await page
        .getByRole('button', { name: 'Full screen chat', exact: true })
        .click();
      await detail
        .getByTestId('session-details-disclosure')
        .locator('summary', { hasText: /^Details$/ })
        .click();
      const statusLine = detail
        .locator('.workflow-status-line')
        .filter({ hasText: 'kontourai-station-592' });
      await expect(statusLine).toBeVisible();
      await expect(statusLine).toContainText('step: verify');
      await expect(statusLine).toContainText(`gate: ${longGateId}`);
      const geometry = await statusLine.evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        gateOverflowWrap: getComputedStyle(
          element.querySelector('.workflow-status-line__gates')!,
        ).overflowWrap,
      }));
      expect(geometry.scrollWidth).toBeLessThanOrEqual(
        geometry.clientWidth + 1,
      );
      expect(geometry.gateOverflowWrap).toBe('anywhere');
    });

    test('offers Delegate subtask from the mobile session menu with touch-sized targets, then opens the conversation', async ({
      page,
    }) => {
      await mockTaskFirstHome(page, { delegatedConversation: true });
      await page.goto('/?surface=activity&session=task-first-home');

      const detail = page.getByTestId('session-detail');
      await expect(
        detail.getByRole('heading', {
          name: 'Worker task · task first home',
          exact: true,
        }),
      ).toBeVisible();
      const menuTrigger = detail.getByRole('button', {
        name: 'More session actions',
        exact: true,
      });
      await menuTrigger.click();
      const delegate = page.getByRole('menuitem', {
        name: 'Delegate subtask',
        exact: true,
      });
      for (const control of [menuTrigger, delegate]) {
        const bounds = await control.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }

      await delegate.click();
      const launcher = page.getByRole('dialog', { name: 'Delegate a task' });
      await expect(launcher).toBeVisible();
      await expect(launcher).toContainText('Child worker of');
      await expect(launcher).toContainText('task first home');
      await expect(
        launcher.getByRole('textbox', { name: 'Task', exact: true }),
      ).toBeFocused();
      await expect(launcher).toContainText('Codex');
      await expect(launcher).toContainText('GPT 5.3 Codex · This Station');
      await expect(launcher.getByLabel('Worker')).toHaveCount(0);
      const changeRouting = launcher.getByRole('button', {
        name: 'Change routing',
      });
      const routingBounds = await changeRouting.boundingBox();
      expect(routingBounds).not.toBeNull();
      expect(routingBounds?.width ?? 0).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      expect(routingBounds?.height ?? 0).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      await page.evaluate(() =>
        (window as any).__setTaskFirstViewport(420, 280),
      );
      await expect
        .poll(() =>
          launcher.evaluate(
            (element) =>
              element.parentElement?.style.getPropertyValue(
                '--responsive-visual-viewport-height',
              ) ?? '',
          ),
        )
        .toBe('420px');
      const launcherGeometry = await launcher.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          bottom: rect.bottom,
          visualBottom:
            (window.visualViewport?.offsetTop ?? 0) +
            (window.visualViewport?.height ?? window.innerHeight),
          overflows: element.scrollWidth > element.clientWidth,
        };
      });
      expect(launcherGeometry.bottom).toBeLessThanOrEqual(
        launcherGeometry.visualBottom + 1,
      );
      expect(launcherGeometry.overflows).toBe(false);
      const closeDelegation = launcher.getByRole('button', {
        name: 'Close delegation',
      });
      const cancelDelegation = launcher.getByRole('button', { name: 'Cancel' });
      for (const control of [closeDelegation, cancelDelegation]) {
        const bounds = await control.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }
      await cancelDelegation.click();
      await expect(launcher).toHaveCount(0);
      await expect(menuTrigger).toBeFocused();

      await detail
        .getByRole('button', { name: 'Open in chat', exact: true })
        .click();
      await expect(page).toHaveURL(
        (url) => url.searchParams.get('chat') === 'task-first-home',
      );
      const back = page
        .getByTestId('chat-dock-mobile-header')
        .getByRole('button', { name: 'Chats', exact: true });
      await expect(back).toBeVisible();
      await back.click();
      await expect(
        page.getByRole('region', { name: 'Chats', exact: true }),
      ).toBeFocused();

      const geometry = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }));
      expect(geometry.overflow).toBeLessThanOrEqual(1);
    });

    for (const pane of ['file', 'pull request'] as const) {
      test(`Back from a ${pane} opened by a chat link returns to that chat, also after rotating`, async ({
        page,
      }) => {
        await installMockOrchestrationSse(page);
        await mockTaskFirstHome(page);
        await page.route(
          (url) =>
            url.pathname ===
            '/api/pull-requests/github/github.com/kontourai/station/2049/review',
          (route) =>
            route.request().method() === 'GET'
              ? route.fulfill({
                  status: 503,
                  json: { success: false, error: 'Review unavailable' },
                })
              : rejectUnexpectedFixtureRequest(route),
        );
        await page.goto('/');
        await startProjectTask(page);
        await completeStartedTurn(
          page,
          'Start the project task.',
          'codex',
          'See [App.tsx](src-ui/src/App.tsx) and [PR 2049](https://github.com/kontourai/station/pull/2049).',
        );
        const dock = page.locator('#chat-dock');
        const message = dock.getByRole('textbox', {
          name: 'Message',
          exact: true,
        });
        const layer = () =>
          page.evaluate(() =>
            String(window.history.state?.__stationDialog).startsWith(
              'phone-pane-layer:',
            ),
          );
        for (const rotate of [false, true]) {
          await expect(message).toBeVisible();
          await dock
            .getByRole('link', {
              name: pane === 'file' ? /App\.tsx/ : /PR 2049/,
            })
            .click();
          await expect(message).toBeHidden();
          await expect.poll(layer).toBe(true);
          if (rotate) {
            const portrait = page.viewportSize();
            if (!portrait) throw new Error('The phone has no viewport');
            await page.setViewportSize({
              width: portrait.height,
              height: portrait.width,
            });
            await expect.poll(layer).toBe(true);
            await page.setViewportSize(portrait);
          }
          await page.goBack();
          await expect(message).toBeVisible();
          expect(new URL(page.url()).searchParams.get('chat')).toBe(
            'task-first-home',
          );
        }
      });
    }

    test('contains focus and dismisses active-work sheets for navigation across dock states', async ({
      page,
    }) => {
      await installMockOrchestrationSse(page);
      await mockTaskFirstHome(page);
      await page.goto('/');
      await startProjectTask(page, { settle: true });

      await page.evaluate(() =>
        (window as any).__setTaskFirstViewport(520, 260),
      );
      const launcherTrigger = page.getByRole('button', {
        name: 'Composer actions',
      });
      const openActionsMenu = async () => {
        await launcherTrigger.click();
        await expect(
          page.getByRole('menu', { name: 'Composer actions' }),
        ).toBeVisible();
      };

      const chatActionsTrigger = page.getByRole('button', {
        name: 'Chat actions',
        exact: true,
      });
      const chatMenu = page.getByRole('menu', { name: 'Chat actions' });
      const openChatActions = async () => {
        await chatActionsTrigger.click();
        await expect(chatMenu).toBeVisible();
      };
      const taskContextTrigger = chatMenu.getByRole('menuitemcheckbox', {
        name: 'Task context',
        exact: true,
      });
      const mobileFilesTrigger = chatMenu.getByRole('menuitemcheckbox', {
        name: 'Changed files (1)',
        exact: true,
      });
      const launcherItem = page.getByRole('menuitem', {
        name: 'Open command launcher',
      });
      const expectTouchTarget = async (trigger: Locator) => {
        await expect(trigger).toBeVisible();
        const bounds = await trigger.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      };
      await openChatActions();
      await expectTouchTarget(chatActionsTrigger);
      await expectTouchTarget(mobileFilesTrigger);
      await expectTouchTarget(taskContextTrigger);
      await page.keyboard.press('Escape');
      await openActionsMenu();
      await expectTouchTarget(launcherTrigger);
      await expectTouchTarget(launcherItem);
      await launcherItem.click();
      const launcher = page.getByRole('dialog', { name: 'Command launcher' });
      await expect(launcher).toBeVisible();
      await expect(
        launcher.getByLabel('What should the agent do?'),
      ).toBeFocused();
      const closeLauncher = launcher.getByRole('button', {
        name: 'Close command launcher',
      });
      const suggestion = launcher.getByRole('button', {
        name: 'Review current work',
      });
      const cancelLauncher = launcher.getByRole('button', { name: 'Cancel' });
      const confirmLauncher = launcher.getByRole('button', {
        name: 'Confirm and send',
      });
      for (const control of [
        closeLauncher,
        suggestion,
        cancelLauncher,
        confirmLauncher,
      ]) {
        const bounds = await control.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }
      await suggestion.click();
      await expect(
        launcher.getByRole('region', { name: 'Command preview' }),
      ).toContainText('Review the current work');
      await confirmLauncher.focus();
      await page.keyboard.press('Tab');
      await expect(closeLauncher).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(confirmLauncher).toBeFocused();
      const launcherGeometry = await launcher.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          bottom: rect.bottom,
          visualBottom:
            (window.visualViewport?.offsetTop ?? 0) +
            (window.visualViewport?.height ?? window.innerHeight),
          overflows: element.scrollWidth > element.clientWidth,
        };
      });
      expect(launcherGeometry.bottom).toBeLessThanOrEqual(
        launcherGeometry.visualBottom + 1,
      );
      expect(launcherGeometry.overflows).toBe(false);
      await cancelLauncher.click();
      await expect(launcher).toHaveCount(0);
      await expect(launcherTrigger).toBeFocused();
      await openActionsMenu();
      await launcherItem.click();
      await expect(closeLauncher).toBeVisible();
      await closeLauncher.click();
      await expect(launcher).toHaveCount(0);
      await expect(launcherTrigger).toBeFocused();
      await openChatActions();
      await taskContextTrigger.click();
      const dialog = page.getByRole('dialog', { name: 'Task context' });
      await expect(dialog).toBeVisible();
      await expect(dialog).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(
        dialog.getByRole('button', { name: 'Close task context', exact: true }),
      ).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(
        page.getByRole('button', { name: 'Open project context' }),
      ).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(
        page.getByRole('button', { name: 'Close task context' }),
      ).toBeFocused();
      // `.active-work-frame__sheet` opts into the shared
      // `responsive-surface-panel-enter` entrance keyframe (index.css) —
      // opacity 0->1 and `translateY(4px)->translateY(0)` over
      // `--motion-base` (200ms, not reduced here). `translateY` shifts the
      // rendered box without touching layout, so a rect read mid-animation
      // reports up to 4px more than the sheet's settled position — measured
      // live: bottom landed ~2.5-3.6px past the visual-viewport edge this
      // assertion checks, purely from catching the animation in flight, and
      // exactly 0px past it once settled (3/3 clean runs). Wait on the real
      // `Animation.finished` promises rather than a fixed sleep, so this
      // holds regardless of `--motion-base`'s value and never trips the E2E
      // audit's fixed-sleep pattern (see the identical wait in
      // banner-stack-bound.spec.ts).
      await dialog.evaluate((element) =>
        Promise.all(element.getAnimations().map((a) => a.finished)).catch(
          () => undefined,
        ),
      );
      const geometry = await dialog.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const controls = Array.from(element.querySelectorAll('button')).map(
          (control) => control.getBoundingClientRect(),
        );
        return {
          bottom: rect.bottom,
          visualBottom:
            (window.visualViewport?.offsetTop ?? 0) +
            (window.visualViewport?.height ?? window.innerHeight),
          smallTargets: controls.filter(
            (control) => control.width < 44 || control.height < 44,
          ).length,
          documentOverflows:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        };
      });
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.visualBottom + 1);
      expect(geometry.smallTargets).toBe(0);
      expect(geometry.documentOverflows).toBe(false);
      await page.getByRole('button', { name: 'Close task context' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(chatActionsTrigger).toBeFocused();
      await expect(page.locator('.chat-dock textarea')).toBeVisible();

      const fullScreen = page.getByRole('button', {
        name: 'Full screen chat',
        exact: true,
      });
      const restoreSize = page.getByRole('button', {
        name: 'Restore chat size',
        exact: true,
      });
      await restoreSize.click();
      await expect(page.locator('.chat-dock')).not.toHaveClass(/is-maximized/);
      await fullScreen.click();
      await expect(page.locator('.chat-dock')).toHaveClass(/is-maximized/);
      await openChatActions();
      await taskContextTrigger.click();
      await page.getByRole('button', { name: 'Open project context' }).click();
      await expect(dialog).toHaveCount(0);
      await expect
        .poll(() => new URL(page.url()).pathname)
        .toBe('/projects/station');
      const projectUrl = new URL(page.url());
      // archive#869/#939: a maximized dock is opaque and full-height, so navigating
      // used to change the view *underneath* it and nothing moved. A real
      // pathname change now returns the dock to its docked size, which drops
      // `maximize` from the URL. On a phone, leaving Chat for another route
      // then collapses the dock entirely (`shouldCollapseDockOnMobileNavigation`:
      // a half-open sheet over the next route is the desktop overlay leaking
      // onto a destination), so the destination is reached with the dock
      // collapsed rather than open — this spec asserted `dock=open` here.
      expect(projectUrl.searchParams.get('maximize')).toBeNull();
      await expect(page.locator('.chat-dock')).not.toHaveClass(/is-maximized/);
      await expect(page.locator('.chat-dock')).toHaveClass(/is-collapsed/);
      const dock = page.locator('#chat-dock');
      await dock.getByRole('button', { name: /^Open chat:/ }).click();
      await expect(dock).not.toHaveClass(/is-collapsed/);
      await expect(fullScreen).toBeVisible();
      await dock
        .getByRole('separator', { name: 'Resize chat dock', exact: true })
        .press('ArrowDown');
      await expect(dock).toHaveClass(/is-collapsed/);
      await fullScreen.click();
      await expect(dock).not.toHaveClass(/is-collapsed/);
      await expect(dock).toHaveClass(/is-maximized/);
      await expect(restoreSize).toBeVisible();
      await openChatActions();
      await mobileFilesTrigger.click();
      const filesDialog = page.getByRole('dialog', {
        name: 'Active work files',
      });
      await expect(filesDialog).toBeVisible();
      await page
        .getByRole('button', { name: 'Open src-ui/src/App.tsx', exact: true })
        .click();
      await expect(filesDialog).toHaveCount(0);
      // The file opens over Chat, and Back returns to the conversation.
      const openedFile = page.getByText('export function App() {}');
      await expect(openedFile).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/projects/station');
      await page.goBack();
      await expect(openedFile).toBeHidden();
      await expect(
        page.getByRole('textbox', { name: 'Message', exact: true }),
      ).toBeVisible();
    });
  });
});

for (const surface of ['Home', 'Task'] as const) {
  for (const colorScheme of ['dark', 'light'] as const) {
    for (const sizing of ['native', 'simulated fallback'] as const) {
      test(`compact ${surface} draft fits viewport changes with ${sizing} sizing in ${colorScheme}`, async ({
        page,
      }, testInfo) => {
        await page.emulateMedia({ colorScheme });
        if (sizing === 'simulated fallback') {
          await page.addInitScript(() => {
            const supports = CSS.supports.bind(CSS);
            CSS.supports = (property: string, value?: string) =>
              property === 'field-sizing'
                ? false
                : value === undefined
                  ? supports(property)
                  : supports(property, value);
          });
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await mockTaskFirstHome(page, { historyCount: 1000 });
        if (surface === 'Task') {
          const unavailableProjectDetails = new Set([
            '/api/knowledge/adapters',
            '/api/knowledge/capabilities',
            '/api/knowledge/s3-sources/capabilities',
            '/api/projects/station/resolution',
            '/api/projects/station/room',
            '/api/projects/station/working-configuration',
            '/api/tasks/pull-request-facts',
          ]);
          await page.route(
            (url) => unavailableProjectDetails.has(url.pathname),
            (route) =>
              route.request().method() === 'GET'
                ? route.fulfill({
                    status: 503,
                    json: {
                      success: false,
                      error: 'Project details unavailable',
                    },
                  })
                : rejectUnexpectedFixtureRequest(route),
          );
        }
        await page.goto(surface === 'Home' ? '/' : '/projects/station');
        if (surface === 'Task') {
          // The Project's own composer hands a Task goal to the dock's draft.
          await page
            .getByRole('group', { name: 'What to start', exact: true })
            .getByRole('button', { name: 'Task', exact: true })
            .click();
          const goal = page
            .getByRole('main')
            .getByRole('form', { name: 'Start work' });
          await goal
            .getByRole('textbox', { name: 'What would you like done?' })
            .fill('Plan the release');
          await goal
            .getByRole('button', { name: 'Create task', exact: true })
            .click();
          await expect(
            page
              .getByRole('region', { name: 'New Task', exact: true })
              .getByRole('textbox', { name: 'What would you like done?' }),
          ).toHaveValue('Plan the release');
        }
        const composerRoot =
          surface === 'Home'
            ? page
            : page.getByRole('region', { name: 'New Task', exact: true });
        const composer = composerRoot
          .getByRole('form', { name: 'Start work' })
          .getByRole('textbox', { name: 'What would you like done?' });
        await expect(composer).toBeVisible();
        expect(
          await page.evaluate(() => CSS.supports('field-sizing', 'content')),
        ).toBe(sizing === 'native');
        if (sizing === 'simulated fallback') {
          await page.addStyleTag({
            content:
              '.start-composer--compact .start-composer__input { field-sizing: fixed; }',
          });
        }
        const draft =
          'Keep this draft while I browse recent work, and preserve every visible line as I rotate my phone.';
        await composer.fill(draft);
        await composer.press('Home');
        await composer.press('Shift+End');
        const selection = await composer.evaluate(
          (field: HTMLTextAreaElement) => ({
            start: field.selectionStart,
            end: field.selectionEnd,
            direction: field.selectionDirection,
          }),
        );
        for (const width of [1440, 390, 844, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(composer, `${surface} draft at ${width}px`).toHaveValue(
            draft,
          );
          await expect(composer).toBeFocused();
          await expect
            .poll(() =>
              composer.evaluate(
                (field: HTMLTextAreaElement) =>
                  field.scrollHeight - field.clientHeight,
              ),
            )
            .toBeLessThanOrEqual(1);
          expect(
            await composer.evaluate((field: HTMLTextAreaElement) => ({
              start: field.selectionStart,
              end: field.selectionEnd,
              direction: field.selectionDirection,
            })),
          ).toEqual(selection);
          expect(
            await page.evaluate(
              () =>
                document.documentElement.scrollWidth <=
                document.documentElement.clientWidth + 1,
            ),
          ).toBe(true);
          if (width === 390 || width === 844) {
            await testInfo.attach(`compact-draft-${width}`, {
              body: await page.screenshot(),
              contentType: 'image/png',
            });
          }
        }
        await composer.fill('A visible line\n'.repeat(12));
        await expect
          .poll(() =>
            composer.evaluate((field: HTMLTextAreaElement) => {
              const style = getComputedStyle(field);
              const fiveLines =
                Number.parseFloat(style.lineHeight) * 5 +
                Number.parseFloat(style.paddingTop) +
                Number.parseFloat(style.paddingBottom);
              return Math.abs(field.clientHeight - fiveLines);
            }),
          )
          .toBeLessThanOrEqual(1);
        await composer.press('ControlOrMeta+End');
        await expect
          .poll(() => composer.evaluate((field) => field.scrollTop))
          .toBeGreaterThan(0);
        await composer.fill('Short draft');
        await expect
          .poll(async () => (await composer.boundingBox())?.height)
          .toBe(44);
        const resizeBounds = await composer.boundingBox();
        if (!resizeBounds) throw new Error('Composer has no layout');
        await page.mouse.move(
          resizeBounds.x + resizeBounds.width - 3,
          resizeBounds.y + resizeBounds.height - 3,
        );
        await page.mouse.down();
        await page.mouse.move(
          resizeBounds.x + resizeBounds.width - 3,
          resizeBounds.y + resizeBounds.height + 45,
          { steps: 5 },
        );
        await page.mouse.up();
        await expect
          .poll(async () => (await composer.boundingBox())?.height)
          .toBeGreaterThan(44);
        await composer.fill('');
        await expect
          .poll(async () => (await composer.boundingBox())?.height)
          .toBe(44);
        await expect(composer).toBeFocused();
        if (surface === 'Task') {
          await composer.fill(draft);
          await page.setViewportSize({ width: 390, height: 900 });
          await page
            .getByRole('button', { name: 'Chats', exact: true })
            .click();
          await expect(
            page.getByRole('region', { name: 'Chats', exact: true }),
          ).toBeVisible();
          await expect(composer).toBeHidden();
          await page
            .getByRole('button', { name: 'New chat', exact: true })
            .click();
          await expect(composer).toBeVisible();
          await expect(composer).toHaveValue(draft);
          await expect(composer).toBeFocused();
        }
      });
    }
  }
}

for (const { viewport, historyAge } of (['recent', 'mixed'] as const).flatMap(
  (historyAge) =>
    [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ].map((viewport) => ({ viewport, historyAge })),
)) {
  test(`profiles Home with ${historyAge === 'mixed' ? 'mixed-age' : 'substantial'} session history at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const historyUpdatedAt = Date.parse('2026-12-04T12:00:00.000Z');
    await page.addInitScript((epoch) => {
      const nativeDate = Date;
      const now = () => epoch;
      globalThis.Date = new Proxy(nativeDate, {
        apply: () => new nativeDate(epoch).toString(),
        construct: (target, args, newTarget) =>
          Reflect.construct(target, args.length ? args : [epoch], newTarget),
        get: (target, property, receiver) =>
          property === 'now' ? now : Reflect.get(target, property, receiver),
      });
    }, historyUpdatedAt);
    await installJourneyProfile(page);
    const historyRefresh: HomeHistoryRefresh = {
      rowTitle: 'History session 1',
      failTasks: false,
    };
    await mockTaskFirstHome(page, {
      historyCount: 1000,
      historyAge,
      historyUpdatedAt,
      historyRefresh,
    });
    const profileSuffix = historyAge === 'mixed' ? '-mixed-age' : '';
    const historyWorkload: Record<string, number> = {
      sessions: 1000,
      historyUpdatedAt,
      authoritativeReads: 4,
    };
    if (historyAge === 'mixed') {
      historyWorkload.agedSessions = 996;
      historyWorkload.oldestAgeDays = 90;
    }
    const waitForRefreshReads = (clickTime?: () => Promise<number>) =>
      Promise.all(
        [
          '/api/orchestration/sessions/read-model',
          '/api/tasks',
          '/api/conversations?limit=100',
          '/api/environments/ssh/sessions',
        ].map(async (endpoint) => {
          const response = await page.waitForResponse(async (response) => {
            const url = new URL(response.url());
            const target = new URL(endpoint, url.origin);
            return (
              response.request().method() === 'GET' &&
              url.pathname === target.pathname &&
              url.search === target.search &&
              response.ok() &&
              (!clickTime ||
                response.request().timing().startTime >= (await clickTime()))
            );
          });
          const payload: unknown = await response.json();
          expect(payload).toMatchObject({ success: true });
          return {
            endpoint,
            payload,
            requestStartedAt: response.request().timing().startTime,
          };
        }),
      );
    const initialReads = waitForRefreshReads();
    await profileJourney(
      page,
      testInfo,
      `${viewport.width === 1280 ? 'home-history' : 'home-history-mobile'}${profileSuffix}`,
      historyWorkload,
      async () => {
        const response = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
            '/api/orchestration/sessions/read-model',
        );
        await page.goto('/');
        const sessions = (await (await response).json()).data;
        expect(sessions).toHaveLength(1000);
        expect(Date.parse(sessions[0].updatedAt)).toBe(historyUpdatedAt);
        await initialReads;
        await expect(
          page.getByRole('form', { name: 'Start work' }),
        ).toBeVisible();
        await expect(
          page.getByText('History session 0', { exact: true }).first(),
        ).toBeVisible();
        if (historyAge === 'mixed') {
          expect(
            sessions.every(
              (session: { createdAt: string; updatedAt: string }) =>
                Date.parse(session.createdAt) <= Date.parse(session.updatedAt),
            ),
          ).toBe(true);
          expect(
            Date.parse(sessions[0].updatedAt) -
              Date.parse(sessions[4].updatedAt),
          ).toBe(8 * 86_400_000);
          const agedLabel = await page.evaluate((stamp: string) => {
            const date = new Date(stamp);
            return new Intl.DateTimeFormat(undefined, {
              month: 'short',
              day: 'numeric',
              ...(date.getFullYear() === new Date().getFullYear()
                ? {}
                : { year: 'numeric' as const }),
            }).format(date);
          }, sessions[4].updatedAt);
          await expect(
            page
              .locator('.inbox-row')
              .filter({
                has: page.getByText('History session 4', { exact: true }),
              })
              .first()
              .locator('.inbox-row__time'),
          ).toContainText(agedLabel);
        }
      },
    );
    const initialCorpusPath = testInfo.outputPath(
      'home-initial-authority-corpus.json',
    );
    const initialAuthority = await initialReads;
    writeFileSync(
      initialCorpusPath,
      JSON.stringify(
        initialAuthority.map(({ endpoint, payload }) => ({
          endpoint,
          payload,
        })),
      ),
    );
    await testInfo.attach('home-initial-authority-corpus', {
      path: initialCorpusPath,
      contentType: 'application/json',
    });
    const composer = page
      .getByRole('form', { name: 'Start work' })
      .getByRole('textbox', { name: 'What would you like done?' });
    const draft = 'Keep this draft while I browse recent work';
    await profileJourney(
      page,
      testInfo,
      `${
        viewport.width === 1280
          ? 'home-composer-typing'
          : 'home-composer-typing-mobile'
      }${profileSuffix}`,
      { ...historyWorkload, draftCharacters: draft.length },
      async () => {
        await composer.click();
        await composer.pressSequentially(draft);
        await expect(composer).toHaveValue(draft);
        await expect(composer).toBeFocused();
      },
    );
    const bounds = await composer.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    await page
      .getByText('History session 0', { exact: true })
      .first()
      .scrollIntoViewIfNeeded();
    await expect(composer).toBeFocused();
    await composer.scrollIntoViewIfNeeded();
    await expect(composer).toHaveValue(draft);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await testInfo.attach('home-history-draft-and-focus', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const recentWork = page.getByRole('region', {
      name: 'Recent work',
      exact: true,
    });
    const refresh = recentWork.getByRole('button', {
      name: 'Refresh recent work',
      exact: true,
    });
    const freshTitle = 'Refreshed history session';
    await expect(recentWork.getByText(freshTitle, { exact: true })).toHaveCount(
      0,
    );
    await refresh.scrollIntoViewIfNeeded();
    const observeRefreshClick = () =>
      refresh.evaluateHandle((element) => {
        const observation = {
          clickedAt: Number.POSITIVE_INFINITY,
          documentTimeOrigin: performance.timeOrigin,
          documentUrl: location.href,
        };
        element.addEventListener(
          'click',
          () => {
            observation.clickedAt = performance.timeOrigin + performance.now();
          },
          { capture: true, once: true },
        );
        return observation;
      });
    const measuredClick = await observeRefreshClick();
    historyRefresh.rowTitle = freshTitle;
    historyRefresh.task = {
      id: 'home-refresh-task',
      projectId: 'station',
      title: 'Cached refresh task',
      description: 'Task retained while its inventory is unavailable',
      priority: 'normal',
      status: 'ready',
      createdBy: 'fixture',
      createdAt: '2026-07-12T00:00:00Z',
      updatedAt: '2026-07-13T00:00:00Z',
    };
    const refreshedAuthority: {
      endpoint: string;
      payload: unknown;
      requestStartedAt: number;
    }[] = [];
    await profileJourney(
      page,
      testInfo,
      `${viewport.width === 1280 ? 'home-refresh' : 'home-refresh-mobile'}${profileSuffix}`,
      { ...historyWorkload, tasks: 1, authoritativeReads: 4 },
      async () => {
        const refreshedReads = waitForRefreshReads(() =>
          measuredClick.evaluate((observation) => observation.clickedAt),
        );
        await refresh.click();
        refreshedAuthority.push(...(await refreshedReads));
        await expect(
          recentWork.getByText(freshTitle, { exact: true }),
        ).toBeVisible();
        await expect(
          recentWork.getByText('History session 1', { exact: true }),
        ).toHaveCount(0);
        await expect(
          recentWork.getByText('Cached refresh task', { exact: true }),
        ).toBeVisible();
        await expect(
          recentWork.getByText('Updated', { exact: true }),
        ).toBeVisible();
        await expect(composer).toHaveValue(draft);
        await expect(refresh).toBeFocused();
      },
    );
    const refreshedCorpusPath = testInfo.outputPath(
      'home-refreshed-authority-corpus.json',
    );
    writeFileSync(
      refreshedCorpusPath,
      JSON.stringify(
        refreshedAuthority.map(({ endpoint, payload }) => ({
          endpoint,
          payload,
        })),
      ),
    );
    await testInfo.attach('home-refreshed-authority-corpus', {
      path: refreshedCorpusPath,
      contentType: 'application/json',
    });
    const refreshClock = await measuredClick.evaluate((observation) => ({
      ...observation,
      completedDocumentTimeOrigin: performance.timeOrigin,
      completedDocumentUrl: location.href,
      completedAt: performance.timeOrigin + performance.now(),
      fixedDateNow: Date.now(),
    }));
    const refreshTimingPath = testInfo.outputPath(
      'home-refresh-request-timing.json',
    );
    writeFileSync(
      refreshTimingPath,
      JSON.stringify({
        ...refreshClock,
        initialReads: initialAuthority.map(
          ({ endpoint, requestStartedAt }) => ({
            endpoint,
            requestStartedAt,
          }),
        ),
        refreshedReads: refreshedAuthority.map(
          ({ endpoint, requestStartedAt }) => ({ endpoint, requestStartedAt }),
        ),
      }),
    );
    await testInfo.attach('home-refresh-request-timing', {
      path: refreshTimingPath,
      contentType: 'application/json',
    });
    expect(refreshClock.fixedDateNow).toBe(historyUpdatedAt);
    await measuredClick.dispose();
    historyRefresh.failTasks = true;
    let releaseTaskResponse = () => {};
    historyRefresh.taskResponse = new Promise<void>((resolve) => {
      releaseTaskResponse = resolve;
    });
    const pendingTaskRead = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        request.method() === 'GET' &&
        url.pathname === '/api/tasks' &&
        url.search === ''
      );
    });
    const failedRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/tasks' &&
        response.status() === 503,
    );
    await refresh.click();
    await pendingTaskRead;
    try {
      await expect(
        recentWork.getByText('Refreshing recent work…', { exact: true }),
      ).toBeVisible();
      await expect(
        recentWork.getByText(freshTitle, { exact: true }),
      ).toBeVisible();
      await expect(
        recentWork.getByText('Cached refresh task', { exact: true }),
      ).toBeVisible();
      await expect(composer).toHaveValue(draft);
    } finally {
      releaseTaskResponse();
    }
    await failedRead;
    const heldRead = recentWork.getByRole('status').filter({
      has: page.getByRole('button', { name: 'Refresh', exact: true }),
    });
    await expect(heldRead).toBeVisible();
    await expect(
      heldRead.getByText(/^From \d{1,2}:\d{2}\s*[AP]M$/),
    ).toBeVisible();
    await expect(
      heldRead.getByRole('button', { name: 'Refresh', exact: true }),
    ).toBeEnabled();
    await expect(
      recentWork.getByText(freshTitle, { exact: true }),
    ).toBeVisible();
    await expect(composer).toHaveValue(draft);
    await expect(
      recentWork.getByText('Cached refresh task', { exact: true }),
    ).toBeVisible();
    historyRefresh.failTasks = false;
    historyRefresh.taskResponse = undefined;
    historyRefresh.rowTitle = 'Recovered history session';
    const recoveredClick = await observeRefreshClick();
    const recoveredReads = waitForRefreshReads(() =>
      recoveredClick.evaluate((observation) => observation.clickedAt),
    );
    await refresh.click();
    await recoveredReads;
    await recoveredClick.dispose();
    await expect(
      recentWork.getByText('Recovered history session', { exact: true }),
    ).toBeVisible();
    await expect(recentWork.getByText(freshTitle, { exact: true })).toHaveCount(
      0,
    );
    await expect(
      recentWork.getByText('Updated', { exact: true }),
    ).toBeVisible();
    await expect(composer).toHaveValue(draft);
    await expect(refresh).toBeFocused();
  });
}

const SETTINGS_SECTION_READS_UNAVAILABLE = new Set([
  '/api/access/tokens',
  '/api/browser/projects/station/local-targets',
  '/api/browser/projects/station/settings',
  '/api/computer-access/status',
  '/api/notifications/preferences',
  '/api/operator/accounts',
  '/api/pairing/devices',
  '/api/shares',
  '/api/system/workload',
  '/api/terminal/history',
  '/api/usage-telemetry/delivery-status',
  '/api/usage-telemetry/outbox',
]);

/**
 * Moving between primary destinations through the sidebar, twice: the first
 * pass loads each destination's code, the second returns to code the browser
 * already has. Browser Back closes the journey. Each hop's frames record
 * whether a route placeholder replaced the page, how long the press took to
 * reach the settled destination, frames without any page heading, the chat
 * dock disappearing, and layout shift (see `navigation-hop-probe.ts`).
 */
test('profiles navigation between primary destinations at 1440px', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const historyUpdatedAt = Date.parse('2026-12-04T12:00:00.000Z');
  await page.addInitScript((epoch) => {
    const nativeDate = Date;
    const now = () => epoch;
    globalThis.Date = new Proxy(nativeDate, {
      apply: () => new nativeDate(epoch).toString(),
      construct: (target, args, newTarget) =>
        Reflect.construct(target, args.length ? args : [epoch], newTarget),
      get: (target, property, receiver) =>
        property === 'now' ? now : Reflect.get(target, property, receiver),
    });
  }, historyUpdatedAt);
  await installJourneyProfile(page);
  await installMockOrchestrationSse(page);
  await mockTaskFirstHome(page, { historyCount: 200, historyUpdatedAt });
  // The destinations' own reads, beyond what Home's fixture models. Routes
  // registered later take precedence; anything else still reaches the
  // fixture's unexpected-request audit.
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') return route.fallback();
    if (path === '/api/runs') return route.fulfill(json([]));
    if (path === '/api/plugins/visibility')
      return route.fulfill(json({ principals: [] }));
    if (path === '/api/system/keep-awake')
      return route.fulfill(
        json({
          state: 'idle',
          work: { chats: 0, automations: 0, jobs: 0 },
          batteryFloorPercent: 20,
          platform: 'darwin',
        }),
      );
    // Typing in the palette also searches chat messages. None match here.
    if (path === '/api/conversations/search') return route.fulfill(json([]));
    // Searching Settings mounts every matching section at once. These
    // sections' own reads are declared unavailable, so they render their
    // compact failure state: the same partial page on both sides of a
    // comparison, without modelling each section's contract here.
    if (SETTINGS_SECTION_READS_UNAVAILABLE.has(path))
      return route.fulfill({
        status: 503,
        json: {
          success: false,
          error: 'Not modelled by the navigation fixture',
        },
      });
    if (path === '/api/usage-telemetry/status')
      return route.fulfill(
        json({
          publishers: {},
          liteInventoryRevision: 'navigation-fixture',
          liteInventory: {},
        }),
      );
    return route.fallback();
  });
  // Automations reads the scheduler outside `/api`; without these the
  // preview server's HTML fallback fails each read and React Query's retry
  // delay would be measured as the page's arrival.
  await page.route('**/scheduler/jobs', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json([]))
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/scheduler/status', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(
          json({
            providers: {
              'built-in': {
                id: 'built-in',
                displayName: 'Built-in Scheduler',
                running: true,
                healthy: true,
                lastTickAt: '2026-12-04T11:59:00.000Z',
              },
            },
          }),
        )
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/scheduler/events', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          contentType: 'text/event-stream',
          body: ': no scheduler events in this navigation fixture\n\n',
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  // `STATION_JOURNEY_MOTION=expressive` profiles the same journey with the
  // account's Expressive motion (page transitions); unset, the journey is the
  // default one.
  const expressiveMotion = process.env.STATION_JOURNEY_MOTION === 'expressive';
  if (expressiveMotion) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.route('**/api/me/preferences', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({
              schemaVersion: 1,
              values: { motion: 'expressive' },
              revision: 'navigation-motion-fixture',
            } satisfies AccountPreferencesView),
          )
        : rejectUnexpectedFixtureRequest(route),
    );
  }
  await page.goto('/');
  if (expressiveMotion)
    await expect(page.locator('html')).toHaveAttribute(
      'data-motion',
      'expressive',
    );
  const rail = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(
    page.getByRole('heading', { level: 1, name: 'Mission Control' }),
  ).toBeVisible();
  await expect(rail).toBeVisible();
  // Like the reply-composer profile, measure on a 4x slower CPU so work a
  // mid-range machine would feel is not hidden by the runner's.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const route = [
    { name: 'Automations', heading: 'Automations', path: '/automations' },
    { name: 'Customize', heading: 'Customize', path: '/customize' },
    { name: 'Settings', heading: 'Settings', path: '/settings' },
    { name: 'Home', heading: 'Mission Control', path: '/' },
  ];
  const hops: NavigationHopObservation[] = [];
  await profileJourney(
    page,
    testInfo,
    'route-navigation',
    {
      passes: 2,
      hopsPerPass: route.length,
      backHops: 1,
      sessions: 200,
      cpuThrottle: 4,
      ...(expressiveMotion ? { expressiveMotion: 1 } : {}),
    },
    async () => {
      for (const pass of [1, 2]) {
        for (const destination of route) {
          const hop = await measureNavigationHop(
            page,
            { name: destination.name, pass, heading: destination.heading },
            () =>
              rail
                .getByRole('button', { name: destination.name, exact: true })
                .click(),
          );
          expect(new URL(page.url()).pathname).toBe(destination.path);
          await expect(
            page.getByRole('heading', {
              level: 1,
              name: destination.heading,
            }),
          ).toBeVisible();
          hops.push(hop);
        }
      }
      // Back from Home returns to Settings through history.
      hops.push(
        await measureNavigationHop(
          page,
          { name: 'Back to Settings', pass: 2, heading: 'Settings' },
          // Browser Back has no in-page press; the probe's clock starts
          // where the traversal is requested.
          () =>
            page.evaluate(() => {
              window.__stationNavigationHop!.pressAt = performance.now();
              history.back();
            }),
        ),
      );
      expect(new URL(page.url()).pathname).toBe('/settings');
    },
    undefined,
    () => summarizeNavigationHops(hops),
  );

  // Filtering Settings: every key rebuilds the matching sections. Typing and
  // clearing are separate interactions per key in Event Timing.
  const filter = page.getByRole('searchbox', { name: 'Filter settings' });
  await expect(filter).toBeVisible();
  await profileJourney(
    page,
    testInfo,
    'settings-search',
    { typedChars: 5, clearedChars: 5, cpuThrottle: 4 },
    async () => {
      await filter.click();
      await filter.pressSequentially('theme', { delay: 60 });
      await expect(filter).toHaveValue('theme');
      for (let index = 0; index < 5; index++)
        await filter.press('Backspace', { delay: 60 });
      await expect(filter).toHaveValue('');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Settings' }),
      ).toBeVisible();
    },
  );

  // The command palette ranks commands, destinations and the 200 chats.
  await profileJourney(
    page,
    testInfo,
    'palette-typing',
    { typedChars: 8, clearedChars: 8, sessions: 200, cpuThrottle: 4 },
    async () => {
      await page
        .getByRole('banner')
        .getByRole('button', { name: 'Search or run a command' })
        .click();
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      const input = palette.getByRole('combobox', {
        name: 'Search commands, projects and chats',
        exact: true,
      });
      await expect(input).toBeFocused();
      await input.pressSequentially('settings', { delay: 60 });
      await expect(input).toHaveValue('settings');
      await expect(palette.getByRole('option').first()).toBeVisible();
      for (let index = 0; index < 8; index++)
        await input.press('Backspace', { delay: 60 });
      await expect(input).toHaveValue('');
      await input.press('Escape');
      await expect(palette).toBeHidden();
    },
  );
});

// Boot paints the shell before its data and later chunks arrive. What it
// paints first holds the place of what replaces it: Home's column while the
// projects read is out, the Projects list, and the quiet sidebar rows, whose
// chunk loads after that read. Holding the read and the chunk lets each swap
// be measured on its own. The service worker would serve the chunk past
// the route that holds it.
test.describe('boot placeholders', () => {
  test.use({ serviceWorkers: 'block' });
  // The shell itself names the pill's shortcut. The palette's code loads only
  // when search opens, and neither that wait nor the palette moves the pill.
  test('boot placeholders hold the command palette pill width', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockTaskFirstHome(page, { historyCount: 2 });
    await installMockOrchestrationSse(page);
    let releasePalette = () => {};
    const paletteGate = new Promise<void>((resolve) => {
      releasePalette = resolve;
    });
    let paletteRequests = 0;
    await page.route(/\/CommandPalette[^/]*\.(js|tsx)(\?|$)/, async (route) => {
      paletteRequests += 1;
      await paletteGate;
      await route.continue();
    });
    try {
      await page.goto('/');
      const pill = page
        .getByRole('banner')
        .getByRole('button', { name: /^Search or run a command/ });
      await expect(pill).toHaveAccessibleName(/^Search or run a command \S/);
      const before = await pill.boundingBox();
      expect(before).not.toBeNull();
      expect(paletteRequests).toBe(0);
      await pill.click();
      await expect(
        page.getByRole('status', { name: 'Opening search' }),
      ).toBeVisible();
      expect(paletteRequests).toBeGreaterThan(0);
      expect(await pill.boundingBox()).toEqual(before);
      releasePalette();
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await expect(palette).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
      expect(await pill.boundingBox()).toEqual(before);
    } finally {
      releasePalette();
    }
  });

  for (const width of [1440, 390]) {
    test(`boot placeholders hold the sidebar and Home column at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await mockTaskFirstHome(page, { historyCount: 8 });
      await installMockOrchestrationSse(page);
      let releaseQuietRows = () => {};
      const quietRowsGate = new Promise<void>((resolve) => {
        releaseQuietRows = resolve;
      });
      let releaseProjects = () => {};
      const projectsGate = new Promise<void>((resolve) => {
        releaseProjects = resolve;
      });
      let quietRequests = 0;
      await page.route(/\/QuietSidebar[^/]*\.(js|tsx)(\?|$)/, async (route) => {
        quietRequests += 1;
        await quietRowsGate;
        await route.continue();
      });
      await page.route('**/api/projects', async (route) => {
        await projectsGate;
        await route.fallback();
      });
      const box = async (locator: Locator) => {
        const bounds = await locator.boundingBox();
        if (!bounds) throw new Error('Placeholder geometry is missing');
        return bounds;
      };
      const desktop = width >= 1024;
      const nav = page.getByRole('navigation', { name: 'Primary navigation' });
      try {
        await page.goto('/');
        const skeleton = page.getByRole('status', {
          name: 'Loading your workspace',
        });
        await expect(skeleton).toBeVisible();
        // What the placeholder draws first stands where the composer will.
        const skeletonStart = await box(skeleton.locator(':scope > *').first());
        const loadingRow = desktop
          ? await box(
              nav
                .getByRole('status', { name: 'Loading projects' })
                .locator('.skeleton-list__item')
                .first(),
            )
          : null;
        releaseProjects();
        const start = page.locator('.home-view__start');
        await expect(start).toBeVisible();
        await expect(skeleton).toHaveCount(0);
        const composer = await box(start);
        // Home's composer lands in the column the placeholder held.
        expect(Math.abs(composer.x - skeletonStart.x)).toBeLessThan(1);
        expect(Math.abs(composer.width - skeletonStart.width)).toBeLessThan(1);
        expect(Math.abs(composer.y - skeletonStart.y)).toBeLessThan(2);
        expect(
          Math.abs(composer.height - skeletonStart.height),
        ).toBeLessThanOrEqual(8);
        if (!loadingRow) return;
        // A loading project row is a project row's height.
        const projectRow = nav.getByRole('button', {
          name: 'Station',
          exact: true,
        });
        await expect(projectRow).toBeVisible();
        expect(loadingRow.height).toBe((await box(projectRow)).height);
        // The quiet rows' places are held until their chunk arrives.
        await expect.poll(() => quietRequests).toBeGreaterThan(0);
        const homeRow = nav.getByRole('button', { name: 'Home', exact: true });
        const projectsLabel = nav.getByText('Projects', { exact: true });
        const homeBefore = await box(homeRow);
        const labelBefore = await box(projectsLabel);
        releaseQuietRows();
        await expect(
          nav.getByRole('button', { name: /^New chat/ }),
        ).toBeVisible();
        await expect(
          nav.getByRole('button', { name: 'Automations', exact: true }),
        ).toBeVisible();
        expect((await box(homeRow)).y).toBe(homeBefore.y);
        expect((await box(projectsLabel)).y).toBe(labelBefore.y);
      } finally {
        releaseQuietRows();
        releaseProjects();
      }
    });
  }
});

// Collapsing the sidebar is a frequent action: it snaps (docs/design/motion.md),
// so no frame lays the app out at a width between the two.
test('the sidebar collapses and expands without intermediate widths', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mockTaskFirstHome(page, { historyCount: 2 });
  await installMockOrchestrationSse(page);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(
    sidebar.getByRole('button', { name: 'Home', exact: true }),
  ).toBeVisible();
  for (const name of ['Collapse workspace map', 'Expand workspace map']) {
    const toggle = page.getByRole('button', { name, exact: true });
    // Every sidebar width from the press until it has held still for 20
    // frames. The sampler starts before the real press so the first frame
    // after it is seen.
    await page.evaluate(() => {
      const nav = document.querySelector<HTMLElement>(
        'nav[aria-label="Primary navigation"]',
      );
      const probe = {
        widths: [nav?.getBoundingClientRect().width ?? 0],
        done: false,
      };
      (window as unknown as { __sidebarWidths: typeof probe }).__sidebarWidths =
        probe;
      let still = 0;
      let pressed = false;
      addEventListener('pointerdown', () => (pressed = true), {
        capture: true,
        once: true,
      });
      const sample = () => {
        const width = nav?.getBoundingClientRect().width ?? 0;
        if (width === probe.widths.at(-1)) still += pressed ? 1 : 0;
        else {
          probe.widths.push(width);
          still = 0;
        }
        if (still >= 20) probe.done = true;
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await toggle.click();
    await page.waitForFunction(
      () =>
        (window as unknown as { __sidebarWidths: { done: boolean } })
          .__sidebarWidths.done,
    );
    const widths = await page.evaluate(
      () =>
        (window as unknown as { __sidebarWidths: { widths: number[] } })
          .__sidebarWidths.widths,
    );
    expect(widths, `${name} snaps`).toHaveLength(2);
  }
});
