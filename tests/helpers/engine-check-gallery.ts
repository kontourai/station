import type {
  AgentConnectionView,
  ConnectionReadinessEvidence,
} from '@kontourai/station-contracts/tool';
import type { ACPConnectionInfo } from '@kontourai/station-sdk';
import { expect, type Page, type Route } from '@playwright/test';
import { engineCheckFailureWords } from '../../src-server/services/connections/engine-check-words';
import { agentConnectionFixture } from './connection-fixtures';

/**
 * What an engine's check found and what a refused sign-in says, on the three
 * pages that show them. Station's answers are made up here, with Station's own
 * sentences; no engine is started.
 */
const ID = 'harbour-engine';
const NAME = 'Harbour Engine';
const ENGINE_PAGE = `/customize/engines/${ID}`;
const SAID = "Hello! I'm Harbour. What would you like to do today?";

const DESKTOP = { width: 1440, height: 900 } as const;
const PHONE = { width: 390, height: 844 } as const;

type Finding = 'unexpected-response' | 'empty-response';

/** The last check, two minutes ago. */
function evidence(
  testedAt: string,
  reasonCode: Finding | undefined,
): ConnectionReadinessEvidence {
  return {
    evidenceVersion: 1,
    level: 'catalog-ready',
    observedAt: testedAt,
    freshness: 'fresh',
    summary: '',
    smoke: reasonCode
      ? {
          status: 'failed',
          freshness: 'fresh',
          testedAt,
          turnLimit: 1,
          reasonCode,
          reason: engineCheckFailureWords(NAME, { reasonCode }),
        }
      : { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
  };
}

interface EngineAnswers {
  /** What the last check found; undefined while none was made. */
  found?: Finding;
  /** What a check made on the page finds. */
  finds?: Finding;
  /** Why a sign-in is turned down. */
  refusal?: { error: string; data?: unknown };
}

function answers(initial: EngineAnswers) {
  const testedAt = new Date(Date.now() - 120_000).toISOString();
  let found = initial.found;
  const engine = (): AgentConnectionView =>
    agentConnectionFixture({
      id: ID,
      type: 'acp',
      name: NAME,
      description:
        'External engine connection, driven as a command-backed CLI.',
      readinessEvidence: evidence(testedAt, found),
      runtimeCatalog: {
        source: 'live',
        fetchedAt: testedAt,
        reason: null,
        models: [{ id: 'tide-2', name: 'Tide 2', originalId: 'tide-2' }],
        builtInModels: [],
      },
    });
  const acp: ACPConnectionInfo = {
    id: ID,
    name: NAME,
    command: ID,
    enabled: true,
    status: 'available',
    modes: [],
    sessionId: null,
    mcpServers: [],
    currentModel: null,
  };
  const signIn = {
    connectionId: ID,
    engineName: NAME,
    status: { state: 'unknown', source: 'none', checkable: false },
    methods: [
      {
        id: 'browser',
        name: 'Harbour account',
        description: 'Opens the sign-in page in your browser.',
        kind: 'agent',
      },
    ],
    methodsObservedAt: testedAt,
    credentials: [],
    allowed: { signIn: true, terminal: true },
  };
  const ok = (route: Route, data: unknown) =>
    route.fulfill({ json: { success: true, data } });
  return async (route: Route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const read = request.method() === 'GET';
    if (read && pathname === '/api/connections/agents')
      return route.fulfill({
        json: { success: true, data: [engine()], failures: [] },
      });
    if (read && pathname === `/api/connections/${ID}`)
      return ok(route, engine());
    if (pathname === `/api/connections/${ID}/smoke`) {
      found = initial.finds;
      const made = evidence(testedAt, found);
      return ok(route, { ...made, smoke: { ...made.smoke, detail: SAID } });
    }
    if (read && pathname === '/acp/connections') return ok(route, [acp]);
    if (read && pathname === `/acp/connections/${ID}/station-tools`)
      return ok(route, { agentSlug: ID, supported: true, selected: true });
    if (pathname === `/acp/connections/${ID}/sign-in/attempt`)
      return ok(route, null);
    if (pathname === `/acp/connections/${ID}/sign-in/start` && initial.refusal)
      return route.fulfill({
        status: 409,
        json: {
          success: false,
          code: 'engine-sign-in-refused',
          ...initial.refusal,
        },
      });
    if (
      pathname === `/acp/connections/${ID}/sign-in` ||
      pathname === `/acp/connections/${ID}/sign-in/check`
    )
      return ok(route, signIn);
    return route.fallback();
  };
}

const SENDS = 'Check again sends one short message, which can cost a little.';

/** Pressed on the page, so that "Details" has the engine's own words. */
async function openDetails(page: Page) {
  await page.getByRole('button', { name: 'Check connection' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Check', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Unclear answer', exact: true }),
  ).toBeVisible();
  await expect(page.getByText(SENDS)).toBeVisible();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(page.getByText(SAID)).toBeVisible();
}

