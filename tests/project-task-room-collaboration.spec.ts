import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseProjectTaskRoomBrowserLiveSnapshot } from '@kontourai/station-contracts/project-task-room-browser';
import type { ProjectTaskRoomLiveCommand } from '@kontourai/station-sdk/client';
import { expect, type Page, type Route } from '@playwright/test';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import {
  e2eOperatorAuthorizationHeaders,
  readE2EOperatorCredential,
} from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import {
  allocateLiveStation,
  createProject,
  createRepository,
  createTaskFromProject,
  type LiveStation,
  pairBrowserDevice,
  prepareLiveStationBuild,
  publishTaskRoomAgentEdit,
  startStation,
  stopStation,
} from './helpers/live-station-task';
import { pairBrowser } from './live/helpers/station-instance.mjs';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

interface HeldBatch {
  readonly route: Route;
  readonly body: string;
  release(): void;
}

/** Holds the first request; every later one goes through. Settle the held
 * route before taking the handler away: `unroute` lets it through. */
async function installBatchHold(page: Page, pattern: string) {
  const held = deferred<HeldBatch>();
  let holding = false;
  await page.route(pattern, async (route, request) => {
    if (holding) return route.continue();
    holding = true;
    const release = deferred<void>();
    held.resolve({
      route,
      body: request.postData() ?? '',
      release: () => release.resolve(),
    });
    await release.promise;
  });
  return held;
}

async function documentReceipt(
  response: Pick<Awaited<ReturnType<Page['waitForResponse']>>, 'json'>,
) {
  const value: unknown = await response.json();
  if (
    !value ||
    typeof value !== 'object' ||
    !('data' in value) ||
    !value.data ||
    typeof value.data !== 'object' ||
    !('kind' in value.data) ||
    (value.data.kind !== 'snapshot' && value.data.kind !== 'delta') ||
    !('revision' in value.data) ||
    typeof value.data.revision !== 'string' ||
    !('text' in value.data) ||
    typeof value.data.text !== 'string'
  )
    throw new Error('Room document response was malformed');
  return {
    revision: value.data.revision,
    text: value.data.text,
  };
}

async function liveFixtureCommand(
  page: Page,
  taskId: string,
  command: ProjectTaskRoomLiveCommand,
  expected = 'updated',
) {
  // Explicit server fixture seam for the retained cursor/watch protocol. The
  // product journey below uses implicit presence and the visible Plan and Chat tabs.
  const response = await page.evaluate(
    async ({ taskId, command }) => {
      const result = await fetch(
        `/api/tasks/${encodeURIComponent(taskId)}/room/live`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(command),
        },
      );
      return { status: result.status, body: await result.json() };
    },
    { taskId, command },
  );
  expect(response.status).toBe(200);
  const envelope = response.body as { data: Record<string, unknown> };
  const snapshot = parseProjectTaskRoomBrowserLiveSnapshot({
    type: 'live',
    ...envelope.data,
  });
  if (!snapshot)
    throw new Error('Live fixture command returned an invalid projection');
  expect(snapshot.result?.outcome).toBe(expected);
  return snapshot;
}

function participants(page: Page) {
  return page
    .getByRole('region', { name: 'Present in this Task' })
    .getByRole('list', { name: 'Live room participants' })
    .getByRole('listitem');
}
async function rawHistory(page: Page) {
  await page.getByRole('tab', { name: 'Details', exact: true }).click();
  const disclosure = page
    .locator('details')
    .filter({ has: page.getByText('Raw room history', { exact: true }) });
  const summary = disclosure.locator('summary');
  if ((await disclosure.getAttribute('open')) !== null) await summary.click();
  await summary.click();
  const history = disclosure.locator('pre');
  await expect(history).toBeVisible();
  return history;
}
async function expectAgentPresence(
  page: Page,
  taskId: string,
  sessionId: string,
  runId: string,
  expectedParticipants: number,
) {
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  // An old avatar alone can outlive a server restart. Wait for the full
  // published roster before issuing any fixture heartbeat.
  await expect(participants(page)).toHaveCount(expectedParticipants, {
    timeout: 15_000,
  });
  const here = page.getByRole('region', {
    name: 'Present in this Task',
    exact: true,
  });
  await expect(here).toHaveAttribute('data-viewer-actor-id', /\S+/);
  const viewerActorId = await here.getAttribute('data-viewer-actor-id');
  if (!viewerActorId) throw new Error('Viewer actor identity is unavailable');
  await expect(
    here.locator(`[data-actor-id=${JSON.stringify(viewerActorId)}]`),
  ).toBeVisible();
  const live = await liveFixtureCommand(
    page,
    taskId,
    { command: 'heartbeat' },
    'updated',
  );
  const agent = live.participants.find(
    (participant) =>
      participant.actor.kind === 'agent' &&
      participant.work.sessionId === sessionId,
  );
  expect(agent?.work.runId).toBe(runId);
  if (!agent) throw new Error('Published Agent is missing');
  await expect(
    page
      .getByRole('region', { name: 'Present in this Task' })
      .locator(`[data-actor-id="${agent.actor.actorId}"]`),
  ).toContainText(agent.actor.label);
  return live;
}

