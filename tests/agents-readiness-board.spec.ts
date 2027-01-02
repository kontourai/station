import {
  agentRow,
  agentRowStatus,
  deleteAgent,
  readAgent,
  readAgentCatalog,
  seedAgent,
  seedAgentEditorProvider,
  testWithReadyEngine,
  waitForAgentRemoved,
  waitForAgentsRail,
  waitForSeededAgent,
} from './helpers/agents-journey';
import { expect, test } from './helpers/authenticated-request';

const slug = 'e2e-readiness-broken';
const name = 'E2E Readiness Broken';

test.beforeEach(async ({ authenticatedRequest }) => {
  await deleteAgent(authenticatedRequest, slug);
  await waitForAgentRemoved(authenticatedRequest, slug);
  await seedAgent(authenticatedRequest, {
    slug,
    name,
    execution: { agentConnectionId: 'e2e-nonexistent-engine' },
  });
  await waitForSeededAgent(authenticatedRequest, slug);
});

test.afterEach(async ({ authenticatedRequest }) => {
  await deleteAgent(authenticatedRequest, slug);
  await waitForAgentRemoved(authenticatedRequest, slug);
});

test('the authored row shows why the agent cannot start and opens its page', async ({
  page,
  authenticatedRequest,
}) => {
  const record = (await readAgentCatalog(authenticatedRequest)).find(
    (agent) => agent.slug === slug,
  );
  expect(record?.available).toBe(false);
  expect(record?.unavailableReason).toBeTruthy();

  await page.goto('/agents');
  await waitForAgentsRail(page);
  const groups = page.locator('.agents-list h2');
  await expect(groups.first()).toHaveText('Your agents');
  await expect(groups.last()).toHaveText('Ready-made');
  await expect(agentRowStatus(page, name)).toHaveText("Can't start");
  await expect(agentRow(page, name)).toContainText(record!.unavailableReason!);
  await agentRow(page, name).getByRole('link', { name }).click();
  await expect(page).toHaveURL(/\/agents\/e2e-readiness-broken$/);
  await expect(
    page.getByText(record!.unavailableReason!, { exact: false }).first(),
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    "Can't start",
  );
  await expect(
    page.getByRole('button', { name: 'Chat', exact: true }),
  ).toHaveCount(0);
});

testWithReadyEngine(
  'an authored Agent can switch to an ACP engine and back while its generated Agent stays locked',
  async ({ page, authenticatedRequest, readyEngine }) => {
    const author = 'e2e-switch-engine';
    const prompt = 'Keep these instructions across engine changes.';
    const engine = page.getByLabel('Engine', { exact: true });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const provider = await seedAgentEditorProvider(authenticatedRequest);
    try {
      await page.goto(`/agents/${readyEngine.id}/runs-on`);
      await expect(engine).toHaveValue(readyEngine.id);
      await expect(engine).toBeDisabled();
      await expect(
        page.getByText(/managed by its engine connection/),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Rename agent' }),
      ).toHaveCount(0);

      await seedAgent(authenticatedRequest, {
        slug: author,
        name: 'Switch engines',
        prompt,
        execution: {
          modelConnectionId: provider.modelConnectionId,
          modelId: provider.modelId,
        },
      });
      await waitForSeededAgent(authenticatedRequest, author);
      await page.goto(`/agents/${author}/runs-on`);
      for (const id of [readyEngine.id, '']) {
        await expect(engine).toBeEnabled();
        await engine.selectOption(id);
        if (!id)
          await page
            .getByLabel('Provider', { exact: true })
            .selectOption(provider.modelConnectionId);
        const written = page.waitForResponse(
          (response) =>
            response.request().method() === 'PUT' &&
            new URL(response.url()).pathname === `/agents/${author}`,
        );
        await save.click();
        expect((await written).ok()).toBe(true);
        await expect(save).toHaveCount(0);
        await page.reload();
        await expect(engine).toHaveValue(id);
        await expect(engine).toBeEnabled();
        const persisted = await readAgent(authenticatedRequest, author);
        expect(persisted.execution?.agentConnectionId ?? '').toBe(id);
        expect(persisted.prompt).toBe(prompt);
      }
    } finally {
      try {
        await deleteAgent(authenticatedRequest, author);
        await waitForAgentRemoved(authenticatedRequest, author);
      } finally {
        await provider.close();
      }
    }
  },
);

