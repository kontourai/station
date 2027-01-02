import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { basename, resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';
import {
  ensureChatDockOpen,
  waitForSeededAgent,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  createAuthenticatedE2ERequest,
} from './helpers/authenticated-request';
import { monitorBrowserHealth } from './helpers/browser-health';
import { test } from './helpers/fixture-audit';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';

/**
 * archive#4537 item 3: multi-turn context retention, UNCOVERED anywhere per
 * the flow-coverage audit.
 *
 * Sends message 1, then message 2, through the REAL
 * `POST /api/orchestration/chat`, and reads the ollama-fixture's `onChat`
 * capture hook to prove turn 2's REQUEST carried turn 1's exchange (context
 * actually retained SERVER-side, not merely rendered client-side) — the
 * fixture always answers with the same fixed reply, so the discriminating
 * evidence is the captured request body, not the response text. Both turns'
 * distinct prompts and the (identical) reply render in the transcript too.
 *
 * Regression for #574: Station's metadata-only resume cursor cannot stand
 * in for prompt history when the next turn owns a new execution Session.
 * Native history must reach the model through its authorized memory owner;
 * prior user/assistant roles and structured native records stay intact.
 */

const FIXTURE_CONNECTION_ID = 'e2e-multi-turn-context-fixture';
const FIXTURE_MODEL = 'station-multi-turn-context:latest';
const FIXTURE_REPLY = 'Multi-turn context fixture answered the composer.';
const TURN_1_TEXT = 'Remember the exact token GRAPHITE-77.';
const TURN_2_TEXT = 'What token did I just ask you to remember?';

interface LlmConnection extends Record<string, unknown> {
  id: string;
  enabled?: boolean;
  capabilities?: string[];
}

interface CapturedChatMessage {
  role?: string;
  content?: unknown;
}

interface CapturedChatBody {
  messages?: CapturedChatMessage[];
}

function messageText(message: CapturedChatMessage | undefined): string {
  if (!message) return '';
  const { content } = message;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && 'text' in part
          ? String((part as { text?: unknown }).text ?? '')
          : '',
      )
      .join('\n');
  }
  return '';
}

async function enabledLlmConnections(
  request: AuthenticatedE2ERequest,
): Promise<LlmConnection[]> {
  const response = await request.get('/api/connections/models');
  expect(response.ok()).toBe(true);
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
    expect(response.ok()).toBe(true);
  }
}

