import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { expect } from '@playwright/test';
import {
  deleteAgent,
  readAgent,
  seedAgent,
  seedAgentEditorProvider,
  waitForAgentRemoved,
  waitForSeededAgent,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  test as authenticatedTest,
} from './helpers/authenticated-request';
import { backgroundPaint, contrastRatio } from './helpers/color-contrast';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const SLUG = 'e2e-editor-cli';
const NAME = 'E2E Editor CLI';
const ENGINE_ID = 'codex';
const ENGINE_NAME = 'Codex';

async function listsFixtureEngine(request: AuthenticatedE2ERequest) {
  const response = await request.get('/api/connections/agents');
  expect(response.ok()).toBe(true);
  const { data } = (await response.json()) as { data: Array<{ id: string }> };
  return data.some(({ id }) => id === ENGINE_ID);
}

const test = authenticatedTest.extend<{ cliAgent: string }>({
  cliAgent: async ({ authenticatedRequest }, use) => {
    const connection = `/api/connections/${ENGINE_ID}`;
    const alreadyListed = await listsFixtureEngine(authenticatedRequest);
    try {
      if (!alreadyListed) {
        const saved = await authenticatedRequest.put(connection, {
          data: {
            id: ENGINE_ID,
            kind: 'agent',
            type: 'codex',
            name: ENGINE_NAME,
            enabled: true,
            capabilities: ['agent-runtime'],
            config: {},
          },
        });
        expect(
          saved.ok(),
          `Registering Codex returned HTTP ${saved.status()}`,
        ).toBe(true);
        await expect
          .poll(() => listsFixtureEngine(authenticatedRequest))
          .toBe(true);
      }
      await seedAgent(authenticatedRequest, {
        slug: SLUG,
        name: NAME,
        prompt: 'You are the editor round-trip fixture.',
        description: 'Seeded description.',
        execution: { agentConnectionId: ENGINE_ID },
      });
      await waitForSeededAgent(authenticatedRequest, SLUG);
      await use(SLUG);
    } finally {
      await deleteAgent(authenticatedRequest, SLUG);
      await waitForAgentRemoved(authenticatedRequest, SLUG);
      if (!alreadyListed && (await listsFixtureEngine(authenticatedRequest))) {
        const removed = await authenticatedRequest.delete(connection);
        expect(
          removed.ok(),
          `Removing Codex returned HTTP ${removed.status()}`,
        ).toBe(true);
        await expect
          .poll(() => listsFixtureEngine(authenticatedRequest))
          .toBe(false);
      }
    }
  },
});

