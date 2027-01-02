import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mergeTests } from '@playwright/test';
import { layoutOwnerDirectory } from '../src-server/domain/layout-owner-storage';
import {
  test as authenticatedTest,
  expect,
} from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { test as fixtureTest } from './helpers/fixture-audit';

const test = mergeTests(authenticatedTest, fixtureTest);
const API = resolveE2EApiBase();

test('saved layout links retain tab selection and fall back when switching views', async ({
  page,
  authenticatedRequest,
}) => {
  const suffix = Date.now();
  const first = `legacy-a-${suffix}`;
  const second = `legacy-b-${suffix}`;
  for (const [slug, name, tabs] of [
    [
      first,
      'Legacy A',
      [
        { id: 'a1', label: 'First pane', component: 'standard' },
        { id: 'a2', label: 'Second pane', component: 'standard' },
      ],
    ],
    [
      second,
      'Legacy B',
      [{ id: 'b1', label: 'Only pane', component: 'standard' }],
    ],
  ] as const) {
    const created = await authenticatedRequest.post(`${API}/api/me/layouts`, {
      data: { slug, name, config: { tabs } },
    });
    expect(created.status()).toBe(201);
  }
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/boards/${first}`);
    await expect(
      page.getByRole('dialog', { name: 'Starting Station', exact: true }),
    ).toBeHidden();
    await page
      .getByRole('button', { name: 'Second pane', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Second pane', exact: true }),
    ).toHaveClass(/workspace-tabs__tab--active/);
    await expect(
      page.getByRole('button', { name: 'Build dashboard' }),
    ).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: 'Legacy B', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Only pane', exact: true }),
    ).toHaveClass(/workspace-tabs__tab--active/);
  } finally {
    for (const slug of [first, second])
      expect(
        (
          await authenticatedRequest.delete(`${API}/api/me/layouts/${slug}`)
        ).status(),
      ).toBe(200);
  }
});

for (const width of [390, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`Apps library edits, launches and deletes a saved view at ${width}px in ${colorScheme}`, async ({
      page,
      authenticatedRequest,
    }, testInfo) => {
      const name = `Release desk ${width} ${colorScheme} ${Date.now()}`;
      const catalogResponse = await authenticatedRequest.get(
        `${API}/api/feature-previews`,
      );
      expect(catalogResponse.ok()).toBe(true);
      const catalog = await catalogResponse.json();
      const preview = catalog.data.find(
        (entry: { id: string }) => entry.id === 'apps-library',
      );
      expect(preview).toBeDefined();
      let slug: string | undefined;
      let returnSlug: string | undefined;
      const openLibrary = async () => {
        if (width === 390)
          await page
            .getByRole('button', { name: 'Toggle menu', exact: true })
            .click();
        await page
          .getByRole('button', { name: 'Your apps', exact: true })
          .click();
        await expect(
          page.getByRole('dialog', { name: 'Apps', exact: true }),
        ).toBeVisible();
      };
      try {
        expect(
          (
            await authenticatedRequest.put(
              `${API}/api/feature-previews/apps-library`,
              {
                data: { enabled: true },
              },
            )
          ).ok(),
        ).toBe(true);
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme });
        await page.goto('/');
        await openLibrary();
        const library = page.getByRole('dialog', { name: 'Apps', exact: true });
        await expect(
          library.getByRole('button', { name: 'New Board' }),
        ).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(library).toBeHidden();
        await expect(
          page.getByRole('button', { name: 'Your apps', exact: true }),
        ).toBeFocused();
        slug = `review-${width}-${colorScheme}-${Date.now()}`;
        const created = await authenticatedRequest.post(
          `${API}/api/me/layouts`,
          {
            data: {
              slug,
              name,
              icon: '🌿',
              description: 'Release decisions and useful links.',
            },
          },
        );
        expect(created.status()).toBe(201);
        await page.reload();
        await openLibrary();
        const search = library.getByLabel('Search apps');
        if (width === 390) {
          expect(
            await search.evaluate((el) =>
              parseFloat(getComputedStyle(el).fontSize),
            ),
          ).toBeGreaterThanOrEqual(16);
        }
        await search.fill(name);
        let launch = library.getByRole('button', {
          name: `${name} Personal view Release decisions and useful links.`,
          exact: true,
        });
        await expect(launch).toContainText(
          'Release decisions and useful links.',
        );
        await expect(launch).toContainText('🌿');
        const box = await launch.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        await page.screenshot({
          path: testInfo.outputPath('apps-library-populated.png'),
          fullPage: true,
        });
        await library
          .getByRole('button', { name: `Edit ${name} details`, exact: true })
          .click();
        const edit = page.getByRole('dialog', {
          name: 'Edit app details',
          exact: true,
        });
        await edit
          .getByRole('textbox', { name: 'Description', exact: true })
          .fill('Release watch, ready to open.');
        if (width === 1440 && colorScheme === 'light') {
          await page.setViewportSize({ width: 390, height: 900 });
          await expect(
            edit.getByRole('textbox', { name: 'Description', exact: true }),
          ).toHaveValue('Release watch, ready to open.');
          await page.setViewportSize({ width, height: 900 });
          await expect(
            edit.getByRole('textbox', { name: 'Description', exact: true }),
          ).toHaveValue('Release watch, ready to open.');
        }
        await edit
          .getByRole('button', { name: 'Save details', exact: true })
          .click();
        launch = library.getByRole('button', {
          name: `${name} Personal view Release watch, ready to open.`,
          exact: true,
        });
        await expect(launch).toContainText('Release watch, ready to open.');
        await launch.click();
        await expect(page).toHaveURL(new RegExp(`/boards/${slug}$`));
        await page.goto(`/boards/${slug}${width === 390 ? '/' : ''}`);
        await expect(
          page.getByText('This view has no saved content or tabs.'),
        ).toBeVisible();
        await openLibrary();
        await search.fill(name);
        await expect(
          library.getByRole('button', {
            name: `${name} Personal view Release watch, ready to open.`,
            exact: true,
          }),
        ).toContainText('Release watch, ready to open.');
        await library
          .getByRole('button', { name: `Delete ${name}`, exact: true })
          .click();
        const confirm = page.getByRole('alertdialog', {
          name: 'Delete view?',
          exact: true,
        });
        await confirm
          .getByRole('button', { name: 'Cancel', exact: true })
          .click();
        await expect(
          library.getByRole('button', {
            name: `${name} Personal view Release watch, ready to open.`,
            exact: true,
          }),
        ).toBeVisible();
        await library
          .getByRole('button', { name: `Delete ${name}`, exact: true })
          .click();
        const deletion = page.waitForResponse(
          (response) =>
            response.request().method() === 'DELETE' &&
            new URL(response.url()).pathname === `/api/me/layouts/${slug}`,
        );
        await confirm
          .getByRole('button', { name: 'Delete view', exact: true })
          .click();
        expect((await deletion).status()).toBe(200);
        await expect(page).toHaveURL((url) => url.pathname === '/');
        await expect(
          library.getByRole('button', {
            name: `${name} Personal view Release watch, ready to open.`,
            exact: true,
          }),
        ).toHaveCount(0);
        expect(
          (
            await authenticatedRequest.get(`${API}/api/me/layouts/${slug}`)
          ).status(),
        ).toBe(404);
        slug = undefined;

        const raceSlug = `response-race-${width}-${colorScheme}-${Date.now()}`;
        const raceName = `Response race ${width} ${colorScheme}`;
        returnSlug = `response-return-${width}-${colorScheme}-${Date.now()}`;
        expect(
          (
            await authenticatedRequest.post(`${API}/api/me/layouts`, {
              data: { slug: returnSlug, name: 'Return destination' },
            })
          ).status(),
        ).toBe(201);
        slug = raceSlug;
        expect(
          (
            await authenticatedRequest.post(`${API}/api/me/layouts`, {
              data: { slug: raceSlug, name: raceName },
            })
          ).status(),
        ).toBe(201);
        await page.goto(`/boards/${returnSlug}`);
        await expect(page).toHaveURL(new RegExp(`/boards/${returnSlug}$`));
        await openLibrary();
        await library
          .getByRole('button', {
            name: `${raceName} Personal view`,
            exact: true,
          })
          .click();
        await expect(page).toHaveURL(new RegExp(`/boards/${raceSlug}$`));
        await openLibrary();
        await library
          .getByRole('button', { name: `Delete ${raceName}`, exact: true })
          .click();
        let release!: () => void;
        let responseStatus: number | undefined;
        const deliverResponse = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(`**/api/me/layouts/${raceSlug}`, async (route) => {
          if (route.request().method() !== 'DELETE') {
            await route.continue();
            return;
          }
          const response = await route.fetch();
          const body = await response.body();
          responseStatus = response.status();
          await deliverResponse;
          await route.fulfill({ response, body });
        });
        try {
          await confirm
            .getByRole('button', { name: 'Delete view', exact: true })
            .click();
          await expect.poll(() => responseStatus).toBe(200);
          expect(
            (
              await authenticatedRequest.get(
                `${API}/api/me/layouts/${raceSlug}`,
              )
            ).status(),
          ).toBe(404);
          await page.goBack();
          await expect(page).toHaveURL(new RegExp(`/boards/${returnSlug}$`));
          release();
          await expect(confirm).toBeHidden();
          await expect(library).toBeVisible();
          await expect(page).toHaveURL(new RegExp(`/boards/${returnSlug}$`));
          await expect(
            library.getByRole('button', {
              name: `${raceName} Personal view`,
              exact: true,
            }),
          ).toHaveCount(0);
          expect(
            (
              await authenticatedRequest.get(
                `${API}/api/me/layouts/${returnSlug}`,
              )
            ).status(),
          ).toBe(200);
          slug = undefined;
        } finally {
          release();
          await page.unrouteAll({ behavior: 'wait' });
        }
      } finally {
        if (slug) {
          const cleanup = await authenticatedRequest.delete(
            `${API}/api/me/layouts/${slug}`,
          );
          expect([200, 404]).toContain(cleanup.status());
        }
        if (returnSlug) {
          const cleanup = await authenticatedRequest.delete(
            `${API}/api/me/layouts/${returnSlug}`,
          );
          expect([200, 404]).toContain(cleanup.status());
        }
        expect(
          (
            await authenticatedRequest.put(
              `${API}/api/feature-previews/apps-library`,
              {
                data: { enabled: preview.enabled },
              },
            )
          ).ok(),
        ).toBe(true);
      }
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`inspects saved content and an unpublished proposal in ${colorScheme}`, async ({
    page,
    authenticatedRequest,
  }, testInfo) => {
    const slug = `inspect-${colorScheme}-${Date.now()}`;
    const previews = await authenticatedRequest.get(
      `${API}/api/feature-previews`,
    );
    expect(previews.status()).toBe(200);
    const preview = (await previews.json()).data.find(
      (item: { id: string }) => item.id === 'apps-library',
    );
    expect(preview).toBeDefined();
    const toggle = async (enabled: boolean) => {
      const response = await authenticatedRequest.put(
        `${API}/api/feature-previews/apps-library`,
        { data: { enabled } },
      );
      expect(response.ok()).toBe(true);
    };
    const address = `${API}/api/me/layouts/${slug}`;
    const home = process.env.STATION_E2E_HOME;
    if (!home) throw new Error('Requires the managed temporary Station home');
    const preferences = `${API}/api/me/preferences`;
    const initial = await authenticatedRequest.get(preferences);
    expect(initial.ok()).toBe(true);
    const priorTheme = (await initial.json()).data.values.theme;
    const definition = {
      version: 1,
      name: slug,
      description: '',
      sections: [
        {
          id: 'note',
          kind: 'note',
          width: 'full',
          title: 'Release',
          body: 'Keep the rollback checklist',
        },
      ],
    };
    const proposal = {
      ...definition,
      sections: [
        {
          ...definition.sections[0],
          body: 'Review the launch links privately',
        },
      ],
    };
    const create = await authenticatedRequest.post(`${API}/api/me/layouts`, {
      data: { slug, name: slug },
    });
    expect(create.status()).toBe(201);
    try {
      await toggle(true);
      // Supply the retired fields only on the owner-scoped file this test just created.
      const { data: layout } = await create.json();
      expect(layout.owner.kind).toBe('principal');
      const file = join(
        layoutOwnerDirectory(home, layout.owner),
        `${slug}.json`,
      );
      const original = JSON.parse(await readFile(file, 'utf8'));
      expect(original.id).toBe(layout.id);
      const before = {
        ...original,
        config: { dashboard: definition, dashboardProposal: proposal },
      };
      await writeFile(file, JSON.stringify(before));
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/appearance');
      const mode = page
        .getByRole('radiogroup', { name: 'Mode', exact: true })
        .getByText(colorScheme === 'light' ? 'Light' : 'Dark', { exact: true });
      await expect(mode).toBeVisible();
      if (priorTheme !== colorScheme) {
        const change = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/me/preferences' &&
            response.request().method() === 'PATCH' &&
            response.request().postDataJSON()?.theme === colorScheme,
        );
        await mode.click();
        expect(await (await change).json()).toMatchObject({
          success: true,
          data: { values: { theme: colorScheme } },
        });
      }
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute(
        'data-theme',
        colorScheme,
      );
      await page
        .getByRole('button', { name: 'Your apps', exact: true })
        .click();
      await page
        .getByRole('button', { name: `Edit ${slug} details`, exact: true })
        .click();
      const inspect = page.getByRole('button', {
        name: 'Inspect saved content',
      });
      await expect(inspect).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`details-${colorScheme}.png`),
        animations: 'disabled',
      });
      await inspect.focus();
      await page.keyboard.press('Enter');
      await expect(inspect).toBeFocused();
      const saved = page.getByRole('textbox', { name: 'Saved dashboard' });
      const draft = page.getByRole('textbox', { name: 'Unpublished proposal' });
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        expect(JSON.parse(await saved.inputValue())).toEqual(definition);
        expect(JSON.parse(await draft.inputValue())).toEqual(proposal);
        await expect(draft).not.toBeEditable();
        await draft.scrollIntoViewIfNeeded();
        const box = await draft.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        await page.screenshot({
          path: testInfo.outputPath(`inspect-${width}-${colorScheme}.png`),
          animations: 'disabled',
        });
      }
      await page.goto(`/boards/${slug}`);
      await inspect.click();
      expect(JSON.parse(await saved.inputValue())).toEqual(definition);
      expect(JSON.parse(await draft.inputValue())).toEqual(proposal);
      await page.screenshot({
        path: testInfo.outputPath(`saved-link-${colorScheme}.png`),
        animations: 'disabled',
      });
      const after = await authenticatedRequest.get(address);
      expect(after.status()).toBe(200);
      expect((await after.json()).data).toEqual(before);
    } finally {
      const restore = await authenticatedRequest.patch(preferences, {
        data: { theme: priorTheme ?? null },
      });
      expect(restore.ok()).toBe(true);
      await toggle(preview.enabled);
      expect(
        (
          await authenticatedRequest.delete(`${API}/api/me/layouts/${slug}`)
        ).status(),
      ).toBe(200);
    }
  });
}
