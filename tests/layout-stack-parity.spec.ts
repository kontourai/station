/**
 * #2995 — the layout contract fields are honoured generically.
 *
 * A test-only plugin layout (`tests/fixtures/layout-stack-parity`, installed
 * through the real preview, consent and install API) declares
 * `primary: 'chat'`, `presentation: 'stack'` and two drill-ins. The dock's
 * Chat is suspended, ⌘D focuses the layout's Chat, the breadcrumb and the icon
 * rail drill in, and Back pops the stack. Built-in Coding declared the same
 * fields until its address moved to Chats (`routing.legacy-project.test.ts`).
 *
 * Nothing is intercepted: a real Station, a real installed plugin, the real
 * layout read that states the declaration, the real pane catalog.
 */

import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { WorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import { expect, type Page, test } from '@playwright/test';
import { authenticatedE2EFetch } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import {
  buildExamplePlugin,
  installPluginWithConsent,
} from './helpers/install-plugin';

const api = resolveE2EApiBase();
const projectSlug = 'layout-stack-parity';
const PLUGIN = 'layout-parity-review-workbench';
const PLUGIN_LAYOUT = 'review-workspace';
const evidenceRoot = join(
  process.cwd(),
  '.kontourai',
  'layout-stack-parity',
  basename(process.env.STATION_E2E_OUTPUT_DIR ?? 'manual'),
);

const subject = {
  /** The stack's navigation landmark. */
  navigation: 'Stack Parity navigation',
  /** Two of its drill-ins, by their rail names. */
  first: 'Parity notes',
  second: 'Parity checks',
  /** Text the first drill-in renders once it is the page. */
  firstContent: 'Parity notes drill-in',
};

let workspaceDir = '';

async function removeProject() {
  const response = await authenticatedE2EFetch(
    `${api}/api/projects/${projectSlug}`,
    { method: 'DELETE' },
  );
  if (response.status !== 404) expect(response.ok).toBe(true);
}

async function removePlugin() {
  const response = await authenticatedE2EFetch(
    `${api}/api/registry/plugins/${PLUGIN}`,
    { method: 'DELETE' },
  );
  if (response.status !== 404) expect(response.ok).toBe(true);
}

async function applyLayout(layoutId: string): Promise<void> {
  const response = await authenticatedE2EFetch(
    `${api}/api/projects/${projectSlug}/layouts/apply`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutId }),
    },
  );
  expect(response.status, await response.clone().text()).toBe(201);
}