test.describe('Agent editor', () => {
  test('a CLI agent has no model-connection surface anywhere on its page', async ({
    page,
    cliAgent,
  }) => {
    await page.goto(`/agents/${cliAgent}/runs-on`);
    const engine = page.getByLabel('Engine', { exact: true });
    await expect(engine).toBeVisible({ timeout: 20_000 });
    await expect(engine).toHaveValue(ENGINE_ID);
    await expect(page.getByLabel('Provider', { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Add provider' }),
    ).toHaveCount(0);
  });

  test('a description edit round-trips through Save', async ({
    page,
    authenticatedRequest,
    cliAgent,
  }) => {
    const home = process.env.STATION_E2E_HOME;
    if (process.env.STATION_E2E_RUNNER !== '1' || !home || !isAbsolute(home)) {
      throw new Error(
        'Legacy Agent fixture requires the managed runner-owned Station home.',
      );
    }
    const agentPath = join(home, 'agents', cliAgent, 'agent.json');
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

    await page.goto(`/agents/${cliAgent}/advanced`);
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
        new URL(response.url()).pathname === `/agents/${cliAgent}`,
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
    expect((await readAgent(authenticatedRequest, cliAgent)).description).toBe(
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

test.describe('Existing shared model policy', () => {
  test.use({ hasTouch: true });
  test('an approval edit preserves a policy on an unsupported engine after reopening', async ({
    page,
    authenticatedRequest,
    cliAgent,
  }, testInfo) => {
    const sharedTurns = {
      version: 'station.agent-shared-turns/v1',
      mode: 'model-only',
      allowedModelIds: ['writer:latest', 'editor:7b', 'review:14b'],
    };
    const execution = { agentConnectionId: ENGINE_ID, sharedTurns };
    const seeded = await authenticatedRequest.put(`/agents/${cliAgent}`, {
      data: { execution },
    });
    expect(seeded.ok()).toBe(true);
    expect(
      (await readAgent(authenticatedRequest, cliAgent)).execution,
    ).toMatchObject(execution);
    await page.goto(`/agents/${cliAgent}/permissions`);
    const mode = page.getByRole('combobox', {
      name: 'Approval mode',
      exact: true,
    });
    await expect(mode).toBeVisible({ timeout: 20_000 });
    await mode.selectOption('ask');
    const save = page.getByRole('button', { name: /^Save(?: changes)?$/ });
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === `/agents/${cliAgent}`,
    );
    await save.click();
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await expect(mode).toHaveValue('ask');
    expect(
      (await readAgent(authenticatedRequest, cliAgent)).execution,
    ).toMatchObject({ ...execution, approvalMode: 'ask' });
    const preferences = '/api/me/preferences';
    const original = await authenticatedRequest.get(preferences);
    expect(original.ok()).toBe(true);
    const priorTheme = (await original.json()).data.values.theme;
    try {
      for (const theme of ['light', 'dark']) {
        const savedTheme = await authenticatedRequest.patch(preferences, {
          data: { theme },
        });
        expect(savedTheme.ok()).toBe(true);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 844 });
          await page.goto(`/agents/${cliAgent}/runs-on`);
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          const summary = page.getByRole('button', { name: 'View 3 models' });
          await expect(summary).toBeVisible({ timeout: 20_000 });
          if (width === 390) {
            expect(
              (await summary.boundingBox())?.height,
            ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
            await summary.tap();
          } else {
            await summary.focus();
            await expect(summary).toBeFocused();
            await page.keyboard.press('Enter');
          }
          await expect(
            page.getByRole('button', { name: 'Hide 3 models' }),
          ).toHaveAttribute('aria-expanded', 'true');
          for (const model of sharedTurns.allowedModelIds)
            await expect(page.getByText(model, { exact: true })).toBeVisible();
          await expect(
            page.getByText(
              "Shared requests aren't available on this Station. Engine and model locked.",
              { exact: true },
            ),
          ).toBeVisible();
          await expect(
            page.getByLabel('Engine', { exact: true }),
          ).toBeDisabled();
          // With no separate accounts this is plain text, not a control.
          const account = page.getByLabel('Account', { exact: true });
          await expect(account).toBeVisible();
          await expect(account.and(page.locator(':enabled'))).toHaveCount(0);
          // A CLI without an advertised catalog chooses its own model.
          // Either way the saved policy must leave no editable selector.
          const model = page.getByLabel('Model', { exact: true });
          await expect(
            model
              .and(page.locator(':disabled'))
              .or(page.getByText('Codex chooses its model.', { exact: true })),
          ).toBeVisible();
          await expect(model.and(page.locator(':enabled'))).toHaveCount(0);
          await expect(
            page
              .getByRole('heading', { level: 1 })
              .locator('[data-brand-key="codex"] svg'),
          ).toBeVisible();
          const hint = page.getByText(
            "No separate accounts yet. Add them on the engine's page in Customize › Engines.",
            { exact: true },
          );
          await expect(hint).toBeVisible();
          // Wallpaper is an image. Only an opaque backing makes the
          // shared contrast helper's background calculation meaningful.
          const panel = page
            .locator('[data-page-section]')
            .filter({ has: hint });
          expect((await backgroundPaint(panel)).alpha).toBe(1);
          expect(await contrastRatio(hint)).toBeGreaterThanOrEqual(4.5);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
          const name = `agent-shared-models-${width}-${theme}.png`;
          const evidence = process.env.STATION_AGENT_EDITOR_EVIDENCE_DIR;
          if (evidence && !isAbsolute(evidence))
            throw new Error('Use an absolute Agent editor evidence directory.');
          await page.screenshot({ path: testInfo.outputPath(name) });
          if (evidence) {
            mkdirSync(evidence, { recursive: true });
            cpSync(testInfo.outputPath(name), join(evidence, name));
          }
        }
      }
      const longest = 'a'.repeat(512);
      const changed = await authenticatedRequest.put(`/agents/${cliAgent}`, {
        data: {
          execution: {
            ...execution,
            sharedTurns: { ...sharedTurns, allowedModelIds: [longest] },
          },
        },
      });
      expect(changed.ok()).toBe(true);
      await page.reload();
      await page.getByRole('button', { name: 'View 1 model' }).tap();
      const list = page.getByRole('list').filter({ hasText: longest });
      await expect(list).toBeVisible();
      expect(
        await list.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    } finally {
      const restore = await authenticatedRequest.patch(preferences, {
        data: { theme: priorTheme ?? null },
      });
      expect(restore.ok()).toBe(true);
    }
  });
});

test.describe('Agent editor at 390x844', () => {
  const slug = 'e2e-editor-phone';
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  let fixtureProvider:
    | Awaited<ReturnType<typeof seedAgentEditorProvider>>
    | undefined;

  test.afterEach(async ({ authenticatedRequest }) => {
    try {
      await deleteAgent(authenticatedRequest, slug);
      await waitForAgentRemoved(authenticatedRequest, slug);
    } finally {
      await fixtureProvider?.close();
      fixtureProvider = undefined;
    }
  });

  test("on a phone the agent's sections are rows that push a page, with Duplicate and Chat pinned", async ({
    page,
    authenticatedRequest,
  }) => {
    fixtureProvider = await seedAgentEditorProvider(authenticatedRequest);
    await seedAgent(authenticatedRequest, {
      slug,
      name: NAME,
      description: 'Seeded description.',
      execution: {
        modelConnectionId: fixtureProvider.modelConnectionId,
        modelId: fixtureProvider.modelId,
      },
    });
    await waitForSeededAgent(authenticatedRequest, slug);
    await page.goto(`/agents/${slug}`);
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
    await expect(page).toHaveURL(new RegExp(`/agents/${slug}/advanced$`));
    await expect(page.getByRole('link', { name: `‹ ${NAME}` })).toBeVisible();
    const agentId = page.getByLabel('Agent ID');
    await expect(agentId).toHaveValue(slug);

    const edited = 'Edited from the phone footer.';
    await page.getByLabel('Description').fill(edited);
    await agentId.scrollIntoViewIfNeeded();
    const save = footer.getByRole('button', { name: /Save(?: changes)?$/ });
    await expect(save).toBeVisible();
    await expect(
      footer.getByRole('button', { name: 'More agent actions' }),
    ).toHaveCount(0);
    await expect(footer.getByRole('button', { name: 'Discard' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /Save(?: changes)?$/ }),
    ).toHaveCount(1);
    await expect(save).toBeInViewport({ ratio: 1 });
    const geometry = await save.boundingBox();
    expect(geometry).toBeTruthy();
    expect(geometry!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    await save.click();
    await expect
      .poll(
        async () => (await readAgent(authenticatedRequest, slug)).description,
      )
      .toBe(edited);
  });
});
