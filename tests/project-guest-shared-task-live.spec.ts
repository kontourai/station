import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProject } from '@kontourai/station-sdk/client';
import {
  changeProjectAccess,
  getProjectAccess,
} from '@kontourai/station-sdk/project-access-client';
import {
  listProjectSharedTasks,
  shareProjectTask,
} from '@kontourai/station-sdk/project-shared-tasks';
import { expect, type Locator, type Page } from '@playwright/test';
import { localLabEnvironment } from '../scripts/lib/local-collaboration-process.mjs';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import { exerciseGuestAgentHandoff } from './helpers/guest-agent-handoff';
import { openGuestPages } from './helpers/guest-browser';
import { checkGuestPresence } from './helpers/guest-task-presence';
import { checkGuestReading } from './helpers/guest-task-reading';
import {
  allocateLiveStation,
  approveGuestBrowserOnHost,
  prepareLiveStationBuild,
  requestGuestBrowserAccess,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import { pairBrowser } from './live/helpers/station-instance.mjs';

type Theme = 'light' | 'dark';
type Capture = (name: string, page: Page) => Promise<void>;

/** The last action should hug its row’s right inset without filling the row. */
async function expectEndAction(button: Locator) {
  await expect(button).toBeVisible();
  await expect
    .poll(() =>
      button.evaluate((element) => {
        const row = element.parentElement!;
        const style = getComputedStyle(row);
        const right =
          row.getBoundingClientRect().right -
          Number.parseFloat(style.paddingRight) -
          Number.parseFloat(style.borderRightWidth);
        const box = element.getBoundingClientRect();
        return Math.abs(right - box.right);
      }),
    )
    .toBeLessThanOrEqual(1);
  const box = await button.boundingBox();
  expect(box!.width).toBeLessThan(200);
  if (button.page().viewportSize()!.width === 390)
    expect(box!.height).toBeGreaterThanOrEqual(44);
}

async function settleSharingDialog(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await dialog.evaluate(async (panel) => {
    await Promise.all(
      panel.getAnimations().map((animation) => animation.finished),
    );
  });
}

async function expectGuestChoice(button: Locator) {
  await expect(button).toBeVisible();
  const row = button.page().getByRole('listitem').filter({ has: button });
  const arrow = row.locator('.page-row__chevron');
  await expect(arrow).toBeVisible();
  await arrow.scrollIntoViewIfNeeded();
  // The arrow must open the same choice, including on a phone.
  expect(
    await button.evaluate((target) => {
      const box = target
        .closest('li')
        ?.querySelector('.page-row__chevron')
        ?.getBoundingClientRect();
      if (!box) return false;
      return (
        document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        ) === target
      );
    }),
  ).toBe(true);
  const bounds = await button.boundingBox();
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
}

