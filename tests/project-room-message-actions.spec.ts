import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createProject } from '@kontourai/station-sdk/client';
import { changeProjectAccess } from '@kontourai/station-sdk/project-access-client';
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';
import { localLabEnvironment } from '../scripts/lib/local-collaboration-process.mjs';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import {
  allocateLiveStation,
  type LiveStation,
  requestGuestBrowserAccess,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import { pairBrowser } from './live/helpers/station-instance.mjs';

/**
 * Reactions (#4796), edits and deletes (#4797) and channel files (#4812) on a
 * real isolated Station. Two paired browser contexts are two clients of the
 * operator; an invited contributor is a second person, acting through their
 * own account-bound browser session. Nothing here is mocked: every count,
 * edit, tombstone and file is the server's.
 *
 * The contributor acts through the API from their browser because a browser
 * guest's surface ("Available Projects") does not show the room; their room
 * UI is not exercised here.
 */

let live: LiveStation;
let operatorCredential = '';
const SLUG = 'room-actions';

async function operatorJson(
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  const response = await fetch(`${live.api}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${operatorCredential}`,
      'Content-Type': 'application/json',
      Origin: live.ui,
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}

/** SDK client options that act as the operator of the isolated Station. */
function operatorOptions() {
  const options = {
    origin: live.api,
    credential: operatorCredential,
    credentialOrigin: live.api,
    authentication: 'required' as const,
    timeoutMs: 15_000,
  };
  return options;
}

type Client = { context: BrowserContext; page: Page; room: Locator };
/**
 * The two operator clients, paired once for the whole block: the public
 * ui-bootstrap mint admits 5 per minute per peer, and this block must not
 * spend more of it than two browsers need.
 */
let clientA: Client;
let clientB: Client;

/** A browser paired as the operator through the real ui-bootstrap mint. */
async function pairClient(browser: Browser): Promise<Client> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await pairBrowser(page, {
    root: process.cwd(),
    instance: live.instance,
    serverPort: live.serverPort,
    uiOrigin: live.ui,
  });
  const room = page.getByRole('region', { name: 'Project room' }).first();
  return { context, page, room };
}

/** Opens the Project's room afresh on a paired client. */
async function openClient(
  client: Client,
  viewport = { width: 1440, height: 900 },
): Promise<Client> {
  await client.page.setViewportSize(viewport);
  await client.page.goto(`${live.ui}/projects/${SLUG}?section=room`);
  await expect(
    client.room.getByRole('textbox', { name: 'Message the project' }),
  ).toBeVisible({ timeout: 30_000 });
  return client;
}

async function send(room: Locator, text: string) {
  const composer = room.getByRole('textbox', { name: 'Message the project' });
  await composer.fill(text);
  await room.getByRole('button', { name: 'Send message' }).click();
  // Wait for the server's row, not the pending one: confirming can regroup it
  // under the previous message and move the rows under a resting pointer.
  const row = rowOf(room, text);
  await expect(row).toBeVisible();
  await expect(row).not.toHaveClass(/room-row--pending/);
  await expect(row.getByRole('button', { name: /^React to / })).toHaveCount(1);
}

function rowOf(room: Locator, text: string) {
  return room
    .locator('.room-row')
    .filter({ has: room.page().getByText(text, { exact: true }) });
}

/**
 * Desktop rows show their actions on hover or focus. Playwright counts an
 * `opacity: 0` bar as visible, so wait until the hover has really shown it.
 */
async function rowAction(room: Locator, text: string, name: string | RegExp) {
  const row = rowOf(room, text);
  await row.hover();
  await expect(row.locator('.room-row__actions')).toHaveCSS('opacity', '1');
  return row.getByRole('button', { name });
}

async function expectNoHorizontalScroll(page: Page) {
  const extra = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(extra).toBeLessThanOrEqual(0);
}

test.describe
  .serial('Project room message actions on a real Station (#4796, #4797, #4812)', () => {
    test.setTimeout(240_000);

    test.beforeAll(async ({ browser }, testInfo) => {
      testInfo.setTimeout(180_000);
      live = await allocateLiveStation('station-room-actions-', 'room-actions');
      await startStation(live, true, {
        logFile: testInfo.outputPath(`${live.instance}.log`),
        environment: {
          ...localLabEnvironment(),
          STATION_LOCAL_ACCOUNTS: '1',
          STATION_PROJECT_SHARING: '1',
          STATION_AUTHENTICATION_ORIGIN: live.ui,
          ALLOWED_ORIGINS: live.ui,
          STATION_LOG_LEVEL: 'error',
          OTEL_SDK_DISABLED: 'true',
          AWS_EC2_METADATA_DISABLED: 'true',
        },
      });
      operatorCredential = readE2EOperatorCredential(live.home);
      await seedE2EFirstRunDecision(live.api, operatorCredential);
      await seedE2EUsageTelemetryDisclosure(live.api, operatorCredential);
      const project = await createProject(
        live.api,
        { name: 'Room actions', slug: SLUG },
        operatorOptions(),
      );
      const opened = await operatorJson(`/api/projects/${SLUG}/room/init`, {
        method: 'POST',
        body: { expectedProjectId: project.id },
      });
      expect(opened.status, JSON.stringify(opened.body)).toBe(200);
      clientA = await pairClient(browser);
      clientB = await pairClient(browser);
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      await clientA?.context.close();
      await clientB?.context.close();
      if (!live) return;
      await stopStation(live);
      // `station start` builds into instance-named directories here; they are
      // build output, never evidence, and nothing else reclaims them.
      for (const output of ['dist-server', 'dist-ui'])
        rmSync(join(process.cwd(), `${output}-${live.instance}`), {
          recursive: true,
          force: true,
        });
      if (testInfo.status === testInfo.expectedStatus)
        rmSync(stationRootForLiveHome(live.home), {
          recursive: true,
          force: true,
        });
    });

    test('two clients: a reaction and its removal, an edit and a delete reach the other client and survive a reload', async () => {
      const a = await openClient(clientA);
      const b = await openClient(clientB);
      await send(a.room, 'Pricing copy is ready.');
      await expect(rowOf(b.room, 'Pricing copy is ready.')).toBeVisible();

      // React through the picker on A; B sees the count.
      await (
        await rowAction(a.room, 'Pricing copy is ready.', /^React to /)
      ).click();
      const picker = a.page.getByRole('dialog', { name: 'Add reaction' });
      await picker.getByRole('searchbox').fill('thumbs');
      await picker.getByRole('button', { name: '👍', exact: true }).click();
      const pillA = rowOf(a.room, 'Pricing copy is ready.').getByRole(
        'button',
        { name: /^👍 1:/ },
      );
      await expect(pillA).toHaveAttribute('aria-pressed', 'true');
      await expect(
        rowOf(b.room, 'Pricing copy is ready.').getByRole('button', {
          name: /^👍 1:/,
        }),
      ).toBeVisible();
      // A tap takes it back; B sees it go.
      await pillA.click();
      await expect(
        rowOf(b.room, 'Pricing copy is ready.').getByRole('group', {
          name: 'Reactions',
        }),
      ).toHaveCount(0);

      // Edit on A, through the composer; B sees it, and it survives reload.
      await send(a.room, 'Shipping on Friday.');
      await (
        await rowAction(a.room, 'Shipping on Friday.', 'Edit message')
      ).click();
      await expect(a.room.getByText('Editing message')).toBeVisible();
      const composer = a.room.getByRole('textbox', {
        name: 'Message the project',
      });
      await expect(composer).toHaveValue('Shipping on Friday.');
      await composer.fill('Shipping on Monday.');
      await a.room
        .getByRole('button', { name: 'Save edit', exact: true })
        .click();
      const edited = rowOf(a.room, 'Shipping on Monday.');
      await expect(edited.getByText('edited', { exact: true })).toBeVisible();
      await expect(
        rowOf(b.room, 'Shipping on Monday.').getByText('edited', {
          exact: true,
        }),
      ).toBeVisible();
      await a.page.reload();
      await expect(
        rowOf(a.room, 'Shipping on Monday.').getByText('edited', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(a.room.getByText('Shipping on Friday.')).toHaveCount(0);

      // Delete on A, after the confirmation; B sees the tombstone, and it
      // survives a reload on both.
      await send(a.room, 'Wrong channel, sorry.');
      await (
        await rowAction(a.room, 'Wrong channel, sorry.', 'Delete message')
      ).click();
      const confirm = a.page.getByRole('alertdialog', {
        name: 'Delete this message?',
      });
      await confirm
        .getByRole('button', { name: 'Delete', exact: true })
        .click();
      await expect(a.room.getByText('Wrong channel, sorry.')).toHaveCount(0);
      await expect(b.room.getByText('Wrong channel, sorry.')).toHaveCount(0);
      await expect(b.room.getByText('Message deleted')).toBeVisible();
      for (const client of [a, b]) {
        await client.page.reload();
        await expect(client.room.getByText('Message deleted')).toBeVisible({
          timeout: 30_000,
        });
        await expect(
          client.room.getByText('Wrong channel, sorry.'),
        ).toHaveCount(0);
      }
    });

    test('files: an upload reaches the other client and downloads there byte for byte; an oversize file is refused in the composer', async () => {
      const a = await openClient(clientA);
      const b = await openClient(clientB);
      const notes = 'Launch notes: CTA shortened, price unchanged.\n';
      await a.room.locator('input[type="file"]').setInputFiles({
        name: 'launch-notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(notes),
      });
      await expect(a.room.getByText('launch-notes.txt')).toBeVisible();
      await send(a.room, 'Notes attached.');
      const onB = rowOf(b.room, 'Notes attached.');
      const link = onB.getByRole('link', { name: /launch-notes\.txt/ });
      await expect(link).toBeVisible();
      const download = b.page.waitForEvent('download');
      await link.click();
      const saved = await (await download).path();
      expect(readFileSync(saved, 'utf8')).toBe(notes);

      // Over the 5 MB per-file limit: refused before any upload, in words.
      let uploads = 0;
      a.page.on('request', (request) => {
        if (
          request.method() === 'POST' &&
          new URL(request.url()).pathname.endsWith('/attachments')
        )
          uploads += 1;
      });
      await a.room.locator('input[type="file"]').setInputFiles({
        name: 'too-big.txt',
        mimeType: 'text/plain',
        buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 0x61),
      });
      await expect(
        a.room.getByText('too-big.txt must be smaller than 5 MB.'),
      ).toBeVisible();
      expect(uploads).toBe(0);
    });

    test('a narrow desktop (900px): row actions and the picker stay on screen and react', async () => {
      const a = await openClient(clientA, { width: 900, height: 800 });
      await send(a.room, 'Narrow check.');
      const react = await rowAction(a.room, 'Narrow check.', /^React to /);
      await expect(react).toBeInViewport();
      await react.click();
      const picker = a.page.getByRole('dialog', { name: 'Add reaction' });
      await expect(picker).toBeInViewport({ ratio: 1 });
      await picker.getByRole('searchbox').fill('party');
      await picker.getByRole('button', { name: '🎉', exact: true }).click();
      await expect(
        rowOf(a.room, 'Narrow check.').getByRole('button', {
          name: /^🎉 1:/,
        }),
      ).toBeVisible();
      // Keyboard and focus reach the actions without a pointer: move the
      // pointer away, then focus the row's action.
      await a.page.mouse.move(1, 1);
      await a.room
        .getByRole('textbox', { name: 'Message the project' })
        .focus();
      const row = rowOf(a.room, 'Narrow check.');
      await expect(row.locator('.room-row__actions')).toHaveCSS('opacity', '0');
      await row.getByRole('button', { name: /^React to / }).focus();
      await expect(row.locator('.room-row__actions')).toHaveCSS('opacity', '1');
      await expectNoHorizontalScroll(a.page);
    });

    test('a second person cannot edit or delete the operator’s message, and neither can the operator theirs', async ({
      browser,
    }) => {
      const project = await operatorJson(`/api/projects/${SLUG}`);
      const enabled = await changeProjectAccess(
        live.api,
        SLUG,
        { kind: 'enable', localProjectId: project.body.data.id },
        operatorOptions(),
      );
      if (enabled.kind !== 'enabled') throw new Error('Sharing not enabled');
      const invitation = await changeProjectAccess(
        live.api,
        SLUG,
        {
          kind: 'invite',
          scope: enabled.view.scope,
          email: null,
          role: 'contributor',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        },
        operatorOptions(),
      );
      if (invitation.kind !== 'invited') throw new Error('Not invited');

      const a = await openClient(clientA);
      const guestContext = await browser.newContext();
      const guest = await guestContext.newPage();
      try {
        await send(a.room, 'Only I may change this.');
        // The contributor registers, accepts, and pairs this browser.
        await guest.goto(
          `${live.ui}/account/join#invitation=${encodeURIComponent(invitation.token)}`,
        );
        await guest.getByRole('button', { name: 'Create an account' }).click();
        await guest.getByLabel('Username').fill('room.contributor');
        await guest.getByLabel('Password').fill('Room-actions-Aa1!234567');
        await guest.getByRole('button', { name: 'Create account' }).click();
        await guest.getByLabel('Password').fill('Room-actions-Aa1!234567');
        await guest.getByRole('button', { name: 'Sign in' }).click();
        await guest.getByRole('button', { name: 'Accept invitation' }).click();
        await guest
          .getByRole('button', { name: 'Request access for this browser' })
          .click();
        const pairingRequest = await requestGuestBrowserAccess(guest);
        let requestId = '';
        const deadline = Date.now() + 15_000;
        while (!requestId && Date.now() < deadline) {
          const pending = await operatorJson('/api/pairing/requests');
          requestId =
            (
              pending.body.requests as
                | { requestId: string; requireAccountBinding?: true }[]
                | undefined
            )?.find((request) => request.requireAccountBinding)?.requestId ??
            '';
          if (!requestId) await new Promise((done) => setTimeout(done, 100));
        }
        expect(requestId).toBe(pairingRequest.requestId);
        const confirmed = await operatorJson(
          `/api/pairing/requests/${encodeURIComponent(requestId)}/confirm`,
          {
            method: 'POST',
            body: {
              bindAccountIdentity: true,
              matchNumber: pairingRequest.matchNumber,
            },
          },
        );
        expect(confirmed.status).toBe(200);
        await expect(
          guest.getByRole('heading', { name: 'Available Projects' }),
        ).toBeVisible({ timeout: 15_000 });

        // The contributor, through their own session: discover, post, and
        // try to change the operator's message.
        const asGuest = (path: string, body?: unknown) =>
          guest.evaluate(
            async ({ path, body }) => {
              const response = await fetch(path, {
                method: body === undefined ? 'GET' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
              });
              return { status: response.status, text: await response.text() };
            },
            { path, body },
          );
        const discovered = await asGuest(`/api/projects/${SLUG}/room`);
        expect(discovered.status, discovered.text).toBe(200);
        const view = JSON.parse(discovered.text).data as {
          roomId: string;
          actor: { id: string };
          scope: { localProjectId: string };
        };
        const guards = {
          expectedRoomId: view.roomId,
          expectedProjectId: view.scope.localProjectId,
          expectedActorId: view.actor.id,
        };
        const history = await asGuest(
          `/api/projects/${SLUG}/room/messages?after=0&limit=100`,
        );
        const operatorMessage = (
          JSON.parse(history.text).data.messages as {
            messageId: string;
            text: string;
          }[]
        ).find((message) => message.text === 'Only I may change this.')!;
        expect(operatorMessage).toBeTruthy();
        // Account binding starts read-only: a room write is refused by the
        // device's transport scope until the operator grants operate to it.
        const draft = {
          ...guards,
          intentId: randomUUID(),
          text: 'Before the grant.',
        };
        const readOnly = await asGuest(
          `/api/projects/${SLUG}/room/messages`,
          draft,
        );
        expect(readOnly.status, readOnly.text).toBe(403);
        expect(readOnly.text).toContain('insufficient_scope');
        const devices = await operatorJson('/api/pairing/devices');
        const bound = (
          devices.body.devices as {
            id: string;
            revokedAt: number | null;
            principalBinding?: { kind?: string };
          }[]
        ).filter(
          (device) =>
            device.revokedAt === null &&
            device.principalBinding?.kind === 'account',
        );
        expect(bound).toHaveLength(1);
        const granted = await operatorJson(
          `/api/pairing/devices/${bound[0]!.id}/scope`,
          {
            method: 'POST',
            body: { scope: ['orchestration:read', 'orchestration:operate'] },
          },
        );
        expect(granted.status, JSON.stringify(granted.body)).toBe(200);
        // The refused draft, retried after the grant with its exact intent,
        // settles once: a second retry replays the same message.
        const retried = await asGuest(
          `/api/projects/${SLUG}/room/messages`,
          draft,
        );
        expect(retried.status, retried.text).toBe(200);
        const replayed = await asGuest(
          `/api/projects/${SLUG}/room/messages`,
          draft,
        );
        expect(replayed.status, replayed.text).toBe(200);
        expect(JSON.parse(replayed.text).data.messageId).toBe(
          JSON.parse(retried.text).data.messageId,
        );
        const afterRetry = await asGuest(
          `/api/projects/${SLUG}/room/messages?after=0&limit=100`,
        );
        expect(
          (
            JSON.parse(afterRetry.text).data.messages as { text: string }[]
          ).filter((message) => message.text === 'Before the grant.'),
        ).toHaveLength(1);
        const posted = await asGuest(`/api/projects/${SLUG}/room/messages`, {
          ...guards,
          intentId: randomUUID(),
          text: 'Contributor here.',
        });
        expect(posted.status, posted.text).toBe(200);
        const guestMessage = JSON.parse(posted.text).data as {
          messageId: string;
        };
        for (const leaf of ['edit', 'delete'] as const) {
          const refused = await asGuest(
            `/api/projects/${SLUG}/room/messages/${operatorMessage.messageId}/${leaf}`,
            {
              ...guards,
              intentId: randomUUID(),
              ...(leaf === 'edit' ? { text: 'Changed by someone else' } : {}),
            },
          );
          expect(refused.status, `${leaf}: ${refused.text}`).toBe(409);
          expect(refused.text).toContain('project_room_forbidden');
        }
        // A contributor may react: room leaves are open to their device.
        const reacted = await asGuest(
          `/api/projects/${SLUG}/room/messages/${operatorMessage.messageId}/reactions`,
          { ...guards, emoji: '👀', reacted: true },
        );
        expect(reacted.status, reacted.text).toBe(200);

        // The operator's client: the contributor's reaction arrives, and the
        // contributor's message offers no Edit or Delete.
        await expect(
          rowOf(a.room, 'Only I may change this.').getByRole('button', {
            name: /^👀 1:/,
          }),
        ).toBeVisible();
        const theirs = rowOf(a.room, 'Contributor here.');
        await expect(theirs).toBeVisible();
        await theirs.hover();
        await expect(
          theirs.getByRole('button', { name: /^React to / }),
        ).toBeVisible();
        await expect(
          theirs.getByRole('button', { name: 'Edit message', exact: true }),
        ).toHaveCount(0);
        await expect(
          theirs.getByRole('button', { name: 'Delete message', exact: true }),
        ).toHaveCount(0);
        // Nor does the server let the operator change it.
        const operatorView = await operatorJson(`/api/projects/${SLUG}/room`);
        for (const leaf of ['edit', 'delete'] as const) {
          const refused = await operatorJson(
            `/api/projects/${SLUG}/room/messages/${guestMessage.messageId}/${leaf}`,
            {
              method: 'POST',
              body: {
                expectedRoomId: operatorView.body.data.roomId,
                expectedProjectId: operatorView.body.data.scope.localProjectId,
                expectedActorId: operatorView.body.data.actor.id,
                intentId: randomUUID(),
                ...(leaf === 'edit' ? { text: 'Not mine to change' } : {}),
              },
            },
          );
          expect(refused.status, JSON.stringify(refused.body)).toBe(409);
        }
        await expect(a.room.getByText('Contributor here.')).toBeVisible();
      } finally {
        await guestContext.close();
      }
    });
    test('history notices at the 500-message limit: Load earlier by keyboard stops with a note, and incoming messages that unload older rows are announced (900px and 1440px)', async () => {
      test.setTimeout(840_000);
      // Pace the real writes below the runtime's 300 mutations per minute.
      // The writes span seven rate windows while both readers stay active.
      const writesPerWindow = 240;
      const room = await operatorJson(`/api/projects/${SLUG}/room`);
      const projectId = room.body.data.scope.localProjectId as string;
      const actorId = room.body.data.actor.id as string;
      const created = await operatorJson(`/api/projects/${SLUG}/channels`, {
        method: 'POST',
        body: {
          expectedProjectId: projectId,
          expectedActorId: actorId,
          name: 'history-limit',
        },
      });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const channelId = created.body.data.channelId as string;
      let windowStart = Date.now();
      let inWindow = 0;
      const post = async (text: string) => {
        const sent = await operatorJson(
          `/api/projects/${SLUG}/channels/${channelId}/messages`,
          {
            method: 'POST',
            body: {
              expectedRoomId: channelId,
              expectedProjectId: projectId,
              expectedActorId: actorId,
              intentId: randomUUID(),
              text,
            },
          },
        );
        expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      };
      const postThrough = async (first: number, last: number) => {
        for (let next = first; next <= last; ) {
          if (inWindow === writesPerWindow) {
            await new Promise((resolve) =>
              setTimeout(
                resolve,
                Math.max(0, windowStart + 61_000 - Date.now()),
              ),
            );
            windowStart = Date.now();
            inWindow = 0;
          }
          // Preserve the last row's position while overlapping the HTTP
          // setup writes. Every row still comes from the real mutation API.
          const burstSize =
            next === last
              ? 1
              : Math.min(6, last - next, writesPerWindow - inWindow);
          await Promise.all(
            Array.from({ length: burstSize }, (_, i) =>
              post(`History ${next + i}`),
            ),
          );
          inWindow += burstSize;
          next += burstSize;
        }
      };
      await postThrough(1, 520);

      const openChannel = async (client: Client, width: number) => {
        await client.page.setViewportSize({ width, height: 900 });
        await client.page.goto(
          `${live.ui}/projects/${SLUG}?section=room&channel=${channelId}`,
        );
        await expect(
          client.room.getByRole('textbox', { name: 'Message the project' }),
        ).toBeVisible({ timeout: 30_000 });
        await expect(client.room.getByText('History 520')).toBeVisible();
      };
      const limit = (client: Client) =>
        client.room
          .getByRole('status')
          .filter({ hasText: 'This view keeps the latest 500 messages.' });
      const unloaded = (client: Client) =>
        client.room.getByRole('status').filter({
          hasText: 'Earlier messages were unloaded to keep this view current.',
        });
      // Keyboard path: focus Load earlier and activate it with Enter, then
      // Space, until the room says it keeps no more.
      const pageBack = async (client: Client) => {
        for (let press = 0; press < 25; press++) {
          const older = client.room.getByRole('button', {
            name: 'Load earlier messages',
            exact: true,
          });
          // A page the list loads on its own (scrolling to the top) can be
          // the last one: wait for either the button or the limit note.
          await expect(older.or(limit(client))).toBeVisible({
            timeout: 30_000,
          });
          if (await limit(client).count()) break;
          // The list's own scroll loading can take the button away between
          // that check and this focus (it may have loaded the last page):
          // look again rather than wait for a button that will not return.
          const focused = await older
            .focus({ timeout: 2_000 })
            .then(() => true)
            .catch(() => false);
          if (!focused) continue;
          await client.page.keyboard.press(press % 2 ? 'Space' : 'Enter');
          // The button names itself "Loading earlier messages" while a page
          // is in flight; wait for that to finish.
          await expect(
            client.room.getByRole('button', {
              name: 'Loading earlier messages',
            }),
          ).toHaveCount(0, { timeout: 30_000 });
        }
        await expect(limit(client)).toBeVisible({ timeout: 30_000 });
        await expect(
          client.room.getByRole('button', { name: 'Load earlier messages' }),
        ).toHaveCount(0);
      };
      const readable = async (client: Client, note: Locator) => {
        await expect(note).toBeInViewport();
        // A polite live region: announced, never focused.
        await expect(note).toHaveAttribute('role', 'status');
        expect(
          await note.evaluate((element) => element === document.activeElement),
        ).toBe(false);
        expect(
          await note.evaluate(
            (element) => parseFloat(getComputedStyle(element).fontSize) >= 12,
          ),
        ).toBe(true);
        await expectNoHorizontalScroll(client.page);
      };

      await openChannel(clientA, 1440);
      await openChannel(clientB, 900);
      for (const client of [clientA, clientB]) {
        await pageBack(client);
        await limit(client).scrollIntoViewIfNeeded();
        await readable(client, limit(client));
      }
      // Open just the newest window in each browser. Live delivery or a
      // catch-up read can grow it to 500 rows before the retained reread
      // starts. Move the tail past both 500-row spans and the original rows.
      await openChannel(clientA, 1440);
      await openChannel(clientB, 900);
      for (const client of [clientA, clientB]) {
        await expect(
          client.room.getByRole('button', { name: 'Load earlier messages' }),
        ).toBeVisible();
      }
      const latest = 520 + 500 + 500 + 1;
      await postThrough(521, latest);
      for (const client of [clientA, clientB]) {
        await expect(
          client.room.getByText(`History ${latest}`, { exact: true }),
        ).toBeVisible({
          timeout: 30_000,
        });
        await expect(unloaded(client)).toHaveCount(1, { timeout: 30_000 });
        const history = client.room.getByRole('region', {
          name: 'Messages in #history-limit',
          exact: true,
        });
        await history.press('Home');
        await readable(client, unloaded(client));
        await expect(
          client.room.getByRole('button', { name: 'Load earlier messages' }),
        ).toBeVisible();
      }
    });
  });
