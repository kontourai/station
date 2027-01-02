import { copyFileSync, mkdirSync } from 'node:fs';
import type { Server } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { expect, type Page, type Response } from '@playwright/test';
import {
  createButton,
  deleteAgent,
  openAgentCreationEngine,
  readAgent,
  readAgentCatalogEnvelope,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  test,
} from './helpers/authenticated-request';
import { withOfferedPreviews } from './helpers/offered-previews';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';

// Create and Enter submit the same form. Exercise refusal before a write,
// recovery when a provider is saved before events connect, and delivery
// through a local Ollama fixture. Only reload after the reply is visible.
const FIXTURE_CONNECTION_ID = 'e2e-model-turn-fixture';
const FIXTURE_MODEL = 'station-model-turn:latest';
const FIXTURE_REPLY = 'Model fixture answered the composer.';

let fixtureServer: Server | null = null;
let suspended: LlmConnection[] = [];
const createdSlugs: string[] = [];
const modelRequests: unknown[] = [];

test.afterEach(async ({ authenticatedRequest }) => {
  modelRequests.length = 0;
  for (const slug of createdSlugs.splice(0)) {
    await deleteAgent(authenticatedRequest, slug);
  }
  await authenticatedRequest.delete(
    `/api/connections/${FIXTURE_CONNECTION_ID}`,
  );
  await setConnectionsEnabled(authenticatedRequest, suspended.splice(0), true);
  await closeFixtureServer(fixtureServer);
  fixtureServer = null;
});

interface LlmConnection extends Record<string, unknown> {
  id: string;
  enabled?: boolean;
  capabilities?: string[];
}

/** Every enabled connection the Create gate would accept as "a ready model". */
async function enabledLlmConnections(
  request: AuthenticatedE2ERequest,
): Promise<LlmConnection[]> {
  const response = await request.get('/api/connections/models');
  expect(
    response.ok(),
    `GET /api/connections/models returned HTTP ${response.status()}`,
  ).toBe(true);
  const body = (await response.json()) as { data?: LlmConnection[] };
  return (body.data ?? []).filter(
    (connection) =>
      connection.enabled !== false &&
      (connection.capabilities ?? []).includes('llm'),
  );
}

async function setConnectionsEnabled(
  request: AuthenticatedE2ERequest,
  connections: LlmConnection[],
  enabled: boolean,
): Promise<void> {
  for (const connection of connections) {
    const response = await request.put(
      `/api/connections/${encodeURIComponent(connection.id)}`,
      { data: { ...connection, enabled } },
    );
    expect(
      response.ok(),
      `PUT /api/connections/:id (${enabled ? 'enable' : 'disable'}) returned HTTP ${response.status()}`,
    ).toBe(true);
  }
}

async function suspendProviders(request: AuthenticatedE2ERequest) {
  suspended = await enabledLlmConnections(request);
  await setConnectionsEnabled(request, suspended, false);
  expect(await enabledLlmConnections(request)).toEqual([]);
}

async function provisionFixtureConnection(request: AuthenticatedE2ERequest) {
  const fixture = await startOllamaFixture(
    FIXTURE_MODEL,
    (body) => modelRequests.push(body),
    FIXTURE_REPLY,
  );
  fixtureServer = fixture.server;
  const created = await request.post('/api/connections', {
    data: {
      id: FIXTURE_CONNECTION_ID,
      kind: 'model',
      type: 'ollama',
      name: 'Model turn fixture',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: fixture.origin, defaultModel: FIXTURE_MODEL },
      status: 'ready',
      prerequisites: [],
    },
  });
  expect(
    created.ok(),
    `POST /api/connections returned HTTP ${created.status()}`,
  ).toBe(true);
  const body = (await created.json()) as { success?: boolean; error?: string };
  expect(
    body.success,
    `the model fixture connection was refused: ${body.error ?? 'no reason given'}`,
  ).toBe(true);
}

async function openModelDraft(page: Page, name: string) {
  await page.goto('/agents/new');
  await openAgentCreationEngine(page, '');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page
    .getByLabel('What should it do?')
    .fill('Answer in one short sentence.');
}