async function reviewInvitation(
  operator: Page,
  otherTitle: string,
  unpublishedTitle: string,
  setOperatorTheme: (page: Page, theme: Theme) => Promise<void>,
  capture: Capture,
) {
  const taskUrl = operator.url();
  const inviteDialog = operator.getByRole('dialog', {
    name: 'Review the launch checklist',
  });
  for (const theme of ['light', 'dark'] as const) {
    await setOperatorTheme(operator, theme);
    await operator.goto(taskUrl);
    await operator.getByRole('button', { name: 'Shared', exact: true }).click();
    const review = operator.getByRole('dialog', { name: 'Task sharing' });
    await expect(
      review.getByText(/Project membership stays the same/),
    ).toBeVisible();
    await review.getByRole('button', { name: 'Invite', exact: true }).click();
    await expect(review).toHaveCount(0);
    await expect(operator.locator('html')).toHaveAttribute('data-theme', theme);
    await inviteDialog.getByText('2 published Tasks', { exact: true }).click();
    const list = inviteDialog.getByRole('list', {
      name: 'Published Tasks',
    });
    await expect(list).toContainText(otherTitle);
    await expect(list).not.toContainText(unpublishedTitle);
    await expect(
      list.getByRole('listitem').filter({ hasText: 'Link opens here' }),
    ).toContainText('Review the launch checklist');
    const commenter = inviteDialog.getByRole('radio', {
      name: 'Commenter',
    });
    await expect(commenter).toBeChecked();
    await commenter.press('ArrowLeft');
    await expect(
      inviteDialog.getByRole('radio', { name: 'Viewer' }),
    ).toBeChecked();
    await expect(
      inviteDialog.getByText('Read-only', { exact: true }),
    ).toBeVisible();
    await commenter.check();
    await expect(
      inviteDialog.getByText('The operator enables replies per browser', {
        exact: true,
      }),
    ).toBeVisible();
    for (const width of [390, 1440]) {
      await operator.setViewportSize({ width, height: 900 });
      await expect(commenter).toBeChecked();
      const choices = await inviteDialog
        .getByRole('radio')
        .evaluateAll((inputs) =>
          inputs.map((input) => {
            const label = input.closest('label')!.getBoundingClientRect();
            const radio = input.getBoundingClientRect();
            return {
              row: Math.round(label.top),
              height: label.height,
              offset: Math.abs(
                radio.top + radio.height / 2 - label.top - label.height / 2,
              ),
            };
          }),
        );
      expect(choices).toHaveLength(4);
      expect(new Set(choices.map(({ row }) => row)).size).toBe(2);
      for (const choice of choices) {
        expect(choice.height).toBeGreaterThanOrEqual(44);
        expect(choice.offset).toBeLessThanOrEqual(1);
      }
      await expect(
        inviteDialog.getByText(/all published Tasks in this Project/),
      ).toBeVisible();
      expect(
        await inviteDialog.evaluate(
          (node) => node.scrollWidth - node.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
      await expect(
        inviteDialog.getByText('This computer only', { exact: true }),
      ).toBeVisible();
      await expectEndAction(
        inviteDialog.getByRole('button', {
          name: 'Feature previews',
          exact: true,
        }),
      );
      await expectEndAction(
        inviteDialog.getByRole('button', { name: 'Create link', exact: true }),
      );
      await capture(`invite-${width}-${theme}.png`, operator);
    }
  }
}
async function reviewOffer(
  guest: Page,
  inviteUrl: string,
  privateTitles: string[],
  setGuestTheme: (theme: Theme) => Promise<void>,
  capture: Capture,
) {
  await guest.goto(inviteUrl);
  for (const theme of ['light', 'dark'] as const) {
    await setGuestTheme(theme);
    await guest.goto('about:blank');
    await guest.goto(inviteUrl);
    await expect(guest.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(guest.getByText('Commenter', { exact: true })).toBeVisible();
    await expect(
      guest.getByText(/all published Tasks in this Project/),
    ).toBeVisible();
    await expect(
      guest.getByText('The operator enables replies per browser', {
        exact: true,
      }),
    ).toBeVisible();
    for (const title of privateTitles) {
      await expect(guest.getByText(title)).toHaveCount(0);
    }
    for (const width of [390, 1440]) {
      await guest.setViewportSize({ width, height: 900 });
      await expect(
        guest.getByRole('button', { name: 'Create an account' }),
      ).toBeVisible();
      expect(
        await guest.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      const create = guest.getByRole('button', { name: 'Create an account' });
      await expect(create).toHaveAttribute('aria-pressed', 'false');
      await expect(create).toBeInViewport();
      expect((await create.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      const password = guest.getByLabel('Password', { exact: true });
      await expect(password).toHaveAttribute('type', 'password');
      const show = guest.getByRole('button', { name: 'Show password' });
      await expectEndAction(show);
      await show.press('Enter');
      await expect(password).toHaveAttribute('type', 'text');
      await guest.getByRole('button', { name: 'Hide password' }).press('Enter');
      await expect(password).toHaveAttribute('type', 'password');
      await capture(`offer-${width}-${theme}.png`, guest);
    }
  }
}

test.describe
  .serial('real guest shared Task acceptance (#488/#497)', () => {
    const pilotModel = process.env.STATION_GUEST_AGENT_PILOT_MODEL;
    // Include a real 30-second presence lease and the next 10-second sweep.
    test.setTimeout((pilotModel === undefined ? 240_000 : 900_000) + 45_000);
    let live: Awaited<ReturnType<typeof allocateLiveStation>>;
    let operatorCredential = '';

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(240_000);
      live = await allocateLiveStation(
        'station-guest-acceptance-',
        'guest-proof',
      );
      await prepareLiveStationBuild(live, localLabEnvironment());
      await startStation(live, false, {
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
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      let stopError: unknown;
      try {
        if (live) await stopStation(live);
      } catch (error) {
        stopError = error;
      }
      if (
        live?.home &&
        !stopError &&
        testInfo.status === testInfo.expectedStatus
      )
        rmSync(stationRootForLiveHome(live.home), {
          recursive: true,
          force: true,
        });
      if (stopError)
        throw new Error(
          `Failed to stop isolated guest Station ${live.instance}; diagnostic home preserved`,
          { cause: stopError },
        );
    });

    test('invites a Commenter and Viewer, enforces replies and clears live Chat and Brief on withdrawal', async ({
      browser,
      page: operator,
    }, testInfo) => {
      const startedAt = Date.now();
      await pairBrowser(operator, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      const operatorOptions = {
        origin: live.api,
        credential: operatorCredential,
        credentialOrigin: live.api,
        authentication: 'required' as const,
        timeoutMs: 15_000,
      };
      const shared = await createProject(
        live.api,
        { name: 'Release planning', slug: 'shared-acceptance' },
        operatorOptions,
      );
      const privateProject = await createProject(
        live.api,
        {
          name: 'Private operator material',
          slug: 'private-operator-material',
        },
        operatorOptions,
      );
      const operatorHeaders = {
        Authorization: `Bearer ${operatorCredential}`,
        'Content-Type': 'application/json',
        Origin: live.ui,
      };
      const preview = await fetch(
        `${live.api}/api/feature-previews/task-collaboration`,
        {
          method: 'PUT',
          headers: operatorHeaders,
          body: JSON.stringify({ enabled: true }),
        },
      );
      expect(preview.ok).toBe(true);
      const createTask = async (projectId: string, title: string) => {
        const response = await fetch(`${live.api}/api/tasks`, {
          method: 'POST',
          headers: operatorHeaders,
          body: JSON.stringify({ projectId, title }),
        });
        const envelope = (await response.json()) as {
          success?: boolean;
          error?: string;
          data?: { id: string; createdAt: string };
        };
        expect(
          response.status,
          `Task creation failed: ${envelope.error ?? 'unknown error'}`,
        ).toBe(201);
        if (!envelope.data?.id || !envelope.data.createdAt)
          throw new Error('Task creation returned no Task identity');
        return envelope.data;
      };
      const sharedTask = await createTask(
        shared.slug,
        'Review the launch checklist',
      );
      const privateTask = await createTask(
        privateProject.slug,
        'Private ordinary Task marker',
      );
      const messageMarker = 'Can you check the rollout window?';
      let documentMarker =
        'The rollout is scheduled for Friday at 10 am. Please check the time and flag anything we should change.';
      const otherTitle = 'Published support rotation';
      const unpublishedTitle = 'Private budget draft';
      const other = await createTask(shared.slug, otherTitle);
      await createTask(shared.slug, unpublishedTitle);
      await operator.goto(
        `${live.ui}/tasks/${encodeURIComponent(sharedTask.id)}`,
      );
      await operator.getByRole('tab', { name: 'Chat', exact: true }).click();
      await operator
        .getByRole('textbox', { name: 'Message the Task' })
        .fill(messageMarker);
      await operator.getByRole('button', { name: 'Send to task room' }).click();
      await expect(
        operator.getByRole('list', { name: 'Task room history' }),
      ).toContainText(messageMarker);
      await operator.getByRole('tab', { name: 'Plan', exact: true }).click();
      await operator
        .getByRole('button', { name: 'Edit brief', exact: true })
        .click();
      const savedBrief = operator.waitForResponse(
        `**/api/tasks/${encodeURIComponent(sharedTask.id)}/room/batches`,
      );
      await operator
        .getByRole('textbox', { name: 'Task brief', exact: true })
        .fill(documentMarker);
      const saved = await savedBrief;
      expect(saved.status()).toBe(200);
      expect(await saved.json()).toMatchObject({
        data: { kind: 'committed', text: documentMarker },
      });
      const evidenceDir = process.env.STATION_GUEST_ACCEPTANCE_EVIDENCE_DIR;
      const retainCapture = (name: string) => {
        if (!evidenceDir) return;
        mkdirSync(evidenceDir, { recursive: true });
        cpSync(testInfo.outputPath(name), join(evidenceDir, name));
      };
      const capture = async (
        name: string,
        page: typeof operator,
        { fullPage = true } = {},
      ) => {
        await page.screenshot({
          path: testInfo.outputPath(name),
          fullPage,
          animations: 'disabled',
        });
        retainCapture(name);
      };
      const setOperatorTheme = async (
        page: typeof operator,
        theme: 'light' | 'dark',
      ) => {
        // The operator shell restores account preferences on each navigation.
        await page.goto(`${live.ui}/appearance`);
        const mode = page.getByRole('radiogroup', {
          name: 'Mode',
          exact: true,
        });
        const savedTheme = page.waitForResponse(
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
      };
      // The first share starts from an ordinary private Task. Activation
      // alone must leave every Task private, including its existing history.
      const taskUrl = operator.url();
      const setup = operator.getByRole('dialog', { name: 'Task sharing' });
      const enable = setup.getByRole('button', {
        name: 'Enable sharing',
      });
      for (const theme of ['light', 'dark'] as const) {
        await setOperatorTheme(operator, theme);
        await operator.goto(taskUrl);
        await expect(operator.locator('html')).toHaveAttribute(
          'data-theme',
          theme,
        );
        await operator
          .getByRole('button', { name: 'Share', exact: true })
          .click();
        await expect(setup.getByText(/This Task stays private/)).toBeVisible();
        await expect(
          setup.getByRole('button', { name: 'Share Task' }),
        ).toHaveCount(0);
        for (const width of [390, 1440]) {
          await operator.setViewportSize({ width, height: 900 });
          await settleSharingDialog(setup);
          await expect(enable).toBeInViewport();
          await enable.focus();
          await expect(enable).toBeFocused();
          expect(
            await setup.evaluate((node) => node.scrollWidth - node.clientWidth),
          ).toBeLessThanOrEqual(1);
          await expectEndAction(enable);
          await capture(`first-share-${width}-${theme}.png`, operator);
        }
      }
      await enable.press('Enter');
      await expect(
        setup.getByText('Not shared with Project viewers', { exact: true }),
      ).toBeVisible();
      await expect(
        setup.getByText(/all past and future messages from people/),
      ).toBeVisible();
      await expect(
        setup.getByRole('button', { name: 'Invite', exact: true }),
      ).toHaveCount(0);
      expect(
        await listProjectSharedTasks(live.api, shared.slug, operatorOptions),
      ).toEqual([]);
      const enabled = await getProjectAccess(
        live.api,
        shared.slug,
        operatorOptions,
      );
      expect(enabled.scope.localProjectId).toBe(shared.id);
      expect(enabled.invitations).toHaveLength(0);
      const audience = operator.getByRole('dialog', {
        name: 'Review audience',
      });
      const publish = audience.getByRole('button', {
        name: 'Share Task',
        exact: true,
      });
      const review = setup.getByRole('button', { name: 'Review audience' });
      await expect(review).toBeVisible();
      await expect(
        setup.getByRole('button', { name: 'Share Task', exact: true }),
      ).toHaveCount(0);
      await setup.getByRole('button', { name: 'Close Task sharing' }).click();
      for (const theme of ['light', 'dark'] as const) {
        await setOperatorTheme(operator, theme);
        await operator.goto(taskUrl);
        await operator
          .getByRole('button', { name: 'Share', exact: true })
          .click();
        await expect(operator.locator('html')).toHaveAttribute(
          'data-theme',
          theme,
        );
        await expect(
          setup.getByRole('button', { name: 'Share Task', exact: true }),
        ).toHaveCount(0);
        for (const width of [390, 1440]) {
          await operator.setViewportSize({ width, height: 900 });
          await settleSharingDialog(setup);
          await expect(review).toBeInViewport();
          await expectEndAction(review);
          expect(
            await setup.evaluate((node) => node.scrollWidth - node.clientWidth),
          ).toBeLessThanOrEqual(1);
          await capture(`share-menu-${width}-${theme}.png`, operator);
        }
        await review.click();
        await expect(
          audience.getByText('Review the launch checklist', { exact: true }),
        ).toBeVisible();
        await expect(
          audience.getByText('Release planning', { exact: true }),
        ).toBeVisible();
        const viewers = audience.getByRole('list', {
          name: 'Current Project members',
        });
        await expect(viewers.getByRole('listitem')).toHaveCount(1);
        await expect(viewers).toContainText(enabled.actingPrincipal.display);
        await expect(
          audience.getByText(/including people who join later/),
        ).toBeVisible();
        await expect(publish).toBeEnabled();
        for (const width of [390, 1440]) {
          await operator.setViewportSize({ width, height: 900 });
          await settleSharingDialog(audience);
          await expect(publish).toBeInViewport();
          const bounds = await audience.boundingBox();
          const action = await publish.boundingBox();
          if (!bounds || !action) throw new Error('Missing audience controls');
          expect(
            bounds.x + bounds.width - action.x - action.width,
          ).toBeLessThanOrEqual(32);
          expect(
            await audience.evaluate(
              (node) => node.scrollWidth - node.clientWidth,
            ),
          ).toBeLessThanOrEqual(1);
          await expectEndAction(publish);
          await capture(`audience-${width}-${theme}.png`, operator);
        }
        if (theme === 'light') {
          await audience
            .getByRole('button', { name: 'Close audience review' })
            .click();
          await expect(review).toBeVisible();
          expect(
            await listProjectSharedTasks(
              live.api,
              shared.slug,
              operatorOptions,
            ),
          ).toEqual([]);
          await setup
            .getByRole('button', { name: 'Close Task sharing' })
            .click();
        }
      }
      const shareRequest = operator.waitForRequest(
        (request) =>
          request.method() === 'PUT' &&
          new URL(request.url()).pathname ===
            `/api/projects/${shared.slug}/shared-work/${sharedTask.id}`,
      );
      await publish.press('Enter');
      expect((await shareRequest).postDataJSON()).toMatchObject({
        review: {
          actorId: enabled.actingPrincipal.id,
          title: 'Review the launch checklist',
          viewers: [
            {
              id: enabled.actingPrincipal.id,
              revision: enabled.members[0]!.revision,
            },
          ],
          pendingInvitationIds: [],
        },
      });
      await expect(
        setup.getByRole('button', { name: 'Invite', exact: true }),
      ).toBeVisible();
      expect(
        (
          await listProjectSharedTasks(live.api, shared.slug, operatorOptions)
        ).map(({ task }) => task.id),
      ).toEqual([sharedTask.id]);
      // Publish a second Task as a fixture for the invitation audience review.
      const second = await shareProjectTask(
        live.api,
        shared.slug,
        {
          project: enabled.scope,
          task: { id: other.id, createdAt: other.createdAt },
        },
        operatorOptions,
      );
      expect(second.kind).toBe('shared');
      const inviteDialog = operator.getByRole('dialog', {
        name: 'Review the launch checklist',
      });
      await expect(
        operator.getByRole('button', { name: 'Invite', exact: true }),
      ).toBeVisible();
      await operator
        .getByRole('button', { name: 'Close Task sharing' })
        .click();
      await operator
        .getByRole('button', { name: 'Shared', exact: true })
        .click();
      await operator
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write'], {
          origin: live.ui,
        });
      await operator
        .getByRole('button', {
          name: 'Copy link',
          exact: true,
        })
        .click();
      await expect(
        operator.getByText('Member link copied.', { exact: true }),
      ).toBeVisible();
      const memberLink = await operator.evaluate(() =>
        navigator.clipboard.readText(),
      );
      const memberUrl = new URL(memberLink);
      expect(memberUrl.origin).toBe(live.ui);
      expect(memberUrl.pathname).toBe('/account');
      expect(memberUrl.search).toBe('');
      const sharing = operator.getByRole('dialog', { name: 'Task sharing' });
      for (const width of [390, 1440]) {
        await operator.setViewportSize({ width, height: 900 });
        const buttons = sharing.getByRole('button');
        await expect(
          sharing.getByRole('button', { name: 'Copy link' }),
        ).toBeInViewport();
        for (const button of await buttons.all()) {
          const box = await button.boundingBox();
          if (width === 390) expect(box?.height).toBeGreaterThanOrEqual(44);
          expect(box?.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        }
        await expect(
          sharing.getByText('This computer only', { exact: true }),
        ).toBeVisible();
        const copy = sharing.getByRole('button', {
          name: 'Copy link',
          exact: true,
        });
        const invite = sharing.getByRole('button', {
          name: 'Invite',
          exact: true,
        });
        await expectEndAction(invite);
        await expectEndAction(
          sharing.getByRole('button', { name: 'Revoke sharing', exact: true }),
        );
        await expectEndAction(
          sharing.getByRole('button', {
            name: 'Feature previews',
            exact: true,
          }),
        );
        const left = (await copy.boundingBox())!;
        const right = (await invite.boundingBox())!;
        expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);
        expect(left.x + left.width).toBeLessThan(right.x);
        await capture(`operator-member-link-${width}.png`, operator);
      }
      await operator
        .getByRole('button', { name: 'Close Task sharing' })
        .click();
      await reviewInvitation(
        operator,
        otherTitle,
        unpublishedTitle,
        setOperatorTheme,
        capture,
      );
      await inviteDialog.getByRole('button', { name: 'Create link' }).click();
      await inviteDialog
        .getByText('Invitation link', { exact: true })
        .first()
        .click();
      const inviteUrl = await inviteDialog
        .getByRole('textbox', { name: 'Invitation link' })
        .inputValue();
      const shareId = new URLSearchParams(new URL(inviteUrl).hash.slice(1)).get(
        'share',
      );
      expect(shareId).toBeTruthy();
      expect([...new URLSearchParams(memberUrl.hash.slice(1))]).toEqual([
        ['project', shared.id],
        ['share', shareId],
      ]);
      const { guest, viewer, close } = await openGuestPages(
        browser,
        live.uiPort,
      );
      const setGuestTheme = (theme: 'light' | 'dark', page: Page = guest) =>
        page.evaluate((value) => {
          localStorage.setItem(
            'station-device-settings-v1',
            JSON.stringify({ version: 2, values: { theme: value } }),
          );
        }, theme);
      const guestAuthorization: string[] = [];
      const administrationReads: string[] = [];
      for (const page of [guest, viewer])
        page.on('request', (request) => {
          const path = new URL(request.url()).pathname;
          if (path === `/api/projects/${shared.slug}/access`)
            administrationReads.push(path);
          if (request.headers().authorization)
            guestAuthorization.push(new URL(request.url()).pathname);
        });
      try {
        await viewer.goto(`${live.ui}/account/join#invitation=incomplete`);
        const recovery = viewer.getByRole('button', {
          name: 'Open shared Projects',
        });
        await expectEndAction(recovery);
        const alert = viewer.getByRole('alert').filter({ has: recovery });
        const alertBox = (await alert.boundingBox())!;
        const recoveryBox = (await recovery.boundingBox())!;
        expect(
          Math.abs(
            alertBox.x + alertBox.width - recoveryBox.x - recoveryBox.width,
          ),
        ).toBeLessThanOrEqual(1);
        await expect(viewer.getByRole('button', { name: 'Retry' })).toHaveCount(
          0,
        );
        await expect(
          viewer.getByRole('button', { name: 'Accept invitation' }),
        ).toHaveCount(0);
        await capture('guest-incomplete-link.png', viewer);
        await recovery.tap();
        await expect(viewer).toHaveURL(`${live.ui}/account`);
        await expect(
          viewer.getByRole('button', { name: 'Sign in', exact: true }),
        ).toBeVisible();
        await viewer.goto(memberLink);
        await expect(
          viewer.getByRole('button', { name: 'Sign in', exact: true }),
        ).toBeVisible();
        await expect(
          viewer.getByRole('button', { name: 'Accept invitation' }),
        ).toHaveCount(0);
        await expect(viewer.getByText(documentMarker)).toHaveCount(0);
        await reviewOffer(
          guest,
          inviteUrl,
          [otherTitle, unpublishedTitle, 'Review the launch checklist'],
          setGuestTheme,
          capture,
        );
        await guest.getByRole('button', { name: 'Create an account' }).click();
        await guest.getByLabel('Username').fill('guest.commenter');
        await guest.getByLabel('Password').fill('Guest-acceptance-Aa1!234567');
        await guest
          .getByRole('button', { name: 'Create account and sign in' })
          .click();
        await guest.getByRole('button', { name: 'Accept invitation' }).click();
        const pairingRequest = await requestGuestBrowserAccess(guest);

        const number = guest.getByText(/^\d{3} \d{3}$/);
        await expect(number).toBeVisible();
        const shown = (await number.textContent())!.replaceAll(' ', '');
        expect(shown).toBe(pairingRequest.matchNumber);

        // A second tab of the same operator browser leaves the Task open.
        const devices = await operator.context().newPage();
        await devices.goto(`${live.ui}/station/devices`);
        await devices
          .getByRole('list', { name: 'Devices asking for access' })
          .getByRole('button', { name: 'Review', exact: true })
          .click();
        await devices
          .getByRole('radio', {
            name: /Use guest\.commenter’s Project access/,
          })
          .check();
        await devices
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        await expect(
          devices.getByText(
            `station environment access approve ${pairingRequest.requestId} --bind-account`,
            { exact: true },
          ),
        ).toBeVisible();
        await approveGuestBrowserOnHost(live, pairingRequest.requestId, shown);

        await expect(
          guest.getByRole('button', { name: 'Shared Tasks', exact: true }),
        ).toBeVisible({ timeout: 15_000 });

        // Exact admitted Device identity, read from the real operator
        // inventory once the guest's exchange has completed (the binding is
        // attached at exchange, not at approval): the one account-bound,
        // non-revoked Device this approval admitted. Its id is what the
        // post-revocation assertions below must find unchanged.
        const listDevices = async () => {
          const response = await fetch(`${live.api}/api/pairing/devices`, {
            headers: { Authorization: `Bearer ${operatorCredential}` },
          });
          expect(response.status).toBe(200);
          return (await response.json()).devices as Array<{
            id: string;
            name: string;
            revokedAt: number | null;
            principalBinding?: { kind?: string };
          }>;
        };
        const accountBoundDevices = (await listDevices()).filter(
          (device) =>
            device.revokedAt === null &&
            device.principalBinding?.kind === 'account',
        );
        expect(accountBoundDevices).toHaveLength(1);
        const admittedDeviceId = accountBoundDevices[0].id;

        const readLayout = () =>
          guest.evaluate(() => {
            const surface = document.querySelector('.account-entry');
            const targets = [
              ...document.querySelectorAll(
                '.account-entry button, .account-entry summary',
              ),
            ].filter((element) => {
              const box = element.getBoundingClientRect();
              return box.width > 0 && box.height > 0;
            });
            return {
              horizontalOverflow:
                document.documentElement.scrollWidth > window.innerWidth + 1,
              palette: surface
                ? getComputedStyle(surface).backgroundColor
                : undefined,
              smallestTarget: targets.length
                ? Math.min(
                    ...targets.map((element) => {
                      const box = element.getBoundingClientRect();
                      return Math.min(box.width, box.height);
                    }),
                  )
                : null,
            };
          });

        const openSharedTaskContent = async () => {
          await expect(guest.getByText(documentMarker)).toBeVisible();
          await guest.getByRole('tab', { name: 'Chat', exact: true }).click();
          await expect(guest.getByText(messageMarker)).toBeVisible();
          await guest.getByRole('tab', { name: 'Brief', exact: true }).click();
          await expect(guest.getByText(documentMarker)).toBeVisible();
        };

        const replyBox = guest.getByRole('textbox', {
          name: 'Reply to this Task',
        });
        const checkAccess = guest.getByRole('button', {
          name: 'Check access',
        });
        const reloadTheme = async (theme: 'light' | 'dark') => {
          await setGuestTheme(theme);
          await guest.reload();
          await expect(guest.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          await expect(
            guest.getByRole('button', { name: 'Shared Tasks', exact: true }),
          ).toBeVisible({ timeout: 15_000 });
          await expect(guest.getByText(documentMarker)).toBeVisible();
        };
        await openSharedTaskContent();
        for (const theme of ['dark', 'light'] as const) {
          if (theme === 'light') await reloadTheme(theme);
          await expect(guest.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          await expect(
            guest.getByText('Read-only', { exact: true }),
          ).toBeVisible();
          await expect(
            guest.getByText(
              'Ask the operator to check “Participate in shared Projects” for this browser.',
            ),
          ).toBeVisible();
          await expect(replyBox).toHaveCount(0);
          await expectEndAction(checkAccess);
          await checkAccess.focus();
          await expect(checkAccess).toBeFocused();
          await capture(`guest-read-only-wide-${theme}.png`, guest);
          await guest.setViewportSize({ width: 390, height: 844 });
          await expect(checkAccess).toBeInViewport();
          await expectEndAction(checkAccess);
          const layout = await readLayout();
          expect(layout.horizontalOverflow).toBe(false);
          expect(layout.smallestTarget).toBeGreaterThanOrEqual(44);
          await capture(`guest-read-only-narrow-${theme}.png`, guest);
          await guest.setViewportSize({ width: 1440, height: 900 });
        }
        await reloadTheme('dark');
        await guest.getByRole('tab', { name: 'Chat', exact: true }).click();
        await checkAccess.press('Enter');
        await expect(guest.getByText('Still read-only')).toBeVisible();
        await expect(replyBox).toHaveCount(0);
        await devices.goto(`${live.ui}/station/devices`);
        // Browser names can be identical. Find the approved account.
        const guestDevice = devices
          .getByRole('row')
          .or(devices.getByRole('listitem'))
          .filter({
            has: devices.getByText('Account: guest.commenter', {
              exact: true,
            }),
          });
        await expect(guestDevice).toContainText(accountBoundDevices[0].name, {
          timeout: 15_000,
        });
        // On a phone Change is a row in the device's one menu.
        const more = guestDevice.getByRole('button', { name: /^More for / });
        const changeButton = guestDevice.getByRole('button', {
          name: /^Change what .+ may do$/,
        });
        const openAccess = async (width: number) => {
          if (width >= 840) return changeButton.click();
          await more.click();
          await devices
            .getByRole('menuitem', { name: 'Change what it may do' })
            .click();
        };
        const participate = devices.getByRole('radio', {
          name: /Participate in shared Projects.*every shared Project/,
        });
        await openAccess(devices.viewportSize()!.width);
        await expect(
          devices.getByRole('radio', { name: /^Read-only/ }),
        ).toBeChecked();
        await participate.check();
        const saveAccess = devices.getByRole('button', {
          name: 'Save access',
        });
        await saveAccess.click();
        await expect(saveAccess).toBeHidden();
        // Reopen the saved grant from the server, including the mobile card.
        for (const theme of ['light', 'dark'] as const) {
          await setOperatorTheme(devices, theme);
          for (const width of [390, 1440]) {
            await devices.setViewportSize({ width, height: 900 });
            await devices.goto(`${live.ui}/station/devices`);
            await expect(devices.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            await expect(
              guestDevice.getByText('Participate in shared Projects', {
                exact: true,
              }),
            ).toBeVisible();
            const connect = devices
              .locator('.page__actions')
              .getByRole('button', {
                name: 'Add your phone',
                exact: true,
              });
            await expect(connect).toHaveText('Add');
            await expectEndAction(connect);
            const title = devices.getByRole('heading', {
              name: 'Your devices',
              level: 1,
            });
            const heading = (await title.boundingBox())!;
            const connectBox = (await connect.boundingBox())!;
            expect(
              Math.abs(
                heading.y +
                  heading.height / 2 -
                  connectBox.y -
                  connectBox.height / 2,
              ),
            ).toBeLessThanOrEqual(1);
            expect(heading.x + heading.width).toBeLessThan(connectBox.x);
            // The menu ends the row; Change and Remove stand before it.
            await expectEndAction(more);
            const opener = width >= 840 ? changeButton : more;
            if (width >= 840) {
              const changeBox = (await changeButton.boundingBox())!;
              const moreBox = (await more.boundingBox())!;
              expect(changeBox.x + changeBox.width).toBeLessThan(moreBox.x);
              expect(
                Math.abs(
                  changeBox.y +
                    changeBox.height / 2 -
                    moreBox.y -
                    moreBox.height / 2,
                ),
              ).toBeLessThanOrEqual(1);
            } else await expect(changeButton).toHaveCount(0);
            await openAccess(width);
            await expect(opener).toBeHidden();
            await expect(participate).toBeChecked();
            await expect(saveAccess).toBeDisabled();
            await participate.focus();
            await expect(participate).toBeFocused();
            await expect(participate).toBeInViewport();
            const cancelAccess = devices.getByRole('button', {
              name: 'Cancel access change',
              exact: true,
            });
            const actions = devices.locator('.station-access-editor__actions');
            const removeDevice = actions.getByRole('button', {
              name: /^Remove /,
            });
            await expectEndAction(saveAccess);
            const removeBox = (await removeDevice.boundingBox())!;
            const cancelBox = (await cancelAccess.boundingBox())!;
            const saveBox = (await saveAccess.boundingBox())!;
            const row = (await actions.boundingBox())!;
            expect(Math.abs(row.x - removeBox.x)).toBeLessThanOrEqual(1);
            expect(
              Math.abs(row.x + row.width - saveBox.x - saveBox.width),
            ).toBeLessThanOrEqual(1);
            expect(removeBox.x + removeBox.width).toBeLessThan(cancelBox.x);
            expect(cancelBox.x + cancelBox.width).toBeLessThan(saveBox.x);
            expect(Math.abs(cancelBox.y - saveBox.y)).toBeLessThanOrEqual(1);
            expect(cancelBox.height).toBeGreaterThanOrEqual(44);
            await capture(`operator-access-${width}-${theme}.png`, devices);
            await devices.getByRole('radio', { name: /^Read-only/ }).check();
            await expect(saveAccess).toBeEnabled();
            await cancelAccess.click();
            await expect(opener).toBeFocused();
            await openAccess(width);
            await expect(participate).toBeChecked();
            await expect(saveAccess).toBeDisabled();
            await cancelAccess.click();

            // A direct Devices visit must lay out the rows before Settings opens.
            const addresses = devices.getByRole('region', {
              name: /Allowed addresses/,
            });
            await addresses
              .getByRole('button', { name: 'Allowed addresses' })
              .click();
            const operatorNote = addresses.getByText(
              'Only the Station’s operator can change this list.',
            );
            await expect(operatorNote).toBeVisible();
            await expect(addresses.getByRole('textbox')).toHaveCount(0);
            // Only the fold itself: nothing here to add or remove.
            await expect(addresses.getByRole('button')).toHaveCount(1);
            const firstNote = addresses
              .getByText('This computer', { exact: true })
              .first();
            const nextAddress = addresses.getByRole('code').nth(1);
            await expect(nextAddress).toBeVisible();
            const note = (await firstNote.boundingBox())!;
            expect(
              (await nextAddress.boundingBox())!.y - note.y - note.height,
            ).toBeGreaterThanOrEqual(8);
            await operatorNote.scrollIntoViewIfNeeded();
            await capture(`operator-addresses-${width}-${theme}.png`, devices);
          }
        }
        await devices.close();
        // The guest should be able to wait on the invitation destination.
        // No reload, manual permission refresh or second invitation.
        await expect(replyBox).toBeEditable({ timeout: 15_000 });
        await expect(guest.getByText('Commenter · Can reply')).toBeVisible();
        const invitation = await changeProjectAccess(
          live.api,
          shared.slug,
          {
            kind: 'invite',
            scope: enabled.scope,
            email: null,
            role: 'viewer',
            expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          },
          operatorOptions,
        );
        if (invitation.kind !== 'invited')
          throw new Error('Viewer invitation failed');
        const viewerLink = new URL(inviteUrl);
        viewerLink.hash = new URLSearchParams({
          invitation: invitation.token,
          share: shareId!,
        }).toString();
        await viewer.goto(viewerLink.href);
        await expect(viewer.getByText('Viewer', { exact: true })).toBeVisible();
        await viewer.getByRole('button', { name: 'Create an account' }).click();
        await viewer.getByLabel('Username').fill('guest.viewer');
        await viewer
          .getByLabel('Password')
          .fill('Viewer-acceptance-Aa1!234567');
        await viewer
          .getByRole('button', { name: 'Create account and sign in' })
          .click();
        await viewer.getByRole('button', { name: 'Accept invitation' }).click();
        const request = await requestGuestBrowserAccess(viewer);
        const code = viewer.getByText(/^\d{3} \d{3}$/);
        await expect(code).toBeVisible();
        const digits = (await code.textContent())!.replaceAll(' ', '');
        expect(digits).toBe(request.matchNumber);
        await approveGuestBrowserOnHost(live, request.requestId, digits);
        await expect(viewer.getByText(documentMarker)).toBeVisible({
          timeout: 15_000,
        });
        // A returning viewer may reopen the original one-use invitation.
        // Offer only the signed-in account's catalogue. Refreshing it must
        // stay there instead of restoring the consumed link from this tab.
        await viewer.goto(viewerLink.href);
        await expect(viewer.getByText('Invitation unavailable')).toBeVisible();
        await expect(viewer.getByText(documentMarker)).toHaveCount(0);
        await expect(
          viewer.getByRole('button', { name: 'Accept invitation' }),
        ).toHaveCount(0);
        await viewer
          .getByRole('button', { name: 'Open shared Projects' })
          .press('Enter');
        const currentProject = viewer.getByRole('button', {
          name: 'Release planning',
          exact: true,
        });
        await expect(currentProject).toBeVisible();
        await expect(viewer).toHaveURL(new URL('/account', live.ui).href);
        await viewer.reload();
        await expect(currentProject).toBeVisible();
        await expect(viewer.getByText(documentMarker)).toHaveCount(0);
        await expect(viewer.getByText('Invitation unavailable')).toHaveCount(0);

        // A member link opens the same publication without creating a new
        // invitation, membership, or approval request.
        await viewer.goto('about:blank');
        await viewer.goto(memberLink);
        await expect(viewer.getByText(documentMarker)).toBeVisible({
          timeout: 15_000,
        });
        await expect(
          viewer.getByRole('button', { name: 'Accept invitation' }),
        ).toHaveCount(0);
        await expect(
          viewer.getByRole('button', { name: 'Request access' }),
        ).toHaveCount(0);
        const newDevices = (await listDevices()).filter(
          (device) =>
            device.revokedAt === null &&
            device.principalBinding?.kind === 'account' &&
            device.id !== admittedDeviceId,
        );
        expect(newDevices).toHaveLength(1);
        await checkGuestPresence(
          live.api,
          operatorHeaders,
          guest,
          viewer,
          capture,
        );

        // Grant both browsers participation. Only Project membership should now differ.
        const grant = await fetch(
          `${live.api}/api/pairing/devices/${newDevices[0].id}/scope`,
          {
            method: 'POST',
            headers: operatorHeaders,
            body: JSON.stringify({
              scope: ['orchestration:read', 'orchestration:operate'],
            }),
          },
        );
        expect(grant.status).toBe(200);
        await viewer.getByRole('tab', { name: 'Chat', exact: true }).click();
        await expect(viewer.getByText(messageMarker)).toBeVisible();
        await viewer.getByRole('button', { name: 'Check access' }).click();
        await expect(viewer.getByText('Still read-only')).toBeVisible();
        await expect(
          viewer.getByRole('textbox', { name: 'Reply to this Task' }),
        ).toHaveCount(0);
        const principal = async (page: Page) =>
          page.evaluate(async () => {
            const response = await fetch('/api/account-auth/session');
            if (!response.ok) throw new Error('Missing guest account');
            return (await response.json()).data.principal.id as string;
          });
        const viewerId = await principal(viewer);
        expect(viewerId).toBeTruthy();
        expect(viewerId).not.toBe(await principal(guest));
        const forbidden = await viewer.evaluate(
          async ({ task, shareId, viewerId }) => {
            const response = await fetch(
              `/api/tasks/${encodeURIComponent(task.id)}/room/messages`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  proposalId: crypto.randomUUID(),
                  text: 'Viewer reply must be refused',
                  occurredAt: new Date().toISOString(),
                  expectedTaskCreatedAt: task.createdAt,
                  expectedMember: { shareId, principalId: viewerId },
                }),
              },
            );
            return { status: response.status, body: await response.json() };
          },
          {
            task: { id: sharedTask.id, createdAt: sharedTask.createdAt },
            shareId,
            viewerId,
          },
        );
        expect(forbidden).toMatchObject({
          status: 404,
          body: { success: false, error: 'Room not found' },
        });
        await expect(
          viewer.getByText('Ask a Project admin for the Commenter role.'),
        ).toBeVisible();
        await capture('viewer-chat.png', viewer);
        await replyBox.fill('Friday at 10 works for support.');
        await guest.getByRole('button', { name: 'Send reply' }).click();
        await expect(
          guest.getByText('Friday at 10 works for support.', {
            exact: true,
          }),
        ).toBeVisible();
        await inviteDialog
          .getByRole('button', { name: 'Close invitation' })
          .click();
        await expect(operator.getByRole('dialog')).toHaveCount(0);
        await expect(
          operator.getByRole('button', {
            name: 'Shared',
            exact: true,
          }),
        ).toBeFocused();
        await operator.getByRole('tab', { name: 'Chat', exact: true }).click();
        await expect(
          operator.getByText('Friday at 10 works for support.', {
            exact: true,
          }),
        ).toBeVisible();
        await replyBox.fill('One more thing');
        await operator
          .getByRole('textbox', { name: 'Message the Task' })
          .fill('Thanks. I will confirm with release engineering.');
        await operator
          .getByRole('button', { name: 'Send to task room' })
          .click();
        await expect(
          guest.getByText('Thanks. I will confirm with release engineering.', {
            exact: true,
          }),
        ).toBeVisible({ timeout: 15000 });
        await expect(
          viewer.getByText('Friday at 10 works for support.', {
            exact: true,
          }),
        ).toBeVisible({ timeout: 15000 });
        await expect(
          viewer.getByText('Thanks. I will confirm with release engineering.', {
            exact: true,
          }),
        ).toBeVisible({ timeout: 15000 });
        await expect(
          viewer.getByText('Viewer reply must be refused'),
        ).toHaveCount(0);
        await expect(replyBox).toHaveValue('One more thing');
        await replyBox.fill('');
        await checkGuestReading(
          operator,
          guest,
          viewer,
          setGuestTheme,
          capture,
          expectEndAction,
        );
        await viewer.getByRole('tab', { name: 'Brief', exact: true }).click();
        await guest.getByRole('tab', { name: 'Brief', exact: true }).click();
        const checkPicker = async (
          button: Locator,
          page: 'project' | 'projects',
          theme: Theme,
        ) => {
          await expect(guest.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          for (const [size, width] of [
            ['wide', 1440],
            ['narrow', 390],
          ] as const) {
            await guest.setViewportSize({
              width,
              height: width === 390 ? 844 : 900,
            });
            await expectGuestChoice(button);
            const layout = await readLayout();
            expect(layout.horizontalOverflow).toBe(false);
            if (size === 'narrow')
              expect(layout.smallestTarget).toBeGreaterThanOrEqual(44);
            await capture(`guest-${page}-${size}-${theme}.png`, guest);
          }
        };
        const returnThroughPickers = async (theme: Theme) => {
          // Return through the same Project without hunting for a second
          // details button. Each row restores focus and opens the same Brief.
          await guest.setViewportSize({ width: 390, height: 844 });
          await guest
            .getByRole('button', { name: 'Shared Tasks', exact: true })
            .press('Enter');
          const taskRow = guest.getByRole('button', {
            name: 'Review the launch checklist',
            exact: true,
          });
          await expect(taskRow).toBeFocused();
          await expect(
            guest.getByRole('button', { name: otherTitle, exact: true }),
          ).toBeVisible();
          await expect(guest.getByText(unpublishedTitle)).toHaveCount(0);
          await expect(
            guest.locator('summary').filter({ hasText: 'My access' }),
          ).toBeVisible();
          await expect(
            guest.getByRole('heading', { name: 'People and access' }),
          ).toHaveCount(0);
          await expect(
            guest.getByText(/Project agents are managed/),
          ).toHaveCount(0);
          expect(administrationReads).toEqual([]);
          await checkPicker(taskRow, 'project', theme);
          await guest
            .getByRole('button', { name: 'All shared Projects' })
            .press('Enter');
          const projectRow = guest.getByRole('button', {
            name: 'Release planning',
            exact: true,
          });
          await expect(projectRow).toBeFocused();
          await checkPicker(projectRow, 'projects', theme);
          await projectRow.press('Enter');
          await taskRow.press('Enter');
          await expect(
            guest.getByRole('tab', { name: 'Brief', exact: true }),
          ).toHaveAttribute('aria-selected', 'true');
          await expect(guest.getByText(documentMarker)).toBeVisible();
          await expect(replyBox).toBeEditable();
        };
        await returnThroughPickers('dark');
        await guest.setViewportSize({ width: 1440, height: 900 });
        const darkTheme = await guest.evaluate(() =>
          document.documentElement.getAttribute('data-theme'),
        );
        expect(darkTheme).toBe('dark');
        const darkLayout = await readLayout();
        expect(
          darkLayout.horizontalOverflow,
          'dark capture must not overflow horizontally',
        ).toBe(false);
        expect(darkLayout.palette).toBeTruthy();
        await capture('guest-shared-task-wide-dark.png', guest);
        await guest.setViewportSize({ width: 390, height: 844 });
        await capture('guest-shared-task-narrow-dark.png', guest);

        await reloadTheme('light');
        await returnThroughPickers('light');
        await openSharedTaskContent();
        await expect(replyBox).toBeEditable();
        const lightLayout = await readLayout();
        expect(lightLayout.palette).toBeTruthy();
        expect(lightLayout.palette).not.toBe(darkLayout.palette);
        expect(
          lightLayout.horizontalOverflow,
          'light capture must not overflow horizontally',
        ).toBe(false);
        expect(lightLayout.smallestTarget).toBeGreaterThanOrEqual(44);
        await capture('guest-shared-task-narrow-light.png', guest);
        await guest.setViewportSize({ width: 1440, height: 900 });
        await capture('guest-shared-task-wide-light.png', guest);

        // Keep both briefs open while the operator edits. Neither guest
        // navigates, and the Commenter's draft must retain focus and content.
        await expect(viewer.getByText(documentMarker)).toBeVisible();
        await replyBox.fill('I can cover the new time.');
        await guest
          .getByRole('button', { name: 'Shared Tasks', exact: true })
          .click();
        await guest
          .getByRole('button', { name: 'Cancel', exact: true })
          .click();
        await expect(replyBox).toHaveValue('I can cover the new time.');
        await replyBox.focus();
        await operator.getByRole('tab', { name: 'Plan', exact: true }).click();
        await operator
          .getByRole('button', { name: 'Edit brief', exact: true })
          .click();
        const updated = 'The rollout is now scheduled for Friday at 11 am.';
        const committed = operator.waitForResponse(
          `**/api/tasks/${encodeURIComponent(sharedTask.id)}/room/batches`,
        );
        await operator
          .getByRole('textbox', { name: 'Task brief', exact: true })
          .fill(updated);
        expect(await (await committed).json()).toMatchObject({
          data: { kind: 'committed', text: updated },
        });
        for (const page of [viewer, guest]) {
          await expect(page.getByText(updated, { exact: true })).toBeVisible({
            timeout: 15000,
          });
          await expect(page.getByText(documentMarker)).toHaveCount(0);
        }
        documentMarker = updated;
        await expect(replyBox).toBeFocused();
        await expect(replyBox).toHaveValue('I can cover the new time.');
        await capture('viewer-updated-brief.png', viewer);
        await replyBox.fill('');
        await operator.getByRole('tab', { name: 'Chat', exact: true }).click();

        const guestRead = (path: string) =>
          guest.evaluate(async (requestPath) => {
            const response = await fetch(requestPath);
            return { status: response.status, body: await response.text() };
          }, path);
        const publishedTasks = async () => {
          const response = await guestRead(
            `/api/projects/${shared.slug}/shared-work`,
          );
          expect(response.status).toBe(200);
          return JSON.parse(response.body)
            .data.map((entry: { task: { title: string } }) => entry.task.title)
            .sort();
        };
        expect(await publishedTasks()).toEqual([
          otherTitle,
          'Review the launch checklist',
        ]);
        // Exact refusal protocol, source-pinned: an account-bound device may
        // only reach the public allowlist (403
        // account_bound_device_route_forbidden for everything else, such as
        // task reads). Access management is on the allowlist and is refused by
        // membership instead (403 project_access_forbidden), while a non-member
        // Project read fails membership with an opaque 404. A server error
        // must never count as a denial.
        for (const expected of [
          {
            path: `/api/projects/${privateProject.slug}`,
            status: 404,
            fragment: 'Project not found',
          },
          {
            path: `/api/tasks/${encodeURIComponent(privateTask.id)}`,
            status: 403,
            fragment: 'account_bound_device_route_forbidden',
          },
          {
            path: `/api/projects/${shared.slug}/access`,
            status: 403,
            fragment: 'project_access_forbidden',
          },
        ]) {
          const denied = await guestRead(expected.path);
          expect(
            denied.status,
            `${expected.path} refused as ${denied.status}: ${denied.body}`,
          ).toBe(expected.status);
          expect(denied.body).toContain(expected.fragment);
          expect(denied.body).not.toContain('Private ordinary Task marker');
          expect(denied.body).not.toContain('Private operator material');
        }
        expect(guestAuthorization).toEqual([]);
        const storage = await guest.evaluate(() => ({
          local: JSON.stringify(localStorage),
          session: JSON.stringify(sessionStorage),
        }));
        expect(JSON.stringify(storage)).not.toContain(operatorCredential);

        if (pilotModel !== undefined) {
          if (!pilotModel.trim() || !shareId)
            throw Error('A local model and active publication are required.');
          const metrics = await exerciseGuestAgentHandoff({
            startedAt,
            operator,
            api: live.api,
            slug: shared.slug,
            taskId: sharedTask.id,
            shareId,
            modelId: pilotModel,
            guest,
            viewer,
            operatorHeaders,
            operatorOptions,
            capture,
          });
          if (evidenceDir)
            writeFileSync(
              join(evidenceDir, 'handoff-metrics.json'),
              JSON.stringify(metrics),
            );
        }

        // Start with visible history. The Brief tab alone hides the messages.
        await guest.getByRole('tab', { name: 'Chat', exact: true }).click();
        await expect(guest.getByText(messageMarker)).toBeVisible();
        await expect(
          guest.getByText('Friday at 10 works for support.'),
        ).toBeVisible();
        await expect(replyBox).toBeEditable();
        await expect(guest.getByText('You', { exact: true })).toBeVisible();
        await capture('commenter-chat.png', guest);
        await replyBox.fill('This reply should never be sent.');
        const bookmark = guest.url();
        expect(bookmark).toBe(memberLink);
        expect(
          new URLSearchParams(new URL(bookmark).hash.slice(1)).get('share'),
        ).toBe(shareId);
        await expect(viewer.getByText(documentMarker)).toBeVisible();
        const viewerBookmark = viewer.url();
        expect(viewerBookmark).toBe(memberLink);
        await operator
          .getByRole('button', { name: 'Shared', exact: true })
          .click();
        await operator
          .getByRole('button', { name: 'Revoke sharing', exact: true })
          .click();
        await expect(
          sharing.getByText('Not shared with Project viewers', { exact: true }),
        ).toBeVisible();
        const expectAccessLost = async (page: Page) => {
          await expect(
            page.getByText('This Task is unavailable.', { exact: true }),
          ).toBeVisible({
            timeout: 15_000,
          });
          await expect(page.getByText(messageMarker)).toHaveCount(0);
          await expect(page.getByText(documentMarker)).toHaveCount(0);
          await expect(
            page.getByText('Review the launch checklist', { exact: true }),
          ).toHaveCount(0);
          await expect(
            page.getByText(
              /Can reply|^(Viewer|Commenter|Read-only|Still read-only)$/,
            ),
          ).toHaveCount(0);
          await expectGuestChoice(
            page.getByRole('button', {
              name: 'Browse shared Tasks · Release planning',
            }),
          );
          await expect(page.getByText(live.ui, { exact: true })).toBeVisible();
          const signOut = page.getByRole('button', {
            name: 'Sign out',
            exact: true,
          });
          await expect(signOut).toBeVisible();
          const signOutBox = await signOut.boundingBox();
          expect(signOutBox?.height).toBeGreaterThanOrEqual(44);
          expect(signOutBox?.width).toBeGreaterThanOrEqual(44);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth - window.innerWidth,
            ),
          ).toBeLessThanOrEqual(1);
          await expect(page.getByRole('dialog')).toHaveCount(0);
          await expect(
            page.getByRole('textbox', { name: 'Reply to this Task' }),
          ).toHaveCount(0);
          await expect(
            page.getByRole('tab', { name: 'Brief', exact: true }),
          ).toHaveCount(0);
          await expect(
            page.getByRole('button', { name: 'Refresh', exact: true }),
          ).toBeVisible();
        };
        // Check the live Chat before navigation can clear it, then verify
        // the saved publication independently in the same browser.
        await Promise.all([expectAccessLost(guest), expectAccessLost(viewer)]);
        await capture('viewer-withdrawn.png', viewer);
        await capture('guest-withdrawn.png', guest);
        await viewer
          .getByRole('button', {
            name: 'Browse shared Tasks · Release planning',
          })
          .press('Enter');
        await expect(
          viewer.getByRole('button', { name: otherTitle, exact: true }),
        ).toBeVisible();
        await expect(
          viewer.getByText('Review the launch checklist', { exact: true }),
        ).toHaveCount(0);
        await expect(viewer.getByText(documentMarker)).toHaveCount(0);
        for (const [page, url] of [
          [guest, bookmark],
          [viewer, viewerBookmark],
        ] as const) {
          await page.goto('about:blank');
          await page.goto(url);
          await expectAccessLost(page);
        }
        expect(
          (
            await guestRead(
              `/api/projects/${shared.slug}/shared-work/${encodeURIComponent(sharedTask.id)}/history`,
            )
          ).status,
        ).toBe(404);

        expect(await publishedTasks()).toEqual([otherTitle]);
        const session = await guest.evaluate(async () => {
          const response = await fetch('/api/account-auth/session');
          return (await response.json()).data;
        });
        const access = await getProjectAccess(
          live.api,
          shared.slug,
          operatorOptions,
        );
        const member = access.members.find(
          (entry) => entry.principal.id === session.principal.id,
        );
        expect(member).toBeTruthy();
        await changeProjectAccess(
          live.api,
          shared.slug,
          {
            kind: 'change-member',
            scope: access.scope,
            principalId: member!.principal.id,
            revision: member!.revision,
            role: 'viewer',
            status: 'revoked',
          },
          operatorOptions,
        );
        await guest.getByRole('button', { name: 'Refresh' }).click();
        await expect(
          guest.getByText(
            'Projects are not currently shared with this account.',
          ),
        ).toBeVisible();
        expect((await guestRead('/api/account-auth/session')).status).toBe(200);
        await expect(
          guest.getByRole('button', { name: /Browse shared Tasks/ }),
        ).toHaveCount(0);
        await expect(guest.getByText(/Release planning/)).toHaveCount(0);
        // The SAME admitted Device id must still be present, still active
        // (revokedAt null) and still account-bound after the membership
        // revocation — the account was not substituted and the Device was
        // not revoked with the membership.
        const devicesAfterRevocation = await listDevices();
        const retained = devicesAfterRevocation.filter(
          (device) => device.id === admittedDeviceId,
        );
        expect(
          retained,
          'the admitted Device must survive an independent membership revocation',
        ).toHaveLength(1);
        expect(retained[0].revokedAt).toBeNull();
        expect(retained[0].principalBinding?.kind).toBe('account');
        expect(
          devicesAfterRevocation.filter(
            (device) =>
              device.revokedAt === null &&
              device.principalBinding?.kind === 'account',
          ),
        ).toHaveLength(2);
      } finally {
        await close();
      }
    });
  });
