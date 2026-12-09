import {
  agentRow,
  agentRowStatus,
  deleteAgent,
  readAgentCatalog,
  seedAgent,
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
});

test.describe('Agents list at 390px', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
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
