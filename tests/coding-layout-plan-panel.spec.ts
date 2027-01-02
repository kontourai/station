import {
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  WORKSPACE_PLAN_PANE_DESCRIPTOR_ID,
  WORKSPACE_READINESS_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import { expect, type Page } from '@playwright/test';
import {
  codingViewItem,
  codingViewRail,
  openCodingView,
  seedDeclaredDevStack,
  selectCodingPane,
} from './helpers/coding-stack';
import { contrastRatio } from './helpers/color-contrast';
import { seedDeveloperPreview } from './helpers/developer-previews';
import { test } from './helpers/fixture-audit';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  seedActiveChats,
  seedListedChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import {
  installVisualViewportFixture,
  setVisualViewport,
} from './helpers/visual-viewport';

const REVIEW_DRILL_INS = [
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
  WORKSPACE_PLAN_PANE_DESCRIPTOR_ID,
  WORKSPACE_READINESS_PANE_DESCRIPTOR_ID,
];

const READINESS_SNAPSHOT = {
  configured: true,
  generatedAt: '2026-06-12T00:00:00.000Z',
  overall: 'not-ready',
  cli: {
    runId: 'veritas-123',
    message: 'Evidence Check completed.',
    reportArtifactPath: '.kontourai/veritas/evidence/veritas-123.json',
    sourceKind: 'working-tree',
    evidenceCheckLabels: ['npm test'],
    evidenceCheckFailure: null,
  },
  requirements: [
    {
      id: 'evidence-check:required-evidence-check',
      kind: 'evidence-check',
      label: 'npm test',
      status: 'satisfied',
      summary: 'Evidence checks passed',
      claimIds: [],
    },
  ],
  counts: {
    satisfied: 1,
    missing: 0,
    stale: 0,
    failing: 0,
    advisory: 0,
    recheckable: 0,
    accepted: 0,
  },
  trustReport: null,
};

/**
 * Seed the three inspector config-detection endpoints. Defaults: readiness
 * configured, flow + trust not configured.
 */
async function seedInspectorConfig(
  page: Page,
  opts: {
    readiness?: unknown;
    flow?: unknown;
    bundles?: unknown[];
  } = {},
) {
  const readiness = opts.readiness ?? READINESS_SNAPSHOT;
  const flow = opts.flow ?? { initialized: false, definitions: [] };
  const bundles = opts.bundles ?? [];

  await page.route('**/api/projects/*/readiness**', (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: readiness }),
    });
  });
  await page.route('**/api/projects/*/flow/definitions**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: flow }),
    }),
  );
  await page.route('**/api/projects/*/trust-bundles**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: bundles }),
    }),
  );
}

async function seedCommonRoutes(page: Page, opts: { withChat?: boolean } = {}) {
  if (opts.withChat !== false) {
    await seedActiveChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        agentSlug: 'dev-agent',
        model: 'claude-sonnet',
        provider: 'codex',
        providerOptions: {},
        projectSlug: 'dev',
        projectName: 'Dev',
        orchestrationSessionStarted: true,
        inputHistory: [],
        ephemeralMessages: [],
        currentModeId: 'plan',
        planArtifact: {
          source: 'reasoning',
          rawText:
            '## Shipping plan\n\n✅ Capture requirements\n⏳ Build workflow panel\n⬜ Verify coding layout visibility',
          steps: [
            { content: 'Capture requirements', status: 'completed' },
            { content: 'Build workflow panel', status: 'in_progress' },
            { content: 'Verify coding layout visibility', status: 'pending' },
          ],
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    ]);
  } else {
    await seedActiveChats(page, []);
  }
  await installMockOrchestrationSse(page);
  await seedOrchestrationRoutes(page);
  if (opts.withChat !== false)
    await seedListedChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        title: 'Dev Agent Chat',
      },
    ]);
  await seedDeclaredDevStack(page, REVIEW_DRILL_INS);
  await seedDeveloperPreview(
    page,
    'experimentalFlowEnabled',
    'experimentalReadinessEnabled',
  );
  await page.route('**/api/fs/browse**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: [
          {
            name: 'src',
            path: '/tmp/test/src',
            type: 'directory',
            children: [
              { name: 'app.ts', path: '/tmp/test/src/app.ts', type: 'file' },
            ],
          },
        ],
      }),
    }),
  );
  await page.route('**/api/coding/diff**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: '@@ -1 +1 @@\n-console.log("old")\n+console.log("new")\n',
      }),
    }),
  );
}

async function openReviewStack(page: Page, search = '') {
  const [layout] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/projects/dev/layouts/code',
    ),
    page.goto(`/projects/dev/layouts/code${search}`),
  ]);
  expect(layout.ok()).toBe(true);
  await expect(page.locator('.coding-workbench')).toBeVisible();
}

