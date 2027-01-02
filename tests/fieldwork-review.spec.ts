/**
 * Fieldwork Review plugin browser proof: Station installs the example,
 * grants the isolated server capability, launches project-relative fixture
 * files, and embeds only Fieldwork's protected review application.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { authenticatedE2EFetch } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import {
  buildExamplePlugin,
  installPluginWithConsent,
} from './helpers/install-plugin';

const __filename = fileURLToPath(import.meta.url);
const PROJECT_DIR = join(dirname(__filename), '..');
const PLUGIN_DIR = join(PROJECT_DIR, 'examples', 'fieldwork-review');
const API = resolveE2EApiBase();
const PLUGIN_NAME = 'fieldwork-review';
const PROJECT_SLUG = 'fieldwork-review-e2e';
const REMOVAL_TIMEOUT_MS = 120_000;

const TASK = {
  apiVersion: 'fieldwork.kontourai.io/v1alpha1',
  kind: 'FieldworkTask',
  metadata: { name: 'station-fieldwork-browser' },
  spec: {
    traverse: {
      version: '1',
      targetSchema: [
        { path: 'record.status', type: 'string', inferenceType: 'explicit' },
      ],
    },
    projections: [
      {
        fieldPath: 'record.status',
        pattern: 'Status: ([^\\n]+)',
        claim: {
          subjectType: 'record',
          subjectId: 'station-fieldwork-browser',
          facet: 'review',
          claimType: 'field',
          impactLevel: 'medium',
        },
      },
    ],
  },
};

let workspaceDir: string;

async function removeFixtureResource(path: string) {
  const response = await authenticatedE2EFetch(`${API}${path}`, {
    method: 'DELETE',
    signal: AbortSignal.timeout(REMOVAL_TIMEOUT_MS),
  });
  expect([200, 404], `DELETE ${path}`).toContain(response.status);
}

async function grantFieldworkLayout(page: Page) {
  await page.goto('/plugins');
  await page.getByText('Fieldwork Review', { exact: true }).click();
  await page
    .getByRole('button', { name: 'Review request', exact: true })
    .click();
  await expect(
    page.getByRole('dialog').getByText('plugin.server', { exact: true }),
  ).toBeVisible();

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Review trusted access' }).click();
  const approvalPage = await popupPromise;
  // Bounded deliberately. This click is where the 2026-08-23 product baseline
  // hung for 30s per run: the whole approval walk up to here happens on the
  // main page, under whatever overlay a fresh home had open, and an unbounded
  // click turns that into a wall-clock test timeout that names nothing. The
  // bound makes the same failure report as a named action failure instead.
  await approvalPage
    .getByRole('button', { name: 'Approve trusted access' })
    .click({ timeout: 10_000 });
  await expect(
    approvalPage.getByRole('heading', { name: 'Approved' }),
  ).toBeVisible();

  const layout = await (
    await authenticatedE2EFetch(
      `${API}/api/projects/${PROJECT_SLUG}/layouts/from-plugin`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plugin: PLUGIN_NAME }),
      },
    )
  ).json();
  expect(layout.success).toBe(true);
  expect(layout.data.slug).toBe('fieldwork-review');
}

async function ensureFieldworkLayout(page: Page) {
  const response = await authenticatedE2EFetch(
    `${API}/api/projects/${PROJECT_SLUG}/layouts/fieldwork-review`,
  );
  if (response.ok) return;
  expect(response.status).toBe(404);
  await grantFieldworkLayout(page);
}

async function launchFieldworkRun(page: Page) {
  const runsPath = `/api/plugins/${PLUGIN_NAME}/projects/${PROJECT_SLUG}/runs`;
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === runsPath,
    ),
    page.getByTestId('fieldwork-launch').click(),
  ]);
  expect(created.status()).toBe(201);
  await expect(page.getByText('1 item')).toBeVisible({ timeout: 20_000 });
}

test.describe('Fieldwork Review plugin', () => {
  test.describe.configure({ mode: 'serial' });

  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo.
  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(150_000);
    buildExamplePlugin(PLUGIN_DIR, 120_000);
    await removeFixtureResource(`/api/plugins/${PLUGIN_NAME}`);
    await removeFixtureResource(`/api/projects/${PROJECT_SLUG}`);

    const installed = await installPluginWithConsent(API, PLUGIN_DIR);
    expect(installed.success).toBe(true);
    expect(installed.plugin.name).toBe(PLUGIN_NAME);
    expect(installed.plugin.hasBundle).toBe(true);

    workspaceDir = mkdtempSync(join(tmpdir(), 'fieldwork-review-e2e-'));
    writeFileSync(join(workspaceDir, 'task.json'), JSON.stringify(TASK));
    writeFileSync(join(workspaceDir, 'source.txt'), 'Status: Active\n');
    const project = await (
      await authenticatedE2EFetch(`${API}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Fieldwork Review E2E',
          slug: PROJECT_SLUG,
          workingDirectory: workspaceDir,
        }),
      })
    ).json();
    expect(project.success).toBe(true);
  });

  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo.
  test.afterAll(async ({}, testInfo) => {
    testInfo.setTimeout(150_000);
    try {
      await removeFixtureResource(`/api/plugins/${PLUGIN_NAME}`);
    } finally {
      try {
        await removeFixtureResource(`/api/projects/${PROJECT_SLUG}`);
      } finally {
        if (workspaceDir)
          rmSync(workspaceDir, { recursive: true, force: true });
      }
    }
  });

  test('grants server access and adds the Fieldwork layout to the project', async ({
    page,
  }) => {
    await grantFieldworkLayout(page);
  });

  test('launches confined project files and embeds the protected review surface responsively', async ({
    page,
  }) => {
    // Cold plugin loading, run creation, and review startup each retain their
    // action deadline; the complete journey must outlive their combined work.
    test.setTimeout(90_000);
    await ensureFieldworkLayout(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${PROJECT_SLUG}/layouts/fieldwork-review`);
    await expect(page.getByTestId('fieldwork-review')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByLabel('Task file')).toHaveValue('task.json');
    await page.getByLabel('Task file').focus();
    await expect(page.getByLabel('Task file')).toBeFocused();

    const outputRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/reviewed-output')) {
        outputRequests.push(request.url());
      }
    });
    await launchFieldworkRun(page);
    await expect(
      page.getByText('Review created. Open it when ready.'),
    ).toBeVisible();
    expect(outputRequests).toEqual([]);

    await page.getByRole('button', { name: 'Open review' }).click();
    const frame = page.getByTestId('fieldwork-review-frame');
    await expect(frame).toBeVisible({ timeout: 20_000 });
    await expect(frame).toHaveAttribute('title', 'Fieldwork review');
    await expect(frame).toHaveAttribute('sandbox', /allow-same-origin/);
    await expect(frame).toHaveAttribute('sandbox', /allow-scripts/);
    await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    const fieldwork = page.frameLocator(
      '[data-testid="fieldwork-review-frame"]',
    );
    await expect(
      fieldwork.getByRole('heading', { name: 'Fieldwork review' }),
    ).toBeVisible({
      timeout: 20_000,
    });
    const theme = await page.locator('html').getAttribute('data-theme');
    await expect(fieldwork.getByRole('main')).toHaveAttribute(
      'data-theme',
      String(theme),
    );
    // On a phone the open review takes the screen, not a box inside the page.
    await expect(page.getByRole('button', { name: 'Open review' })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole('heading', { name: 'Start a review' }),
    ).toBeHidden();
    const phoneFrame = await frame.boundingBox();
    expect(phoneFrame?.height).toBeGreaterThan(844 * 0.55);
    expect(phoneFrame!.y + phoneFrame!.height).toBeLessThanOrEqual(844);
    const candidate = fieldwork.getByRole('button', {
      name: /record\.status .*fieldwork-/u,
    });
    await candidate.scrollIntoViewIfNeeded();
    await expect(candidate).toBeVisible();
    await candidate.click();
    const reviewField = fieldwork.locator('[data-field="record.status"]');
    const useProposed = reviewField.getByTestId('use-proposed');
    await useProposed.scrollIntoViewIfNeeded();
    await expect(useProposed).toBeVisible();
    await useProposed.click();
    await expect(fieldwork.getByLabel('Fieldwork status')).toContainText(
      'Saved',
    );
    expect(outputRequests).toHaveLength(0);
    const outputResponse = page.waitForResponse((response) =>
      response.url().endsWith('/reviewed-output'),
    );
    await page.getByRole('button', { name: 'Check reviewed output' }).click();
    const output = await outputResponse;
    expect(output.ok()).toBe(true);
    expect(await output.json()).toEqual({ success: true, available: true });
    await expect(page.getByText('Reviewed output is available.')).toBeVisible({
      timeout: 20_000,
    });

    const mobileFrameBox = await frame.boundingBox();
    expect(mobileFrameBox?.width).toBeGreaterThan(300);
    expect(mobileFrameBox?.height).toBeGreaterThan(300);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(frame).toBeVisible();
    const desktopFrameBox = await frame.boundingBox();
    expect(desktopFrameBox?.width).toBeGreaterThan(500);

    // An open review follows Station's theme and keeps its decision.
    const other = theme === 'light' ? 'dark' : 'light';
    await page.evaluate((next) => {
      document.documentElement.dataset.theme = next;
    }, other);
    await expect(fieldwork.getByRole('main')).toHaveAttribute(
      'data-theme',
      other,
    );
    await expect(reviewField.getByTestId('decided-chip')).toHaveText(
      'Accepted',
    );

    await page.getByRole('button', { name: 'Close review' }).click();
    await expect(page.getByTestId('fieldwork-review-placeholder')).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole('heading', { name: 'Start a review' }),
    ).toBeVisible();
    expect(outputRequests).toHaveLength(1);
  });

  test('uninstall disposes an open Fieldwork capability service', async ({
    page,
  }) => {
    // Uninstall copies the installed tree and dependencies for rollback
    // after the pane has launched. Allow for both cold operations.
    test.setTimeout(210_000);
    await ensureFieldworkLayout(page);
    await page.goto(`/projects/${PROJECT_SLUG}/layouts/fieldwork-review`);
    const reviewPane = page.getByTestId('fieldwork-review');
    await expect(reviewPane).toBeVisible({ timeout: 30_000 });
    await launchFieldworkRun(page);
    const openReview = page.getByRole('button', {
      name: 'Open review',
      exact: true,
    });
    await expect(openReview).toBeVisible({ timeout: 20_000 });
    await openReview.click();
    const frame = page.getByTestId('fieldwork-review-frame');
    await expect(frame).toBeVisible({ timeout: 20_000 });
    const reviewUrl = await frame.getAttribute('src');
    expect(reviewUrl).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(
      (await fetch(reviewUrl!, { signal: AbortSignal.timeout(5_000) })).status,
    ).toBe(200);

    const removed = await authenticatedE2EFetch(
      `${API}/api/plugins/${PLUGIN_NAME}`,
      {
        method: 'DELETE',
        signal: AbortSignal.timeout(REMOVAL_TIMEOUT_MS),
      },
    );
    expect(removed.status).toBe(200);
    await expect
      .poll(
        async () => {
          try {
            await fetch(reviewUrl!, { signal: AbortSignal.timeout(2_000) });
            return false;
          } catch (error) {
            return (
              error instanceof Error &&
              (error.cause as NodeJS.ErrnoException | undefined)?.code ===
                'ECONNREFUSED'
            );
          }
        },
        { timeout: 10_000 },
      )
      .toBe(true);
  });
});