async function createModelAgent(page: Page): Promise<string> {
  const create = createButton(page);
  const modelConnection = page.locator('#ae-model-connection');
  await expect(modelConnection).toBeVisible();
  await modelConnection.selectOption(FIXTURE_CONNECTION_ID);
  await expect(modelConnection).toHaveValue(FIXTURE_CONNECTION_ID);

  const created = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/agents' &&
      response.request().method() === 'POST',
  );
  await create.click();
  const response = await created;
  expect(response.ok(), `POST /agents returned HTTP ${response.status()}`).toBe(
    true,
  );
  const { data } = (await response.json()) as { data: { slug: string } };
  const { slug } = data;
  expect(slug.length).toBeGreaterThan(0);
  createdSlugs.push(slug);
  await expect(page).toHaveURL(
    (url) =>
      decodeURIComponent(url.pathname) === `/agents/${slug}` &&
      url.searchParams.get('created') === '1',
    { timeout: 30_000 },
  );
  return slug;
}

async function capture(page: Page, stage: string) {
  const directory = process.env.STATION_AGENT_EDITOR_EVIDENCE_DIR;
  if (!directory) return;
  if (!isAbsolute(directory))
    throw new Error('Use an absolute Agent editor evidence directory.');
  mkdirSync(directory, { recursive: true });
  const testInfo = test.info();
  const name = `model-${stage}-${page.viewportSize()?.width}.png`;
  await page.screenshot({
    path: testInfo.outputPath(name),
    animations: 'disabled',
  });
  copyFileSync(testInfo.outputPath(name), join(directory, name));
}

async function runModelAgent(
  page: Page,
  request: AuthenticatedE2ERequest,
  slug: string,
  capturePrefix = '',
) {
  await expect
    .poll(
      async () => {
        const { agents, reconciling } = await readAgentCatalogEnvelope(request);
        return (
          !reconciling &&
          agents.some(
            (agent) => agent.slug === slug && agent.available !== false,
          )
        );
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Ready');
  const chat = page.getByRole('button', { name: 'Chat', exact: true });
  await expect(chat).toBeVisible();
  await capture(page, `${capturePrefix}ready`);
  await chat.click();
  const draft = page.getByRole('form', { name: 'Start work' });
  await draft
    .getByRole('textbox', { name: 'What would you like done?' })
    .fill('ping');
  const sent = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/orchestration/chat' &&
      response.request().method() === 'POST',
  );
  await draft.getByRole('button', { name: 'Start', exact: true }).click();
  const response = await sent;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({
    target: {
      agent: slug,
      expectedEngine: { kind: 'station' },
    },
    message: 'ping',
  });
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  const reply = transcript.getByText(FIXTURE_REPLY, { exact: true });
  // A streaming answer can be in the DOM while the dock header still
  // clips the text. Check the complete answer in the settled transcript.
  const expectAnswer = async () => {
    await expect(reply).toBeVisible({ timeout: 90_000 });
    await expect(transcript.locator('.streaming-message')).toHaveCount(0);
    await expect(page.locator('[data-chat-status-pill]')).toHaveCount(0);
    await expect(reply).toBeInViewport({ ratio: 1 });
  };
  await expectAnswer();
  const conversation = new URL(page.url()).searchParams.get('chat');
  if (!conversation) throw new Error('The first turn did not open a chat');
  await capture(page, `${capturePrefix}reply`);
  await page.reload();
  await expectAnswer();
  expect(new URL(page.url()).searchParams.get('chat')).toBe(conversation);
  await expect(transcript.getByText('ping', { exact: true })).toBeVisible();
  await capture(page, `${capturePrefix}history`);
  const history = await request.get(
    `/api/orchestration/conversations/${encodeURIComponent(conversation)}/event-window?turnLimit=20`,
  );
  expect(history.ok()).toBe(true);
  const { data } = (await history.json()) as {
    data: { events: { event: { method: string; prompt?: string } }[] };
  };
  expect(
    data.events
      .filter(({ event }) => event.method === 'turn.started')
      .map(({ event }) => event.prompt),
  ).toEqual(['ping']);
  expect(
    data.events.filter(({ event }) => event.method === 'turn.completed'),
  ).toHaveLength(1);
  expect(modelRequests).toEqual([
    expect.objectContaining({
      model: FIXTURE_MODEL,
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: expect.stringContaining('ping'),
        }),
      ]),
    }),
  ]);
}