test('a declared stack cannot expose Plan or Readiness with the previews off', async ({
  page,
}) => {
  await seedOrchestrationRoutes(page);
  await seedDeveloperPreview(page);
  await seedDeclaredDevStack(page, REVIEW_DRILL_INS);
  await openReviewStack(page);
  await expect(codingViewItem(page, 'Files')).toBeVisible();
  await expect(codingViewItem(page, 'Plan')).toHaveCount(0);
  await expect(codingViewItem(page, 'Readiness')).toHaveCount(0);
});

test.describe('Review stack — a tool configured', () => {
  test.beforeEach(async ({ page }) => {
    await seedCommonRoutes(page);
    await seedInspectorConfig(page);
    await openReviewStack(page, '?chat=conv-1');
  });

  test('renders the workflow plan on the Plan pane', async ({ page }) => {
    await selectCodingPane(page, 'Plan');
    const planPanel = page.locator('.workflow-plan-panel');
    await expect(planPanel.getByText('Workflow plan')).toBeVisible();
    await expect(
      planPanel.getByRole('heading', { name: 'Shipping plan' }),
    ).toBeVisible();
    await expect(planPanel.getByText('Build workflow panel')).toBeVisible();
  });

  test('switches to the Readiness tab and shows the verdict', async ({
    page,
  }) => {
    await selectCodingPane(page, 'Readiness');
    await expect(page.getByText('Merge readiness')).toBeVisible();
    await expect(page.getByText('Not ready')).toBeVisible();
    // Inactive panes remain mounted for state continuity but are not visible.
    await expect(page.locator('.workflow-plan-panel')).toBeHidden();
  });

  test('verdict StatusBadge has readable contrast', async ({ page }) => {
    await selectCodingPane(page, 'Readiness');
    const verdict = page
      .locator('.readiness-panel__overall')
      .getByText('Not ready', { exact: true });
    await expect(verdict).toBeVisible();
    expect(await contrastRatio(verdict)).toBeGreaterThanOrEqual(4.5);
  });

  test('switches between inspector panes without duplicating either surface', async ({
    page,
  }) => {
    // The Project's Coding tab lands on the conversation: no pane is open yet,
    // and the page inside that tab does not offer Coding again.
    const coding = page.getByRole('tabpanel', { name: 'Coding', exact: true });
    await expect(
      coding.getByRole('region', { name: 'Chat', exact: true }),
    ).toBeVisible();
    await expect(
      coding.getByRole('tab', { name: 'Coding', exact: true }),
    ).toHaveCount(0);
    for (const pane of ['Plan', 'Readiness'])
      await expect(codingViewItem(page, pane)).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    await selectCodingPane(page, 'Plan');
    await expect(page.locator('.workflow-plan-panel')).toBeVisible();
    await selectCodingPane(page, 'Readiness');
    await expect(page.getByText('Merge readiness')).toBeVisible();
    // One drill-in on screen at a time; the Plan surface is never doubled.
    expect(
      await page.locator('.workflow-plan-panel').count(),
    ).toBeLessThanOrEqual(1);
  });

  test('surfaces runtime approval state on the plan panel', async ({
    page,
  }) => {
    await selectCodingPane(page, 'Plan');
    const planPanel = page.locator('.workflow-plan-panel');
    await waitForMockOrchestrationSse(page);
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:05.000Z',
        method: 'request.opened',
        requestId: 'req-1',
        requestType: 'permission',
        title: 'Approve permissions',
        description: 'Needs network access',
        payload: { toolName: 'shell_exec' },
      },
    });

    await expect(planPanel.getByText('Needs you (1)')).toBeVisible();
  });
});