const rail = (page: Page) => page.getByRole('navigation', { name: 'Views' });
const railItem = (page: Page, name: string) =>
  rail(page).getByRole('button', {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`),
  });
const setOpsCockpitPreview = (enabled: boolean) =>
  authenticatedE2EFetch(`${api}/api/feature-previews/ops-cockpit`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });

const chatPage = (page: Page) => page.locator('.coding-workbench__page--chat');
const drillInPage = (page: Page) =>
  page.locator('.coding-workbench__page--drill-in');
const centreChat = (page: Page) => page.locator('#chat-workspace-pane');
const crumbs = (page: Page) =>
  page
    .getByRole('navigation', { name: subject.navigation })
    .getByRole('list', { name: 'Breadcrumb' });

test.describe('layout contract fields a plugin layout declares (#2995)', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });
  test.use({ viewport: { width: 1180, height: 800 } });

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    await removeProject();
    await removePlugin();
    const installed = await installPluginWithConsent(
      api,
      resolve('tests/fixtures/layout-stack-parity'),
    );
    expect(installed.success, JSON.stringify(installed)).toBe(true);

    workspaceDir = mkdtempSync(join(tmpdir(), 'station-layout-stack-parity-'));
    const project = await authenticatedE2EFetch(`${api}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Layout Stack Parity',
        slug: projectSlug,
        workingDirectory: workspaceDir,
      }),
    });
    expect(project.status, await project.clone().text()).toBe(201);
    await applyLayout(`plugin:${PLUGIN}:${PLUGIN_LAYOUT}`);

    // The read states the declaration the host is chosen by; the fixture's
    // claim stands because its plugin was granted `layout.primaryChat`.
    const read = await authenticatedE2EFetch(
      `${api}/api/projects/${projectSlug}/layouts/${PLUGIN_LAYOUT}`,
    );
    expect(read.ok).toBe(true);
    expect((await read.json()).data).toMatchObject({
      primary: 'chat',
      presentation: 'stack',
    });
  });

  test.afterAll(async () => {
    expect((await setOpsCockpitPreview(false)).ok).toBe(true);
    const removed = await authenticatedE2EFetch(
      `${api}/api/registry/plugins/ops-cockpit`,
      { method: 'DELETE' },
    );
    expect([200, 404]).toContain(removed.status);
  });

  test.afterAll(async () => {
    await removeProject();
    await removePlugin();
    if (workspaceDir) rmSync(workspaceDir, { recursive: true, force: true });
  });

  test(`Chat is the centre, the dock's Chat is suspended, and the stack drills in and pops`, async ({
    page,
  }, testInfo) => {
    const mac = process.platform === 'darwin';
    const primary = mac ? 'Meta' : 'Control';

    // Control: off the layout, the dock's Chat is the ambient one.
    await page.goto(`/projects/${projectSlug}`);
    await expect(page.locator('#chat-dock')).toHaveCount(1, {
      timeout: 30_000,
    });

    await page.goto(`/projects/${projectSlug}/layouts/${PLUGIN_LAYOUT}`);
    await expect(chatPage(page)).toHaveAttribute('data-active', 'true', {
      timeout: 30_000,
    });
    await expect(centreChat(page)).toBeVisible();
    // One Chat controller: the layout's centre, and no dock Chat.
    await expect(page.locator('#chat-workspace-pane')).toHaveCount(1);
    await expect(page.locator('#chat-dock')).toHaveCount(0);
    await expect(
      page.getByRole('navigation', { name: subject.navigation }),
    ).toBeVisible();
    await expect(railItem(page, subject.first)).toBeVisible({
      timeout: 30_000,
    });
    await expect(railItem(page, subject.second)).toBeVisible();
    await expect(rail(page).locator('[aria-current="page"]')).toHaveCount(0);

    mkdirSync(evidenceRoot, { recursive: true });
    const landing = `${PLUGIN_LAYOUT}-chat.png`;
    await page.screenshot({
      path: testInfo.outputPath(landing),
      animations: 'disabled',
    });
    copyFileSync(testInfo.outputPath(landing), join(evidenceRoot, landing));

    // The rail drills in: the pane is the page, named in the breadcrumb.
    await railItem(page, subject.first).click();
    await expect(drillInPage(page)).toHaveAttribute('data-active', 'true');
    await expect(railItem(page, subject.first)).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page).toHaveURL(/[?&]pane=/);
    await expect(crumbs(page).getByRole('listitem').last()).toHaveText(
      subject.first,
    );
    await expect(
      drillInPage(page).getByText(subject.firstContent).first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect(centreChat(page)).toBeHidden();
    const drilled = `${PLUGIN_LAYOUT}-drill-in.png`;
    await page.screenshot({
      path: testInfo.outputPath(drilled),
      animations: 'disabled',
    });
    copyFileSync(testInfo.outputPath(drilled), join(evidenceRoot, drilled));

    // Back pops the stack to Chat — the browser's Back…
    await page.goBack();
    await expect(chatPage(page)).toHaveAttribute('data-active', 'true');
    await expect(centreChat(page)).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]pane=/);
    // …and the stack's own chord.
    await railItem(page, subject.second).click();
    await expect(drillInPage(page)).toHaveAttribute('data-active', 'true');
    await expect(crumbs(page).getByRole('listitem').last()).toHaveText(
      subject.second,
    );
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press(mac ? 'Meta+BracketLeft' : 'Alt+ArrowLeft');
    await expect(chatPage(page)).toHaveAttribute('data-active', 'true');

    // ⌘D from a drill-in returns to the layout's Chat page and never opens
    // the dock's Chat.
    await railItem(page, subject.first).click();
    await expect(drillInPage(page)).toHaveAttribute('data-active', 'true');
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press(`${primary}+KeyD`);
    await expect(chatPage(page)).toHaveAttribute('data-active', 'true');
    // The chord went to the layout's Chat (`requestCenterChatPage`), not
    // to the dock: no dock Chat appeared. A fresh Project has no open
    // conversation, so there is no composer to focus here; composer focus
    // is pinned with a seeded conversation in coding-stack-navigation.
    await expect(centreChat(page)).toBeVisible();
    await expect(page.locator('#chat-dock')).toHaveCount(0);
  });

  // Built-in Coding once gave its Terminal a panel under Chat, and its rail a
  // second Browser button. An app's stack has neither, also with both panes in
  // it: the layout may only name the app's own, so a person adds them.
  test('a Terminal and a Browser added to the stack open beside Chat like its own tools', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/projects/${projectSlug}/layouts/${PLUGIN_LAYOUT}`);
    await expect(railItem(page, subject.first)).toBeVisible({
      timeout: 30_000,
    });
    for (const tool of ['Terminal', 'Browser']) {
      await rail(page)
        .getByRole('button', { name: 'Add pane', exact: true })
        .click();
      const picker = page.getByRole('dialog', {
        name: 'Add a pane',
        exact: true,
      });
      await picker
        .getByRole('button', { name: `${tool} Add`, exact: true })
        .click({ timeout: 20_000 });
      await expect(picker).toBeHidden();
      const side = drillInPage(page);
      await expect(side).toBeVisible();
      await expect(railItem(page, tool)).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const chat = (await centreChat(page).boundingBox())!;
      const pane = (await side.boundingBox())!;
      expect(pane.x, tool).toBeGreaterThanOrEqual(chat.x + chat.width - 1);
      await expect(page.locator('.coding-workbench__lower')).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Open Browser pane' }),
      ).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath(`stack-${tool}-1440.png`),
        animations: 'disabled',
      });
    }
  });

  test('Ops Cockpit gates the work rail and keeps Chat available on desktop and phone', async ({
    page,
  }, testInfo) => {
    const source = resolve('examples/ops-cockpit');
    buildExamplePlugin(source);
    const installed = await installPluginWithConsent(api, source);
    expect(installed.success, JSON.stringify(installed)).toBe(true);
    await applyLayout('plugin:ops-cockpit:ops-cockpit');
    const route = `/projects/${projectSlug}/layouts/ops-cockpit`;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(route);
    await railItem(page, 'Work lanes').click();
    const work = drillInPage(page);
    await expect(
      work.getByText(
        'Enable Ops Cockpit in Settings → Advanced → Feature previews.',
      ),
    ).toBeVisible();
    await expect(work.getByRole('heading', { name: /^Needs you/ })).toHaveCount(
      0,
    );
    await expect(work.getByRole('button', { name: 'Orbit' })).toHaveCount(0);
    await railItem(page, 'Work lanes').click();
    await expect(work).toBeHidden();

    const taskTitle = 'Review the Ops Cockpit rollout';
    const task = await authenticatedE2EFetch(`${api}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: projectSlug, title: taskTitle }),
    });
    expect(task.status, await task.text()).toBe(201);
    expect((await setOpsCockpitPreview(true)).ok).toBe(true);
    await page.goto(route);
    await expect(centreChat(page)).toBeVisible();
    await railItem(page, 'Work lanes').click();
    const standing = page.getByRole('button', { name: 'Orbit' });
    const taskRow = work
      .getByRole('region', { name: 'Idle' })
      .getByRole('listitem')
      .filter({ hasText: taskTitle });
    await expect(
      work.getByRole('heading', { name: /^Needs you/ }),
    ).toBeVisible();
    await expect(taskRow).toBeVisible();
    await expect(centreChat(page)).toBeVisible();
    await expect
      .poll(async () => {
        const chat = await centreChat(page).boundingBox();
        const side = await work.boundingBox();
        return (
          !!chat &&
          !!side &&
          (chat.x + chat.width <= side.x || side.x + side.width <= chat.x)
        );
      })
      .toBe(true);
    await expect(standing).toBeVisible();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: testInfo.outputPath(`ops-cockpit-1440-${colorScheme}.png`),
        animations: 'disabled',
      });
    }
    await railItem(page, 'Work lanes').click();
    await expect(work).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(route);
    await page
      .getByRole('button', { name: 'Switch tool, current: Chat' })
      .click();
    await railItem(page, 'Work lanes').click();
    await expect(
      work.getByRole('heading', { name: /^Needs you/ }),
    ).toBeVisible();
    await expect(taskRow).toBeVisible();
    await expect(centreChat(page)).toBeHidden();
    const touchTarget = await standing.boundingBox();
    expect(touchTarget?.height).toBeGreaterThanOrEqual(44);
    await standing.click();
    await expect(standing).toHaveAttribute('aria-expanded', 'false');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: testInfo.outputPath(`ops-cockpit-390-${colorScheme}.png`),
        animations: 'disabled',
      });
    }
    await page
      .getByRole('navigation', { name: 'Ops Cockpit navigation' })
      .getByRole('button', { name: 'Back to Chat', exact: true })
      .click();
    await expect(centreChat(page)).toBeVisible();
  });

  test('realistic plugin pane opens from its catalog route and legacy Project bookmark at 390px', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const response = await authenticatedE2EFetch(
      `${api}/api/projects/${projectSlug}/panes`,
    );
    expect(response.ok).toBe(true);
    const {
      data,
    }: {
      data: { projectId: string; instances: WorkspacePaneInstance[] };
    } = await response.json();
    const descriptorId = `pane:plugin%3A${PLUGIN}:${PLUGIN_LAYOUT}:notes`;
    const provisioned = data.instances.find(
      (instance) => instance.descriptorId === descriptorId,
    );
    expect(provisioned).toBeDefined();
    if (!provisioned) throw new Error('Project catalog did not issue the pane');
    expect(provisioned.instanceId.length).toBeLessThanOrEqual(128);
    expect(provisioned.stateKey.length).toBeLessThanOrEqual(128);

    const sourceId = `plugin:${PLUGIN}:${PLUGIN_LAYOUT}`;
    const oldInstanceId = (projectId: string) =>
      `instance:${encodeURIComponent(`project:${projectId}:source:${sourceId}`)}:${descriptorId}`;
    expect(oldInstanceId(data.projectId).length).toBeGreaterThan(128);
    const paneUrl = (id: string) =>
      `/projects/${projectSlug}/panes/${encodeURIComponent(descriptorId)}/${encodeURIComponent(id)}`;
    const content = page.getByText('Parity notes drill-in', { exact: true });

    await page.goto(paneUrl(provisioned.instanceId));
    await expect(content).toBeVisible();
    await page.goto(paneUrl(oldInstanceId(data.projectId)));
    await expect(content).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('plugin-legacy-pane-390.png'),
      animations: 'disabled',
    });

    await page.goto(
      paneUrl(oldInstanceId('00000000-0000-0000-0000-000000000000')),
    );
    await expect(
      page
        .getByRole('alert')
        .getByText('Workspace pane not found', { exact: true }),
    ).toBeVisible();
    await expect(content).toHaveCount(0);
  });
});
