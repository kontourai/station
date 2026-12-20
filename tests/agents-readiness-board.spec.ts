import {
  agentRow,
  agentRowStatus,
  deleteAgent,
  readAgentCatalog,
  seedAgent,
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
    await page.mouse.wheel(0, 2000);
    await expect
      .poll(async () => {
        const row = await action.boundingBox();
        const dock = await page.locator('#chat-dock').boundingBox();
        return row!.y + row!.height <= dock!.y;
      })
      .toBe(true);
    const box = await action.boundingBox();
    const dockBox = await dock.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(dockBox!.y);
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
    expect(
      await runsOn.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.whiteSpace, style.textOverflow];
      }),
    ).toEqual(['nowrap', 'ellipsis']);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});