test.describe('Review stack — setup CTA (not configured)', () => {
  test('Plan tab shows the "Add a delivery flow" setup CTA behind a confirm', async ({
    page,
  }) => {
    // No seeded chat → no plan artifact, so the Plan tab shows the empty CTA.
    await seedCommonRoutes(page, { withChat: false });
    const flow = { initialized: false, definitions: [] };
    await seedInspectorConfig(page, { flow });
    let writes = 0;
    await page.route('**/api/projects/dev/flow/init', (route) => {
      expect(route.request().method()).toBe('POST');
      if (++writes === 1) {
        return route.fulfill({
          status: 403,
          json: { success: false, error: 'Access denied' },
        });
      }
      flow.initialized = true;
      return route.fulfill({
        json: { success: true, data: { outcome: 'created', ...flow } },
      });
    });

    await openReviewStack(page);

    await selectCodingPane(page, 'Plan');
    await expect(page.getByText('No delivery flow')).toBeVisible();
    const add = page.getByRole('button', { name: 'Add a delivery flow' });
    const confirm = page.getByRole('button', { name: 'Add flow' });
    await add.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(writes).toBe(0);
    await add.click();
    await confirm.click();
    await expect(
      page.getByText('Station refused to add a delivery flow.'),
    ).toBeVisible();
    expect(writes).toBe(1);
    await add.click();
    await confirm.click();
    await expect(page.locator('.workflow-plan-panel')).toBeVisible();
    await expect(add).toHaveCount(0);
    expect(writes).toBe(2);
  });

  test('keeps the setup actions below the explanation on a narrow Plan pane', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await seedCommonRoutes(page, { withChat: false });
    await seedInspectorConfig(page, {
      readiness: { configured: false, reason: 'no-veritas-dir' },
      flow: { initialized: false, definitions: [] },
      bundles: [],
    });
    await openReviewStack(page);

    await selectCodingPane(page, 'Plan');
    await expect(page.getByText('No delivery flow')).toBeVisible();
    const add = page.getByRole('button', { name: 'Add a delivery flow' });
    const description = page.getByText(
      'Track gates, evidence and steps that need another pass.',
    );
    await expect(add).toBeVisible();
    await expect(description).toBeVisible();
    const text = await description.boundingBox();
    const button = await add.boundingBox();
    expect(button!.y).toBeGreaterThanOrEqual(text!.y + text!.height);
    expect(button!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  });

  test('manual setup keeps the Veritas command and Docs link usable on a phone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await seedCommonRoutes(page, { withChat: false });
    const command = 'pnpm add -w -D @kontourai/veritas';
    const readiness = { configured: false, reason: 'no-veritas-dir' };
    await seedInspectorConfig(page, { readiness });
    let writes = 0;
    await page.route('**/api/projects/dev/readiness/init', (route) => {
      expect(route.request().method()).toBe('POST');
      writes++;
      if (writes === 2) Object.assign(readiness, READINESS_SNAPSHOT);
      return route.fulfill({
        json: {
          success: true,
          data:
            writes === 1
              ? { outcome: 'no-cli', command }
              : { outcome: 'created' },
        },
      });
    });
    await openReviewStack(page);
    await selectCodingPane(page, 'Readiness');
    await page.getByRole('button', { name: 'Set up readiness' }).click();
    await page.getByRole('button', { name: 'Set up', exact: true }).click();
    const code = page.getByText(command, { exact: true });
    await expect(code).toBeVisible();
    expect(await contrastRatio(code)).toBeGreaterThanOrEqual(4.5);
    expect(
      await code.evaluate(
        (e) => e.parentElement!.scrollWidth - e.parentElement!.clientWidth,
      ),
    ).toBe(0);
    const panel = page.getByRole('region', { name: 'Merge readiness' });
    for (const control of [
      panel.getByRole('link', { name: 'Docs' }),
      panel.getByRole('button', { name: 'Copy command' }),
      panel.getByRole('button', { name: 'Retry setup' }),
    ]) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
    }
    expect(writes).toBe(1);
    await panel.getByRole('button', { name: 'Retry setup' }).click();
    await page.getByRole('button', { name: 'Set up', exact: true }).click();
    await expect(panel.getByText('npm test', { exact: true })).toBeVisible();
    expect(writes).toBe(2);
    await expect(code).toHaveCount(0);
  });
});