async function refuseSignIn(page: Page) {
  const panel = page.locator('.engine-sign-in');
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  // At the option that was pressed.
  await panel
    .locator('.attached-notice__strip[data-tone]')
    .scrollIntoViewIfNeeded();
}

const SCENES: ReadonlyArray<{
  name: string;
  title: string;
  path: string;
  answers: EngineAnswers;
  act(page: Page): Promise<void>;
}> = [
  {
    name: 'unclear',
    title: 'an unclear answer with its Details',
    path: ENGINE_PAGE,
    answers: { finds: 'unexpected-response' },
    act: openDetails,
  },
  {
    name: 'empty',
    title: 'an empty answer',
    path: ENGINE_PAGE,
    answers: { found: 'empty-response' },
    act: async (page) => {
      await expect(
        page.getByRole('button', { name: 'Check again', exact: true }),
      ).toBeVisible();
      await expect(page.getByText(SENDS)).toBeVisible();
    },
  },
  {
    name: 'list',
    title: 'the engine list after an empty answer',
    path: '/customize/engines',
    answers: { found: 'empty-response' },
    act: (page) => expect(page.getByText(SENDS)).toBeVisible(),
  },
  {
    name: 'overview',
    title: 'the Customize overview after an empty answer',
    path: '/customize',
    answers: { found: 'empty-response' },
    act: async (page) => {
      const group = page
        .getByRole('region', { name: /^What they run on/ })
        .filter({ hasText: SENDS });
      await group.scrollIntoViewIfNeeded();
      await expect(
        group.getByRole('link', { name: 'Engines', exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await expect(group.getByText(SENDS)).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'sign-in-elsewhere',
    title: 'a sign-in running at another engine',
    path: ENGINE_PAGE,
    answers: {
      refusal: {
        error:
          'A sign-in for this account is already running at Lantern Engine.',
        data: {
          runningAt: {
            connectionId: 'lantern-engine',
            engineName: 'Lantern Engine',
          },
        },
      },
    },
    act: async (page) => {
      await refuseSignIn(page);
      await expect(page.getByRole('button', { name: 'Show it' })).toBeVisible();
    },
  },
  {
    name: 'sign-in-refused',
    title: 'a sign-in refused while somebody signs out',
    path: ENGINE_PAGE,
    answers: {
      refusal: {
        error: `Somebody is signing out of ${NAME} right now. Try again when that's finished.`,
      },
    },
    act: async (page) => {
      await refuseSignIn(page);
      await expect(page.getByText(/signing out of Harbour/)).toBeVisible();
    },
  },
];

const ROUTES = /\/(?:api|acp)\/connections(?:\/|$|\?)/;

/** Every scene on a computer in light and on a phone in dark. */
export function engineCheckScreens() {
  return SCENES.flatMap((scene) =>
    (
      [
        ['desktop', DESKTOP, 'light'],
        ['mobile', PHONE, 'dark'],
      ] as const
    ).map(([device, viewport, captureTheme]) => {
      let release: () => Promise<void> = async () => {};
      return {
        name: `engine-check-${scene.name}-${captureTheme}-${device}`,
        title: `Engine check — ${scene.title} (${device})`,
        path: scene.path,
        viewport,
        captureTheme,
        beforeGoto: async (page: Page) => {
          const answer = answers(scene.answers);
          await page.route(ROUTES, answer);
          release = () => page.unroute(ROUTES, answer);
        },
        afterGoto: scene.act,
        cleanup: () => release(),
      };
    }),
  );
}
