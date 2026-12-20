/**
 * Browser-owned host composition/keyboard/reflow proof. Project/Layout/Pane
 * routes are real; the action transport is intercepted to avoid live provider
 * effects. Real HTTP→foreground→provider execution is covered by the server
 * controlled-provider seam test, not claimed from this interception.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect } from '@playwright/test';
import { authenticatedE2EFetch } from './helpers/authenticated-request';
import { selectCodingPane } from './helpers/coding-stack';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { stackSlug, test } from './helpers/stack-layout';

const api = resolveE2EApiBase();
const slug = 'pane-host-actions-proof';
let workspace = '';
let directRoute = '';
test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ stackLayoutId }) => {
  workspace = mkdtempSync(join(tmpdir(), 'station-host-actions-browser-'));
  const response = await authenticatedE2EFetch(`${api}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slug,
      name: 'Host Actions Proof',
      workingDirectory: workspace,
    }),
  });
  expect(response.status).toBe(201);
  const applied = await authenticatedE2EFetch(
    `${api}/api/projects/${slug}/layouts/apply`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutId: stackLayoutId }),
    },
  );
  expect(applied.status).toBe(201);
  const catalog = await (
    await authenticatedE2EFetch(`${api}/api/projects/${slug}/panes`)
  ).json();
  const descriptor = catalog.data.descriptors.find(
    (item: { renderer?: { name?: string } }) =>
      item.renderer?.name === 'layout-parity-review-workbench-notes',
  );
  expect(descriptor).toBeTruthy();
  const occurrence = catalog.data.instances.find(
    (item: { descriptorId: string }) => item.descriptorId === descriptor.id,
  );
  expect(occurrence).toBeTruthy();
  directRoute = `/projects/${slug}/panes/${encodeURIComponent(descriptor.id)}/${encodeURIComponent(occurrence.instanceId)}`;
});
test.afterAll(async () => {
  const response = await authenticatedE2EFetch(`${api}/api/projects/${slug}`, {
    method: 'DELETE',
  });
  expect([200, 404]).toContain(response.status);
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

for (const width of [1280, 390]) {
  test(`one host bar on direct and placed panes, keyboard selection and ${width}px reflow`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() =>
      localStorage.setItem('station:onboarding-setup-dismissed', '1'),
    );
    const owner = {
      pluginId: 'workspace-helper',
      installationGeneration: `sha256:${'a'.repeat(64)}`,
    };
    const actions = [
      {
        key: `plugin-host-action:${'b'.repeat(64)}`,
        id: 'overview',
        label: 'Daily overview',
        presentation: 'action',
        availability: 'available',
      },
    ];
    const agents = ['assistant', 'reviewer'].map((agentId) => ({
      declaration: { kind: 'own-plugin-agent', agentId },
      resolution: {
        state: 'available',
        agent: { kind: 'plugin-agent', ...owner, agentId },
      },
    }));
    const requests: unknown[] = [];
    let executionCount = 0;
    await page.route('**/api/orchestration/pane-host/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      let data: unknown;
      if (path.endsWith('/catalog')) {
        data = {
          projectSlug: slug,
          support: 'supported',
          complete: true,
          contributions: [
            {
              projection: {
                version: 'station.workspace-pane-host-contribution/v1',
                owner,
                projectId: 'project-proof',
                actions,
                agentSelection: {
                  availableAgents: agents,
                  defaultAgent: agents[0],
                },
              },
            },
          ],
        };
      } else if (path.endsWith('/prepare')) {
        requests.push(route.request().postDataJSON());
        data = { state: 'prepared', ticket: 'a'.repeat(43) };
      } else {
        executionCount++;
        data = {
          state: 'accepted',
          conversationId: 'browser-conversation',
          sessionId: 'browser-execution',
          turnId: 'browser-turn',
        };
      }
      await route.fulfill({ json: { success: true, data } });
    });
    for (const path of [
      `/projects/${slug}/layouts/${stackSlug}`,
      directRoute,
    ]) {
      await page.goto(path);
      if (!path.includes('/panes/'))
        await selectCodingPane(page, 'Parity notes');
      await expect(
        page.getByText('Parity notes drill-in', { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      const bar = page.getByRole('region', {
        name: 'Workspace actions',
        exact: true,
      });
      await expect(bar).toBeVisible({ timeout: 20_000 });
      await expect(bar).toHaveCount(1);
      await expect(
        bar.getByRole('button', { name: 'Daily overview', exact: true }),
      ).toHaveCount(1);
      const combo = bar.getByRole('combobox', { name: 'Agent' });
      await expect(combo).toHaveValue('own-plugin-agent:assistant');
      await combo.focus();
      // Native select popup navigation differs by OS. Typeahead is the
      // browser's real keyboard selection path on macOS as well as Linux.
      await page.keyboard.press('r');
      await page.keyboard.press('Enter');
      await expect(combo).toHaveValue('own-plugin-agent:reviewer');
      expect(
        await bar.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
      const box = await combo.boundingBox();
      expect(box).not.toBeNull();
      // Chromium can report 44px as 43.99999237060547 after layout transforms.
      // Normalize sub-millipixel geometry; the 44px interaction target remains.
      expect(
        Math.round((box?.height ?? 0) * 1000) / 1000,
      ).toBeGreaterThanOrEqual(44);
      const evidenceRoot = join(
        process.cwd(),
        '.kontourai',
        'pane-host-actions-browser',
        basename(process.env.STATION_E2E_OUTPUT_DIR ?? 'manual'),
      );
      mkdirSync(evidenceRoot, { recursive: true });
      const evidenceName = `host-actions-${width}-${path.includes('/panes/') ? 'direct' : 'placed'}`;
      const imagePath = join(evidenceRoot, `${evidenceName}.png`);
      await bar.screenshot({
        path: testInfo.outputPath(`${evidenceName}.png`),
      });
      copyFileSync(testInfo.outputPath(`${evidenceName}.png`), imagePath);
      await testInfo.attach(evidenceName, {
        path: imagePath,
        contentType: 'image/png',
      });
    }
    const action = page.getByRole('button', {
      name: 'Daily overview',
      exact: true,
    });
    await action.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('button', { name: 'Open conversation', exact: true }),
    ).toBeVisible();
    expect(requests).toEqual([
      {
        ...owner,
        actionKey: actions[0]!.key,
        selectedAgent: { kind: 'own-plugin-agent', agentId: 'reviewer' },
      },
    ]);
    expect(executionCount).toBe(1);
    await expect(action).toBeDisabled();
  });
}
