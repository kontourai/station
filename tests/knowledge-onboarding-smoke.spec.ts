import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  type AuthenticatedE2ERequest,
  expect,
  test,
} from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';

/**
 * K4 smoke coverage (`smoke-live` bucket) — real temp-home backend, no route
 * mocking. Browser interactions use the UI session while direct assertions
 * use the request-only authenticated fixture against the isolated E2E API.
 * Exercises both the
 * AC1-coldstart-root single-click personal store creation, and the
 * AC2-adoption-walk Obsidian-vault
 * connect slice (real filesystem vault fixture, real validate+create routes,
 * never a route mock) — including the honest validation failure path (an
 * empty directory with no `.obsidian/` marker) rendering the adapter's own
 * `reason` string.
 *
 * The Settings card shows the first ordinary personal root. The "connect an existing
 * Obsidian vault instead" affordance only renders while no personal root
 * exists yet (see `KnowledgeStoreSection.tsx`) — so the default-store test
 * runs first, cleans its own root up via the real `DELETE` route, and only
 * then does the Obsidian slice see the empty state it needs.
 */
const API = resolveE2EApiBase();

async function fetchRoots(request: AuthenticatedE2ERequest) {
  return (await request.get(`${API}/api/knowledge/roots`)).json();
}

async function deleteRoot(request: AuthenticatedE2ERequest, id: string) {
  return (await request.delete(`${API}/api/knowledge/roots/${id}`)).json();
}