testWithReadyEngine(
  'an authored Ready Agent opens a draft with that Agent selected',
  async ({ page, authenticatedRequest, readyEngine }) => {
    const readySlug = 'e2e-readiness-authored';
    const readyName = 'E2E Readiness Authored';
    await deleteAgent(authenticatedRequest, readySlug);
    await waitForAgentRemoved(authenticatedRequest, readySlug);
    try {
      await seedAgent(authenticatedRequest, {
        slug: readySlug,
        name: readyName,
        execution: { agentConnectionId: readyEngine.id },
      });
      await waitForSeededAgent(authenticatedRequest, readySlug);
      const runnable = (await readAgentCatalog(authenticatedRequest)).find(
        (agent) => agent.slug === readySlug,
      );
      if (!runnable) throw new Error('Fixture Agent is missing');
      expect(runnable.available).not.toBe(false);

      await page.goto('/agents');
      await waitForAgentsRail(page);

      await expect(agentRowStatus(page, readyName)).toHaveText('Ready');
      await agentRow(page, readyName)
        .getByRole('link', { name: readyName, exact: true })
        .click();
      await page.getByRole('button', { name: 'Chat', exact: true }).click();

      const draft = page.getByRole('region', { name: 'New chat', exact: true });
      const composer = draft.getByRole('form', { name: 'Start work' });
      await expect(
        composer.getByRole('textbox', {
          name: 'What would you like done?',
          exact: true,
        }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(
        composer.getByRole('button', {
          name: `${readyName}; Default`,
          exact: true,
        }),
      ).toBeVisible();
    } finally {
      await deleteAgent(authenticatedRequest, readySlug);
      await waitForAgentRemoved(authenticatedRequest, readySlug);
    }
  },
);

for (const inventory of ['missing', 'failed'] as const) {
  testWithReadyEngine(
    `a ready Agent waits for a ${inventory} engine read and opens the right chat after Retry`,
    async ({ page, authenticatedRequest, readyEngine }) => {
      const id = 'e2e-recover-engine';
      const label = 'Recover engine';
      let recovered = false;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reads = 0;
      try {
        await seedAgent(authenticatedRequest, {
          slug: id,
          name: label,
          execution: { agentConnectionId: readyEngine.id },
        });
        await waitForSeededAgent(authenticatedRequest, id);
        // Hold the inventory only. Both the authored Agent and the engine
        // behind it are real and stay available throughout the interruption.
        await page.route('**/api/connections/agents', async (route) => {
          if (recovered) return route.continue();
          reads++;
          await pending;
          if (inventory === 'failed')
            return route.fulfill({
              status: 503,
              json: { success: false, error: 'Engine inventory unavailable' },
            });
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          const result = await response.json();
          const data = result.data.filter(
            (row: { id: string }) => row.id !== readyEngine.id,
          );
          expect(data).toHaveLength(result.data.length - 1);
          return route.fulfill({ response, json: { ...result, data } });
        });
        await page.goto(`/agents/${id}`);
        const chat = page.getByRole('button', { name: 'Chat', exact: true });
        await expect.poll(() => reads).toBeGreaterThan(0);
        await expect(page.getByRole('heading', { level: 1 })).toContainText(
          'Readiness unknown',
        );
        await expect(chat).toHaveCount(0);
        release();
        await expect(
          page.getByText(
            inventory === 'missing'
              ? "This agent's engine isn't listed."
              : "Couldn't check the engine connection.",
            { exact: true },
          ),
        ).toBeVisible({ timeout: 20000 });
        await expect(chat).toHaveCount(0);
        recovered = true;
        await page
          .locator('.agent-inline-editor')
          .getByRole('button', { name: 'Retry', exact: true })
          .click();
        await expect(page.getByRole('heading', { level: 1 })).toContainText(
          'Ready',
        );
        await chat.click();
        const draft = page.getByRole('form', { name: 'Start work' });
        await expect(
          draft.getByRole('button', { name: `${label}; Default`, exact: true }),
        ).toBeVisible();
        await expect(
          draft.getByRole('textbox', { name: 'What would you like done?' }),
        ).toBeEditable();
      } finally {
        release();
        await deleteAgent(authenticatedRequest, id);
        await waitForAgentRemoved(authenticatedRequest, id);
      }
    },
  );
}

test.describe('Agents list at 390px', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test('the authored Agent link remains reachable above an open empty chat dock', async ({
    page,
  }) => {
    await page.goto('/agents?dock=open');
    await waitForAgentsRail(page);
    await expect(
      page.getByRole('dialog', { name: 'Starting Station', exact: true }),
    ).toBeHidden();
    const dock = page.locator('#chat-dock');
    await expect(dock).toBeVisible();
    const expanded = await dock.boundingBox();
    expect(expanded!.height).toBeGreaterThan(200);
    const action = agentRow(page, name).getByRole('link', {
      name,
      exact: true,
    });
    // Exercise the reader's scroll path, rather than CDP's nearest-edge
    // alignment, which can leave a fractional border at the clipping edge.
    const list = await page.locator('.agents-list').first().boundingBox();
    await page.mouse.move(
      list!.x + list!.width / 2,
      list!.y + list!.height / 2,
    );
    // To the end of the list first, then back or on in small steps, as a
    // reader does: rows below this one can carry it behind the top bar.
    await page.mouse.wheel(0, 2000);
    // wheel() returns before Chromium applies the scroll. The row can
    // still be clear of the toolbar at its original position.
    const scrollport = page.locator('.content-view');
    await expect
      .poll(() =>
        scrollport.evaluate(
          (view) => view.scrollHeight - view.clientHeight - view.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    const topBar = page.locator('.app-toolbar');
    await expect(async () => {
      const row = (await action.boundingBox())!;
      const bar = (await topBar.boundingBox())!;
      const dockTop = (await dock.boundingBox())!.y;
      const above = row.y < bar.y + bar.height;
      const below = row.y + row.height > dockTop;
      if (above || below) await page.mouse.wheel(0, above ? -60 : 60);
      expect({ above, below }).toEqual({ above: false, below: false });
    }).toPass({ intervals: [100], timeout: 10_000 });
    // The whole name is on screen between the top bar and the dock.
    const box = (await action.boundingBox())!;
    const bar = (await topBar.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(box.y + box.height).toBeLessThanOrEqual(
      (await dock.boundingBox())!.y,
    );
    expect(
      await action.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        return hit === element || element.contains(hit);
      }),
    ).toBe(true);
    await page
      .getByRole('button', { name: 'Collapse chat', exact: true })
      .click();
    await expect
      .poll(async () => (await dock.boundingBox())!.height)
      .toBeLessThan(expanded!.height / 2);
  });

  test('on a phone the list shows Customize back, New beside the title and one Runs on line', async ({
    page,
  }) => {
    await page.goto('/agents');
    await waitForAgentsRail(page);

    const title = page.getByRole('heading', { level: 1, name: 'Agents' });
    const add = page.getByRole('button', { name: 'New agent' }).first();
    await expect(
      page.getByRole('link', { name: 'Customize', exact: true }).first(),
    ).toBeVisible();
    await expect(add).toHaveText('New');
    const [titleBox, addBox] = await Promise.all([
      title.boundingBox(),
      add.boundingBox(),
    ]);
    expect(titleBox).toBeTruthy();
    expect(addBox).toBeTruthy();
    expect(addBox!.x).toBeGreaterThan(titleBox!.x);
    expect(addBox!.y).toBeLessThan(titleBox!.y + titleBox!.height);
    expect(addBox!.y + addBox!.height).toBeGreaterThan(titleBox!.y);

    const runsOn = agentRow(page, name).locator('.agents-list__runs-on');
    await expect(runsOn).toBeVisible();
    const engine = runsOn.getByText('Engine unavailable', { exact: true });
    expect(
      await engine.evaluate((element) => {
        const text = [...element.childNodes].find(
          (node) =>
            node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        );
        if (!text) throw new Error('Missing engine label');
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});
