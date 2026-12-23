import { expect } from '@playwright/test';
import { seedDeveloperPreview } from './helpers/developer-previews';
import { test } from './helpers/fixture-audit';
import { seedOrchestrationRoutes } from './helpers/orchestration';
import { openProjectPane } from './helpers/project-pane';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const BUNDLES = [
  {
    id: 'survey-demo-review',
    fileName: 'survey-demo-review.json',
    path: '/tmp/test/.station/trust-bundles/survey-demo-review.json',
    source: 'workspace',
    modifiedAt: '2026-06-12T01:00:00.000Z',
    valid: true,
    bundleSource: 'survey-review-workbench',
    claimCount: 2,
    claimsByStatus: { verified: 1, proposed: 1 },
    transparencyGapCount: 1,
  },
  {
    id: 'older-bundle',
    fileName: 'older-bundle.json',
    path: '/home/projects/dev/plugin-data/a-plugin/trust-bundles/older-bundle.json',
    source: 'station-home',
    plugin: 'a-plugin',
    modifiedAt: '2026-06-11T01:00:00.000Z',
    valid: true,
    claimCount: 1,
    claimsByStatus: { proposed: 1 },
    transparencyGapCount: 0,
  },
];

const REPORT_RESULT = {
  id: 'survey-demo-review',
  path: '/tmp/test/.station/trust-bundles/survey-demo-review.json',
  source: 'workspace',
  modifiedAt: '2026-06-12T01:00:00.000Z',
  valid: true,
  report: {
    id: 'report-1',
    generatedAt: '2026-06-12T01:00:00.000Z',
    claims: [
      {
        id: 'claim-1',
        status: 'verified',
        claimType: 'survey.review-outcome',
        fieldOrBehavior: 'candidate-12',
        subjectId: 'directory:entry-12',
      },
      {
        id: 'claim-2',
        status: 'proposed',
        claimType: 'survey.review-outcome',
        fieldOrBehavior: 'candidate-13',
        subjectId: 'directory:entry-13',
      },
    ],
    evidence: [
      {
        id: 'ev-1',
        claimId: 'claim-1',
        excerptOrSummary: 'Reviewer accepted the proposed value',
        sourceRef: 'review-session:demo',
        method: 'attestation',
        passing: true,
      },
    ],
    transparencyGaps: [
      {
        id: 'gap-1',
        claimId: 'claim-2',
        type: 'corroboration_absent',
        severity: 'medium',
        message: 'No corroborating evidence for the proposed value.',
      },
    ],
    summary: { totalClaims: 2, byStatus: { verified: 1, proposed: 1 } },
  },
};

test.describe('Surface trust panel in Project Files', () => {
  test.beforeEach(async ({ page }) => {
    await seedOrchestrationRoutes(page);
    await seedDeveloperPreview(page, 'experimentalTrustEnabled');
  });

  test('renders the trust report with claim summary, evidence drill-down, and gaps', async ({
    page,
  }) => {
    await page.route('**/api/projects/dev/trust-bundles', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: BUNDLES }),
      }),
    );
    await page.route('**/api/projects/dev/trust-bundles/*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: REPORT_RESULT }),
      }),
    );

    await openProjectPane(page, 'dev', 'Trust');

    const panel = page.getByRole('region', { name: 'Trust bundles' });
    await expect(panel).toBeVisible();
    await expect(panel.getByText('Trust bundles (2)')).toBeVisible();

    // Collapsed by default; expand.
    await panel.getByRole('button', { name: 'Show' }).click();

    // Bundle selector defaults to the most recent bundle.
    const selector = panel.getByRole('combobox', { name: 'Trust bundle' });
    await expect(selector).toBeVisible();
    await expect(selector).toHaveValue('survey-demo-review');

    // Claim summary by status.
    await expect(
      panel.locator('.trust-panel__chip', { hasText: 'Verified' }),
    ).toContainText('1');
    await expect(
      panel.locator('.trust-panel__chip', { hasText: 'Proposed' }),
    ).toContainText('1');

    // Claims list with evidence drill-down.
    await expect(panel.getByText('survey.review-outcome')).toHaveCount(2);
    await page.setViewportSize({ width: 390, height: 844 });
    const evidence = panel.getByRole('button', {
      name: 'Evidence for candidate-12',
    });
    for (const control of [
      selector,
      evidence,
      panel.getByRole('button', { name: 'Hide' }),
    ]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
    }
    await evidence.press('Enter');
    await expect(evidence).toBeFocused();
    await expect(
      panel.getByText('Reviewer accepted the proposed value'),
    ).toBeVisible();

    // Transparency gaps called out.
    await expect(panel.getByText('Transparency gaps (1)')).toBeVisible();
    await expect(
      panel.getByText('No corroborating evidence for the proposed value.'),
    ).toBeVisible();
  });

  test('a refused inventory read explains the denial and retries on request', async ({
    page,
  }) => {
    let denied = true;
    await page.route('**/api/projects/dev/trust-bundles', (route) =>
      denied
        ? route.fulfill({
            status: 403,
            json: { success: false, error: 'Access denied' },
          })
        : route.fulfill({ json: { success: true, data: [] } }),
    );
    await openProjectPane(page, 'dev', 'Trust');
    const panel = page.getByRole('region', { name: 'Trust bundles' });
    await panel.getByRole('button', { name: 'Show' }).click();
    const refusal = panel.getByText('Station refused this device access.');
    await expect(refusal).toBeVisible();
    await expect(panel.getByText('No trust bundles yet')).toHaveCount(0);
    denied = false;
    await panel.getByRole('button', { name: 'Retry' }).click();
    await expect(panel.getByText('No trust bundles yet')).toBeVisible();
    await expect(refusal).toHaveCount(0);
  });

  test('shows the empty state when the project has no trust bundles', async ({
    page,
  }) => {
    await page.route('**/api/projects/dev/trust-bundles', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    );

    await openProjectPane(page, 'dev', 'Trust');

    const panel = page.getByRole('region', { name: 'Trust bundles' });
    await panel.getByRole('button', { name: 'Show' }).click();
    await expect(panel.getByText('No trust bundles yet')).toBeVisible();
  });

  test('surfaces invalid bundles with their validation error', async ({
    page,
  }) => {
    await page.route('**/api/projects/dev/trust-bundles', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [{ ...BUNDLES[0], valid: false }],
        }),
      }),
    );
    await page.route('**/api/projects/dev/trust-bundles/*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            ...REPORT_RESULT,
            valid: false,
            error: 'Trust bundle is missing required schemaVersion',
            report: null,
          },
        }),
      }),
    );

    await openProjectPane(page, 'dev', 'Trust');

    const panel = page.getByRole('region', { name: 'Trust bundles' });
    await panel.getByRole('button', { name: 'Show' }).click();
    await expect(
      panel.getByText(/missing required schemaVersion/),
    ).toBeVisible();
  });
});