test.describe('New agent — Use a model connection', () => {
  test('Enter refuses an unavailable provider and the same draft creates one working Agent after repair', async ({
    page,
    authenticatedRequest,
  }) => {
    test.setTimeout(150_000);
    await suspendProviders(authenticatedRequest);
    const name = `Model retry ${Date.now()}`;
    const expectedSlug = name.toLowerCase().replaceAll(' ', '-');
    const writes: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/agents'
      )
        writes.push(request.postDataJSON().slug);
    });
    // Hold the real subscription until the provider is saved. No response
    // is mocked, and the server cannot replay this missed general event.
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let waiting = false;
    await page.route(/\/api\/orchestration\/events(?:\?|$)/, async (route) => {
      waiting = true;
      await gate;
      await route.continue();
    });
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    const nameField = dialog.getByLabel('Name', { exact: true });
    let refreshed: Promise<Response>;
    try {
      await openModelDraft(page, name);
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(createButton(page)).toBeEnabled();
      await nameField.press('Enter');
      const refusal = dialog.getByText(
        'Choose a ready engine or provider under Runs on.',
      );
      await expect(refusal).toBeVisible();
      await expect(refusal).toBeInViewport();
      // Refresh, or the message around it while providers are still loading.
      await expect(dialog.locator(':focus')).toContainText('Refresh providers');
      await expect(
        dialog.getByRole('button', { name: 'Add provider' }),
      ).toBeVisible();
      expect(writes).toEqual([]);
      await capture(page, 'refusal');
      const absent = await authenticatedRequest.get(
        `/api/agents/${expectedSlug}`,
      );
      expect(absent.status()).toBe(404);
      expect(await absent.json()).toMatchObject({
        success: false,
        error: 'Agent not found',
      });

      await expect.poll(() => waiting).toBe(true);
      await provisionFixtureConnection(authenticatedRequest);
      await expect(
        dialog.getByRole('option', { name: /Model turn fixture/ }),
      ).toHaveCount(0);
      refreshed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/connections/models' &&
          response.request().method() === 'GET',
      );
    } finally {
      resume();
    }
    expect((await refreshed).ok()).toBe(true);
    await expect(
      dialog.getByRole('option', { name: /Model turn fixture.*Ready/ }),
    ).toBeEnabled({ timeout: 20_000 });
    expect(writes).toEqual([]);
    expect(modelRequests).toEqual([]);
    await expect(nameField).toHaveValue(name);
    await expect(dialog.getByLabel('What should it do?')).toHaveValue(
      'Answer in one short sentence.',
    );
    const slug = await createModelAgent(page);
    expect(slug).toBe(expectedSlug);
    expect(writes).toEqual([expectedSlug]);
    await runModelAgent(page, authenticatedRequest, slug);
  });
});

