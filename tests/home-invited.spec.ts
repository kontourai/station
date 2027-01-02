import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-contracts/authority-observation';
import type { TaskStatus } from '@kontourai/station-contracts/task-graph';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { expect, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import {
  enableChatWorkspacePreview,
  shellAuthorityObservation,
} from './helpers/station-shell-fixtures';
import { json, mockTaskFirstHome } from './helpers/task-first-home';

/** All that Home itself asks Station for: what it answers such a person. */
const THEIRS =
  /^\/api\/(me\/notifications|read-markers\/summary|projects(\/[^/]+\/(channels|shared-work))?)$/;
const THEIRS_ANYWHERE = (url: URL) => THEIRS.test(url.pathname);
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const member = (slug: string, name: string) => ({
  version: 'station.member-project/v1',
  kind: 'member-project',
  id: `project-${slug}`,
  slug,
  name,
  actions: ['view', 'discuss'],
});
let shares = 0;
const shared = (
  slug: string,
  title: string,
  status: TaskStatus,
  minutes: number,
) => {
  shares += 1;
  return {
    version: 'station.shared-project-task/v1',
    project: {
      stationId: 'station',
      localProjectId: `project-${slug}`,
      localProjectSlug: slug,
      portableProjectId: `portable-${slug}`,
    },
    task: { id: `task-${shares}`, title, status, createdAt: ago(9000) },
    shareId: `00000000-0000-4000-8000-${String(shares).padStart(12, '0')}`,
    sharedAt: ago(minutes),
  };
};
const ROOMS: Record<string, string> = {
  station: 'c1000000-0000-4000-8000-000000000001',
  docs: 'c1000000-0000-4000-8000-000000000002',
};
const PROJECTS = [member('station', 'Acme Web'), member('docs', 'Docs site')];
const TASKS: Record<string, ReturnType<typeof shared>[]> = {
  station: [
    shared('station', 'Dark theme', 'todo', 60),
    shared('station', 'Ship the new cart', 'in_progress', 900),
    shared('station', 'Old banner', 'done', 20),
    shared('station', 'Audit the images', 'review', 400),
    shared('station', 'Rewrite the footer', 'todo', 3000),
  ],
  docs: [shared('docs', 'Publish the guide', 'done', 50)],
};
/** As the server lists a chat of theirs. */
const chat = (
  id: string,
  title: string,
  minutes: number,
  extra: Partial<OrchestrationSessionSummary> = {},
): OrchestrationSessionSummary => ({
  threadId: id,
  conversationId: id,
  displayTitle: title,
  provider: 'codex',
  projectSlug: 'station',
  status: 'ready',
  lifecycleState: 'idle',
  hasActiveTurn: false,
  createdAt: ago(minutes + 60),
  updatedAt: ago(minutes),
  isLoaded: true,
  isPersisted: true,
  eventCount: 0,
  controlMode: 'station-owned',
  answerability: { answerable: true },
  ...extra,
});
const CHATS = [
  chat('c1', 'Move the opening hours', 2, { lifecycleState: 'needs_input' }),
  chat('c2', 'Tidy the footer', 5, {
    status: 'running',
    lifecycleState: 'running',
    hasActiveTurn: true,
  }),
  chat('c3', 'Check the contact form', 50, { projectSlug: undefined }),
  chat('c4', 'Name the new page', 900),
];
const MENTION = {
  id: 'c2000000-0000-4000-8000-000000000001',
  source: 'project-room',
  category: 'room-mention',
  title: 'Lin mentioned you in #general',
  body: 'Can you check the opening hours on the new page?',
  priority: 'normal',
  status: 'delivered',
  scheduledAt: null,
  deliveredAt: ago(9),
  createdAt: ago(9),
  updatedAt: ago(9),
  metadata: {
    projectSlug: 'station',
    envelope: {
      v: 1,
      source: { kind: 'system', subsystem: 'project-room' },
      audience: {
        kind: 'principal',
        principalId: 'human:account:invited',
        projectId: 'project-station',
      },
      urgency: 'attention',
      target: { kind: 'path', path: '/projects/station?section=room' },
      interrupt: 'default',
    },
  },
};

async function openHome(
  page: Page,
  options: {
    width: number;
    projects?: () => readonly unknown[];
    mentions?: () => readonly unknown[];
    tasks?: () => typeof TASKS;
    /** The channels with something unread, by Project. */
    unread?: () => readonly string[];
    /** Holds every read of Home back until it settles. */
    wait?: () => Promise<void> | undefined;
    /** Every read of Home is answered with this instead. */
    refusal?: () => number | undefined;
    /** Station still says who is asking while it refuses the reads. */
    stillKnown?: boolean;
    /** Holds the shared Tasks back until it settles. */
    tasksWait?: Promise<void>;
    /** Projects that are refused although they were listed. */
    gone?: readonly string[];
    /** Their own chats: the server answers them with no others. */
    chats?: readonly unknown[];
    path?: string;
  },
) {
  const asked: string[] = [];
  page.on('request', (request) => {
    asked.push(new URL(request.url()).pathname);
  });
  await page.setViewportSize({ width: options.width, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await mockTaskFirstHome(page, { historyCount: 1 });
  await installMockOrchestrationSse(page);
  // Who is asking is refused like every other read of a sign-in that ran out.
  await page.route('**/api/auth/authority', (route) => {
    const status = options.stillKnown ? undefined : options.refusal?.();
    return status
      ? route.fulfill({
          status,
          json: { success: false, error: 'Sign in again' },
        })
      : route.fulfill({
          json: {
            ...shellAuthorityObservation(
              '11111111-1111-4111-8111-111111111111',
              'invited-browser',
            ),
            schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
            principal: { kind: 'human', id: 'human:account:invited' },
          },
        });
  });
  await page.route('**/api/projects', (route) =>
    route.fulfill(json(options.projects?.() ?? PROJECTS)),
  );
  const unread = (slug: string) =>
    (options.unread?.() ?? ['station']).includes(slug);
  const slugOf = (url: string) => new URL(url).pathname.split('/')[3];
  await page.route(/\/api\/projects\/[^/]+\/shared-work$/, async (route) => {
    const slug = slugOf(route.request().url());
    await options.tasksWait;
    return options.gone?.includes(slug)
      ? route.fulfill({
          status: 403,
          json: { success: false, error: 'Not shared' },
        })
      : route.fulfill(json((options.tasks?.() ?? TASKS)[slug] ?? []));
  });
  await page.route(/\/api\/projects\/[^/]+\/channels$/, (route) =>
    route.fulfill(
      json({
        channels: [
          {
            channelId: ROOMS[slugOf(route.request().url())],
            name: 'general',
            isDefault: true,
          },
        ],
      }),
    ),
  );
  await page.route('**/api/read-markers/summary', (route) =>
    route.fulfill(
      json({
        items: route
          .request()
          .postDataJSON()
          .targets.map((target: { projectSlug: string }) => ({
            target,
            version: 4,
            seenVersion: unread(target.projectSlug) ? 1 : 4,
            unread: unread(target.projectSlug),
            unreadCount: unread(target.projectSlug) ? 3 : 0,
          })),
      }),
    ),
  );
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(json(options.chats ?? [])),
  );
  await page.route('**/api/me/notifications**', (route) =>
    route.fulfill(json(options.mentions?.() ?? [MENTION])),
  );
  await page.route(THEIRS_ANYWHERE, async (route) => {
    await options.wait?.();
    const status = options.refusal?.();
    return status
      ? route.fulfill({
          status,
          json: { success: false, error: 'Sign in again' },
        })
      : route.fallback();
  });
  await enableChatWorkspacePreview(page);
  await page.goto(options.path ?? '/');
  return asked;
}
const home = (page: Page) => page.getByRole('region', { name: 'Home' });

for (const width of [390, 1440]) {
  test(`an invited person sees what is shared with them, and nothing they can't do, at ${width}px`, async ({
    page,
  }) => {
    await openHome(page, { width });
    const forYou = home(page).getByRole('region', { name: 'For you 1' });
    const mine = home(page).getByRole('region', { name: 'Shared with you' });
    await expect(
      forYou.getByText('Lin mentioned you in #general'),
    ).toBeVisible();
    // Every Project has a #general, so it says which one. How long ago stands
    // beside the button, and where there is no room, after the Project.
    const said = forYou.getByText(/Can you check the opening hours/);
    await expect(said).toHaveText(/^Acme Web/);
    expect(await said.innerText()).toMatch(
      width === 390 ? /^Acme Web · \d+m · Can you/ : /^Acme Web · Can you/,
    );
    await expect(
      forYou.getByText(/^\d+m$/).filter({ visible: true }),
    ).toHaveCount(width === 390 ? 0 : 1);
    await expect(mine.getByText('New in #general')).toHaveCount(1);
    // Open ones only: in progress first, then the latest shared.
    await expect(
      mine.getByRole('list', { name: 'Shared Tasks in Acme Web' }),
    ).toHaveText(
      /^Ship the new cart.*In progress.*Dark theme.*To do.*Audit the images.*In review$/s,
    );
    await expect(
      mine.getByRole('button', { name: 'All 5 Tasks in Acme Web' }),
    ).toBeVisible();
    // Nothing open: only its own row.
    await expect(
      mine.getByRole('button', { name: 'Open Docs site' }),
    ).toBeVisible();
    await expect(mine.getByText('Publish the guide')).toHaveCount(0);

    // Nothing of the owner's Home, neither to press nor as an error.
    await expect(home(page).getByRole('textbox')).toHaveCount(0);
    await expect(home(page).getByRole('alert')).toHaveCount(0);
    await expect(home(page)).not.toContainText(
      /Start|New project|Needs you|Working now|last 14 days|engine|Retry|Couldn't/,
    );

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    // The words of a mention have two lines on a phone, and are whole here.
    expect(
      await forYou
        .getByText('Lin mentioned you in #general')
        .evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    if (width === 390)
      for (const target of await home(page).getByRole('button').all())
        expect(
          (await target.boundingBox())?.height,
          (await target.textContent()) ?? '',
        ).toBeGreaterThanOrEqual(44);
  });

  test(`without anything shared one friendly sentence stands there, until something is, at ${width}px`, async ({
    page,
  }) => {
    let projects: readonly unknown[] = [];
    await page.clock.install();
    await openHome(page, {
      width,
      projects: () => projects,
      mentions: () => [],
    });
    await expect(
      home(page).getByRole('heading', {
        name: 'Nothing is shared with you here yet',
      }),
    ).toBeVisible();
    await expect(home(page).getByRole('button')).toHaveCount(0);
    projects = PROJECTS;
    // It says so, and nobody has to press anything.
    await page.clock.fastForward(31_000);
    await expect(
      home(page).getByRole('button', { name: 'Open Acme Web' }),
    ).toBeVisible();
  });
}

for (const width of [390, 1440])
  for (const shared of [true, false])
    test(`their newest chats stand last, ${shared ? 'under' : 'also without'} a Project, at ${width}px`, async ({
      page,
    }, testInfo) => {
      await openHome(page, {
        width,
        chats: CHATS,
        ...(!shared && { projects: () => [], mentions: () => [] }),
      });
      const mine = home(page).getByRole('region', { name: 'Your chats' });
      await expect(mine.getByRole('listitem')).toHaveCount(3);
      await expect(mine.getByRole('listitem')).toHaveText([
        /^Move the opening hours.*Needs you/s,
        /^Tidy the footer.*Working/s,
        /^Check the contact form/,
      ]);
      const above = home(page).getByRole('region', {
        name: shared
          ? 'Shared with you'
          : 'Nothing is shared with you here yet',
      });
      const [top, own] = [await above.boundingBox(), await mine.boundingBox()];
      expect((own?.y ?? 0) >= (top?.y ?? 0) + (top?.height ?? 0)).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({
        path: testInfo.outputPath(`member-${width}-${shared}.png`),
      });
      await mine.getByRole('link', { name: 'Show all chats' }).click();
      await expect(page).toHaveURL(/\/chats$/);
    });

test('Home asks Station for nothing an invited person is refused', async ({
  page,
}) => {
  const asked = await openHome(page, {
    width: 1440,
    path: '/no-such-page',
    chats: CHATS,
  });
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await page.waitForLoadState('networkidle').catch(() => {});
  // The frame around every page asks for more; that is not Home's. A page
  // that does not exist has only the frame.
  const frame = new Set(asked);
  asked.length = 0;
  await page.goto('/');
  await expect(
    home(page).getByRole('button', { name: 'All 5 Tasks in Acme Web' }),
  ).toBeVisible();
  await expect(home(page).getByText('New in #general')).toHaveCount(1);
  const homes = asked.filter(
    (path) => /^\/(api|scheduler)\b/.test(path) && !frame.has(path),
  );
  expect(homes).toContain('/api/projects/station/shared-work');
  expect(homes.filter((path) => !THEIRS.test(path))).toEqual([]);
});

test('the bell and the search in Chats ask for nothing an invited person is refused', async ({
  page,
}) => {
  const asked = await openHome(page, { width: 1440, chats: CHATS });
  await expect(
    home(page).getByRole('button', { name: 'All 5 Tasks in Acme Web' }),
  ).toBeVisible();
  asked.length = 0;
  await page.getByRole('button', { name: /^Inbox/ }).click();
  await expect(page.locator('.notification-history')).toBeVisible();
  await page.keyboard.press('Escape');
  await home(page).getByRole('link', { name: 'Show all chats' }).click();
  await page.getByRole('searchbox', { name: 'Search chats' }).fill('opening');
  await expect(
    page.getByText('Chats are searched by name only.'),
  ).toBeVisible();
  await page.waitForLoadState('networkidle').catch(() => {});
  expect(asked).not.toContain('/scheduler/jobs');
  expect(asked).not.toContain('/api/conversations');
  expect(asked).not.toContain('/api/conversations/search');
});

test('Tasks that come late move no Project that could be read', async ({
  page,
}) => {
  let answer = () => {};
  const tasksWait = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await openHome(page, { width: 390, tasksWait });
  const docs = home(page).getByRole('button', { name: 'Open Docs site' });
  await expect(docs).toBeVisible();
  const before = await docs.boundingBox();
  answer();
  await expect(home(page).getByText('5 shared Tasks')).toBeVisible();
  expect(await docs.boundingBox()).toEqual(before);
});

test('a Project that is no longer shared leaves without an error', async ({
  page,
}) => {
  await openHome(page, { width: 1440, gone: ['docs'] });
  await expect(
    home(page).getByRole('button', { name: 'Open Acme Web' }),
  ).toBeVisible();
  await expect(home(page).getByText('Docs site')).toHaveCount(0);
  await expect(home(page)).not.toContainText(/Couldn't|refused|Retry/);
});

for (const width of [390, 1440])
  test(`what is new appears on the open Home and moves nothing, at ${width}px`, async ({
    page,
  }) => {
    let later = false;
    await page.clock.install();
    await openHome(page, {
      width,
      unread: () => (later ? ['station', 'docs'] : ['station']),
      mentions: () =>
        later
          ? [
              {
                ...MENTION,
                id: 'c2000000-0000-4000-8000-000000000002',
                title: 'Noor mentioned you in #general',
                createdAt: ago(1),
                deliveredAt: ago(1),
              },
              MENTION,
            ]
          : [MENTION],
      tasks: () =>
        later
          ? {
              ...TASKS,
              station: [
                shared('station', 'Translate the menu', 'in_progress', 1),
                ...TASKS.station.map((one) =>
                  one.task.title === 'Dark theme'
                    ? { ...one, task: { ...one.task, status: 'done' as const } }
                    : one,
                ),
              ],
            }
          : TASKS,
    });
    const forYou = home(page).getByRole('region', { name: /^For you/ });
    const mine = home(page).getByRole('region', { name: 'Shared with you' });
    await expect(mine.getByText('Dark theme')).toBeVisible();
    await expect(mine.getByText('New in #general')).toHaveCount(1);
    // Every button that can be pressed, and where it is.
    const places = () =>
      home(page)
        .locator('li button')
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const { x, y, width: wide, height } = node.getBoundingClientRect();
            return [x, y, wide, height].map(Math.round).join(' ');
          }),
        );
    const before = await places();

    later = true;
    await page.clock.fastForward(31_000);
    await expect(
      mine.getByText('New in #general · 1 new Task', { exact: true }),
    ).toBeVisible();
    await expect(mine.getByText('New in #general')).toHaveCount(2);
    await expect(
      mine.getByRole('button', { name: /^Dark theme\s+Done$/ }),
    ).toBeVisible();
    await expect(forYou.getByRole('heading')).toHaveText('For you 2');
    expect(await places()).toEqual(before);

    await forYou.getByRole('button', { name: '1 new: show all 2' }).click();
    await expect(
      forYou.getByText('Noor mentioned you in #general'),
    ).toBeVisible();

    // Opening Home again is the next look: each thing in its usual place.
    await page.reload();
    await expect(
      mine.getByRole('list', { name: 'Shared Tasks in Acme Web' }),
    ).toHaveText(/^Translate the menu.*Ship the new cart.*Audit the images/s);
  });

test('all of it is read together, and none twice while an answer is on its way', async ({
  page,
}) => {
  let slow: Promise<void> | undefined;
  let answer = () => {};
  const open = new Map<string, number>();
  const count = (url: string, by: number) => {
    const { pathname } = new URL(url);
    if (!THEIRS.test(pathname)) return;
    open.set(pathname, (open.get(pathname) ?? 0) + by);
  };
  // Nothing is answered, so a read sent a second time stays beside the first.
  // One the app gave up and asks again has left by the time this looks.
  const expectNoneTwice = () =>
    expect
      .poll(() => [...open].filter(([, running]) => running > 1))
      .toEqual([]);
  await page.clock.install();
  const asked = await openHome(page, { width: 1440, wait: () => slow });
  await expect(home(page).getByText('New in #general')).toBeVisible();
  await page.waitForLoadState('networkidle').catch(() => {});
  page.on('request', (request) => count(request.url(), 1));
  page.on('requestfinished', (request) => count(request.url(), -1));
  page.on('requestfailed', (request) => count(request.url(), -1));

  slow = new Promise((resolve) => {
    answer = resolve;
  });
  asked.length = 0;
  await page.clock.runFor(30_000);
  const together = [
    '/api/me/notifications',
    '/api/projects',
    '/api/projects/docs/channels',
    '/api/projects/docs/shared-work',
    '/api/projects/station/channels',
    '/api/projects/station/shared-work',
    '/api/read-markers/summary',
  ];
  await expect
    .poll(() => together.filter((path) => !asked.includes(path)))
    .toEqual([]);
  await expectNoneTwice();
  // In steps, so a read that gives up has ended before it is tried again.
  for (let step = 0; step < 12; step += 1) {
    await page.clock.runFor(5_000);
    await expectNoneTwice();
  }

  // Nothing at all while nobody can see the page.
  slow = undefined;
  answer();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  asked.length = 0;
  await page.clock.runFor(90_000);
  expect(
    asked.filter((path) => /\/(channels|shared-work)$/.test(path)),
  ).toEqual([]);
});

for (const reload of [false, true])
  test(`a sign-in that ran out shows nobody's Home, but the way back, ${reload ? 'also after a reload' : 'on the open page'}`, async ({
    page,
  }) => {
    let status: number | undefined;
    await page.clock.install();
    await openHome(page, { width: 1440, refusal: () => status });
    await expect(
      home(page).getByRole('button', { name: 'Open Acme Web' }),
    ).toBeVisible();
    status = 401;
    if (reload) await page.reload();
    else await page.clock.fastForward(31_000);
    // Its words are the app's, not Home's.
    await expect(page.locator('main.local-ui-session-recovery')).toBeVisible();
    await expect(home(page)).toHaveCount(0);
    await expect(page.getByRole('textbox')).toHaveCount(0);
    await expect(page.getByText(/Acme Web|Needs you|Working now/)).toHaveCount(
      0,
    );
  });

test('refused before Station says who it no longer knows, their Home says what to do', async ({
  page,
}) => {
  let status: number | undefined;
  await page.clock.install();
  await openHome(page, {
    width: 1440,
    refusal: () => status,
    stillKnown: true,
  });
  await expect(
    home(page).getByRole('button', { name: 'Open Acme Web' }),
  ).toBeVisible();
  status = 401;
  await page.clock.fastForward(31_000);
  await expect(home(page)).toContainText(
    'Renew your access to see what is shared with you',
  );
  await expect(home(page)).not.toContainText(/Nothing is shared|Loading/);
  // Not the owner's, without its content.
  await expect(home(page).getByRole('textbox')).toHaveCount(0);
  await expect(home(page)).not.toContainText(/Needs you|Working now/);
});
