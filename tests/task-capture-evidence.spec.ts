import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pairingScopePresetString } from '@kontourai/station-contracts/environment-security';
import { changeProjectAccess } from '@kontourai/station-sdk/project-access';
import {
  shareProjectTask,
  unshareProjectTask,
} from '@kontourai/station-sdk/project-shared-tasks';
import { expect, type Page } from '@playwright/test';
import { localLabEnvironment } from '../scripts/lib/local-collaboration-process.mjs';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import {
  allocateLiveStation,
  apiJson,
  approveGuestBrowserOnHost,
  createProject,
  createRepository,
  createTaskFromProject,
  type LiveStation,
  pairBrowserDevice,
  prepareLiveStationBuild,
  requestGuestBrowserAccess,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import {
  LOOPBACK_DEVICE,
  startLoopbackDeviceHub,
} from './helpers/loopback-device-hub';
import { pairBrowser } from './live/helpers/station-instance.mjs';

const deviceScreen = `<!doctype html><meta name="viewport" content="width=device-width">
<body style="margin:0;font:17px system-ui;background:#f4f5f7;color:#17202a">
<header style="padding:64px 20px 16px;background:#fff"><h1 style="margin:0;font-size:28px">Choose a plan</h1></header>
<section style="margin:16px;padding:20px;border-radius:14px;background:#fff"><h2 style="margin:0 0 8px">Team</h2><p>15 seats, 90 days of history</p><strong>$48 a month</strong></section>
<section style="margin:16px;padding:20px;border-radius:14px;background:#fff"><h2 style="margin:0 0 8px">Business</h2><p>Unlimited seats and history</p><strong>$120 a month</strong></section>
<button style="display:block;width:calc(100% - 32px);margin:16px;padding:16px;border:0;border-radius:14px;background:#0c7a5f;color:#fff;font:inherit">Start trial</button>`;

/** Writes as the paired person and fails with Station's own answer. */
async function send(page: Page, path: string, method: string, body: unknown) {
  const answer = await apiJson<{ success: boolean }>(page, path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(answer, `${method} ${path}`).toMatchObject({ success: true });
}

test.describe
  .serial('a Device capture through review and an evidenced reply', () => {
    let live: LiveStation;
    let root: string;
    let hub: Awaited<ReturnType<typeof startLoopbackDeviceHub>>;
    let environment: NodeJS.ProcessEnv;
    let screenshot: Buffer = Buffer.alloc(0);

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(360_000);
      root = mkdtempSync(join(tmpdir(), 'station-capture-review-'));
      hub = await startLoopbackDeviceHub(() => screenshot);
      live = await allocateLiveStation(
        'station-capture-home-',
        'capture-review',
      );
      environment = {
        ...localLabEnvironment(),
        // Only the scripted Agent may run here, never one installed on the host.
        STATION_E2E_SUPPRESS_NATIVE_ENGINE_ADOPTION: '1',
        STATION_DISABLE_LOGIN_PATH_RESOLVE: '1',
      };
      await prepareLiveStationBuild(live, environment);
      Object.assign(environment, {
        STATION_MOBILE_DEVICE_HUB_URL: hub.origin,
        STATION_LOCAL_ACCOUNTS: '1',
        STATION_PROJECT_SHARING: '1',
        STATION_AUTHENTICATION_ORIGIN: live.ui,
        ALLOWED_ORIGINS: live.ui,
        OTEL_SDK_DISABLED: 'true',
        AWS_EC2_METADATA_DISABLED: 'true',
      });
      await startStation(live, false, {
        environment,
        logFile: testInfo.outputPath('station.log'),
      });
      const credential = readE2EOperatorCredential(live.home);
      await seedE2EFirstRunDecision(live.api, credential);
      await seedE2EUsageTelemetryDisclosure(live.api, credential);
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      if (live) await stopStation(live, { environment });
      if (hub) await hub.close();
      if (testInfo.status !== testInfo.expectedStatus) return;
      if (root) rmSync(root, { recursive: true, force: true });
      if (live)
        rmSync(stationRootForLiveHome(live.home), {
          recursive: true,
          force: true,
        });
    });

    test('keeps the reply’s evidence through resolve, a guest’s withdrawal and restart', async ({
      browser,
      page,
    }, testInfo) => {
      testInfo.setTimeout(300_000);
      const mock = await browser.newPage({
        viewport: { width: 402, height: 874 },
      });
      await mock.setContent(deviceScreen);
      screenshot = await mock.screenshot();
      await mock.close();

      await pairBrowser(page, {
        home: live.home,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      await send(page, '/api/feature-previews/task-review', 'PUT', {
        enabled: true,
      });
      const repository = join(root, 'pricing-app');
      await createRepository(repository, 'main');
      const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: repository,
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
      await createProject(page, 'pricing-app', repository);
      const taskId = await createTaskFromProject(
        page,
        live,
        'pricing-app',
        'Check the plan picker on iPhone',
        repository,
        'main',
      );

      // The lead: a scripted ACP Agent using its own station-control session.
      const evidence = join(root, 'evidence.json');
      const record = join(root, 'agent.ndjson');
      await send(page, '/acp/connections', 'POST', {
        id: 'review-lead',
        name: 'Review lead',
        command: process.execPath,
        args: [
          resolve('tests/fixtures/review-lead-agent.mjs'),
          '--evidence',
          evidence,
          '--record',
          record,
        ],
        provideToolServers: ['station-control'],
      });
      // Standard pairing includes a host shell and starts an unconfined
      // session. Grant only orchestration so the ACP lead can answer inside
      // its own Task through Station Control.
      const phoneAccess = await pairBrowserDevice(
        live,
        readE2EOperatorCredential(live.home),
        'iPhone · Safari',
        pairingScopePresetString('delegation'),
      );
      const dispatched = await fetch(
        `${live.api}/api/tasks/${taskId}/dispatch`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${phoneAccess.credential}`,
            'Content-Type': 'application/json',
            Origin: live.ui,
          },
          body: JSON.stringify({
            agentId: 'review-lead',
            sourceSurface: 'capture-review',
          }),
        },
      );
      expect(dispatched.status, await dispatched.text()).toBe(200);

      await send(
        page,
        `/api/mobile-devices/hosts/local/devices/ios/${LOOPBACK_DEVICE.id}/sessions`,
        'POST',
        {},
      );
      await page.goto(
        `${live.ui}/tasks/${taskId}?taskView=review&reviewKind=capture`,
      );
      await page.getByRole('button', { name: 'Capture', exact: true }).click();
      const picker = page.getByRole('dialog', { name: 'Capture a Screen' });
      await expect(
        picker.getByRole('combobox', { name: 'Session' }),
      ).toContainText(`Device · ${LOOPBACK_DEVICE.name} · local`);
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
          `/api/tasks/${taskId}/review/device-captures`,
      );
      await picker.getByRole('button', { name: 'Capture Screen' }).click();
      const { capture } = (await (await saved).json()).data;
      expect(capture).toMatchObject({ taskId, sourceKind: 'device', commit });
      const image = page
        .getByRole('region', { name: 'Screen review' })
        .getByRole('img');
      await expect(image).toBeVisible();

      const target = page.getByRole('button', { name: 'Place region pin' });
      await target.focus();
      await target.press('ArrowDown');
      await target.press('Enter');
      const composer = page.getByRole('dialog', { name: 'New review comment' });
      await composer
        .getByRole('textbox', { name: 'New comment' })
        .fill('Does the Team plan still show the old seat count?');
      await composer
        .getByRole('button', { name: 'Comment', exact: true })
        .click();
      const thread = page.getByRole('article', {
        name: 'Thread 1',
        exact: true,
      });
      await expect(thread).toContainText('old seat count');

      const receipt = 'veritas-1797993318069';
      writeFileSync(
        evidence,
        JSON.stringify({
          body: 'It shows 15 seats, which matches the plan.',
          evidence: {
            commit,
            receiptRefs: [receipt],
            captureId: capture.captureId,
          },
        }),
      );
      await page.getByRole('button', { name: 'Send 1', exact: true }).click();
      await expect
        .poll(
          () => (existsSync(record) ? readFileSync(record, 'utf8') : 'no turn'),
          { timeout: 60_000 },
        )
        .toContain('"replies":[{"isError":false}]');

      const proof = async () => {
        await expect(thread).toContainText('It shows 15 seats');
        // Station checked the commit. A receipt is only what the Agent says.
        await expect(
          thread.getByRole('button', { name: commit.slice(0, 7), exact: true }),
        ).toBeVisible();
        await expect(
          thread.getByRole('button', {
            name: `${receipt} · claimed`,
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          thread.locator('.review-evidence .review-chip--positive'),
        ).toHaveCount(0);
        await expect(
          thread.getByRole('button', { name: 'Open evidence capture' }),
        ).toBeEnabled();
      };
      await proof();
      await page.screenshot({ path: testInfo.outputPath('replied.png') });

      await thread.hover();
      await thread
        .getByRole('button', { name: 'Resolve thread 1', exact: true })
        .click();
      await page.getByRole('button', { name: /^Resolved 1$/ }).click();
      await page.reload();
      await page.getByRole('button', { name: /^Resolved 1$/ }).click();
      await page
        .getByRole('button', { name: 'Expand thread 1', exact: true })
        .click();
      await proof();
      await expect(image).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('resolved.png') });

      // Share the Task with a Viewer, whose access never includes its review.
      const operator = {
        credential: readE2EOperatorCredential(live.home),
        credentialOrigin: live.api,
        authentication: 'required' as const,
        origin: live.api,
        timeoutMs: 15_000,
      };
      const read = async <T>(path: string) =>
        (await apiJson<{ data: T }>(page, path)).data;
      const project = await read<{ id: string }>('/api/projects/pricing-app');
      const task = await read<{ createdAt: string }>(`/api/tasks/${taskId}`);
      const enabled = await changeProjectAccess(
        live.api,
        'pricing-app',
        { kind: 'enable', localProjectId: project.id },
        operator,
      );
      if (enabled.kind !== 'enabled') throw new Error('Sharing is not enabled');
      const { scope } = enabled.view;
      const shared = await shareProjectTask(
        live.api,
        'pricing-app',
        { project: scope, task: { id: taskId, createdAt: task.createdAt } },
        operator,
      );
      if (shared.kind !== 'shared') throw new Error('The Task is not shared');
      const invitation = await changeProjectAccess(
        live.api,
        'pricing-app',
        {
          kind: 'invite',
          scope,
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        },
        operator,
      );
      if (invitation.kind !== 'invited') throw new Error('No invitation');
      const guest = await browser.newPage({
        hasTouch: true,
        storageState: { cookies: [], origins: [] },
        viewport: { width: 390, height: 844 },
      });
      await guest.goto(
        `${live.ui}/account/join#${new URLSearchParams({
          invitation: invitation.token,
          share: shared.publication.shareId,
        })}`,
      );
      await guest.getByRole('button', { name: 'Create an account' }).click();
      await guest.getByLabel('Username').fill('design.viewer');
      await guest.getByLabel('Password').fill('Viewer-acceptance-Aa1!234567');
      await guest
        .getByRole('button', { name: 'Create account and sign in' })
        .click();
      await guest.getByRole('button', { name: 'Accept invitation' }).click();
      const access = await requestGuestBrowserAccess(guest);
      await approveGuestBrowserOnHost(
        live,
        access.requestId,
        access.matchNumber,
      );
      const title = guest.getByRole('heading', {
        name: 'Check the plan picker on iPhone',
      });
      await expect(title).toBeVisible({ timeout: 15_000 });
      const privatePaths = [
        `/api/tasks/${taskId}/review`,
        `/api/tasks/${taskId}/review/captures/${capture.captureId}/content`,
      ];
      const guestReads = () =>
        guest.evaluate(
          (paths) =>
            Promise.all(paths.map(async (path) => (await fetch(path)).status)),
          privatePaths,
        );
      const sharedPath = `/api/projects/pricing-app/shared-work/${taskId}/document?share=${shared.publication.shareId}`;
      const sharedRead = () =>
        guest.evaluate(async (path) => (await fetch(path)).status, sharedPath);
      expect(await sharedRead()).toBe(200);
      for (const status of await guestReads())
        expect([403, 404]).toContain(status);

      // The link the guest had while it worked, to try again later.
      const link = guest.url();
      expect(link).toContain(shared.publication.shareId);
      await unshareProjectTask(
        live.api,
        'pricing-app',
        shared.publication.shareId,
        { project: scope, task: { id: taskId, createdAt: task.createdAt } },
        operator,
      );
      const withdrawn = async () => {
        await expect(
          guest.getByText('This Task is unavailable.', { exact: true }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(title).toHaveCount(0);
        expect(await sharedRead()).toBe(404);
        for (const status of await guestReads())
          expect([403, 404]).toContain(status);
      };
      await withdrawn();
      await guest.screenshot({ path: testInfo.outputPath('withdrawn.png') });

      await stopStation(live, { environment });
      await startStation(live, false, {
        environment,
        logFile: testInfo.outputPath('restarted.log'),
      });
      await guest.goto('about:blank');
      await guest.goto(link);
      await withdrawn();
      await page.goto(
        `${live.ui}/tasks/${taskId}?taskView=review&reviewKind=capture`,
      );
      await page.getByRole('button', { name: /^Resolved 1$/ }).click();
      await page
        .getByRole('button', { name: 'Expand thread 1', exact: true })
        .click();
      await proof();
      await expect(image).toBeVisible();
      await guest.close();
    });
  });
