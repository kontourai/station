import { DOCKER_REPAIRS_ON_WINDOWS } from '@kontourai/station-contracts/isolated-repair';
import { expect, type Page } from '@playwright/test';
import { test } from './helpers/authenticated-request';
import {
  repairOfTaskStopped,
  repairsCannotWorkHere,
} from './helpers/repair-stops';

/**
 * What a person sees of a repair that cannot work or did not, on the suite's own
 * Station (`repair-stops.ts` says what is altered). The Gallery has the pictures.
 */
const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'computer', width: 1440, height: 900 },
] as const;

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
    'the page scrolls sideways',
  ).toBeLessThanOrEqual(0);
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

    test('a repair that cannot work here says why at its switch', async ({
      page,
    }) => {
      await repairsCannotWorkHere(page);
      await page.goto(
        '/settings?view=agent-runs&highlight=isolated-github-repairs',
      );
      const control = page.getByRole('switch', {
        name: 'Isolated GitHub repairs',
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
      await expectNoSidewaysScroll(page);
    });

    test('a stopped repair says why on its Task', async ({
      page,
      authenticatedRequest,
    }) => {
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
      await repairOfTaskStopped(page, taskId);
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
      await expectNoSidewaysScroll(page);
    });
  });