test.describe('Multi-turn context retention', () => {
  let fixtureServer: Server | null = null;
  let suspended: LlmConnection[] = [];
  let seededAgentSlug = '';

  test.afterEach(async ({ request }) => {
    const authenticatedRequest = createAuthenticatedE2ERequest(request);
    if (seededAgentSlug) {
      await authenticatedRequest.delete(
        `/agents/${encodeURIComponent(seededAgentSlug)}`,
      );
      seededAgentSlug = '';
    }
    await authenticatedRequest.delete(
      `/api/connections/${FIXTURE_CONNECTION_ID}`,
    );
    await setConnectionsEnabled(
      authenticatedRequest,
      suspended.splice(0),
      true,
    );
    await closeFixtureServer(fixtureServer);
    fixtureServer = null;
  });

  async function seedChat(authenticatedRequest: AuthenticatedE2ERequest) {
    suspended = await enabledLlmConnections(authenticatedRequest);
    await setConnectionsEnabled(authenticatedRequest, suspended, false);
    const chatRequests: CapturedChatBody[] = [];
    const evidenceRoot = resolve(
      '.kontourai/native-context-browser',
      basename(process.env.STATION_E2E_OUTPUT_DIR ?? 'manual'),
    );
    mkdirSync(evidenceRoot, { recursive: true });
    const fixture = await startOllamaFixture(
      FIXTURE_MODEL,
      (body) => {
        chatRequests.push(body as CapturedChatBody);
        writeFileSync(
          resolve(evidenceRoot, 'model-requests.json'),
          JSON.stringify(chatRequests, null, 2),
        );
      },
      FIXTURE_REPLY,
    );
    fixtureServer = fixture.server;
    const connectionCreated = await authenticatedRequest.post(
      '/api/connections',
      {
        data: {
          id: FIXTURE_CONNECTION_ID,
          kind: 'model',
          type: 'ollama',
          name: 'Multi-turn context fixture',
          enabled: true,
          capabilities: ['llm'],
          config: { baseUrl: fixture.origin, defaultModel: FIXTURE_MODEL },
          status: 'ready',
          prerequisites: [],
        },
      },
    );
    expect(connectionCreated.ok()).toBe(true);

    const agentSlug = `e2e-multi-turn-context-${Date.now()}`;
    const agentName = `E2E Multi-turn Context ${Date.now()}`;
    const agentCreated = await authenticatedRequest.post('/agents', {
      data: {
        slug: agentSlug,
        name: agentName,
        prompt: 'Answer in one short sentence.',
      },
    });
    expect(agentCreated.ok()).toBe(true);
    seededAgentSlug = agentSlug;
    await waitForSeededAgent(authenticatedRequest, agentSlug);

    return { agentSlug, chatRequests };
  }

  async function homeDraft(page: Page, agentSlug: string) {
    await page.goto('/');
    const draft = page
      .getByRole('region', { name: 'Home', exact: true })
      .getByRole('form', { name: 'Start work' });
    await (
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', { name: /^Agent:/ }),
      )
    ).click();
    await page
      .getByRole('dialog', { name: 'Choose agent' })
      .locator('[data-agent-slug="' + agentSlug + '"]')
      .click();
    await closeRunSetup(page);

    return draft;
  }

  async function withPrivateMemory(
    api: AuthenticatedE2ERequest,
    run: () => Promise<void>,
  ) {
    // The default-off `privateMemory` setting (it replaced the preview).
    const setEnabled = async (enabled: boolean) => {
      const response = await api.put('/api/config/app', {
        data: { privateMemory: enabled },
      });
      expect(response.ok()).toBe(true);
    };
    await setEnabled(true);
    try {
      await run();
    } finally {
      await setEnabled(false);
    }
  }

  test('Review opens an explicit chat memory for a decision on a narrow screen', async ({
    request,
    page,
  }) => {
    test.setTimeout(180_000);
    const api = createAuthenticatedE2ERequest(request);
    const { agentSlug } = await seedChat(api);
    const marker = `AMBER-${Date.now()}`;
    await withPrivateMemory(api, async () => {
      const draft = await homeDraft(page, agentSlug);
      await draft
        .getByRole('textbox', {
          name: 'What would you like done?',
          exact: true,
        })
        .fill(`Remember: Envelope color = ${marker}`);
      await draft.getByRole('button', { name: 'Start', exact: true }).click();
      const notice = page.getByTestId('toast-card').filter({
        hasText: 'Ready for review in Your knowledge.',
      });
      await expect(notice).toBeVisible();
      await expect(notice).not.toContainText(marker);
      await notice.getByRole('button', { name: 'Review' }).click();
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === '/settings' &&
          url.searchParams.get('view') === 'knowledge',
      );
      await page.setViewportSize({ width: 390, height: 844 });
      const review = page.getByRole('region', { name: 'Review memory' });
      const item = review.getByRole('listitem').filter({ hasText: marker });
      await item.getByRole('button', { name: 'Review' }).click();
      const why = item.getByText('Why review?', { exact: true });
      const decline = item.getByRole('button', { name: 'Don’t save' });
      for (const control of [
        why,
        decline,
        item.getByRole('button', { name: 'Remember', exact: true }),
        item.getByRole('button', { name: 'More ways to decide' }),
      ]) {
        await control.click({ trial: true });
        // A press briefly scales the primary action, even for a trial click.
        await expect
          .poll(async () => (await control.boundingBox())?.height ?? 0)
          .toBeGreaterThanOrEqual(44);
      }
      await why.click();
      await expect(item.getByRole('list')).toBeVisible();
      await decline.click();
      const decided = review.getByText(/^Decided \(\d+\)$/);
      await decided.click();
      expect((await decided.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await expect(item.getByText('Not remembered')).toBeVisible();
    });
  });

  test('a chat correction needs approval before the next chat uses the replacement', async ({
    request,
    page,
  }) => {
    test.setTimeout(180_000);
    const api = createAuthenticatedE2ERequest(request);
    const { agentSlug, chatRequests } = await seedChat(api);
    const topic = `binder color ${Date.now()}`;
    const oldColor = 'Ochre-841';
    const replacement = 'Cobalt-732';
    await withPrivateMemory(api, async () => {
      async function send(message: string) {
        const draft = await homeDraft(page, agentSlug);
        await draft
          .getByRole('textbox', {
            name: 'What would you like done?',
            exact: true,
          })
          .fill(message);
        await draft.getByRole('button', { name: 'Start', exact: true }).click();
      }
      for (const [statement, marker, action] of [
        [`Remember that my ${topic} is ${oldColor}.`, oldColor, 'Remember'],
        [`Actually, my ${topic} is ${replacement}.`, replacement, 'Use new'],
      ] as const) {
        await send(statement);
        const toast = page
          .getByTestId('toast-card')
          .filter({ hasText: 'Ready for review in Your knowledge.' });
        await toast.getByRole('button', { name: 'Review' }).click();
        const review = page.getByRole('region', { name: 'Review memory' });
        const item = review.getByRole('listitem').filter({ hasText: marker });
        await item.getByRole('button', { name: 'Review', exact: true }).click();
        if (action === 'Use new') await expect(item).toContainText(oldColor);
        await item.getByRole('button', { name: action, exact: true }).click();
        await expect(
          page.getByTestId('toast-card').getByText('Saved.', { exact: true }),
        ).toBeVisible();
        const question = `Which color do I use for ${topic}? Check ${action}.`;
        await send(question);
        const matches = () =>
          chatRequests.filter((req) =>
            req.messages?.some(
              (m) => m.role === 'user' && messageText(m).includes(question),
            ),
          );
        await expect.poll(() => matches().length, { timeout: 30000 }).toBe(1);
        const sent = JSON.stringify(matches()[0]);
        expect(sent).toContain(marker);
        expect(sent).not.toContain(
          action === 'Use new' ? oldColor : replacement,
        );
        await expect(
          page
            .getByRole('log', { name: 'Conversation transcript' })
            .getByText(FIXTURE_REPLY, { exact: true }),
        ).toBeVisible();
      }
    });
  });

  test('a new chat applies its memory choice before the first model request', async ({
    request,
    page,
  }) => {
    test.setTimeout(180_000);
    const api = createAuthenticatedE2ERequest(request);
    const { agentSlug, chatRequests } = await seedChat(api);
    const marker = 'SAPPHIRE-' + Date.now();
    await withPrivateMemory(api, async () => {
      await page.goto('/settings?view=knowledge');
      const review = page.getByRole('region', { name: 'Review memory' });
      await review.getByRole('button', { name: 'Add memory' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add memory' });
      await dialog.getByLabel('Topic').fill('Preferred stationery');
      await dialog.getByLabel('What should Station remember?').fill(marker);
      await dialog.getByRole('button', { name: 'Send for review' }).click();
      await review
        .getByRole('listitem')
        .filter({ hasText: marker })
        .getByRole('button', { name: 'Review' })
        .click();
      await review
        .getByRole('button', { name: 'Remember', exact: true })
        .click();
      await expect(
        page.getByTestId('toast-card').getByText('Saved.', { exact: true }),
      ).toBeVisible();

      for (const [mode, label] of [
        ['read-only', 'Don’t remember this chat'],
        ['temporary', 'Temporary'],
      ] as const) {
        const draft = await homeDraft(page, agentSlug);
        const question = 'Which stationery should I use? ' + mode;
        await draft
          .getByRole('textbox', {
            name: 'What would you like done?',
            exact: true,
          })
          .fill(question);
        await draft.getByRole('button', { name: 'More start options' }).click();
        await page.getByRole('menuitem', { name: 'Private memory' }).click();
        await page.getByRole('radio', { name: label }).click();
        await page.getByRole('button', { name: 'Use for this chat' }).click();
        const start = page.getByRole('region', {
          name: 'New chat',
          exact: true,
        });
        await expect(
          start.getByRole('button', { name: 'Reset private memory to Normal' }),
        ).toBeVisible();
        const dispatch = page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            new URL(r.url()).pathname.startsWith('/api/orchestration/chat'),
        );
        await start.getByRole('button', { name: 'Start', exact: true }).click();
        const response = await dispatch;
        expect(new URL(response.url()).pathname).toBe(
          '/api/orchestration/chat/with-private-memory',
        );
        expect(response.request().postDataJSON().initialChatMemoryMode).toBe(
          mode,
        );
        expect(response.status(), await response.text()).toBe(200);
        const { sessionId } = (await response.json()).data;
        const setting = await api.get(
          '/api/knowledge/memory/chats/' + encodeURIComponent(sessionId),
        );
        expect(await setting.json()).toEqual({ success: true, data: { mode } });
        const matches = () =>
          chatRequests.filter((body) =>
            body.messages?.some(
              (m) => m.role === 'user' && messageText(m).includes(question),
            ),
          );
        await expect.poll(() => matches().length, { timeout: 30_000 }).toBe(1);
        expect(JSON.stringify(matches()[0]).includes(marker)).toBe(
          mode === 'read-only',
        );
        await expect(
          page
            .getByRole('log', { name: 'Conversation transcript' })
            .getByText(FIXTURE_REPLY, { exact: true }),
        ).toBeVisible();
      }
    });
  });

  test('a second real turn carries the first turn as context in its request body', async ({
    page,
    request,
    baseURL,
  }) => {
    const authenticatedRequest = createAuthenticatedE2ERequest(request);
    test.setTimeout(300_000);
    if (!baseURL) throw new Error('Playwright baseURL is required');
    const browserHealth = await monitorBrowserHealth(page);

    const { agentSlug, chatRequests } = await seedChat(authenticatedRequest);
    const draft = await homeDraft(page, agentSlug);

    const composer = page
      .locator('#chat-dock, #chat-workspace-pane')
      .getByPlaceholder(/^Write a message/);
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });

    // Turn 1.
    await draft
      .getByRole('textbox', { name: 'What would you like done?', exact: true })
      .fill(TURN_1_TEXT);
    const firstDispatch = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/orchestration/chat' &&
        response.request().method() === 'POST' &&
        response.status() === 200,
    );
    await draft.getByRole('button', { name: 'Start', exact: true }).click();
    await ensureChatDockOpen(page);
    const firstHandle = (await (await firstDispatch).json()).data;
    expect(typeof firstHandle?.sessionId).toBe('string');
    expect(typeof firstHandle?.providerTurnId).toBe('string');
    await expect(
      transcript.getByText(FIXTURE_REPLY, { exact: true }).first(),
    ).toBeVisible({ timeout: 20_000 });
    // A rendered response or menu control is not terminal evidence.
    // Read the exact persisted provider turn before asking its follow-up.
    await expect
      .poll(
        async () => {
          const response = await authenticatedRequest.get(
            `/api/orchestration/sessions/${encodeURIComponent(firstHandle.sessionId)}/events`,
          );
          expect(response.ok()).toBe(true);
          const body = await response.json();
          return body.data.some(
            (event: { method?: string; turnId?: string }) =>
              event.method === 'turn.completed' &&
              event.turnId === firstHandle.providerTurnId,
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);

    // Turn 2.
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.fill(TURN_2_TEXT);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(
        () =>
          chatRequests.some((body) => {
            const lastUser = body.messages
              ?.filter((message) => message.role === 'user')
              .at(-1);
            return messageText(lastUser).trim().endsWith(TURN_2_TEXT);
          }),
        { timeout: 30_000 },
      )
      .toBe(true);

    // Both turns render.
    await expect(
      transcript.getByText(TURN_1_TEXT, { exact: true }),
    ).toBeVisible();
    await expect(
      transcript.getByText(TURN_2_TEXT, { exact: true }),
    ).toBeVisible();
    await expect(
      transcript.getByText(FIXTURE_REPLY, { exact: true }),
    ).toHaveCount(2);

    // The load-bearing proof: turn 2's OWN request body carried turn 1's
    // exchange — a live server-side context read, not a client-side replay.
    const secondTurnBody = chatRequests.find((body) =>
      messageText(
        body.messages?.filter((message) => message.role === 'user').at(-1),
      )
        .trim()
        .endsWith(TURN_2_TEXT),
    );
    expect(
      secondTurnBody,
      'a second turn request must have been captured',
    ).toBeTruthy();
    const secondTurnMessages = secondTurnBody?.messages ?? [];
    expect(
      secondTurnMessages.some((message) =>
        messageText(message).includes(TURN_1_TEXT),
      ),
      `turn 2's request body must retain turn 1's prompt: ${JSON.stringify(secondTurnMessages)}`,
    ).toBe(true);
    expect(
      secondTurnMessages.some(
        (message) =>
          message.role === 'assistant' &&
          messageText(message).includes(FIXTURE_REPLY),
      ),
      `turn 2's request body must retain turn 1's assistant reply: ${JSON.stringify(secondTurnMessages)}`,
    ).toBe(true);
    expect(
      secondTurnMessages.some((message) =>
        messageText(message).includes(TURN_2_TEXT),
      ),
    ).toBe(true);

    browserHealth.assertHealthy();
  });
});