test.describe('Review stack — mobile single-panel workspace', () => {
  test.use({ viewport: { width: 412, height: 915 } }); // Pixel 7

  test.beforeEach(async ({ page }) => {
    await installVisualViewportFixture(page);
    await seedCommonRoutes(page);
    await seedInspectorConfig(page);
    await page.route(
      '**/api/projects/dev/terminal-scripts?bindingKey=project',
      (route) =>
        route.fulfill({
          json: {
            success: true,
            data: {
              packageManager: 'npm',
              scripts: [{ name: 'test', command: 'vitest run' }],
            },
          },
        }),
    );
    // The file tree fetches its contents from /api/coding/files; seed a small
    // tree so file rows exist once expanded.
    await page.route('**/api/coding/files**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            { name: 'src', path: 'src', type: 'directory', children: [] },
            { name: 'README.md', path: 'README.md', type: 'file' },
          ],
        }),
      }),
    );
    // Project file previews accept only
    // workspace-relative paths rather than a caller-supplied filesystem root.
    await page.route('**/api/projects/dev/file-preview', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            path: 'README.md',
            status: 'ready',
            renderKind: 'text',
            content: '# Mobile workspace\n\nState stays here.',
          },
        }),
      }),
    );
  });

  test('the chat workspace header keeps the phone tool picker for the selected plan', async ({
    page,
  }) => {
    await enableChatWorkspacePreview(page);
    await openReviewStack(page, '?chat=conv-1');
    const header = page.locator('.chat-workspace-header');
    const picker = header.getByRole('button', {
      name: 'Switch tool, current: Chat',
    });
    await expect(picker).toBeVisible();
    expect((await picker.boundingBox())?.height).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    await selectCodingPane(page, 'Plan');
    await expect(
      page.getByRole('heading', { name: 'Shipping plan' }),
    ).toBeVisible();
    await openCodingView(page, 'Chat');
    await expect(picker).toBeVisible();
    await expect(
      header.getByText('Dev Agent Chat', { exact: true }),
    ).toBeVisible();
  });

  test('switches file, plan, and terminal panes without losing the selected file', async ({
    page,
  }) => {
    await openReviewStack(page, '?chat=conv-1');

    const dock = page.getByRole('region', { name: 'Chat dock', exact: true });
    await expect(dock).toBeVisible();
    await selectCodingPane(page, 'Files');
    await expect(dock).toBeHidden();
    const workbench = page.locator('.coding-workbench');
    await expect(
      workbench.getByRole('region', { name: 'Files', exact: true }),
    ).toBeVisible();
    await expect(workbench.getByRole('tab')).toHaveCount(0);

    await page.getByRole('button', { name: /^Switch tool, current:/ }).click();
    const tools = page.getByRole('dialog', { name: 'Tools', exact: true });
    const items = codingViewRail(page).getByRole('button');
    await expect(items.first()).toBeVisible();
    for (const item of await items.all()) {
      const bounds = await item.boundingBox();
      expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    }
    await page.keyboard.press('Escape');
    await expect(tools).toBeHidden();
    await expect(page.getByText('README.md', { exact: true })).toBeVisible();
    const readme = page
      .getByRole('region', { name: 'File tree', exact: true })
      .getByRole('button', { name: /README\.md$/ });
    await readme.click();
    await expect(
      page.getByText('State stays here.', { exact: false }),
    ).toBeVisible();

    await selectCodingPane(page, 'Plan');
    await expect(page.getByText('Workflow plan')).toBeVisible();

    await selectCodingPane(page, 'README.md');
    await expect(
      page.getByText('State stays here.', { exact: false }),
    ).toBeVisible();
    await selectCodingPane(page, 'Terminal');
    const terminal = page.locator('.coding-workbench__page--drill-in');
    // The head's "+" once a terminal is open, else the empty state's own
    // button; both open the picker. The head is the bar, above the page.
    const newTerminal = page
      .locator('.coding-workbench')
      .getByRole('button', { name: 'New terminal', exact: true })
      .first();
    await expect(newTerminal).toBeVisible();
    await setVisualViewport(page, 480, 12);
    await expect
      .poll(async () => {
        const box = await workbench.boundingBox();
        return box ? box.y + box.height : Number.POSITIVE_INFINITY;
      })
      .toBeLessThanOrEqual(492);
    await newTerminal.click();
    const terminalPicker = page.getByRole('dialog', { name: 'New terminal' });
    await expect(terminalPicker).toBeVisible();
    const terminalFilter = terminalPicker.getByRole('searchbox', {
      name: 'Filter terminal types',
    });
    await expect(terminalFilter).toBeVisible();
    await expect(terminalFilter).not.toBeFocused();
    const closeTerminalPicker = terminalPicker.getByRole('button', {
      name: 'Close new terminal',
    });
    const closeTerminalBox = await closeTerminalPicker.boundingBox();
    expect(closeTerminalBox?.height ?? 0).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    await closeTerminalPicker.click();
    await expect(terminalPicker).toHaveCount(0);
    await newTerminal.click();
    await page
      .getByRole('dialog', { name: 'New terminal' })
      .getByRole('button', { name: /Shell/ })
      .click();
    const view = terminal.getByRole('group', { name: 'Terminal' });
    const viewInput = view.getByRole('textbox', { name: 'Terminal input' });
    await expect(viewInput).not.toBeFocused();
    await view.click({ position: { x: 20, y: 20 } });
    await expect(viewInput).toBeFocused();
    await page.evaluate(() =>
      (
        window as typeof window & {
          __setTestVisualViewport: (height: number, offsetTop: number) => void;
        }
      ).__setTestVisualViewport(915, 0),
    );

    await openCodingView(page, 'Chat');
    await expect(dock).toBeVisible();

    for (const width of [390, 412, 430]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        ),
      ).toBe(false);
    }
  });
});
