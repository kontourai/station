/** Serial live-plugin proof: published Builder artifacts remain unchanged by viewing. */

import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import { authenticatedE2EFetch } from './helpers/authenticated-request';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import {
  buildExamplePlugin,
  installPluginWithConsent,
} from './helpers/install-plugin';
import {
  allocateLiveStation,
  type LiveStation,
  prepareLiveStationBuild,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import { pairBrowser } from './live/helpers/station-instance.mjs';

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = join(projectDir, 'examples', 'builder-delivery-viewer');
const plugin = 'builder-delivery-viewer';
const project = 'builder-viewer-e2e';
const secondProject = 'builder-viewer-e2e-second';
let workspace = '';
let secondWorkspace = '';
let before = '';
let secondBefore = '';

function digestTree(root: string) {
  const hash = createHash('sha256');
  const visit = (relativePath: string) => {
    const absolute = join(root, relativePath);
    const stat = lstatSync(absolute);
    const type = stat.isDirectory()
      ? 'directory'
      : stat.isSymbolicLink()
        ? 'symlink'
        : stat.isFile()
          ? 'file'
          : 'other';
    hash.update(`${relativePath}\0${type}\0${stat.mode}\0`);
    if (stat.isDirectory())
      for (const name of readdirSync(absolute).sort())
        visit(join(relativePath, name));
    else if (stat.isSymbolicLink()) hash.update(readlinkSync(absolute));
    else if (stat.isFile()) hash.update(readFileSync(absolute));
  };
  for (const relativePath of ['.kontourai/flow-agents', 'delivery']) {
    if (existsSync(join(root, relativePath))) visit(relativePath);
    else hash.update(`${relativePath}\0missing\0`);
  }
  return hash.digest('hex');
}
function validBundle() {
  const timestamp = '2026-07-19T00:00:00.000Z';
  const claim = (
    id: string,
    fieldOrBehavior: string,
    metadata: Record<string, unknown>,
  ) => ({
    id,
    subjectType: 'artifact',
    subjectId: 'repo:demo',
    facet: 'quality',
    claimType: 'quality.static-checks',
    fieldOrBehavior,
    value: 'pass',
    status: 'verified',
    createdAt: timestamp,
    updatedAt: timestamp,
    metadata,
  });
  return {
    schemaVersion: 5,
    source: 'builder-viewer-e2e',
    claims: [
      claim('check', 'verify:static', { origin: 'check' }),
      claim('critique', 'review:work', { origin: 'critique' }),
      claim('gate', 'implementation-scope', { gate_claim: true }),
    ],
    evidence: [
      {
        id: 'check-evidence',
        claimId: 'check',
        evidenceType: 'test_output',
        method: 'validation',
        sourceRef: 'command:verify-static',
        excerptOrSummary: 'passed',
        observedAt: timestamp,
        collectedBy: 'station',
        passing: true,
      },
    ],
    policies: [],
    events: [],
  };
}
test.describe('Builder Delivery Viewer plugin', () => {
  test.describe.configure({ mode: 'serial' });
  let live: LiveStation;
  let fixtureEnv: NodeJS.ProcessEnv;
  const fixtureFetch = (path: string, init: RequestInit) =>
    authenticatedE2EFetch(`${live.api}${path}`, init, fixtureEnv);

  test.beforeAll(async () => {
    test.setTimeout(480_000);
    buildExamplePlugin(pluginDir, 120_000);
    live = await allocateLiveStation(
      'station-builder-viewer-',
      'builder-viewer',
    );
    await prepareLiveStationBuild(live);
    await startStation(live, false, {
      logFile: test.info().outputPath('builder-viewer-station.log'),
    });
    const credential = readE2EOperatorCredential(live.home);
    fixtureEnv = {
      PW_BASE_URL: live.ui,
      PW_API_BASE_URL: live.api,
      STATION_E2E_HOST_CREDENTIAL: credential,
    };
    await seedE2EFirstRunDecision(live.api, credential);
    await seedE2EUsageTelemetryDisclosure(live.api, credential);
    workspace = mkdtempSync(join(tmpdir(), 'builder-viewer-e2e-'));
    const artifact = join(workspace, '.kontourai', 'flow-agents', 'demo');
    mkdirSync(artifact, { recursive: true });
    writeFileSync(
      join(artifact, 'state.json'),
      JSON.stringify({
        schema_version: '1.0',
        task_slug: 'demo',
        status: 'in_progress',
        phase: 'execution',
        updated_at: '2026-07-19T00:00:00Z',
        flow_run: {
          run_id: 'matched',
          definition_id: 'builder.build',
          definition_version: '1',
          status: 'in_progress',
          current_step: 'execution',
          run_ref: 'run:matched',
          open_gate_ids: [],
        },
        next_action: { status: 'continue', summary: 'run checks' },
      }),
    );
    writeFileSync(
      join(artifact, 'trust.bundle'),
      JSON.stringify(validBundle()),
    );
    const unmatched = join(workspace, '.kontourai', 'flow-agents', 'unmatched');
    mkdirSync(unmatched, { recursive: true });
    writeFileSync(
      join(unmatched, 'state.json'),
      JSON.stringify({
        schema_version: '1.0',
        task_slug: 'unmatched',
        status: 'in_progress',
        phase: 'execution',
        updated_at: '2026-07-18T00:00:00Z',
        flow_run: {
          run_id: 'not-present',
          definition_id: 'builder.build',
          definition_version: '1',
          status: 'in_progress',
          current_step: 'execution',
          run_ref: 'run:not-present',
          open_gate_ids: [],
        },
        next_action: { status: 'continue', summary: 'wait' },
      }),
    );
    writeFileSync(
      join(unmatched, 'acceptance.json'),
      JSON.stringify({
        schema_version: '1.0',
        task_slug: 'unmatched',
        criteria: [
          { id: 'honest', description: 'show unmatched', status: 'pass' },
        ],
        goal_fit: { status: 'pass', summary: 'fits' },
      }),
    );
    const bad = join(workspace, '.kontourai', 'flow-agents', 'bad');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'state.json'), '{invalid');
    const delivery = join(workspace, 'delivery', 'demo');
    mkdirSync(delivery, { recursive: true });
    for (const file of [
      'trust.bundle',
      'trust.checkpoint.json',
      'trust.checkpoint.intoto.json',
      'trust.checkpoint.sig.json',
      'trust.checkpoint.attestation.json',
    ])
      writeFileSync(join(delivery, file), '{}');
    writeFileSync(
      join(artifact, 'acceptance.json'),
      JSON.stringify({
        schema_version: '1.0',
        task_slug: 'demo',
        criteria: [
          {
            id: 'read-only',
            description: 'viewer cannot write',
            status: 'pass',
          },
        ],
        goal_fit: { status: 'pass', summary: 'fits' },
      }),
    );
    mkdirSync(join(artifact, 'additional-proof'), { recursive: true });
    writeFileSync(
      join(artifact, 'additional-proof', 'unchanged.txt'),
      'full-tree digest coverage',
    );
    before = digestTree(workspace);
    secondWorkspace = mkdtempSync(join(tmpdir(), 'builder-viewer-e2e-second-'));
    const secondArtifact = join(
      secondWorkspace,
      '.kontourai',
      'flow-agents',
      'second',
    );
    mkdirSync(secondArtifact, { recursive: true });
    writeFileSync(
      join(secondArtifact, 'state.json'),
      JSON.stringify({
        schema_version: '1.0',
        task_slug: 'second',
        status: 'in_progress',
        phase: 'execution',
        updated_at: '2026-07-20T00:00:00Z',
        flow_run: {
          run_id: 'second-run',
          definition_id: 'builder.build',
          definition_version: '1',
          status: 'in_progress',
          current_step: 'execution',
          run_ref: 'run:second',
          open_gate_ids: [],
        },
        next_action: { status: 'continue', summary: 'inspect error state' },
      }),
    );
    secondBefore = digestTree(secondWorkspace);
    expect(
      (await installPluginWithConsent(live.api, pluginDir, { env: fixtureEnv }))
        .success,
    ).toBe(true);
    expect(
      (
        await (
          await fixtureFetch('/api/projects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Second Builder Viewer',
              slug: secondProject,
              workingDirectory: secondWorkspace,
            }),
          })
        ).json()
      ).success,
    ).toBe(true);
    expect(
      (
        await (
          await fixtureFetch('/api/projects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Builder Viewer',
              slug: project,
              workingDirectory: workspace,
            }),
          })
        ).json()
      ).success,
    ).toBe(true);
    expect(
      (
        await (
          await fixtureFetch(
            `/api/projects/${secondProject}/layouts/from-plugin`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ plugin }),
            },
          )
        ).json()
      ).success,
    ).toBe(true);
    expect(
      (
        await (
          await fixtureFetch(`/api/projects/${project}/layouts/from-plugin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ plugin }),
          })
        ).json()
      ).success,
    ).toBe(true);
  });
  test.afterAll(async () => {
    test.setTimeout(180_000);
    try {
      if (live) {
        await stopStation(live);
        rmSync(stationRootForLiveHome(live.home), {
          recursive: true,
          force: true,
        });
      }
    } finally {
      if (workspace) rmSync(workspace, { recursive: true, force: true });
      if (secondWorkspace)
        rmSync(secondWorkspace, { recursive: true, force: true });
    }
  });

  test.beforeEach(async ({ page }) => {
    await pairBrowser(page, {
      root: process.cwd(),
      instance: live.instance,
      serverPort: live.serverPort,
      uiOrigin: live.ui,
    });
  });

  test('grants plugin.server trusted access via host approval', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    // serverModule routes are trusted-tier: install leaves `plugin.server`
    // pending consent, so the viewer's data fetch 403s until the host
    // approval flow runs. Same walk as fieldwork-review.spec.ts.
    await page.goto(`${live.ui}/plugins`);
    await page.getByText('Builder Delivery Viewer', { exact: true }).click();
    await page
      .getByRole('button', { name: 'Review request', exact: true })
      .click();
    await expect(
      page.getByRole('dialog').getByText('plugin.server', { exact: true }),
    ).toBeVisible();

    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Review trusted access' }).click();
    const approvalPage = await popupPromise;
    // Bound the gesture separately from the server's reviewed-byte decision.
    // The Approved heading below is the required navigation/outcome witness.
    await approvalPage
      .getByRole('button', { name: 'Approve trusted access' })
      .click({ timeout: 10_000, noWaitAfter: true });
    await expect(
      approvalPage.getByRole('heading', { name: 'Approved' }),
    ).toBeVisible({ timeout: 30_000 });
  });

  test('renders published trust, invalid artifacts, exact/unmatched joins, and changes no Builder or delivery bytes', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // Independent artifact reads and project transitions each keep their
    // action deadline; this budget covers the complete multi-step journey.
    let releaseRuns: () => void = () => undefined;
    const runsReady = new Promise<void>((resolve) => {
      releaseRuns = resolve;
    });
    await page.route(`**/api/projects/${project}/flow/runs`, async (route) => {
      await runsReady;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            {
              run_id: 'matched',
              definition_id: 'builder.build',
              subject: 'demo',
              status: 'in_progress',
              current_step: 'execution',
              updated_at: '2026-07-19T00:00:00Z',
            },
          ],
        }),
      });
    });
    try {
      await page.goto(
        `${live.ui}/projects/${project}/layouts/builder-delivery`,
      );
      // Cold extension admission and its first data read are separate visible
      // stages. Both must finish; neither borrows the other's action budget.
      await expect(
        page
          .getByText('Loading Builder sessions…', { exact: true })
          .or(page.getByTestId('builder-delivery-viewer')),
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('builder-delivery-viewer')).toBeVisible({
        timeout: 20_000,
      });
      await page.getByRole('button', { name: /demo in_progress/ }).click();
      await expect(page.getByRole('heading', { name: 'demo' })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText('state: valid')).toBeVisible();
      await expect(
        page.getByText(
          'Flow runs are loading; join status is not evaluated yet.',
        ),
      ).toBeVisible();
    } finally {
      releaseRuns();
    }
    await expect(
      page.getByText('Joined exactly to matched (in_progress).'),
    ).toBeVisible();
    await expect(page.locator('surface-trust-panel')).toBeVisible();
    await expect(
      page.locator('surface-trust-panel').getByText('Surface trust report'),
    ).toBeVisible();
    await expect(page.getByText('implementation-scope:')).toBeVisible();
    await expect(page.getByText('verify:static:')).toBeVisible();
    await expect(page.getByText('review:work:')).toBeVisible();
    await page.getByRole('button', { name: /unmatched/ }).click();
    await expect(
      page.getByText(/Not joinable: explicit run ID not-present/),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: /bad/ }).click();
    await expect(page.getByRole('heading', { name: 'bad' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByText(/state: unavailable — artifact is invalid JSON/),
    ).toBeVisible();
    await page.route(`**/api/projects/${secondProject}/flow/runs`, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'proof failure' }),
      }),
    );
    await page.goto(
      `${live.ui}/projects/${secondProject}/layouts/builder-delivery`,
    );
    await expect(
      page
        .getByText('Loading Builder sessions…', { exact: true })
        .or(page.getByTestId('builder-delivery-viewer')),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('builder-delivery-viewer')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('heading', { name: 'second' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByText(/Flow runs unavailable; explicit run ID second-run/),
      // useFlowRunsQuery inherits react-query's default 3 retries with
      // exponential backoff, so the stubbed 500 only surfaces as an error
      // after ~7s — outlast the retry envelope, don't race it.
    ).toBeVisible({ timeout: 15_000 });
    expect(digestTree(workspace)).toBe(before);
    expect(digestTree(secondWorkspace)).toBe(secondBefore);
  });
});