test.describe
  .serial('Knowledge onboarding smoke (K4)', () => {
    let vaultDir: string;
    let emptyDir: string;

    test.beforeAll(() => {
      vaultDir = mkdtempSync(join(tmpdir(), 'knowledge-onboarding-vault-'));
      mkdirSync(join(vaultDir, '.obsidian'));
      writeFileSync(
        join(vaultDir, 'welcome.md'),
        '# Welcome\n\nA sample smoke-test note.\n',
      );
      emptyDir = mkdtempSync(join(tmpdir(), 'knowledge-onboarding-empty-'));
    });

    test.afterAll(() => {
      rmSync(vaultDir, { recursive: true, force: true });
      rmSync(emptyDir, { recursive: true, force: true });
    });

    test('a cold-start user reaches a working personal knowledge store with one click', async ({
      page,
      authenticatedRequest,
    }) => {
      await page.goto('/settings?view=knowledge');
      await page.waitForSelector('#section-knowledge', { timeout: 15_000 });
      const section = page.locator('#section-knowledge');

      await expect(section.getByText('Personal knowledge is off')).toBeVisible({
        timeout: 10_000,
      });

      await section
        .getByRole('button', { name: 'Create recommended store' })
        .click();

      // (a) the Settings UI shows the new store.
      const createdCard = section.locator('.knowledge-store-section__card');
      await expect(createdCard).toBeVisible({ timeout: 10_000 });
      await expect(
        createdCard.getByText('Personal knowledge store', { exact: true }),
      ).toBeVisible();
      await expect(createdCard.getByText('Default File Store')).toBeVisible();

      // (b) a direct fetch to /api/knowledge/roots confirms the real root.
      const roots = await fetchRoots(authenticatedRequest);
      expect(roots.success).toBe(true);
      const personalRoot = roots.data.find(
        (root: { scope?: { kind?: string } }) =>
          root.scope?.kind === 'personal',
      );
      expect(personalRoot).toBeTruthy();
      expect(personalRoot.id).toBe('root:personal');
      expect(personalRoot.adapterId).toBe('kit-default-store');

      const previewUrl = `${API}/api/feature-previews/scoped-recall`;
      const search = section.getByRole('searchbox', {
        name: 'Search this source',
      });
      await expect(search).toHaveCount(0);
      expect(
        (
          await authenticatedRequest.put(previewUrl, {
            data: { enabled: true },
          })
        ).ok(),
      ).toBe(true);
      try {
        await page.reload();
        const add = section.getByRole('button', { name: 'Add note' });
        await expect(add).toBeVisible();
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          const input = (await search.boundingBox())!;
          const action = (await add.boundingBox())!;
          expect(action.x).toBeGreaterThan(input.x + input.width);
          expect(action.y + action.height / 2).toBeGreaterThanOrEqual(input.y);
          expect(action.y + action.height / 2).toBeLessThanOrEqual(
            input.y + input.height,
          );
          expect(action.x + action.width).toBeLessThanOrEqual(width);
        }
        await add.click();
        const file = section.getByLabel(
          'Start from a file (.md, .markdown or .txt)',
        );
        await file.setInputFiles({
          name: 'too-large.md',
          mimeType: 'text/markdown',
          buffer: Buffer.alloc(65537),
        });
        await expect(
          section.getByText(
            'Choose a .md, .markdown or .txt file up to 64 KB.',
          ),
        ).toBeVisible();
        const original = join(vaultDir, 'welcome.md');
        const contents = readFileSync(original, 'utf8');
        await file.setInputFiles(original);
        await expect(
          section.getByText('welcome.md', { exact: true }),
        ).toBeVisible();
        await expect(section.getByText(/Changes won’t sync/)).toBeVisible();
        await expect(section.getByLabel('Title', { exact: true })).toHaveValue(
          'welcome',
        );
        await expect(section.getByLabel('Note', { exact: true })).toHaveValue(
          contents,
        );
        await section
          .getByLabel('Title', { exact: true })
          .fill('Deployment checklist');
        await section
          .getByLabel('Note', { exact: true })
          .fill('Check rollback ticket ATLAS-1187.');
        const created = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            response.url().endsWith('/records'),
        );
        await section.getByRole('button', { name: 'Save note' }).click();
        const response = await created;
        expect(response.status()).toBe(201);
        const record = (await response.json()).data;
        expect(record.id).toBeTruthy();
        expect(record.body).toBe('Check rollback ticket ATLAS-1187.');
        expect(readFileSync(original, 'utf8')).toBe(contents);
        await expect(
          section.getByText(
            'Saved “Deployment checklist” to your personal store.',
          ),
        ).toBeVisible();
        await expect(
          section.getByText('1 match', { exact: true }),
        ).toBeVisible();
        await page.reload();
        await search.fill('atlas-1187');
        await search.press('Enter');
        await section
          .getByText('Deployment checklist', { exact: true })
          .click();
        await expect(
          section.getByText(record.body, { exact: true }),
        ).toBeVisible();
        await section.getByRole('button', { name: 'Source IDs' }).click();
        await expect(
          section.getByText(record.id, { exact: true }),
        ).toBeVisible();
        await search.fill('no-such-ticket-9988');
        await section
          .getByRole('button', { name: 'Search', exact: true })
          .click();
        await expect(
          section.getByText(
            'Nothing in this source matches “no-such-ticket-9988”',
          ),
        ).toBeVisible();
        await section.getByRole('button', { name: 'Clear search' }).click();
        await expect(search).toHaveValue('');
        await expect(search).toBeFocused();
        await expect(
          section.getByText(record.body, { exact: true }),
        ).toHaveCount(0);
        await page.goto('/customize/knowledge');
        const panel = page.getByRole('region', { name: 'Search sources' });
        await expect(panel.getByLabel('Knowledge source')).toContainText(
          /Personal/i,
        );
        const lookup = panel.getByRole('searchbox');
        await lookup.fill('atlas-1187');
        await lookup.press('Enter');
        await expect(panel.locator('mark')).toHaveText('ATLAS-1187');
        await panel.getByText('Deployment checklist', { exact: true }).click();
        await panel.getByRole('button', { name: 'Source IDs' }).click();
        await expect(panel.getByText(record.id, { exact: true })).toBeVisible();
        await expect(
          panel.getByText(personalRoot.id, { exact: true }),
        ).toBeVisible();
        const graph = page.getByRole('region', { name: 'Source graph' });
        await panel.getByRole('button', { name: 'Graph', exact: true }).click();
        const checklist = graph.getByRole('button', {
          name: /Deployment checklist/,
        });
        await checklist.click();
        await graph.getByRole('button', { name: 'Add linked note' }).click();
        await graph.getByLabel('Title', { exact: true }).fill('Rollback owner');
        await graph
          .getByLabel('Note', { exact: true })
          .fill('Ask Lee before reverting.');
        await graph.getByRole('button', { name: 'Save note' }).click();
        await expect(
          graph.getByRole('button', { name: /Deployment checklist Links to/ }),
        ).toBeVisible();
        await graph
          .getByRole('button', { name: 'Search', exact: true })
          .click();
        await expect(lookup).toHaveValue('atlas-1187');
        await page.reload();
        await panel.getByRole('button', { name: 'Graph', exact: true }).click();
        await checklist.click();
        await expect(
          graph.getByRole('button', { name: /Rollback owner Linked from/ }),
        ).toBeVisible();
      } finally {
        expect(
          (
            await authenticatedRequest.put(previewUrl, {
              data: { enabled: false },
            })
          ).ok(),
        ).toBe(true);
      }
      await page.reload();
      await expect(
        page.getByRole('heading', { name: /Agents can search your files/ }),
      ).toBeVisible();
      await expect(
        page.getByRole('region', { name: 'Search sources' }),
      ).toHaveCount(0);
      await page.goto('/settings?view=knowledge');
      await expect(
        section.locator('.knowledge-store-section__card'),
      ).toBeVisible();
      await expect(search).toHaveCount(0);

      // Reset to an empty personal-root state for the Obsidian slice below —
      // `removeRoot` only deregisters (never deletes store files, per K2's own
      // guarantee), so this is a safe real-API cleanup call, not a mock.
      const deletion = await deleteRoot(authenticatedRequest, 'root:personal');
      expect(deletion.success).toBe(true);
    });

    test('a live Markdown folder coexists with personal notes, follows edits and disconnects without changing files', async ({
      page,
      authenticatedRequest,
    }, testInfo) => {
      const section = page.locator('#section-knowledge');
      const original = join(vaultDir, 'welcome.md');
      const before = readFileSync(original);
      const previewUrl = `${API}/api/feature-previews/scoped-recall`;
      const setPreview = async (enabled: boolean) =>
        expect(
          (
            await authenticatedRequest.put(previewUrl, { data: { enabled } })
          ).ok(),
        ).toBe(true);
      await setPreview(true);
      try {
        await page.goto('/customize/knowledge');
        await page.getByRole('button', { name: 'Start notes' }).click();
        await expect(
          page
            .getByRole('region', { name: 'Search sources' })
            .getByRole('button', { name: 'Add note' }),
        ).toBeVisible();
        await page.goto('/settings?view=knowledge');
        const add = section.getByRole('button', { name: 'Add note' });
        await expect(add).toBeVisible();
        await section.getByRole('button', { name: 'Connect folder' }).click();
        const path = section.getByLabel('Folder on this Station');
        const connect = section.getByRole('button', {
          name: 'Connect read only',
        });
        const check = section.getByRole('button', { name: 'Check folder' });
        await expect(path).toBeFocused();
        await section
          .getByText('Copy from GitHub, Notion or another source')
          .click();
        await section
          .getByLabel('Copy from', { exact: true })
          .selectOption('drive');
        await expect(section.getByText('GOOGLE_DRIVE_TOKEN')).toBeVisible();
        await expect(
          section.getByText(/station knowledge snapshot drive/),
        ).toBeVisible();
        await expect(connect).toBeDisabled();
        await path.fill(vaultDir);
        await path.press('Escape');
        await check.click();
        await expect(connect).toBeEnabled();
        await path.fill(emptyDir);
        await path.press('Escape');
        await expect(connect).toBeDisabled();
        await check.click();
        await expect(
          section.getByText('Choose a folder with Markdown or text files.'),
        ).toBeVisible();
        await expect(connect).toBeDisabled();
        await path.fill(vaultDir);
        await path.press('Escape');
        await check.click();
        await connect.click();
        const folder = section.getByRole('region', {
          name: basename(vaultDir),
        });
        await expect(folder.getByText('Read only')).toBeVisible();
        await expect(
          folder.getByRole('button', { name: 'Add note' }),
        ).toHaveCount(0);
        await expect(add).toBeVisible();
        const lookup = folder.getByRole('searchbox');
        await lookup.fill('smoke-test');
        await lookup.press('Enter');
        await expect(folder.getByText('welcome.md')).toBeVisible();
        await expect(folder.locator('mark')).toHaveText('smoke-test');
        expect(readFileSync(original)).toEqual(before);
        const after = Buffer.from('# Welcome\n\nNew release code PINE-463.\n');
        writeFileSync(original, after);
        await lookup.press('Enter');
        await expect(
          folder.getByText(/Nothing in this source matches/),
        ).toBeVisible();
        for (const theme of ['light', 'dark'] as const) {
          await page.emulateMedia({
            colorScheme: theme,
            reducedMotion: 'reduce',
          });
          await page.reload();
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          await lookup.fill('pine-463');
          await lookup.press('Enter');
          await expect(folder.locator('mark')).toHaveText('PINE-463');
          await folder.getByText('welcome.md').click();
          const copy = folder.getByRole('button', { name: 'Copy citation' });
          await expect(copy).toBeVisible();
          const sourceIds = folder.getByRole('button', { name: 'Source IDs' });
          await expect(sourceIds).toHaveAttribute('aria-expanded', 'false');
          for (const width of [390, 1440]) {
            await page.setViewportSize({ width, height: 960 });
            await lookup.focus();
            await expect(lookup).toBeFocused();
            for (const item of [
              lookup,
              copy,
              sourceIds,
              folder.getByRole('button', { name: 'Disconnect' }),
            ]) {
              await item.click({ trial: true });
              const box = (await item.boundingBox())!;
              expect(box.x).toBeGreaterThanOrEqual(0);
              expect(box.x + box.width).toBeLessThanOrEqual(width);
              if (width === 390) expect(box.height).toBeGreaterThanOrEqual(44);
            }
            const title = await folder
              .getByText(basename(vaultDir), { exact: true })
              .boundingBox();
            const remove = await folder
              .getByRole('button', { name: 'Disconnect' })
              .boundingBox();
            expect(remove!.x).toBeGreaterThanOrEqual(title!.x + title!.width);
            await expect
              .poll(() =>
                folder.evaluate((el) => el.scrollWidth <= el.clientWidth),
              )
              .toBe(true);
            await page.screenshot({
              path: testInfo.outputPath(
                `markdown-folder-${theme}-${width}.png`,
              ),
              animations: 'disabled',
            });
          }
        }
        await page.goto('/customize/knowledge');
        const panel = page.getByRole('region', { name: 'Search sources' });
        const all = panel.getByRole('searchbox', {
          name: 'Search all sources',
        });
        await all.fill('PINE-463');
        await all.press('Enter');
        await expect(
          panel.getByText('welcome.md', { exact: true }),
        ).toBeVisible();
        await expect(panel.locator('mark')).toHaveText('PINE-463');
        await panel
          .getByLabel('Knowledge source')
          .selectOption({ label: 'Personal · Personal knowledge store' });
        const personal = panel.getByRole('searchbox', {
          name: 'Search this source',
        });
        await expect(personal).toHaveValue('PINE-463');
        await expect(
          panel.getByText('welcome.md', { exact: true }),
        ).toHaveCount(0);
        await personal.press('Enter');
        await expect(
          panel.getByText(/Nothing in this source matches/),
        ).toBeVisible();
        writeFileSync(
          join(vaultDir, 'plan.md'),
          'See [[welcome]] for the release.',
        );
        await panel.getByRole('button', { name: 'Graph', exact: true }).click();
        const graph = page.getByRole('region', { name: 'Source graph' });
        await graph
          .getByLabel('Graph source')
          .selectOption({ label: `Personal · ${basename(vaultDir)}` });
        await graph.getByRole('button', { name: /plan\.md/ }).click();
        await expect(
          graph.getByRole('button', {
            name: /welcome\.md Links to · wikilink/,
          }),
        ).toBeVisible();
        await expect(
          graph.getByRole('button', { name: 'Add linked note' }),
        ).toHaveCount(0);
        await page.goto('/settings?view=knowledge');
        await folder.getByRole('button', { name: 'Disconnect' }).click();
        const dialog = page.getByRole('dialog', { name: 'Disconnect folder?' });
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(folder).toBeVisible();
        await folder.getByRole('button', { name: 'Disconnect' }).click();
        await dialog
          .getByRole('button', { name: 'Disconnect', exact: true })
          .click();
        await expect(folder).toHaveCount(0);
        await expect(add).toBeVisible();
        expect((await fetchRoots(authenticatedRequest)).data).toEqual([
          expect.objectContaining({
            id: 'root:personal',
            adapterId: 'kit-default-store',
          }),
        ]);
        expect(readFileSync(original)).toEqual(after);
        expect(
          (await deleteRoot(authenticatedRequest, 'root:personal')).success,
        ).toBe(true);
      } finally {
        await setPreview(false);
      }
    });

    test('connecting an existing Obsidian vault is honest about a bad path and real about a good one', async ({
      page,
      authenticatedRequest,
    }) => {
      await page.goto('/settings?view=knowledge');
      await page.waitForSelector('#section-knowledge', { timeout: 15_000 });
      const section = page.locator('#section-knowledge');

      await expect(section.getByText('Personal knowledge is off')).toBeVisible({
        timeout: 10_000,
      });

      await section
        .getByRole('button', {
          name: 'Connect an existing Obsidian vault instead',
        })
        .click();

      const vaultInput = section.getByLabel('Obsidian vault path');

      // Honest failure: an empty directory with no .obsidian/ marker.
      await vaultInput.fill(emptyDir);
      await page.keyboard.press('Escape');
      await section.getByRole('button', { name: 'Validate' }).click();
      await expect(
        section.getByText(
          'storeRoot is an empty directory with no .obsidian/ vault marker',
        ),
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        section.getByRole('button', { name: 'Connect' }),
      ).toBeDisabled();

      // Real success: a minimal Obsidian-shaped vault (.obsidian/ + one note).
      await vaultInput.fill(vaultDir);
      await page.keyboard.press('Escape');
      await section.getByRole('button', { name: 'Validate' }).click();
      await expect(
        section.getByText(
          'storeRoot is an empty directory with no .obsidian/ vault marker',
        ),
      ).toHaveCount(0);
      await expect(
        section.getByRole('button', { name: 'Connect' }),
      ).toBeEnabled({ timeout: 10_000 });
      await section.getByRole('button', { name: 'Connect' }).click();

      const connectedCard = section.locator('.knowledge-store-section__card');
      await expect(connectedCard).toBeVisible({ timeout: 10_000 });
      await expect(
        connectedCard.getByText('Personal knowledge store', { exact: true }),
      ).toBeVisible();
      await expect(
        connectedCard.getByText('Obsidian Vault Store'),
      ).toBeVisible();

      const roots = await fetchRoots(authenticatedRequest);
      expect(roots.success).toBe(true);
      const personalRoot = roots.data.find(
        (root: { scope?: { kind?: string } }) =>
          root.scope?.kind === 'personal',
      );
      expect(personalRoot).toBeTruthy();
      expect(personalRoot.id).toBe('root:personal');
      expect(personalRoot.adapterId).toBe('kit-obsidian-store');
      expect(personalRoot.storeRoot).toBe(vaultDir);

      // Leave the instance clean for any later smoke-live runs in this suite.
      const deletion = await deleteRoot(authenticatedRequest, 'root:personal');
      expect(deletion.success).toBe(true);
    });
  });
