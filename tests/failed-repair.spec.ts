import {
  DOCKER_REPAIRS_ON_WINDOWS,
  type IsolatedRepairStop,
} from '@kontourai/station-contracts/isolated-repair';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { test } from './helpers/authenticated-request';

/**
 * What a person sees of a repair that cannot work or did not. The Station is
 * the suite's own; only two of its answers are altered on their way to the
 * page, because they need a Windows computer and a repair that failed: the
 * preview's `unavailable`, and a Task's status with its `repairStop`. That
 * Station writes both is proven by its server tests.
 */
const PREVIEW = 'isolated-github-repairs';
const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'computer', width: 1440, height: 900 },
] as const;

async function fitsAndPhotograph(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
    'the page scrolls sideways',
  ).toBeLessThanOrEqual(0);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.screenshot({
      path: testInfo.outputPath(`${name}-${colorScheme}.png`),
    });
  }
}

for (const size of SIZES)
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    let project: string | undefined;
    // The Station is shared with other specs.
    test.afterEach(async ({ authenticatedRequest }) => {
      if (project)
        await authenticatedRequest.delete(`/api/projects/${project}`);
      project = undefined;
    });

    test('a preview that cannot work here says why at its switch', async ({
      page,
    }, testInfo) => {
      await page.route('**/api/feature-previews', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({
          response,
          json: {
            ...body,
            data: body.data.map((preview: { id: string }) =>
              preview.id === PREVIEW
                ? { ...preview, unavailable: DOCKER_REPAIRS_ON_WINDOWS }
                : preview,
            ),
          },
        });
      });
      await page.goto('/settings?view=feature-previews');
      const control = page.getByRole('switch', {
        name: 'Enable Isolated GitHub repairs',
      });
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeDisabled();
      await expect(control).toHaveAccessibleDescription(
        DOCKER_REPAIRS_ON_WINDOWS,
      );
      const sentence = page.getByText(DOCKER_REPAIRS_ON_WINDOWS);
      await expect(sentence).toHaveCount(1);
      const [text, toggle] = await Promise.all([
        sentence.boundingBox(),
        control.boundingBox(),
      ]);
      // At its switch: one row, neither over nor under the other.
      expect(text!.y).toBeLessThan(toggle!.y + 120);
      expect(text!.x + text!.width).toBeLessThanOrEqual(toggle!.x + 1);
      await fitsAndPhotograph(page, testInfo, `repair-switch-${size.name}`);
    });

    test('a stopped repair says why on its Task', async ({
      page,
      authenticatedRequest,
    }, testInfo) => {
      const slug = `failed-repair-${size.name}`;
      expect(
        (
          await authenticatedRequest.post('/api/projects', {
            data: { name: 'Website', slug },
          })
        ).ok(),
      ).toBe(true);
      const created = await authenticatedRequest.post('/api/tasks', {
        data: { projectId: slug, title: 'Review isolated GitHub repair' },
      });
      expect(created.ok()).toBe(true);
      const taskId: string = (await created.json()).data.id;
      project = slug;
      const stop: IsolatedRepairStop = {
        ran: false,
        reason: 'docker',
        detail:
          'Cannot connect to the Docker daemon at … Is the docker daemon running?',
        at: new Date().toISOString(),
      };
      await page.route(`**/api/tasks/${taskId}/graph`, async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        Object.assign(body.data.task, { status: 'blocked', repairStop: stop });
        await route.fulfill({ response, json: body });
      });
      await page.goto(`/tasks/${taskId}`);
      const why = page.getByRole('region', { name: "Repair didn't start" });
      await expect(why).toContainText(
        "Station couldn't use Docker. No model ran and nothing was spent.",
      );
      await expect(why).toContainText(
        'Start Docker. The next failure starts a new repair.',
      );
      await expect(why.getByText(/docker daemon running/)).toBeHidden();
      await why.getByText('Details').click();
      await expect(why.getByText(/docker daemon running/)).toBeVisible();
      await fitsAndPhotograph(page, testInfo, `repair-task-${size.name}`);
    });
  });
