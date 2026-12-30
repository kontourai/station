import { copyFile } from 'node:fs/promises';
import {
  expect,
  type Locator,
  type Page,
  type Request,
  type TestInfo,
} from '@playwright/test';
import { createLongSessionEventWindowHandler } from './fixtures/long-session';
import { mockChatShell } from './helpers/chat-shell-fixture';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  installJourneyProfile,
  profileJourney,
} from './helpers/journey-profile';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  seedActiveChats,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { chooseChatRegionRow } from './helpers/region-placement';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';
import {
  ANSWER,
  json,
  mockOpenedChatReads,
  mockStoredTurnDirectory,
  storeConversation,
  THREAD_ID,
  UPDATED_AT,
} from './helpers/stored-conversation-fixture';
import {
  recordPaintedRowTops,
  transcriptRowKey,
} from './helpers/transcript-frame-sampler';

const APPROVAL_REFERENCE = {
  threadId: THREAD_ID,
  requestId: 'approval-stored-1',
  requestEventId: 'approval-open-event-1',
};
const APPROVAL_BODY = 'Allow the agent to write the report to pricing.txt.';
const APPROVAL_SUMMARY = 'Write · pricing.txt';

/** The 64-row Inbox both profiles open: the stored, writable conversation first. */
function inboxSessions() {
  return Array.from({ length: 64 }, (_, index) => ({
    threadId: index === 0 ? THREAD_ID : `inbox-refresh-${index}`,
    conversationId: index === 0 ? THREAD_ID : `inbox-refresh-${index}`,
    displayTitle: index === 0 ? 'Stored pricing review' : `Inbox chat ${index}`,
    provider: 'bedrock',
    model: 'model-selected',
    projectSlug: 'default',
    assignedAgentSlug: 'station',
    status: 'ready',
    lifecycleState: 'idle',
    answerability: { answerable: true },
    createdAt: UPDATED_AT,
    updatedAt: new Date(Date.parse(UPDATED_AT) - index * 60_000).toISOString(),
    isLoaded: true,
    isPersisted: true,
    eventCount: index === 0 ? 2 : 0,
  }));
}

/**
 * Routes every read the open Inbox makes. `currentSessions` answers the session
 * read-model and the conversation inventory, so a test changes what the next
 * read returns by changing what it returns.
 */
