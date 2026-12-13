import type { Server } from 'node:http';
import type { RunSummary } from '@kontourai/station-contracts/runs';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { expect, test } from './helpers/authenticated-request';
import { assertFirstRunEngineChoice } from './helpers/first-run-engine-choice';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';

const MODEL = 'station-clean-install:latest';
const USER_MESSAGE = 'Confirm this clean Station can complete real work.';
const FIXTURE_REPLY = 'Clean-install Station work completed.';

type ApiEnvelope<T> = { success: boolean; data: T };

test.use({ actionTimeout: 20_000 });

test('fresh Station completes real Work', async ({
  authenticatedRequest,
  baseURL,
  page,
}) => {
  test.setTimeout(120_000);
  if (!baseURL)
    throw new Error('Starter clean-install suite requires a UI base URL');

  let ollamaServer: Server | null = null;
  const chatRequests: unknown[] = [];

  const readData = async <T>(path: string): Promise<T> => {
    const response = await authenticatedRequest.get(path);
    expect(response.ok(), `GET ${path}`).toBe(true);
    const body = (await response.json()) as ApiEnvelope<T>;
    expect(body.success, `GET ${path} success envelope`).toBe(true);
    return body.data;
  };

  try {
    const ollama = await startOllamaFixture(
      MODEL,
      (body) => chatRequests.push(body),
      FIXTURE_REPLY,
    );
    ollamaServer = ollama.server;

    await page.goto(baseURL);
    // A clean install finds no engine and has no provider, so Home asks for
    // the one real decision first (`first-run-05`).
    await assertFirstRunEngineChoice(page, { timeout: 20_000 });

    await expect(readData<unknown[]>('/api/projects')).resolves.toEqual([]);
    await expect(readData<unknown[]>('/api/tasks')).resolves.toEqual([]);
    await expect(readData<SchedulerJob[]>('/scheduler/jobs')).resolves.toEqual(
      [],
    );
    await expect(
      readData<RunSummary[]>('/api/runs?source=schedule'),
    ).resolves.toEqual([]);

    // Home is the whole first run: no launcher, setup card or dialog.
    await expect(page.getByTestId('setup-launcher')).toHaveCount(0);
    await expect(page.getByTestId('first-run-home-card')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The engine choice's Station card leads straight to adding a provider;
    // the composer's Agent menu is not drawn until an engine is chosen.
    await page
      .getByTestId('home-engine-choice')
      .getByRole('button', { name: 'Connect a provider', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/providers\/new(?:\?|$)/);
    // The catalogue's Ollama row opens at its address; the check reaches the
    // fixture Ollama before anything is saved.
    await page
      .getByRole('region', { name: 'Run your own' })
      .getByRole('button', { name: 'Ollama', exact: true })
      .click();
    await page
      .getByRole('textbox', { name: 'Address', exact: true })
      .fill(ollama.origin);
    await page.getByRole('button', { name: 'Advanced' }).click();
    await page.getByLabel('Name').fill('Clean Install Ollama');
    await page.getByRole('button', { name: 'Check and add' }).click();
    await expect(
      page.getByText(/Connected\. Clean Install Ollama/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Open provider page' }).click();
    await expect(page).toHaveURL(/\/customize\/providers\/[^/?]+(?:\?|$)/);
    // The page's own check answers Ready for the saved provider.
    await page.getByRole('button', { name: 'Retry check' }).click();
    await expect(
      page.getByText('Ready', { exact: true }).first(),
    ).toBeVisible();

    await expect
      .poll(async () => {
        const response = await authenticatedRequest.get('/api/system/status');
        const status = (await response.json()) as {
          providers?: { configuredChatReady?: boolean };
        };
        return status.providers?.configuredChatReady;
      })
      .toBe(true);

    // Explicitly choose Station's built-in engine. The Ollama connection
    // supplies its model, while this setting selects the execution engine.
    const saved = await authenticatedRequest.put('/config/app', {
      data: { builtinAgentEngineConnectionId: null },
    });
    expect(saved.ok(), 'PUT /config/app').toBe(true);
    const savedConfig = await readData<{
      builtinAgentEngineConnectionId?: string | null;
      telemetryEnabled?: boolean;
    }>('/config/app');
    expect(savedConfig.builtinAgentEngineConnectionId).toBeNull();
    expect(savedConfig.telemetryEnabled).not.toBe(true);
    await page.goto(baseURL);
    const draft = page.getByRole('form', { name: 'Start work' });
    await expect(draft).toBeVisible();
    // Engine selection saves configuration before deferred activation settles.
    // Prove its authoritative readiness before exercising the first dispatch.
    await expect
      .poll(
        async () => {
          const response = await authenticatedRequest.get('/api/agents');
          expect(response.ok()).toBe(true);
          const catalog = await response.json();
          return (
            catalog.catalogState !== 'reconciling' &&
            catalog.data?.some(
              (agent: { slug: string; available?: boolean }) =>
                agent.slug === 'station' && agent.available !== false,
            )
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await (
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', { name: /^Agent:/ }),
      )
    ).click();
    const chooseAgent = page.getByRole('dialog', { name: 'Choose agent' });
    const stationAgent = chooseAgent.locator(
      '.new-chat-modal__agent[data-agent-slug="station"]',
    );
    await expect(stationAgent).toBeEnabled({ timeout: 20_000 });
    await stationAgent.click();
    await expect(chooseAgent).toHaveCount(0);
    await expect(
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', { name: /^Agent: Station/ }),
      ),
    ).not.toHaveAttribute('aria-label', /needs setup/);
    await closeRunSetup(page);
    await draft
      .getByRole('textbox', { name: 'What would you like done?', exact: true })
      .fill(USER_MESSAGE);
    // The real foreground route is the qualification boundary: a 409 here
    // means the UI must preserve the message as indeterminate rather than
    // sending it to Ollama. Assert its accepted receipt before accepting the
    // fixture's later stream, so this journey cannot misreport that branch as
    // a completed piece of Work.
    const foregroundResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/orchestration/chat' &&
        response.request().method() === 'POST',
    );
    await draft.getByRole('button', { name: 'Start', exact: true }).click();
    const dispatch = await foregroundResponse;
    expect(dispatch.status()).toBe(200);
    const receipt = (await dispatch.json()) as ApiEnvelope<{
      providerTurnId?: unknown;
    }>;
    expect(receipt.success).toBe(true);
    expect(receipt.data.providerTurnId).toEqual(expect.any(String));
    expect(receipt.data.providerTurnId).not.toBe('');
    await expect.poll(() => chatRequests.length).toBe(1);
    await expect(page.getByText(FIXTURE_REPLY, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    expect(chatRequests[0]).toMatchObject({
      model: MODEL,
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: expect.stringContaining(USER_MESSAGE),
        }),
      ]),
    });

    await expect(readData<unknown[]>('/api/projects')).resolves.toEqual([]);
    await expect(readData<unknown[]>('/api/tasks')).resolves.toEqual([]);
  } finally {
    await closeFixtureServer(ollamaServer);
  }
});