for (const { name, viewport } of [
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
  { name: 'a phone', viewport: { width: 390, height: 844 } },
]) {
  test(`an agent list that is still refreshing after Create settles by itself on ${name}`, async ({
    page,
    authenticatedRequest,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize(viewport);
    await suspendProviders(authenticatedRequest);
    await provisionFixtureConnection(authenticatedRequest);
    let creates = 0;
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/agents'
      )
        creates += 1;
    });
    // Hold live updates, so only the page's own reads can recover it.
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await page.route(/\/api\/orchestration\/events(?:\?|$)/, async (route) => {
      await gate;
      await route.continue();
    });
    // Real answers, marked as the server marks them while it is rebuilding.
    // The Agent's own read keeps saying so: the page must not wait on it.
    let refreshing = false;
    let refreshingDetails = 0;
    await page.route(
      (url) => /^\/api\/agents\/[^/]+$/.test(url.pathname),
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        const body = await response.json();
        if (!response.ok()) return route.fulfill({ response });
        refreshingDetails += 1;
        await route.fulfill({
          response,
          json: {
            ...body,
            catalogState: 'reconciling',
            data: {
              ...body.data,
              available: false,
              unavailableReason:
                'Agent catalog is refreshing after a configuration change; retrying automatically.',
              unavailableFix: { kind: 'none' },
            },
          },
        });
      },
    );
    let refreshingReads = 0;
    await page.route(
      (url) => url.pathname === '/api/agents',
      async (route) => {
        if (!refreshing || route.request().method() !== 'GET')
          return route.fallback();
        const response = await route.fetch();
        refreshingReads += 1;
        await route.fulfill({
          response,
          json: { ...(await response.json()), catalogState: 'reconciling' },
        });
      },
    );
    let slug: string;
    try {
      await openModelDraft(page, `Refreshing list ${viewport.width}`);
      refreshing = true;
      slug = await createModelAgent(page);
      await expect.poll(() => refreshingReads).toBeGreaterThan(0);
      await expect.poll(() => refreshingDetails).toBeGreaterThan(0);
      await expect
        .poll(
          async () => {
            const { agents, reconciling } =
              await readAgentCatalogEnvelope(authenticatedRequest);
            return (
              !reconciling &&
              agents.some(
                (agent) => agent.slug === slug && agent.available !== false,
              )
            );
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      const title = page.getByRole('heading', { level: 1 });
      await expect(title).not.toContainText('Ready');
      await expect(
        page.getByRole('button', { name: 'Chat', exact: true }),
      ).toHaveCount(0);
      await capture(page, 'refreshing');
      refreshing = false;
      // No Retry and no reload. The dock reads the same list, so this proves
      // the journey; the page's own re-read is a view-model test.
      await expect(title).toContainText('Ready', { timeout: 15_000 });
    } finally {
      resume();
    }
    await runModelAgent(page, authenticatedRequest, slug, 'refreshed-');
    expect(creates).toBe(1);
  });
}

test('with all previews, a provider outage preserves the draft and recovery sends one saved turn', async ({
  page,
  authenticatedRequest,
}) => {
  test.setTimeout(240_000);
  await suspendProviders(authenticatedRequest);
  await provisionFixtureConnection(authenticatedRequest);
  const providers = await enabledLlmConnections(authenticatedRequest);
  expect(providers.map(({ id }) => id)).toEqual([FIXTURE_CONNECTION_ID]);
  await withOfferedPreviews(authenticatedRequest, page, async () => {
    await openModelDraft(page, 'Local provider recovery');
    const slug = await createModelAgent(page);
    const chat = page.getByRole('button', { name: 'Chat', exact: true });
    await expect(chat).toBeVisible({ timeout: 30_000 });
    await page.getByRole('tab', { name: 'Instructions' }).click();
    const instructions = page.getByRole('textbox', { name: 'Instructions' });
    const prompt = 'Keep this instruction while the model is offline.';
    await instructions.fill(prompt);
    await setConnectionsEnabled(authenticatedRequest, providers, false);
    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toContainText("Can't start", { timeout: 30_000 });
    await expect(chat).toHaveCount(0);
    await expect(instructions).toHaveValue(prompt);
    expect((await readAgent(authenticatedRequest, slug)).prompt).toBe(
      'Answer in one short sentence.',
    );
    await capture(page, 'previews-unavailable');

    await setConnectionsEnabled(authenticatedRequest, providers, true);
    await expect(title).toContainText('Ready', { timeout: 30_000 });
    await expect(instructions).toHaveValue(prompt);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Discard' })).toHaveCount(0);
    await expect
      .poll(() => readAgent(authenticatedRequest, slug), { timeout: 15_000 })
      .toMatchObject({
        prompt,
        execution: { modelConnectionId: FIXTURE_CONNECTION_ID },
      });
    expect(modelRequests).toEqual([]);
    await runModelAgent(page, authenticatedRequest, slug, 'previews-');
    await expect(instructions).toHaveValue(prompt);
  });
});

test.describe('New agent — Use a model connection at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test('the same journey completes on a phone with no horizontal scroll', async ({
    page,
    authenticatedRequest,
  }) => {
    test.setTimeout(150_000);
    await suspendProviders(authenticatedRequest);
    await provisionFixtureConnection(authenticatedRequest);
    await openModelDraft(page, `E2E Model Turn Mobile ${Date.now()}`);
    const slug = await createModelAgent(page);

    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(noHorizontalScroll).toBe(true);

    await runModelAgent(page, authenticatedRequest, slug);
  });
});