async function mountInboxFixture(
  page: Page,
  currentSessions: () => ReturnType<typeof inboxSessions>,
): Promise<void> {
  await installJourneyProfile(page);
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  await storeConversation(page);
  await seedActiveChats(page, [
    {
      sessionId: THREAD_ID,
      conversationId: THREAD_ID,
      agentSlug: 'station',
      projectSlug: 'default',
      projectName: 'Default',
      model: 'model-selected',
      title: 'Stored pricing review',
      provider: 'bedrock',
      orchestrationSessionStarted: true,
    },
  ]);
  for (const session of currentSessions().slice(1)) {
    await page.route(
      `**/api/orchestration/conversations/${session.conversationId}/event-window?*`,
      createLongSessionEventWindowHandler({
        threadId: session.threadId,
        conversationId: session.conversationId,
        provider: session.provider,
        availableTurns: () => [],
      }),
    );
    await page.route(
      `**/api/orchestration/sessions/${session.threadId}/inventory?*`,
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({
              ...json({
                success: false,
                error: 'Workspace inventory unavailable',
              }),
              status: 503,
            })
          : rejectUnexpectedFixtureRequest(route),
    );
    const history = createLongSessionEventWindowHandler({
      threadId: session.threadId,
      provider: session.provider,
      availableTurns: () => [],
    });
    await page.route(
      `**/api/orchestration/sessions/${session.threadId}/event-window?*`,
      (route) => {
        const query = new URL(route.request().url()).searchParams;
        return route.request().method() === 'GET' &&
          query.get('direction') === 'newest' &&
          query.get('turnLimit') === '1' &&
          !query.has('cursor')
          ? history(route)
          : rejectUnexpectedFixtureRequest(route);
      },
    );
  }
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json({ success: true, data: currentSessions() }))
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(/\/api\/conversations(?:\?.*)?$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(
          json({
            success: true,
            data: {
              items: currentSessions().map((session) => ({
                id: session.conversationId,
                source: 'runtime',
                lifecycleState: session.lifecycleState,
                agentSlug: 'station',
                provider: session.provider,
                model: session.model,
                projectSlug: 'default',
                title: session.displayTitle,
                createdAt: session.createdAt,
                updatedAt: session.updatedAt,
                messageCount: session.eventCount,
                mutable: true,
                answerability: { answerable: true },
              })),
              hasMore: false,
            },
          }),
        )
      : rejectUnexpectedFixtureRequest(route),
  );
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`profiles Inbox refresh while retaining the reader draft and list position at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    let refreshed = false;
    const sessions = inboxSessions();
    const freshTitle = 'Refreshed Inbox chat 32';
    const currentSessions = () =>
      sessions.map((session, index) =>
        refreshed && index === 32
          ? { ...session, displayTitle: freshTitle }
          : session,
      );
    await mountInboxFixture(page, currentSessions);
    const waitForReads = (clickedAt?: () => Promise<number>) =>
      Promise.all(
        [
          '/api/orchestration/sessions/read-model',
          '/api/tasks',
          '/api/conversations?limit=100',
          '/api/environments/ssh/sessions',
        ].map(async (endpoint) => {
          const response = await page.waitForResponse(async (response) => {
            const url = new URL(response.url());
            const target = new URL(endpoint, url.origin);
            return (
              response.request().method() === 'GET' &&
              url.pathname === target.pathname &&
              url.search === target.search &&
              response.ok() &&
              (!clickedAt ||
                response.request().timing().startTime >= (await clickedAt()))
            );
          });
          expect(await response.json()).toMatchObject({ success: true });
        }),
      );
    const initialReads = waitForReads();
    await page.goto(`/?chat=${THREAD_ID}&dock=open&maximize=true`);
    await initialReads;
    const inbox =
      viewport.width === 390
        ? page.getByRole('region', { name: 'Chats', exact: true })
        : page.getByRole('complementary', { name: 'Chats', exact: true });
    const answer = page.getByText(ANSWER, { exact: true });
    await expect(answer).toBeVisible();
    const composer = page.getByRole('textbox', {
      name: 'Message',
      exact: true,
    });
    const draft = 'Keep this reply while refreshing Inbox';
    await composer.fill(draft);
    const readerUrl = page.url();
    const transcriptTop = await answer.evaluate(
      (element) => element.getBoundingClientRect().top,
    );
    const answerRow = await transcriptRowKey(answer);
    const answerRowTop = await answer.evaluate(
      (element) =>
        element.closest('.chat-message-anchor')?.getBoundingClientRect().top ??
        Number.NaN,
    );
    if (viewport.width === 390)
      await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await expect(inbox).toBeVisible();
    const refreshToolbar =
      viewport.width === 390
        ? page.getByTestId('chat-dock-mobile-header')
        : inbox;
    const updated = refreshToolbar.getByTitle('Updated', { exact: true });
    const list = inbox.locator(
      viewport.width === 390
        ? '.mobile-inbox__list'
        : '.chat-dock-inbox__scroll',
    );
    // Earlier chats come in as the person scrolls, not all at once.
    const later = inbox.getByText('Inbox chat 32', { exact: true });
    await expect(later).toHaveCount(0);
    await expect(async () => {
      await list.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect(later).toBeAttached({ timeout: 500 });
    }).toPass();
    await inbox
      .getByText('Inbox chat 32', { exact: true })
      .scrollIntoViewIfNeeded();
    const scrollTop = await list.evaluate((element) => element.scrollTop);
    expect(scrollTop).toBeGreaterThan(100);
    const trigger = page.getByRole('button', {
      name: viewport.width === 390 ? 'Actions for Chats' : 'More dock actions',
      exact: true,
    });
    await trigger.click();
    const refresh = page.getByRole('menuitem', {
      name: 'Refresh chats',
      exact: true,
    });
    await expect(refresh).toBeVisible();
    const clickObservation = await refresh.evaluateHandle((element) => {
      const observation = { clickedAt: Number.POSITIVE_INFINITY };
      element.addEventListener(
        'click',
        () => {
          observation.clickedAt = performance.timeOrigin + performance.now();
        },
        { capture: true, once: true },
      );
      return observation;
    });
    refreshed = true;
    await profileJourney(
      page,
      testInfo,
      viewport.width === 390 ? 'inbox-refresh-mobile' : 'inbox-refresh',
      { sessions: sessions.length, authoritativeReads: 4 },
      async () => {
        const freshReads = waitForReads(() =>
          clickObservation.evaluate((observation) => observation.clickedAt),
        );
        await refresh.click();
        await Promise.all([freshReads, expect(updated).toBeVisible()]);
        await expect(
          inbox.getByText(freshTitle, { exact: true }),
        ).toBeVisible();
        await expect(trigger).toBeFocused();
        expect(
          Math.abs(
            (await list.evaluate((element) => element.scrollTop)) - scrollTop,
          ),
        ).toBeLessThanOrEqual(2);
      },
    );
    await clickObservation.dispose();
    if (viewport.width === 390) {
      await trigger.click();
      // Every frame that shows the reader again keeps its place, not only the
      // one a final read happens to land on: a reservation made while the
      // Inbox hid the reader painted a squeezed composer and an unpadded
      // transcript for the first frames back.
      const painted = await recordPaintedRowTops(page, answerRow);
      await page
        .getByRole('menuitem', { name: 'Back to chat', exact: true })
        .click();
      const shown = (await painted.stop()).filter(
        (top): top is number => top !== null,
      );
      const drift = shown.map((top) => Math.abs(top - answerRowTop));
      expect(
        Math.max(...drift),
        `answer row top per frame: ${shown.join(', ')}; before ${answerRowTop}`,
      ).toBeLessThanOrEqual(2);
    }
    await expect(page).toHaveURL(readerUrl);
    await expect(composer).toHaveValue(draft);
    await expect(answer).toBeVisible();
    expect(
      Math.abs(
        (await answer.evaluate(
          (element) => element.getBoundingClientRect().top,
        )) - transcriptTop,
      ),
    ).toBeLessThanOrEqual(2);
  });
}

/**
 * The list at rest, as a person sees it before they press. A press that finds
 * a row still fading in makes the test tool itself scroll the list.
 */
async function atRest(list: Locator) {
  await list.evaluate((element) =>
    Promise.allSettled(
      element.ownerDocument
        .getAnimations()
        // What moves the list or a row. A working ring never ends, nor does
        // what goes by scrolling.
        .filter(
          ({ effect, playState, timeline }) =>
            effect instanceof KeyframeEffect &&
            (effect.target?.contains(element) ||
              element.contains(effect.target)) &&
            effect.getComputedTiming().endTime !== Infinity &&
            playState === 'running' &&
            timeline instanceof DocumentTimeline,
        )
        .map((animation) => animation.finished),
    ),
  );
}

/** One of `inboxSessions()` besides the stored one, for the person to open. */
async function mockOpenedInboxChat(page: Page, index: number) {
  const id = `inbox-refresh-${index}`;
  await mockRuntimeConversation(page, {
    id,
    agentSlug: 'station',
    title: `Inbox chat ${index}`,
    provider: 'bedrock',
    model: 'model-selected',
    projectSlug: 'default',
    canContinue: true,
    turns: () => [],
  });
  await mockOpenedChatReads(page, id);
  await page.route(
    new RegExp(`/api/conversations/${id}(?:\\?.*)?$`),
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({
              success: true,
              data: {
                id,
                agentSlug: 'station',
                projectSlug: 'default',
                title: `Inbox chat ${index}`,
              },
            }),
          )
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    `**/api/orchestration/session-reads/${id}/turn-directory*`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({
              success: true,
              data: {
                session: { conversationId: id, turnCount: 0 },
                turns: [],
                nextCursor: null,
              },
            }),
          )
        : rejectUnexpectedFixtureRequest(route),
  );
}

// The walk that once lost a chat: two chats have just finished, sixty Tasks
// wait to be started, and the person looks into one chat after the other.
test('a phone’s list keeps its chats and its place while the person goes in and out of them', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.clock.setFixedTime(Date.parse(UPDATED_AT) + 5 * 60_000);
  const hour = 60 * 60_000;
  // Every date of a chat, because its place goes by the newest of them.
  await mountInboxFixture(page, () =>
    inboxSessions().map((session, index) => {
      const at = new Date(
        Date.parse(UPDATED_AT) - (index < 2 ? index * 60_000 : index * hour),
      ).toISOString();
      return { ...session, createdAt: at, updatedAt: at, lastEventAt: at };
    }),
  );
  // The chats the person goes into, besides the stored one.
  for (const index of [1, 14]) await mockOpenedInboxChat(page, index);
  const tasks = Array.from({ length: 60 }, (_, index) => ({
    id: `to-do-${index}`,
    projectId: 'default',
    title: `Task to do ${index}`,
    description: '',
    status: 'todo',
    priority: 'normal',
    createdBy: 'user',
    createdAt: UPDATED_AT,
    updatedAt: UPDATED_AT,
  }));
  await page.route(/\/api\/tasks(?:\?.*)?$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json({ success: true, data: tasks }))
      : rejectUnexpectedFixtureRequest(route),
  );
  const readTasks = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/tasks',
  );
  await enableChatWorkspacePreview(page);
  await page.goto('/?dock=open&maximize=true');
  await readTasks;
  const inbox = page.getByRole('region', { name: 'Chats', exact: true });
  const list = inbox.locator('.mobile-inbox__list');
  const rowOf = (title: string) =>
    inbox
      .getByTestId('inbox-row')
      .filter({ has: page.getByText(title, { exact: true }) });
  const titles = () =>
    inbox
      .locator('.inbox-row__title-text')
      .evaluateAll((all) => all.map((title) => title.textContent));
  const back = () =>
    page
      .getByTestId('chat-dock-mobile-header')
      .getByRole('button', { name: 'Back to chats' });
  await expect(rowOf('Stored pricing review')).toBeVisible();
  const first = await titles();
  expect(first.slice(0, 4)).toEqual([
    'Stored pricing review',
    'Inbox chat 1',
    'Inbox chat 2',
    'Inbox chat 3',
  ]);

  // Into the first, back, into the second, back: both stay where they were.
  for (const title of ['Stored pricing review', 'Inbox chat 1']) {
    await atRest(list);
    const before = await rowOf(title).boundingBox();
    await rowOf(title).locator('.inbox-row__open').click();
    await expect(inbox).toBeHidden();
    await back().click();
    await expect(rowOf(title)).toBeVisible();
    expect(await titles()).toEqual(first);
    expect((await rowOf(title).boundingBox())!.y).toBeCloseTo(before!.y, 0);
  }
  await testInfo.attach('back-in-the-list', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  // The same from further down.
  await rowOf('Inbox chat 14').scrollIntoViewIfNeeded();
  const scrolled = await list.evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(100);
  await atRest(list);
  const before = await rowOf('Inbox chat 14').boundingBox();
  await rowOf('Inbox chat 14').locator('.inbox-row__open').click();
  await expect(inbox).toBeHidden();
  await back().click();
  await expect(rowOf('Inbox chat 14')).toBeVisible();
  expect((await rowOf('Inbox chat 14').boundingBox())!.y).toBeCloseTo(
    before!.y,
    0,
  );
  await expect(inbox.getByText(/^Task to do/)).toHaveCount(0);

  // At the end the list says so, as small as the rest of its notes.
  const end = inbox.getByText("That's all 64 chats.", { exact: true });
  await expect(async () => {
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(end).toBeVisible({ timeout: 500 });
  }).toPass();
  const size = (locator: typeof end) =>
    locator.evaluate((element) => getComputedStyle(element).fontSize);
  expect(await size(end)).toBe(
    await size(inbox.locator('.inbox-row__time').first()),
  );
});

// Its answer stands in the channel, so it is not one of the person's chats
// until they write in it. Looking into it must not take it off the screen.
test('a chat asked in a channel is found by search, stays open while it is read, and joins the list once the person writes in it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = 'inbox-refresh-1';
  let written = false;
  await mountInboxFixture(page, () =>
    inboxSessions().map((session) =>
      session.threadId === id && !written
        ? {
            ...session,
            askedIn: {
              kind: 'channel',
              projectSlug: 'default',
              channelId: 'general',
              messageId: 'question',
            },
          }
        : session,
    ),
  );
  await mockOpenedInboxChat(page, 1);
  await enableChatWorkspacePreview(page);
  await page.goto('/?dock=open&maximize=true');
  const inbox = page.getByRole('region', { name: 'Chats', exact: true });
  const row = inbox.getByText('Inbox chat 1', { exact: true });
  await expect(inbox.getByText('Inbox chat 2', { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);

  const header = page.getByTestId('chat-dock-mobile-header');
  await header.getByRole('button', { name: 'Search chats' }).click();
  await page
    .getByRole('combobox', { name: 'Search chats' })
    .fill('Inbox chat 1');
  await page.getByRole('option', { name: /Inbox chat 1\b/ }).click();
  await expect(inbox).toBeHidden();
  await expect(header).toContainText('Inbox chat 1');
  await expect(page.locator('.chat-input')).toBeVisible();

  await header.getByRole('button', { name: 'Back to chats' }).click();
  await expect(inbox.getByText('Inbox chat 2', { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);

  written = true;
  // The chat that was open is open again.
  await page.reload();
  await header.getByRole('button', { name: 'Back to chats' }).click();
  await expect(row).toBeVisible();
});

// Station keeps a message it could not send, and only the open chat showed it.
for (const width of [1440, 390])
  test(`a closed chat says that a message was not sent (${width})`, async ({
    page,
  }, testInfo) => {
    const phone = width === 390;
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    const [unsent, both] = ['inbox-refresh-1', 'inbox-refresh-2'];
    const titles: Record<string, string> = {
      [THREAD_ID]: 'Plan the summer timetable',
      [unsent!]: 'Why is the build slow on Mondays?',
      [both!]: 'Compare the ferry times',
      'inbox-refresh-3': 'Translate the boat rules',
      'inbox-refresh-4': 'Order numbers with leading zeros',
    };
    await mountInboxFixture(page, () =>
      inboxSessions()
        .slice(0, 5)
        .map((session) => ({
          ...session,
          displayTitle: titles[session.threadId]!,
          ...(session.threadId === both
            ? { lifecycleState: 'needs_input', hasActiveTurn: true }
            : {}),
        })),
    );
    await enableChatWorkspacePreview(page);
    const base = { createdAt: UPDATED_AT, updatedAt: UPDATED_AT };
    const notSent = (id: string) => ({
      ...base,
      id: `message-delivery:${id}`,
      kind: 'message-delivery',
      title: titles[id],
      sessionId: id,
      conversationId: id,
      count: 1,
      notSent: 1,
      source: { threadId: id, clientTurnIds: [`${id}-turn`] },
      openHref: '/',
    });
    await page.route('**/api/attention', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            items: [
              notSent(unsent!),
              notSent(both!),
              {
                ...base,
                id: `needs_input:${both}`,
                kind: 'needs_input',
                title: 'Which pier?',
                sessionId: both,
                source: { threadId: both },
                openHref: '/',
              },
            ],
            pendingCount: 3,
          },
        }),
      ),
    );
    await page.goto('/?dock=open&maximize=true');
    const list = page.getByRole(phone ? 'region' : 'complementary', {
      name: 'Chats',
      exact: true,
    });
    const waiting = list.getByRole('region', { name: 'Needs you · 2' });
    const rowOf = (id: string) =>
      waiting.getByTestId('inbox-row').filter({ hasText: titles[id] });
    await expect(waiting.getByTestId('inbox-row')).toHaveCount(2);
    await expect(
      rowOf(unsent!).getByTestId('inbox-row-status').getByText('Not sent'),
    ).toBeVisible();
    // It asks something too: that is its state, and "Not sent" stands below.
    await expect(rowOf(both!).getByText('Not sent')).toBeVisible();
    await expect(
      rowOf(both!).getByTestId('inbox-row-status').getByText('Needs you'),
    ).toBeVisible();
    const picture = async (what: string) => {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const name = `not-sent-${what}-${width}-${theme}`;
        await testInfo.attach(name, {
          body: await page.screenshot({
            path: testInfo.outputPath(`${name}.png`),
            animations: 'disabled',
          }),
          contentType: 'image/png',
        });
      }
    };
    await picture('list');
    if (phone) {
      await page.getByRole('button', { name: 'Toggle menu' }).click();
      await expect(
        page
          .getByRole('navigation', { name: 'Mobile navigation' })
          .getByRole('button', { name: 'Chats, 2 need you' }),
      ).toBeVisible();
      await picture('left-panel');
      await page.keyboard.press('Escape');
    }
  });

for (const width of [1440, 390])
  test(`a list without chats says so and offers a new one (${width})`, async ({
    page,
  }, testInfo) => {
    const phone = width === 390;
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    await mockChatShell(page);
    await installMockOrchestrationSse(page);
    await page.route('**/api/orchestration/sessions/read-model', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    );
    await page.route(/\/api\/conversations(?:\?.*)?$/, (route) =>
      route.fulfill(
        json({ success: true, data: { items: [], hasMore: false } }),
      ),
    );
    await enableChatWorkspacePreview(page);
    await page.goto('/?dock=open&maximize=true');
    const list = page.getByRole(phone ? 'region' : 'complementary', {
      name: 'Chats',
      exact: true,
    });
    await expect(list.getByText('No chats yet')).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^New chat/ }).first(),
    ).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const name = `empty-list-${width}-${theme}`;
      await testInfo.attach(name, {
        body: await page.screenshot({
          path: testInfo.outputPath(`${name}.png`),
          animations: 'disabled',
        }),
        contentType: 'image/png',
      });
    }
  });

// While any session runs, the server's projection frames ask for the whole
// session read-model about once a second. Each frame here advances only one
// quiet row's event counter, as a turn-progress tick does; the last one also
// renames it, so the phase proves the throttled read still lands and renders.
test('profiles background session projection updates with the Inbox open', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const updates = 8;
  const runningTitle = 'Renamed while running';
  let progress = 0;
  const sessions = inboxSessions();
  const progressing = sessions[1];
  const currentSessions = () =>
    sessions.map((session) =>
      session === progressing
        ? {
            ...session,
            eventCount: progress,
            lastEventAt: new Date(
              Date.parse(UPDATED_AT) + progress * 1000,
            ).toISOString(),
            ...(progress === updates ? { displayTitle: runningTitle } : {}),
          }
        : session,
    );
  await mountInboxFixture(page, currentSessions);
  const isReadModelRead = (url: string, method: string) =>
    method === 'GET' &&
    new URL(url).pathname === '/api/orchestration/sessions/read-model';
  const readModelResponse = () =>
    page.waitForResponse(
      (response) =>
        isReadModelRead(response.url(), response.request().method()) &&
        response.ok(),
    );
  const initialRead = readModelResponse();
  await page.goto(`/?chat=${THREAD_ID}&dock=open&maximize=true`);
  await initialRead;
  const inbox = page.getByRole('complementary', { name: 'Chats', exact: true });
  await expect(page.getByText(ANSWER, { exact: true })).toBeVisible();
  await expect(
    inbox.getByText(progressing.displayTitle, { exact: true }),
  ).toBeVisible();
  await waitForMockOrchestrationSse(page);
  let phaseReads = 0;
  const countRead = (request: Request) => {
    if (isReadModelRead(request.url(), request.method())) phaseReads++;
  };
  page.on('request', countRead);
  await profileJourney(
    page,
    testInfo,
    'session-projection-churn',
    { sessions: sessions.length, projectionUpdates: updates },
    async () => {
      for (let update = 1; update <= updates; update++) {
        progress = update;
        const read = readModelResponse();
        await emitMockOrchestrationEvent(
          page,
          'orchestration:session-projection-updated',
          { threadId: progressing.threadId },
        );
        await read;
      }
      await expect(
        inbox.getByText(runningTitle, { exact: true }),
      ).toBeVisible();
    },
  );
  page.off('request', countRead);
  // One throttled read per frame: rendering less must not mean reading less.
  expect(phaseReads).toBe(updates);
});

for (const [mode, width, theme, decision] of [
  ['permitted', 390, 'light', 'accept'],
  ['permitted', 390, 'dark', 'accept'],
  ['permitted', 1440, 'light', 'accept'],
  ['permitted', 1440, 'dark', 'decline'],
  ['read-only', 390, 'dark', 'accept'],
  ['missing body', 390, 'dark', 'accept'],
] as const) {
  test(`an Inbox row uses the exact approval inspection when ${mode} (${width}, ${theme})`, async ({
    page,
  }, testInfo) => {
    await page.clock.setFixedTime(Date.parse(UPDATED_AT) + 5 * 60_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ colorScheme: theme });
    await mockChatShell(page);
    await installMockOrchestrationSse(page);
    await storeConversation(page, true);
    await mockStoredTurnDirectory(page);
    await page.route('**/api/attention*', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            items: [
              {
                id: 'approval:item-1',
                kind: 'approval',
                title: 'Allow file write',
                sessionId: THREAD_ID,
                requestReference: APPROVAL_REFERENCE,
                source: {
                  notificationId: 'notification-1',
                  notificationSource: 'approval-inbox',
                },
                actions: [],
              },
            ],
            pendingCount: 1,
          },
        }),
      ),
    );
    let attempted = 0;
    await page.route('**/api/orchestration/commands', (route) => {
      const command = route.request().postDataJSON();
      expect(command).toMatchObject({
        type: 'respondToRequest',
        threadId: THREAD_ID,
        requestId: APPROVAL_REFERENCE.requestId,
        expectedRequestEventId: APPROVAL_REFERENCE.requestEventId,
        decision,
      });
      attempted += 1;
      return route.fulfill(json({ success: true }));
    });
    const inspectionPath = `/api/orchestration/sessions/${THREAD_ID}/requests/${APPROVAL_REFERENCE.requestId}`;
    await page.route(
      (url) => url.pathname === inspectionPath,
      (route) => {
        expect(new URL(route.request().url()).searchParams.get('eventId')).toBe(
          APPROVAL_REFERENCE.requestEventId,
        );
        return route.fulfill(
          json({
            success: true,
            data: {
              state: 'open',
              reference: APPROVAL_REFERENCE,
              openedAt: UPDATED_AT,
              requestType: 'approval',
              provider: 'bedrock',
              title: 'Allow file write',
              ...(mode === 'missing body'
                ? {}
                : {
                    body: APPROVAL_BODY,
                    toolName: 'Write',
                    preview: 'pricing.txt',
                  }),
              answerability: { answerable: true },
              canRespond: mode !== 'read-only',
              allowedDecisions: [
                {
                  id: 'allow-once',
                  label: 'Allow once',
                  effect: 'allow',
                  scope: 'once',
                  decision: 'accept',
                },
                {
                  id: 'allow-session',
                  label: 'Allow all Write calls for this session',
                  effect: 'allow',
                  scope: 'session',
                  decision: 'acceptForSession',
                },
                {
                  id: 'deny',
                  label: 'Deny',
                  effect: 'deny',
                  scope: 'once',
                  decision: 'decline',
                },
              ],
            },
          }),
        );
      },
    );
    const inspected = page.waitForResponse(
      (response) => new URL(response.url()).pathname === inspectionPath,
    );
    await page.goto('/?dock=open&maximize=true');
    const inbox =
      width === 390
        ? page.getByRole('region', { name: 'Chats', exact: true })
        : page.getByRole('complementary', { name: 'Chats', exact: true });
    const row = inbox
      .getByTestId('inbox-row')
      .filter({ hasText: 'Needs approval' });
    await expect(row).toBeVisible();
    await (await inspected).finished();
    await page.locator('.station-startup').first().waitFor({ state: 'hidden' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    if (mode !== 'permitted') {
      await expect(
        row.getByRole('button', { name: /Allow once|Deny|Review/ }),
      ).toHaveCount(0);
      await expect(row.getByText(APPROVAL_BODY)).toHaveCount(0);
      await row
        .getByRole('button', {
          name: 'Stored pricing review Station Default Needs approval 5m ago',
          exact: true,
        })
        .click();
      await expect(page.getByText(ANSWER, { exact: true })).toBeVisible();
      expect(attempted).toBe(0);
      return;
    }
    // Folded: one fixed-height line (summary and Review), no request body
    // and no decisions, so the row's height does not depend on the request.
    const review = row.getByRole('button', { name: 'Review', exact: true });
    await expect(
      row.getByText(APPROVAL_SUMMARY, { exact: true }),
    ).toBeVisible();
    await expect(row.getByText(APPROVAL_BODY)).toHaveCount(0);
    await expect(
      row.getByRole('button', { name: /Allow once|Deny/ }),
    ).toHaveCount(0);
    await expect(review).toHaveAttribute('aria-expanded', 'false');
    if (width === 390) {
      // Its press area may reach into the room under the name, not over it.
      const box = await row.locator('.inbox-row__title').boundingBox();
      const reviewBox = await review.boundingBox();
      expect(box).not.toBeNull();
      expect(reviewBox).not.toBeNull();
      expect(box!.y + box!.height).toBeLessThanOrEqual(reviewBox!.y);
      expect(reviewBox!.height).toBeGreaterThanOrEqual(44);
    }
    const screenshot = await row.screenshot();
    await testInfo.attach('approval-row', {
      body: screenshot,
      contentType: 'image/png',
    });
    if (width === 390) {
      await page.getByRole('button', { name: 'Actions for Chats' }).click();
      await page
        .getByRole('menuitem', { name: 'Select conversations' })
        .click();
      await row.getByRole('button', { name: /^Stored pricing review/ }).click();
      await page
        .getByRole('region', { name: 'Selected conversations' })
        .getByRole('button', { name: 'More for selected conversations' })
        .click();
      await page
        .getByRole('menuitem', { name: 'Details', exact: true })
        .click();
      const details = page.getByRole('dialog', {
        name: 'Details for Stored pricing review',
        exact: true,
      });
      await expect(
        details.getByRole('button', { name: /^In 1 hour/ }),
      ).toBeVisible();
      await testInfo.attach('approval-details', {
        body: await details.screenshot(),
        contentType: 'image/png',
      });
      await details.getByRole('button', { name: 'Close details' }).click();
      await expect(details).toHaveCount(0);
    } else {
      const trigger = row.getByRole('button', {
        name: 'Actions for Stored pricing review',
      });
      await row.hover();
      await trigger.click();
      const menu = page.getByRole('menu', {
        name: 'Actions for Stored pricing review',
        exact: true,
      });
      await expect(
        menu.getByRole('menuitem', { name: /^In 1 hour/ }),
      ).toBeVisible();
      await testInfo.attach('approval-actions', {
        body: await menu.screenshot(),
        contentType: 'image/png',
      });
      await menu.press('Escape');
      await expect(trigger).toBeFocused();
    }
    await review.click();
    await expect(review).toHaveAttribute('aria-expanded', 'true');
    await expect(row.getByText(APPROVAL_BODY)).toBeVisible();
    await expect(
      row.getByRole('button', { name: 'Allow for this session' }),
    ).toBeVisible();
    await row
      .getByRole('button', {
        name: decision === 'accept' ? 'Allow once' : 'Deny',
        exact: true,
      })
      .click();
    // In place: the decision does not navigate away from the Inbox.
    await expect(
      row.getByText(decision === 'accept' ? 'Allowed once.' : 'Denied.'),
    ).toBeVisible();
    expect(attempted).toBe(1);
  });
}

/**
 * A conversation the Station keeps, with no chat open for it in this
 * browser: only the inventory names it.
 */
async function capturePlacement(page: Page, testInfo: TestInfo, name: string) {
  const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
  const screenshot = await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    animations: 'disabled',
  });
  await testInfo.attach(name, { body: screenshot, contentType: 'image/png' });
  if (directory)
    await copyFile(
      testInfo.outputPath(`${name}.png`),
      `${directory}/${name}.png`,
    );
}

// #4814: opening a stored conversation binds a new dock chat to its inbox
// row, which sets the row's `chatSessionId`. The selection must still be
// current after that bind, or the open is cancelled and nothing appears.
test('an inbox row for a stored conversation with no open chat opens its transcript', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  await storeConversation(page);
  await mockStoredTurnDirectory(page);

  await page.goto('/?dock=open');
  // With no chat open, the phone dock opens on its Inbox.
  const inbox = page.getByRole('region', { name: 'Chats', exact: true });
  const dock = page.locator('#chat-dock');
  const header = dock.getByTestId('chat-dock-mobile-header');
  const fullScreen = header.getByRole('button', { name: 'Full screen chat' });
  const restore = header.getByRole('button', { name: 'Restore chat size' });
  const home = page.getByRole('main', { includeHidden: true });
  await expect(inbox).toBeVisible({ timeout: 15_000 });
  await expect(home).toBeVisible();
  await fullScreen.click();
  await expect(restore).toBeVisible();
  await expect(home).toBeHidden();
  // The Station's session row; no chat for it is open in this browser.
  await inbox
    .getByRole('button', { name: /^Stored pricing review.*default/i })
    .click();

  await expect(dock.getByText(ANSWER, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('No chat open', { exact: true })).toHaveCount(0);
  await expect
    .poll(() => new URL(page.url()).searchParams.get('chat'))
    .toBe(THREAD_ID);
  await expect(restore).toBeVisible();
  await expect(home).toBeHidden();
  await expect
    .poll(async () => (await dock.boundingBox())?.height)
    .toBeGreaterThan(750);

  await restore.click();
  await expect(fullScreen).toBeVisible();
  await expect(home).toBeVisible();
  await expect(dock.getByText(ANSWER, { exact: true })).toBeVisible();
  await header.getByRole('button', { name: 'Chats', exact: true }).click();
  await expect(inbox).toBeVisible();
});

test.describe('desktop Inbox startup', () => {
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockChatShell(page);
    await installMockOrchestrationSse(page);
    await storeConversation(page);
  });

  async function holdDraftChunk(page: Page) {
    const draftChunk =
      /\/(?:assets\/DockStartComposer-[^/]+\.js|chat-dock\/DockStartComposer\.tsx)(?:\?.*)?$/;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(draftChunk, async (route) => {
      await held;
      await route.continue();
    });
    return {
      release,
      requested: page.waitForRequest(draftChunk),
    };
  }

  test('keeps search typing in the Inbox while the empty draft loads', async ({
    page,
  }) => {
    const { release, requested } = await holdDraftChunk(page);
    try {
      await page.goto('/?dock=open&maximize=true');
      await requested;
      const dock = page.locator('#chat-dock');
      const inbox = dock.getByRole('complementary', {
        name: 'Chats',
        exact: true,
      });
      const search = inbox.getByRole('searchbox', { name: 'Search chats' });
      const draft = dock.getByRole('textbox', {
        name: 'What would you like done?',
      });
      await expect(draft).toBeHidden();
      await expect(search).toBeVisible();
      const remaining = await search.evaluate(
        async (input: HTMLInputElement) => {
          await document.fonts.ready;
          const style = getComputedStyle(input);
          const context = document.createElement('canvas').getContext('2d')!;
          context.font = getComputedStyle(input, '::placeholder').font;
          return (
            input.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight) -
            context.measureText(input.placeholder).width
          );
        },
      );
      expect(remaining).toBeGreaterThanOrEqual(0);
      await search.focus();
      await page.keyboard.type('Station');
      await expect(search).toHaveValue('Station');
      release();
      await expect(draft).toBeEditable();
      await page.keyboard.type(' session');
      await expect(search).toHaveValue('Station session');
      await expect(search).toBeFocused();
      await expect(draft).toHaveValue('');
      const newChat = inbox.getByRole('button', {
        name: 'New chat',
        exact: true,
      });
      await newChat.click();
      await expect(draft).toBeFocused();
      await draft.press('Escape');
      await expect(newChat).toBeFocused();
    } finally {
      release();
    }
  });

  for (const keepTyping of [false, true]) {
    test(`handles explicit New chat during startup ${keepTyping ? 'after focus moves' : 'with focus on its button'}`, async ({
      page,
    }) => {
      const { release, requested } = await holdDraftChunk(page);
      try {
        await page.goto('/?dock=open&maximize=true');
        await requested;
        const dock = page.locator('#chat-dock');
        const inbox = dock.getByRole('complementary', {
          name: 'Chats',
          exact: true,
        });
        const newChat = inbox.getByRole('button', {
          name: 'New chat',
          exact: true,
        });
        const search = inbox.getByRole('searchbox', { name: 'Search chats' });
        const draft = dock.getByRole('textbox', {
          name: 'What would you like done?',
        });
        await newChat.press('Enter');
        await expect(draft).toBeHidden();
        if (keepTyping) {
          await search.focus();
          await page.keyboard.type('Station');
          await expect(search).toHaveValue('Station');
        }
        release();
        await expect(draft).toBeEditable();
        if (keepTyping) {
          await page.keyboard.type(' session');
          await expect(search).toHaveValue('Station session');
          await expect(draft).toHaveValue('');
        } else {
          await expect(draft).toBeFocused();
          await page.keyboard.type('Composer ready');
          await expect(draft).toHaveValue('Composer ready');
        }
      } finally {
        release();
      }
    });
  }
});

test('a desktop Inbox click opens the chat without requesting its metadata preview', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  await storeConversation(page);
  await mockStoredTurnDirectory(page);
  const inventoryRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === `/api/orchestration/sessions/${THREAD_ID}/inventory` &&
      url.searchParams.get('scope') === 'whole-session'
    )
      inventoryRequests.push(request.url());
  });

  await page.goto('/?dock=open&maximize=true');
  const dock = page.locator('#chat-dock');
  const inbox = dock.getByRole('complementary', { name: 'Chats', exact: true });
  const row = inbox.getByRole('button', { name: /^Stored pricing review\b/i });
  await row.click();
  await page.mouse.move(0, 0);
  await expect(dock.getByText(ANSWER, { exact: true })).toBeVisible();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('chat'))
    .toBe(THREAD_ID);
  await expect(page.getByRole('tooltip')).toBeHidden();
  expect(inventoryRequests).toEqual([]);
});

test('the desktop Inbox hover card scrolls to Basis in a short window', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 300 });
  await page.emulateMedia({ colorScheme: 'light' });
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  await storeConversation(page);

  await page.goto('/?dock=open&maximize=true');
  const inbox = page.locator('#chat-dock').getByRole('complementary', {
    name: 'Chats',
    exact: true,
  });
  const row = inbox.getByRole('button', { name: /^Stored pricing review\b/i });
  await row.hover();
  const card = page
    .getByRole('tooltip')
    .filter({ has: page.getByRole('heading', { name: 'Basis', exact: true }) });
  const basis = card.getByRole('region', { name: 'Basis', exact: true });
  await expect(basis).toBeAttached();
  await expect
    .poll(() =>
      card.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return bounds.top >= 8 && bounds.bottom <= window.innerHeight - 8;
      }),
    )
    .toBe(true);
  const cardBox = await card.boundingBox();
  const rowBox = await row.boundingBox();
  if (!cardBox || !rowBox)
    throw new Error('The Inbox row and hover card must have bounds');
  expect(
    await basis.evaluate(
      (node) =>
        node.getBoundingClientRect().bottom >
        node.closest('[role="tooltip"]')!.getBoundingClientRect().bottom,
    ),
  ).toBe(true);
  await capturePlacement(page, testInfo, 'inbox-basis-before-wheel');
  await page.mouse.move(
    cardBox.x + cardBox.width / 2,
    Math.max(cardBox.y + 12, rowBox.y + rowBox.height / 2),
    { steps: 8 },
  );
  await page.mouse.wheel(0, 480);
  await expect
    .poll(() => card.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await expect(basis).toBeInViewport({ ratio: 0.9 });
  await capturePlacement(page, testInfo, 'inbox-basis-scrolled');
  await page.mouse.move(0, 0);
  await expect(card).toBeHidden();
  await row.hover();
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await page.mouse.move(0, 0);
  await inbox.getByRole('searchbox', { name: 'Search chats' }).focus();
  for (let tab = 0; tab < 12; tab++) {
    await page.keyboard.press('Tab');
    if (await row.evaluate((element) => element === document.activeElement))
      break;
  }
  await expect(row).toBeFocused();
  await expect(card).toBeVisible();
});

test('This chat opens on the roomier side of the actual dock header', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 880, height: 820 });
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  await storeConversation(page);
  await page.goto('/?dock=open');

  const dock = page.locator('#chat-dock');
  await dock.getByRole('button', { name: /^Stored pricing review\b/i }).click();
  await expect(page.getByText(ANSWER, { exact: true })).toBeVisible();
  const chip = dock.getByRole('button', { name: /^Details(?: — |$)/ });
  const sheet = page.getByRole('dialog', { name: 'Details' });
  for (const side of ['above', 'below']) {
    await chip.click();
    await expect(sheet).toBeVisible();
    await expect
      .poll(async () => {
        const trigger = await chip.boundingBox();
        const panel = await sheet.boundingBox();
        if (!trigger || !panel) return null;
        const height = page.viewportSize()!.height;
        return {
          roomier:
            trigger.y >= height - (trigger.y + trigger.height)
              ? 'above'
              : 'below',
          placed:
            panel.y >= trigger.y + trigger.height
              ? 'below'
              : panel.y + panel.height <= trigger.y
                ? 'above'
                : 'overlap',
          contained: panel.y >= 0 && panel.y + panel.height <= height,
        };
      })
      .toEqual({ roomier: side, placed: side, contained: true });
    await capturePlacement(page, testInfo, `chat-context-${side}`);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(chip).toBeFocused();
    if (side === 'above') await chooseChatRegionRow(page, 'Maximize');
  }
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [390, 1440] as const) {
    test(`Inbox row actions at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      const mobile = width === 390;
      await page.setViewportSize({ width, height: mobile ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      await mockChatShell(page);
      await installMockOrchestrationSse(page);
      await storeConversation(page);
      await mockStoredTurnDirectory(page);
      await page.route(/\/api\/me\/preferences(?:\?.*)?$/, (route) =>
        route.request().method() === 'GET'
          ? route.fulfill(
              json({
                success: true,
                data: {
                  schemaVersion: 1,
                  values: { developerToolsEnabled: true },
                },
              }),
            )
          : rejectUnexpectedFixtureRequest(route),
      );
      await page.addInitScript(() => {
        localStorage.setItem(
          'station-device-settings-v1',
          JSON.stringify({
            version: 3,
            values: {
              developerToolsEnabled: true,
              experimentalInboxRowActionsEnabled: true,
            },
          }),
        );
      });
      await enableChatWorkspacePreview(page);
      await page.goto('/?dock=open&maximize=true');
      await page
        .locator('.station-startup')
        .first()
        .waitFor({ state: 'hidden' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const inbox = mobile
        ? page.getByRole('region', { name: 'Chats', exact: true })
        : page.getByRole('complementary', { name: 'Chats', exact: true });
      const row = inbox.getByRole('button', {
        name: /^Stored pricing review/i,
      });
      await expect(row).toBeVisible();
      const screenshot = (stage: string) =>
        capturePlacement(
          page,
          testInfo,
          `inbox-actions-${width}-${theme}-${stage}`,
        );
      const pinned = inbox.getByRole('region', { name: /^Pinned(?: · 1)?$/ });
      const details = page.getByRole('dialog', {
        name: /^Details for Stored pricing review/i,
      });
      if (mobile) {
        const touch = await page.context().newCDPSession(page);
        const hold = async () => {
          await row.scrollIntoViewIfNeeded();
          const bounds = await row.boundingBox();
          if (!bounds) throw new Error('The Inbox row must have bounds');
          await touch.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [
              {
                x: bounds.x + bounds.width / 2,
                y: bounds.y + bounds.height / 2,
              },
            ],
          });
          try {
            await expect(
              page.getByRole('region', { name: 'Selected conversations' }),
            ).toBeVisible();
          } finally {
            await touch.send('Input.dispatchTouchEvent', {
              type: 'touchEnd',
              touchPoints: [],
            });
          }
        };
        try {
          await hold();
          const selection = page.getByRole('region', {
            name: 'Selected conversations',
          });
          for (const button of await selection.getByRole('button').all()) {
            const bounds = await button.boundingBox();
            expect(bounds?.height).toBeGreaterThanOrEqual(44);
            expect(bounds?.width).toBeGreaterThanOrEqual(44);
          }
          await screenshot('selection');
          // On the narrowest phone every word of the bar still fits.
          await page.setViewportSize({ width: 320, height: 640 });
          for (const button of await selection.getByRole('button').all())
            expect(
              await button.evaluate(
                (element) => element.scrollWidth <= element.clientWidth,
              ),
            ).toBe(true);
          await screenshot('selection-narrow');
          await page.setViewportSize({ width, height: 844 });
          await selection
            .getByRole('button', { name: 'Pin', exact: true })
            .click();
          await expect(pinned.locator('.inbox-row__open')).toHaveCount(1);
          await screenshot('pinned');
          await hold();
          await selection
            .getByRole('button', { name: 'More for selected conversations' })
            .click();
          await screenshot('selection-more');
          await page
            .getByRole('menuitem', { name: 'Details', exact: true })
            .click();
        } finally {
          await touch.detach();
        }
      } else {
        await row.click({ button: 'right' });
        const menu = page.getByRole('menu', {
          name: /^Actions for Stored pricing review/i,
        });
        const firstAction = menu.getByRole('menuitem').first();
        await expect(firstAction).toHaveAccessibleName('Open chat');
        await expect(firstAction).toBeFocused();
        await expect(
          menu.getByRole('menuitem', { name: 'Copy chat ID' }),
        ).toBeVisible();
        await screenshot('menu');
        await menu.getByRole('menuitem', { name: 'Pin to top' }).click();
        await expect(pinned.locator('.inbox-row__open')).toHaveCount(1);
        await screenshot('pinned');
        await row.press('Shift+F10');
        await expect(firstAction).toHaveAccessibleName('Open chat');
        await expect(firstAction).toBeFocused();
        await menu.getByRole('menuitem', { name: 'View details' }).click();
      }
      await expect(details.getByText(THREAD_ID, { exact: true })).toBeVisible();
      await expect(
        details.getByRole('button', { name: 'Copy chat ID' }),
      ).toBeVisible();
      await expect(
        details.getByRole('button', { name: 'Unpin', exact: true }),
      ).toBeVisible();
      await screenshot('details');
      await details.getByRole('button', { name: 'Close details' }).click();
      await expect(row).toBeFocused();
    });
  }
}
