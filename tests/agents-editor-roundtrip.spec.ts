import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { expect } from '@playwright/test';
import {
  deleteAgent,
  readAgent,
  seedAgent,
  seedAgentEditorProvider,
  waitForSeededAgent,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  test,
} from './helpers/authenticated-request';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const SLUG = 'e2e-editor-cli';
const NAME = 'E2E Editor CLI';

async function seedCliAgent(request: AuthenticatedE2ERequest): Promise<void> {
  await deleteAgent(request, SLUG);
  await seedAgent(request, {
    slug: SLUG,
    name: NAME,
    prompt: 'You are the editor round-trip fixture.',
    description: 'Seeded description.',
    execution: { agentConnectionId: 'codex' },
  });
}

test.describe('Agent editor', () => {
  test.afterEach(async ({ authenticatedRequest }) => {
    await deleteAgent(authenticatedRequest, SLUG);
  });

  test('a CLI agent has no model-connection surface anywhere on its page', async ({
    page,
    authenticatedRequest,
  }) => {
    await seedCliAgent(authenticatedRequest);

    await page.goto(`/agents/${SLUG}/runs-on`);
    const engine = page.getByLabel('Engine', { exact: true });
    await expect(engine).toBeVisible({ timeout: 20_000 });
    await expect(engine).toHaveValue('codex');
    await expect(page.getByLabel('Provider', { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Add provider' }),
    ).toHaveCount(0);
  });

  test('a description edit round-trips through Save', async ({
    page,
    authenticatedRequest,
  }) => {
    await seedCliAgent(authenticatedRequest);
    const home = process.env.STATION_E2E_HOME;
    if (process.env.STATION_E2E_RUNNER !== '1' || !home || !isAbsolute(home)) {
      throw new Error(
        'Legacy Agent fixture requires the managed runner-owned Station home.',
      );
    }
    const agentPath = join(home, 'agents', SLUG, 'agent.json');
    const old = JSON.parse(readFileSync(agentPath, 'utf8'));
    const ui = { component: 'writer-pane', workflowShortcuts: ['review'] };
    const legacy = JSON.stringify(
      {
        ...old,
        streaming: { enableThinking: false },
        ui: {
          ...ui,
          quickPrompts: [{ id: 'hello', label: 'Hello', prompt: 'Hello.' }],
        },
      },
      null,
      2,
    );
    writeFileSync(agentPath, legacy, 'utf8');
    const edited = `Edited by the editor round-trip at ${Date.now()}.`;

    await page.goto(`/agents/${SLUG}/advanced`);
    const save = page.getByRole('button', { name: 'Save' });
    await expect(page.locator('#ae-description')).toBeVisible({
      timeout: 20_000,
    });
    expect(readFileSync(agentPath, 'utf8')).toBe(legacy);

    await page.locator('#ae-description').fill(edited);
    await expect(save).toBeVisible();
    const put = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === `/agents/${SLUG}`,
      { timeout: 20_000 },
    );
    await save.click();
    expect((await put).ok()).toBe(true);
    // A 200 is not the claim; leaving the pending state is part of it.
    await expect(page.getByRole('button', { name: /^Saving/ })).toHaveCount(0, {
      timeout: 10_000,
    });

    await page.reload();
    await expect(page.locator('#ae-description')).toHaveValue(edited, {
      timeout: 20_000,
    });
    expect((await readAgent(authenticatedRequest, SLUG)).description).toBe(
      edited,
    );
    const persisted = JSON.parse(readFileSync(agentPath, 'utf8'));
    expect(persisted).not.toHaveProperty('streaming');
    expect(persisted.ui).toEqual(ui);
    expect(persisted.execution.agentConnectionId).toBe(
      old.execution.agentConnectionId,
    );
  });
});

test.describe('Agent editor at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  let fixtureProvider:
    | Awaited<ReturnType<typeof seedAgentEditorProvider>>
    | undefined;

  test.afterEach(async ({ authenticatedRequest }) => {
    await deleteAgent(authenticatedRequest, SLUG);
    await fixtureProvider?.close();
    fixtureProvider = undefined;
  });

  test("on a phone the agent's sections are rows that push a page, with Duplicate and Chat pinned", async ({
    page,
    authenticatedRequest,
  }) => {
    fixtureProvider = await seedAgentEditorProvider(authenticatedRequest);
    await seedAgent(authenticatedRequest, {
      slug: SLUG,
      name: NAME,
      description: 'Seeded description.',
      execution: {
        modelConnectionId: fixtureProvider.modelConnectionId,
        modelId: fixtureProvider.modelId,
      },
    });
    await waitForSeededAgent(authenticatedRequest, SLUG);
    await page.goto(`/agents/${SLUG}`);
    const footer = page.locator('.detail-header__mobile-footer');
    const sections = page.locator('.agent-page .page-group__list');
    await expect(
      sections.getByRole('link', { name: 'Overview' }),
    ).toBeVisible();
    await expect(
      footer.getByRole('button', { name: 'Duplicate' }),
    ).toBeVisible();
    await expect(footer.getByRole('button', { name: 'Chat' })).toBeVisible();
    await sections.getByRole('link', { name: 'Advanced' }).click();
    await expect(page).toHaveURL(new RegExp(`/agents/${SLUG}/advanced$`));
    await expect(page.getByRole('link', { name: `‹ ${NAME}` })).toBeVisible();
    await expect(page.getByLabel('Agent ID')).toHaveValue(SLUG);

    const edited = 'Edited from the phone footer.';
    await page.getByLabel('Description').fill(edited);
    const save = footer.getByRole('button', { name: /Save(?: changes)?$/ });
    await expect(save).toBeVisible();
    const geometry = await save.boundingBox();
    expect(geometry).toBeTruthy();
    expect(geometry!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    await save.click();
    await expect
      .poll(
        async () => (await readAgent(authenticatedRequest, SLUG)).description,
      )
      .toBe(edited);
  });
});