test.describe
  .serial('Project/Task room collaboration visual acceptance (#2890)', () => {
    test.setTimeout(180_000);
    let live: LiveStation;
    let fixtureRoot = '';
    let controlRoot = '';
    let taskRoomControlSocket = '';

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(240_000);
      fixtureRoot = realpathSync(
        mkdtempSync(join(tmpdir(), 'station-room-acceptance-')),
      );
      controlRoot = mkdtempSync(join(realpathSync('/tmp'), 'station-room-'));
      taskRoomControlSocket = join(controlRoot, 'control.sock');
      live = await allocateLiveStation(
        'station-room-acceptance-home-',
        'room-acceptance',
      );
      await prepareLiveStationBuild(live);
      await startStation(live, false, {
        taskRoomControlSocket,
        logFile: testInfo.outputPath(`${live.instance}.log`),
      });
      const credential = readE2EOperatorCredential(live.home);
      await seedE2EFirstRunDecision(live.api, credential);
      await seedE2EUsageTelemetryDisclosure(live.api, credential);
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(180_000);
      let stopError: unknown;
      if (live) {
        try {
          await stopStation(live);
        } catch (error) {
          stopError = error;
        }
      }
      if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
      if (controlRoot) rmSync(controlRoot, { recursive: true, force: true });
      if (
        live?.home &&
        !stopError &&
        testInfo.status === testInfo.expectedStatus
      )
        rmSync(live.home, { recursive: true, force: true });
      if (stopError)
        throw new Error(
          `Failed to stop isolated Station instance ${live.instance}; preserved diagnostic home ${live.home}`,
          { cause: stopError },
        );
    });

    test('shows an actual implicit-presence refusal and recovers when the Task is reopened', async ({
      page,
    }, testInfo) => {
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      const repository = join(fixtureRoot, 'refusal-worktree');
      await createRepository(repository, 'room-refusal');
      await createProject(page, 'room-refusal', repository);
      const pattern = '**/api/tasks/*/room/live';
      let refused = 0;
      // Deliberate command-transport fault: before any membership exists, ask
      // the real server to announce. Forward its canonical forbidden receipt
      // unchanged; do not fabricate success, a snapshot, or membership.
      await page.route(pattern, async (route) => {
        if (
          route.request().method() !== 'POST' ||
          route.request().postDataJSON().command !== 'join' ||
          refused
        ) {
          await route.continue();
          return;
        }
        refused += 1;
        const response = await route.fetch({
          postData: { command: 'announce' },
        });
        expect(response.status()).toBe(200);
        expect(await response.json()).toMatchObject({
          success: true,
          data: { kind: 'available', result: { outcome: 'forbidden' } },
        });
        await route.fulfill({ response });
      });
      try {
        await createTaskFromProject(
          page,
          live,
          'room-refusal',
          'Live room refusal',
          repository,
          'room-refusal',
        );
        await page.getByRole('tab', { name: 'Chat', exact: true }).click();

        // Hanging below the header's controls, not among them.
        const alert = page
          .locator('.task-room-presence-notice')
          .filter({ hasText: "Others can't see that you're here." });
        await expect(alert).toBeVisible();
        await expect(
          page.getByRole('button', {
            name: /Join room|Announce work|Leave room/,
          }),
        ).toHaveCount(0);
        expect(refused).toBe(1);
        const visualRoot = mkdtempSync(
          join(process.cwd(), '.kontourai', 'live-refusal-browser-'),
        );
        console.log(`[live-refusal-browser] ${visualRoot}`);
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await alert.scrollIntoViewIfNeeded();
          await expect(alert).toBeInViewport();
          await page.screenshot({
            path: testInfo.outputPath(`live-refusal-${width}.png`),
            fullPage: true,
          });
          copyFileSync(
            testInfo.outputPath(`live-refusal-${width}.png`),
            join(visualRoot, `live-refusal-${width}.png`),
          );
        }
        await page.unroute(pattern);
        await page.reload();
        await expect(
          page
            .getByRole('region', { name: 'Present in this Task' })
            .getByRole('listitem'),
        ).toHaveCount(1);
        await expect(alert).toHaveCount(0);
        expect(refused).toBe(1);
      } finally {
        await page.unroute(pattern);
      }
    });

    test('renders Task collaboration member names and avatars', async ({
      page,
    }, testInfo) => {
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      const credential = readE2EOperatorCredential(live.home);
      const toggled = await fetch(
        `${live.api}/api/feature-previews/task-collaboration`,
        {
          method: 'PUT',
          headers: {
            ...e2eOperatorAuthorizationHeaders(credential),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ enabled: true }),
        },
      );
      expect(toggled.ok).toBe(true);
      const repository = join(fixtureRoot, 'collaboration-render');
      await createRepository(repository, 'collaboration-render');
      await createProject(page, 'collaboration-render', repository);
      const taskId = await createTaskFromProject(
        page,
        live,
        'collaboration-render',
        'Review the shared Task',
        repository,
        'collaboration-render',
      );
      const participants = ['Alice', 'Bob'].map((name) => ({
        actor: {
          actorId: `fixture-${name}`,
          kind: 'human',
          label: name,
          standing: 'member',
        },
        work: {
          sessionId: 'fixture-generation',
          workName: 'Review',
          workState: 'working',
          startedAt: 1,
        },
        publication: 'published',
      }));
      const liveSnapshot = {
        generation: 'fixture-generation',
        viewerActorId: 'fixture-Alice',
        scope: { projectId: 'collaboration-render', taskId },
        state: 'active',
        participants,
        panes: [],
        cursors: [],
      };
      const revision = `swsr-v1:${'a'.repeat(64)}`;
      const snapshot = {
        type: 'snapshot',
        generation: 'fixture-generation',
        viewerActorId: 'fixture-Alice',
        live: liveSnapshot,
        document: { kind: 'snapshot', revision, floor: revision, text: '' },
      };
      await page.route(`**/api/tasks/${taskId}/room/events*`, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
        }),
      );
      await page.route(`**/api/tasks/${taskId}/room/history*`, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          json: {
            success: true,
            data: {
              kind: 'available',
              records: ['Alice', 'Bob'].map((name, index) => ({
                actor: {
                  kind: 'human',
                  id: `fixture-${name}`,
                  label: name,
                  standing: 'member',
                },
                sequence: index + 1,
                occurredAt: '2026-10-29T10:00:00.000Z',
                body: {
                  kind: 'human-message',
                  text:
                    index === 0
                      ? 'I have reviewed the plan.'
                      : 'I will take the next change.',
                },
                digests: {
                  proposal: 'a'.repeat(64),
                  checkpoint: 'b'.repeat(64),
                },
                integrity: 'L0',
              })),
              checkpoint: {
                throughSeq: 2,
                checkpointDigest: 'c'.repeat(64),
                retainedAnchorSeq: 0,
                retainedAnchorDigest: 'd'.repeat(64),
              },
              hasMore: false,
              integrity: 'L0',
            },
          },
        }),
      );
      await page.goto(
        `${live.ui}/tasks/${encodeURIComponent(taskId)}?taskView=conversation`,
      );
      const history = page.getByRole('list', { name: 'Task room history' });
      await expect(history.getByText('Alice', { exact: true })).toBeVisible();
      await expect(history.getByText('Bob', { exact: true })).toBeVisible();
      const avatars = page.getByRole('region', {
        name: 'Present in this Task',
      });
      await expect(avatars.getByText('Alice', { exact: true })).toHaveCount(1);
      await expect(avatars.getByText('Bob', { exact: true })).toHaveCount(1);
      await expect(
        page.getByRole('button', { name: 'Ask an agent' }),
      ).toBeEnabled();
      const target = process.env.STATION_ROOM_MEMBER_SHOTS_DIR;
      if (target) mkdirSync(target, { recursive: true });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(
            history.getByText('Alice', { exact: true }),
          ).toBeVisible();
          await expect
            .poll(async () => {
              const before = await history.boundingBox();
              await page.evaluate(
                () =>
                  new Promise<void>((resolve) =>
                    requestAnimationFrame(() =>
                      requestAnimationFrame(() => resolve()),
                    ),
                  ),
              );
              const after = await history.boundingBox();
              return (
                before !== null &&
                JSON.stringify(before) === JSON.stringify(after)
              );
            })
            .toBe(true);
          const filename = `collaboration-${theme}-${width}.png`;
          await page.screenshot({
            path: testInfo.outputPath(filename),
            fullPage: true,
            animations: 'disabled',
          });
          if (target)
            copyFileSync(testInfo.outputPath(filename), join(target, filename));
        }
      }
    });

    test('reviews the saved Task brief and pauses an agent request after an edit in another tab', async ({
      page,
    }, testInfo) => {
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      const slug = 'brief-review';
      const repository = join(fixtureRoot, slug);
      await createRepository(repository, slug);
      await createProject(page, slug, repository);
      const taskId = await createTaskFromProject(
        page,
        live,
        slug,
        'Check the launch window',
        repository,
        slug,
      );
      const taskUrl = page.url();
      await page.getByRole('tab', { name: 'Plan', exact: true }).click();
      await page
        .getByRole('button', { name: 'Edit plan', exact: true })
        .click();
      const saveBrief = async (text: string) => {
        const saved = page.waitForResponse(
          `**/api/tasks/${encodeURIComponent(taskId)}/room/batches`,
        );
        await page
          .getByRole('textbox', { name: 'Plan', exact: true })
          .fill(text);
        const response = await saved;
        expect(response.status()).toBe(200);
        expect(await response.json()).toMatchObject({
          data: { kind: 'committed', text },
        });
      };
      const target = process.env.STATION_ROOM_MEMBER_SHOTS_DIR;
      if (target) mkdirSync(target, { recursive: true });
      const appearance = await page.context().newPage();
      await appearance.goto(`${live.ui}/appearance`);
      for (const theme of ['light', 'dark'] as const) {
        const mode = appearance.getByRole('radiogroup', {
          name: 'Mode',
          exact: true,
        });
        const savedTheme = appearance.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/me/preferences' &&
            response.request().method() === 'PATCH' &&
            response.request().postDataJSON()?.theme === theme,
        );
        await mode
          .getByText(theme === 'light' ? 'Light' : 'Dark', { exact: true })
          .click();
        expect(await (await savedTheme).json()).toMatchObject({
          success: true,
          data: { values: { theme } },
        });
        const first = 'Release on Friday at 10 am.';
        const updated = 'Release on Monday at 9 am after support signs off.';
        await saveBrief(first);
        const draft = await page.context().newPage();
        // Only discovery is simulated. No engine is needed or permitted here.
        await draft.route('**/api/orchestration/delegations/options', (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                targets: [{ id: 'planner', name: 'Planner', ready: true }],
              },
            },
          }),
        );
        let attempts = 0;
        await draft.route('**/api/orchestration/delegations', async (route) => {
          if (route.request().method() !== 'POST') return route.continue();
          attempts++;
          await route.abort();
        });
        await draft.goto(taskUrl);
        await draft.getByRole('tab', { name: 'Chat', exact: true }).click();
        await expect(draft.locator('html')).toHaveAttribute(
          'data-theme',
          theme,
        );
        await draft.getByRole('button', { name: 'Ask an agent' }).click();
        await draft
          .getByRole('option', { name: /Planner Agent @planner/ })
          .click();
        const message = draft.getByRole('textbox', {
          name: 'Message the Task',
        });
        await message.fill('Check staffing for this time.');
        const preview = draft.getByRole('button', {
          name: 'Task context',
          exact: true,
        });
        await preview.press('Enter');
        const dialog = draft.getByRole('dialog', {
          name: 'Task brief',
          exact: true,
        });
        await expect(dialog.getByText(first, { exact: true })).toBeVisible();
        await dialog.getByText('Version details').press('Enter');
        await expect(dialog.getByText('Document revision')).toBeVisible();
        await dialog.getByRole('button', { name: 'Done', exact: true }).click();
        await saveBrief(updated);
        await draft.getByRole('button', { name: 'Ask Planner' }).click();
        const changed = draft.getByRole('dialog', { name: 'Brief changed' });
        await expect(changed.getByText(updated, { exact: true })).toBeVisible();
        const accept = changed.getByRole('button', {
          name: 'Use updated brief',
        });
        await expect(changed).toBeFocused();
        await draft.keyboard.press('Shift+Tab');
        await expect(accept).toBeFocused();
        for (const width of [390, 1440]) {
          await draft.setViewportSize({ width, height: 900 });
          // Wait for the responsive layer to commit before checking focus.
          await expect
            .poll(() =>
              changed.evaluate((node) => !!node.closest('[data-sheet]')),
            )
            .toBe(width === 390);
          await expect(accept).toBeFocused();
          await expect(accept).toBeInViewport();
          await expect(
            changed.getByText(updated, { exact: true }),
          ).toBeInViewport();
          expect(
            await changed.evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(1);
          const filename = `brief-changed-${theme}-${width}.png`;
          await draft.screenshot({
            path: testInfo.outputPath(filename),
            animations: 'disabled',
          });
          if (target)
            copyFileSync(testInfo.outputPath(filename), join(target, filename));
        }
        await draft.keyboard.press('Enter');
        await expect(changed).toBeHidden();
        await expect(message).toHaveValue('Check staffing for this time.');
        expect(attempts).toBe(0);
        await draft.close();
      }
      await appearance.close();
    });

    test('implicitly joins, autosaves, converges, revokes, and restores with retained live-command fixtures', async ({
      browser,
      page: owner,
    }, testInfo) => {
      testInfo.setTimeout(180_000);
      await pairBrowser(owner, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      await expect(
        owner.getByRole('region', { name: 'Station access required' }),
      ).toHaveCount(0);

      const repository = join(fixtureRoot, 'shared-worktree');
      await createRepository(repository, 'room-acceptance');
      await createProject(owner, 'room-acceptance', repository);
      const taskId = await createTaskFromProject(
        owner,
        live,
        'room-acceptance',
        'Shared room acceptance',
        repository,
        'room-acceptance',
      );

      const operatorCredential = readE2EOperatorCredential(live.home);
      const paired = await pairBrowserDevice(
        live,
        operatorCredential,
        'Collaboration peer',
      );
      const cookieScope = createHash('sha256')
        .update(paired.environmentId)
        .digest('hex')
        .slice(0, 16);
      const peerContext = await browser.newContext();
      await peerContext.addCookies([
        {
          name: `station-device-${cookieScope}`,
          value: paired.credential,
          url: live.ui,
          httpOnly: true,
          sameSite: 'Strict',
        },
      ]);
      const peer = await peerContext.newPage();
      try {
        const taskUrl = `${live.ui}/tasks/${encodeURIComponent(taskId)}`;
        // The browser can forget its cookie after a 401. Check the original
        // Device credential separately so a signed-out page alone cannot pass.
        const peerRoomStatus = async () => {
          const response = await fetch(
            `${live.api}/api/tasks/${encodeURIComponent(taskId)}/room`,
            { headers: { Authorization: `Bearer ${paired.credential}` } },
          );
          await response.body?.cancel();
          return response.status;
        };
        expect(await peerRoomStatus()).toBe(200);
        await Promise.all([owner.goto(taskUrl), peer.goto(taskUrl)]);
        for (const [name, context] of [
          ['owner', owner],
          ['peer', peer],
        ] as const) {
          const roomProbe = await context.evaluate(async (id) => {
            const response = await fetch(
              `/api/tasks/${encodeURIComponent(id)}/room`,
            );
            return { status: response.status, body: await response.text() };
          }, taskId);
          expect(roomProbe, `${name} room endpoint`).toMatchObject({
            status: 200,
          });
          await expect(
            context.getByRole('tab', { name: 'Overview', exact: true }),
          ).toHaveAttribute('aria-selected', 'true');
          await context.getByRole('tab', { name: 'Chat', exact: true }).click();
          await expect(
            context.getByRole('textbox', { name: 'Message the Task' }),
          ).toBeVisible();
          await expect(participants(context)).toHaveCount(2, {
            timeout: 15_000,
          });
        }

        await owner.reload();
        await expect(participants(owner)).toHaveCount(2, { timeout: 15_000 });
        await expect(
          owner.getByRole('button', {
            name: /Join room|Announce work|Leave room/,
          }),
        ).toHaveCount(0);
        const peerActorId = await peer
          .locator('[data-viewer-actor-id]')
          .first()
          .getAttribute('data-viewer-actor-id');
        if (!peerActorId)
          throw new Error('Peer viewer identity is unavailable');
        const paneId = `task-room-editor:${taskId}`;
        await liveFixtureCommand(owner, taskId, {
          command: 'watch',
          paneId,
          targetActorId: peerActorId,
        });
        await liveFixtureCommand(owner, taskId, {
          command: 'follow',
          paneId,
          targetActorId: peerActorId,
        });
        await Promise.all([
          owner.getByRole('tab', { name: 'Plan', exact: true }).click(),
          peer.getByRole('tab', { name: 'Plan', exact: true }).click(),
        ]);
        await Promise.all([
          owner.getByRole('button', { name: 'Edit plan', exact: true }).click(),
          peer.getByRole('button', { name: 'Edit plan', exact: true }).click(),
        ]);
        const ownerDocument = owner.getByRole('textbox', {
          name: 'Plan',
          exact: true,
        });
        await ownerDocument.fill('Owner and peer share this durable text.');
        const stoppedAfterEdit = await liveFixtureCommand(
          owner,
          taskId,
          { command: 'heartbeat' },
          'updated',
        );
        expect(
          stoppedAfterEdit.panes.find((pane) => pane.paneId === paneId),
        ).toBeUndefined();

        await expect(
          peer.getByRole('textbox', { name: 'Plan', exact: true }),
        ).toHaveValue('Owner and peer share this durable text.');
        await liveFixtureCommand(owner, taskId, {
          command: 'follow',
          paneId,
          targetActorId: peerActorId,
        });
        const peerCursorResponse = peer.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname.endsWith('/room/live') &&
            (response.request().postDataJSON() as ProjectTaskRoomLiveCommand)
              .command === 'cursor',
        );
        const peerDocument = peer.getByRole('textbox', {
          name: 'Plan',
          exact: true,
        });
        await peerDocument.click();
        await peerDocument.press('ControlOrMeta+A');
        const peerCursor = await peerCursorResponse;
        const peerCursorBody = (await peerCursor.json()) as {
          data?: { result?: { outcome?: string } };
        };
        expect(peerCursorBody.data?.result?.outcome).toBe('updated');
        await expect(
          owner.getByRole('complementary', { name: 'Remote selections' }),
        ).toContainText('selection 0–39');
        await owner.getByRole('textbox', { name: 'Plan', exact: true }).click();
        const stoppedAfterInput = await liveFixtureCommand(
          owner,
          taskId,
          { command: 'heartbeat' },
          'updated',
        );
        expect(
          stoppedAfterInput.panes.find((pane) => pane.paneId === paneId),
        ).toBeUndefined();

        await Promise.all([
          owner.getByRole('tab', { name: 'Chat', exact: true }).click(),
          peer.getByRole('tab', { name: 'Chat', exact: true }).click(),
        ]);
        await peer
          .getByRole('textbox', { name: 'Message the Task' })
          .fill('Peer is working in the same Task room.');
        await peer.getByRole('button', { name: 'Send to task room' }).click();
        await expect(
          owner.getByRole('list', { name: 'Task room history' }),
        ).toContainText('Peer is working in the same Task room.');
        await expect(await rawHistory(owner)).not.toContainText(
          'revision-evidence-v1:',
        );
        await Promise.all([
          owner.getByRole('tab', { name: 'Plan', exact: true }).click(),
          peer.getByRole('tab', { name: 'Plan', exact: true }).click(),
        ]);

        const sharedBase = 'Owner and peer share this durable text.';
        const ownerConcurrent =
          'Owner and peer share this durable text. Concurrent owner insert.';
        const peerConcurrent = 'Owner and peer share this text.';
        const converged =
          'Owner and peer share this text. Concurrent owner insert.';
        const batchPattern = `**/api/tasks/${encodeURIComponent(taskId)}/room/batches`;
        const [ownerBatchHold, peerBatchHold] = await Promise.all([
          installBatchHold(owner, batchPattern),
          installBatchHold(peer, batchPattern),
        ]);
        await ownerDocument.fill(ownerConcurrent);
        await peerDocument.fill(peerConcurrent);
        const [heldOwnerBatch, heldPeerBatch] = await Promise.all([
          ownerBatchHold.promise,
          peerBatchHold.promise,
        ]);
        expect(heldOwnerBatch.body).not.toBe(heldPeerBatch.body);

        // Both opaque plans were minted from `sharedBase`. Send the insert
        // first but withhold its response; then send and deliver the delete so
        // request, SSE, and response observations arrive in different orders.
        const ownerServerResponse = await heldOwnerBatch.route.fetch();
        expect(ownerServerResponse.status()).toBe(200);
        const ownerServerEnvelope = (await ownerServerResponse.json()) as {
          data?: { kind?: string; text?: string };
        };
        expect(ownerServerEnvelope).toMatchObject({
          data: { kind: 'committed', text: ownerConcurrent },
        });
        const peerServerResponse = await heldPeerBatch.route.fetch();
        expect(peerServerResponse.status()).toBe(200);
        const peerServerEnvelope = (await peerServerResponse.json()) as {
          data?: { kind?: string; text?: string; reason?: string };
        };
        expect(
          peerServerEnvelope,
          'concurrent delete settlement',
        ).toMatchObject({
          data: { kind: 'committed', text: converged },
        });
        await heldPeerBatch.route.fulfill({ response: peerServerResponse });
        heldPeerBatch.release();
        await expect(peerDocument).toHaveValue(converged);
        // The held response never arrives, so the editor repeats the same
        // edit without being asked. Listen before the first one ends.
        const duplicateRequest = owner.waitForRequest(
          (request) =>
            request.method() === 'POST' &&
            new URL(request.url()).pathname.endsWith('/room/batches'),
        );
        const duplicateResponse = owner.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname.endsWith('/room/batches'),
        );
        await heldOwnerBatch.route.abort('connectionfailed');
        heldOwnerBatch.release();
        // Only now: ending the hold sends every request still held to Station,
        // the first one too, and lets the repeated one through.
        await owner.unroute(batchPattern);
        expect((await duplicateRequest).postData()).toBe(heldOwnerBatch.body);
        const duplicateReceipt = await duplicateResponse;
        expect(duplicateReceipt.status()).toBe(200);
        const duplicateEnvelope = duplicateReceipt.json() as Promise<{
          data?: { kind?: string };
        }>;
        await expect(duplicateEnvelope).resolves.toMatchObject({
          data: { kind: 'duplicate' },
        });
        // Independent authenticated receipt; this read does not publish into
        // the browser query cache or trigger editor convergence.
        const retryDocument = await owner.request.get(
          `${live.ui}/api/tasks/${encodeURIComponent(taskId)}/room/document`,
        );
        expect(retryDocument.status()).toBe(200);
        const retryAuthoritative = await documentReceipt(retryDocument);
        expect(retryAuthoritative.text).toBe(converged);
        await expect(
          owner
            .getByRole('region', { name: 'Task room editor' })
            .getByRole('status')
            .filter({ hasText: /^Saved$/ }),
        ).toBeVisible();
        await expect(ownerDocument).toHaveValue(retryAuthoritative.text);
        await expect(ownerDocument).toHaveAttribute(
          'data-station-working-revision',
          retryAuthoritative.revision,
        );
        await expect(peerDocument).toHaveValue(retryAuthoritative.text);

        // A reconnect snapshot can supersede and cancel the document GET.
        // Publish a new revision while both browsers are offline so neither
        // pre-disconnect editor can pass by retaining its cached text.
        expect(sharedBase).not.toBe(converged);
        await Promise.all([
          owner.context().setOffline(true),
          peerContext.setOffline(true),
        ]);
        for (const page of [owner, peer])
          await expect
            .poll(() => page.evaluate(() => navigator.onLine))
            .toBe(false);
        // Chromium can keep reading an established stream while offline.
        // Stop its source so the edit must cross a new connection.
        await stopStation(live);
        await startStation(live, false, {
          taskRoomControlSocket,
          logFile: testInfo.outputPath('offline-restart.log'),
        });

        const agentText =
          'The Station agent settled this authoritative shared edit.';
        // Controlled fake-agent publication through the dispatcher fixture;
        // this does not exercise a real provider turn.
        const agentEdit = await publishTaskRoomAgentEdit(
          taskRoomControlSocket,
          {
            taskId,
            agentId: 'station',
            desiredText: agentText,
          },
        );
        expect(agentEdit).toMatchObject({
          kind: 'published',
          taskId,
          agentId: 'station',
          text: agentText,
        });
        expect(agentEdit.revision).not.toBe(retryAuthoritative.revision);
        expect(agentEdit.revision).toMatch(/^swsr-v2:[0-9a-f]{64}$/);
        for (const page of [owner, peer]) {
          await expect(page.locator('body')).not.toContainText(agentText);
          await expect(
            page.locator(
              `[data-station-working-revision="${agentEdit.revision}"]`,
            ),
          ).toHaveCount(0);
        }
        const publications = [owner, peer].map((page) => {
          const commands: string[] = [];
          page.on('request', (request) => {
            if (
              request.method() !== 'POST' ||
              !new URL(request.url()).pathname.endsWith('/room/live')
            )
              return;
            const { command } =
              request.postDataJSON() as ProjectTaskRoomLiveCommand;
            if (command === 'join' || command === 'announce')
              commands.push(command);
          });
          return commands;
        });
        await Promise.all([
          owner.context().setOffline(false),
          peerContext.setOffline(false),
        ]);
        for (const page of [owner, peer]) {
          await expect(
            page.getByRole('tab', { name: 'Plan', exact: true }),
          ).toHaveAttribute('aria-selected', 'true');
          expect(new URL(page.url()).searchParams.get('taskView')).toBe('plan');
          const panel = page.getByRole('tabpanel', {
            name: 'Plan',
            exact: true,
          });
          await expect(panel).toBeVisible();
          // A protected-tree remount starts the fresh editor in preview mode.
          // Prove the selected view displays the durable text before editing.
          const mode = panel.getByRole('button', {
            name: /^(Edit|View) plan$/,
          });
          await expect(mode).toBeVisible();
          if ((await mode.textContent()) === 'Edit plan') {
            await expect(
              panel
                .getByText(agentText, { exact: true })
                .filter({ visible: true }),
            ).toBeVisible();
            await mode.click();
          }
        }
        for (const editor of [ownerDocument, peerDocument]) {
          await expect(editor).toHaveValue(agentText);
          await expect(editor).toHaveAttribute(
            'data-station-working-revision',
            agentEdit.revision,
          );
        }
        const humans = [stoppedAfterInput.viewerActorId, peerActorId].sort();
        let recoveredGeneration: string | undefined;
        for (const context of [owner, peer]) {
          const restored = await expectAgentPresence(
            context,
            taskId,
            agentEdit.sessionId,
            agentEdit.runId,
            3,
          );
          expect(restored.generation).not.toBe(stoppedAfterInput.generation);
          recoveredGeneration ??= restored.generation;
          expect(restored.generation).toBe(recoveredGeneration);
          expect(restored.viewerActorId).toBe(
            context === owner ? stoppedAfterInput.viewerActorId : peerActorId,
          );
          expect(
            restored.participants
              .filter((p) => p.actor.kind === 'human')
              .map((p) => p.actor.actorId)
              .sort(),
          ).toEqual(humans);
          expect(restored.participants).toHaveLength(3);
        }
        expect(publications).toEqual([
          ['join', 'announce'],
          ['join', 'announce'],
        ]);
        await expect(await rawHistory(owner)).toContainText(
          agentEdit.sessionId,
        );
        await owner.getByRole('tab', { name: 'Chat', exact: true }).click();
        await peer.getByRole('tab', { name: 'Plan', exact: true }).click();

        const peerEditor = peer.getByRole('textbox', {
          name: 'Plan',
          exact: true,
          includeHidden: true,
        });
        const peerComposer = peer.getByRole('textbox', {
          name: 'Message the Task',
          exact: true,
          includeHidden: true,
        });
        await expect(peerEditor).toHaveCount(1);
        await expect(peerEditor).toBeAttached();
        await expect(peerComposer).toHaveCount(1);
        await expect(peerComposer).toBeAttached();
        await expect(peerComposer).toBeHidden();

        const revoked = await fetch(
          `${live.api}/api/pairing/devices/${encodeURIComponent(paired.device.id)}`,
          {
            method: 'DELETE',
            headers: e2eOperatorAuthorizationHeaders(
              readE2EOperatorCredential(live.home),
            ),
          },
        );
        expect(revoked.status).toBe(200);
        await owner
          .getByRole('textbox', { name: 'Message the Task' })
          .fill('Revocation check.');
        await owner.getByRole('button', { name: 'Send to task room' }).click();
        await expect(
          peer
            .getByRole('status')
            .filter({ hasText: /^Request access to reconnect to / }),
        ).toBeVisible();
        await expect(
          peer.getByRole('button', { name: 'Review Station', exact: true }),
        ).toBeVisible();
        await expect(peerEditor).toHaveCount(0);
        await expect(peerComposer).toHaveCount(0);

        await owner.screenshot({
          path: testInfo.outputPath('project-task-room-owner.png'),
          fullPage: true,
        });
        await peer.screenshot({
          path: testInfo.outputPath('project-task-room-revoked-peer.png'),
          fullPage: true,
        });
        // Leave the revoked tab open: it must stay locked and quiet while the
        // Station restarts, without rejoining or retrying its old credential.
        const lockedTabRequests: string[] = [];
        peer.on('request', (request) => {
          const { pathname } = new URL(request.url());
          if (pathname.startsWith('/api/')) lockedTabRequests.push(pathname);
        });

        await stopStation(live);
        await startStation(live, false);
        const restartedJoin = owner.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname.endsWith('/room/live') &&
            response.request().postDataJSON()?.command === 'join',
        );
        await owner.goto(taskUrl);
        // Presence is implicit: await the browser's own join before issuing a
        // fixture heartbeat, without injecting or retrying a membership command.
        const joinedResponse = await restartedJoin;
        expect(joinedResponse.status()).toBe(200);
        const joinedEnvelope = (await joinedResponse.json()) as {
          data?: { result?: { outcome?: string } };
        };
        expect(['joined', 'refreshed']).toContain(
          joinedEnvelope.data?.result?.outcome,
        );
        const restartedRoomProbe = await owner.evaluate(async (id) => {
          const response = await fetch(
            `/api/tasks/${encodeURIComponent(id)}/room`,
          );
          return { status: response.status, body: await response.text() };
        }, taskId);
        if (restartedRoomProbe.status !== 200)
          throw new Error(
            `restarted room endpoint ${restartedRoomProbe.status}: ${restartedRoomProbe.body}`,
          );
        const restartedPresence = await expectAgentPresence(
          owner,
          taskId,
          agentEdit.sessionId,
          agentEdit.runId,
          2,
        );
        expect(
          restartedPresence.participants.some(
            (p) => p.actor.actorId === peerActorId,
          ),
        ).toBe(false);
        expect(publications[1]).toEqual(['join', 'announce']);
        expect(restartedPresence.cursors).toEqual([]);
        expect(restartedPresence.panes).toEqual([]);
        await owner.getByRole('tab', { name: 'Plan', exact: true }).click();
        await owner
          .getByRole('button', { name: 'Edit plan', exact: true })
          .click();
        await expect(
          owner.getByRole('textbox', { name: 'Plan', exact: true }),
        ).toHaveValue(agentText);
        await expect(
          owner.getByRole('complementary', { name: 'Remote selections' }),
        ).toHaveCount(0);
        await expect(
          owner.getByRole('button', { name: 'Stop watching' }),
        ).toHaveCount(0);
        await owner.getByRole('tab', { name: 'Chat', exact: true }).click();
        await expect(
          owner.getByRole('list', { name: 'Task room history' }),
        ).toContainText('Peer is working in the same Task room.');

        expect(lockedTabRequests).toEqual([]);
        await expect(
          peer.getByRole('button', { name: 'Review Station', exact: true }),
        ).toBeVisible();
        await expect(peerEditor).toHaveCount(0);
        expect(await peerRoomStatus()).toBe(401);
        await peer.goto(taskUrl);
        await expect(
          peer
            .getByRole('region', { name: 'Station access required' })
            .getByRole('heading', { name: 'Connect to your Station' }),
        ).toBeVisible();
        await expect(peerEditor).toHaveCount(0);
        await expect(peerComposer).toHaveCount(0);
        await expect(peer.locator('body')).not.toContainText(
          'Shared room acceptance',
        );
        await expect(peer.locator('body')).not.toContainText(agentText);
        await expect(peer.locator('body')).not.toContainText(
          'Peer is working in the same Task room.',
        );
      } finally {
        await peerContext.close();
      }
    });
  });
