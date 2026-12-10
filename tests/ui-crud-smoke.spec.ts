import type { Server } from 'node:http';
import {
  createButton,
  openAgentCreationEngine,
} from './helpers/agents-journey';
import { expect, test } from './helpers/authenticated-request';
import { monitorBrowserHealth } from './helpers/browser-health';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';

let ollamaServer: Server | null = null;

test.afterEach(async () => {
  await closeFixtureServer(ollamaServer);
  ollamaServer = null;
});

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

test.describe('UI CRUD Smoke', () => {
  // Authentication enforcement is the runtime auth boundary's job, tested
  // server-side against `/api/projects`
  // (src-server/runtime/__tests__/runtime-auth-boundary.test.ts); this proves
  // the live update and delete round trip itself.
  test('project update and delete round-trip through the live server', async ({
    authenticatedRequest,
  }) => {
    const projectName = `Request Auth Project ${Date.now()}`;
    const projectSlug = slugify(projectName);
    let deleted = false;
    const creation = await authenticatedRequest.post('/api/projects', {
      data: { name: projectName, slug: projectSlug },
    });
    expect(creation.ok()).toBe(true);

    try {
      const update = await authenticatedRequest.put(
        `/api/projects/${projectSlug}`,
        { data: { name: `${projectName} Updated` } },
      );
      expect(update.ok()).toBe(true);
      await expect(update.json()).resolves.toMatchObject({
        success: true,
        data: { name: `${projectName} Updated` },
      });

      const deletion = await authenticatedRequest.delete(
        `/api/projects/${projectSlug}`,
      );
      expect(deletion.ok()).toBe(true);
      await expect(deletion.json()).resolves.toMatchObject({ success: true });
      deleted = true;
    } finally {
      if (!deleted) {
        await authenticatedRequest.delete(`/api/projects/${projectSlug}`);
      }
    }
  });

  test('creating a project through the live UI lands on it', async ({
    page,
    authenticatedRequest,
  }) => {
    const browserHealth = await monitorBrowserHealth(page);
    const projectName = `Smoke Project ${Date.now()}`;
    const projectSlug = slugify(projectName);
    try {
      await page.goto('/projects/new');
      await page.getByRole('heading', { name: 'New Project' }).waitFor({
        timeout: 15_000,
      });
      await expect(
        page.getByRole('dialog', { name: 'Starting Station', exact: true }),
      ).toHaveCount(0);

      await page.locator('#new-project-name').fill(projectName);
      await page
        .getByRole('button', { name: 'Create project', exact: true })
        .click();

      await page.waitForURL(new RegExp(`/projects/${projectSlug}$`), {
        timeout: 10_000,
      });
      browserHealth.assertHealthy();
    } finally {
      // Cleanup only; the update and delete round trip is the test above.
      await authenticatedRequest.delete(`/api/projects/${projectSlug}`);
    }
  });

  test('agents CRUD through the live UI', async ({
    page,
    authenticatedRequest,
  }) => {
    // This journey provisions a real model connection before covering create,
    // save, reload, and delete. Keep the end-to-end journey bounded without
    // clipping the strict 10-second save-response budget below.
    test.setTimeout(90_000);
    const browserHealth = await monitorBrowserHealth(page);
    const agentName = `Smoke Agent ${Date.now()}`;
    const agentSlug = slugify(agentName);
    const updatedDescription = 'Updated through Playwright smoke coverage.';
    const updatedPrompt = 'You are a smoke-tested connected agent.';
    const connectionId = `smoke-ollama-${Date.now()}`;
    const ollama = await startOllamaFixture('station-smoke:latest');
    ollamaServer = ollama.server;
    const existingResponse = await authenticatedRequest.get(
      '/api/connections/models',
    );
    const existingBody = (await existingResponse.json()) as {
      data?: Array<{
        id: string;
        kind: 'model';
        type: string;
        name: string;
        config: Record<string, unknown>;
        capabilities: string[];
      }>;
    };
    for (const connection of existingBody.data ?? []) {
      const disabled = await authenticatedRequest.put(
        `/api/connections/${encodeURIComponent(connection.id)}`,
        { data: { ...connection, enabled: false } },
      );
      expect(disabled.ok()).toBe(true);
    }
    const modelConnection = await authenticatedRequest.post(
      '/api/connections',
      {
        data: {
          id: connectionId,
          kind: 'model',
          type: 'ollama',
          name: 'Smoke Ollama',
          enabled: true,
          capabilities: ['llm'],
          config: { baseUrl: ollama.origin },
          status: 'ready',
          prerequisites: [],
        },
      },
    );
    expect(modelConnection.ok()).toBe(true);

    await page.goto('/agents');
    await page
      .getByRole('button', { name: 'New agent', exact: true })
      .first()
      .click({ timeout: 15_000 });
    await page.waitForURL(/\/agents\/new$/, { timeout: 5_000 });
    const newAgent = page.getByRole('dialog', { name: 'New agent' });
    await openAgentCreationEngine(page, '');
    await newAgent
      .getByLabel('Provider', { exact: true })
      .selectOption(connectionId);
    await newAgent.getByLabel('Name', { exact: true }).fill(agentName);
    await newAgent
      .getByLabel('What should it do?')
      .fill('You are a helpful smoke test.');
    const create = createButton(page);
    await expect(create).toBeEnabled({ timeout: 15_000 });
    await create.click();

    // §4 appends `?created=1` on the hop into the new agent, so anchoring on
    // the slug's end never matches.
    await page.waitForURL(new RegExp(`/agents/${agentSlug}(\\?|$)`), {
      timeout: 10_000,
    });
    const saveButton = page.getByRole('button', { name: 'Save', exact: true });
    async function saveAgent() {
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'PUT' &&
            new URL(response.url()).pathname === `/agents/${agentSlug}`,
          { timeout: 10_000 },
        ),
        saveButton.click(),
      ]);
      expect(response.ok()).toBe(true);
      await expect(saveButton).toHaveCount(0, { timeout: 5_000 });
    }
    const advanced = page.getByRole('tab', { name: 'Advanced' });
    const instructions = page.getByRole('tab', { name: 'Instructions' });
    const instructionsField = page.getByRole('textbox', {
      name: 'Instructions',
      exact: true,
    });
    await advanced.click();
    await page.getByLabel('Description').fill(updatedDescription);
    await saveAgent();
    await instructions.click();
    await instructionsField.fill(updatedPrompt);
    await saveAgent();

    await page.reload();
    await expect(instructionsField).toHaveValue(updatedPrompt, {
      timeout: 15_000,
    });
    await advanced.click();
    await expect(page.getByLabel('Description')).toHaveValue(
      updatedDescription,
    );

    // §8 moved Delete out of the header row and behind More actions.
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const deleteDialog = page.getByRole('alertdialog', {
      name: 'Delete agent',
    });
    await expect(deleteDialog).toBeVisible();
    // `exact` matters: the dialog's own close button is "Close Delete agent".
    await deleteDialog
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await page.waitForURL('**/agents', { timeout: 10_000 });
    browserHealth.assertHealthy();
  });
});
