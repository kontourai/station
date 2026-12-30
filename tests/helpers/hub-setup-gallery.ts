import type {
  EngineAccounts,
  EngineAccountUsage,
} from '@kontourai/station-contracts/engine-accounts';
import type {
  AgentConnectionView,
  ConnectionReadinessEvidence,
  ModelConnectionConfig,
} from '@kontourai/station-contracts/tool';
import { expect, type Page, type Route } from '@playwright/test';
import {
  agentConnectionFixture,
  modelConnectionFixture,
} from './connection-fixtures';

/**
 * Adding a hub or proxy and attaching it to an engine, from the catalogue to
 * the result. Station's answers are made up here: no address is opened and no
 * engine is started.
 */
const DESKTOP = { width: 1440, height: 900 } as const;
const PHONE = { width: 390, height: 844 } as const;
const HUB_SETUP = '/customize/providers/new?service=proxy&engine=claude';
const CHECKED = '2026-12-01T10:00:00.000Z';

const FORMATS = {
  'openai-chat': 'answers',
  'openai-responses': 'answers',
  'anthropic-messages': 'answers',
} as const;

const CLAUDE_MODEL = { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' };
const MODELS = [
  CLAUDE_MODEL,
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' },
  { id: 'glm-5.3', name: 'GLM 5.3' },
];

const evidence: ConnectionReadinessEvidence = {
  evidenceVersion: 1,
  level: 'prerequisite-ready',
  observedAt: CHECKED,
  freshness: 'fresh',
  summary: '',
  smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
  check: { status: 'passed', checkedAt: CHECKED, formats: FORMATS },
};

function hub(
  id: string,
  name: string,
  overrides: Partial<ModelConnectionConfig> = {},
): ModelConnectionConfig {
  return modelConnectionFixture({
    id,
    name,
    type: 'openai-compat',
    config: {
      baseUrl: 'http://localhost:8317',
      apiKeyConfigured: true,
      isProxy: true,
    },
    readinessEvidence: evidence,
    ...overrides,
  });
}

interface HubAnswers {
  /** What is saved before the page opens. */
  saved?: ModelConnectionConfig[];
  /** Whether the check after saving passes. */
  confirms?: boolean;
}

function answers({ saved = [], confirms = true }: HubAnswers) {
  const providers = [...saved];
  const engines: AgentConnectionView[] = [
    agentConnectionFixture({
      id: 'claude',
      type: 'claude',
      name: 'Claude Code',
      config: { defaultModel: CLAUDE_MODEL.id },
      runtimeCatalog: {
        source: 'live',
        fetchedAt: CHECKED,
        reason: null,
        models: [{ ...CLAUDE_MODEL, originalId: CLAUDE_MODEL.id }],
        builtInModels: [],
      },
    }),
    agentConnectionFixture({ id: 'codex', type: 'codex', name: 'Codex' }),
  ];
  const ok = (route: Route, data: unknown) =>
    route.fulfill({ json: { success: true, data } });
  return async (route: Route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const id = pathname.replace(/^\/api\/connections\//, '');
    if (method === 'GET' && pathname === '/api/analytics/usage-rollup') {
      const window = { from: '2026-11-25', to: '2026-12-01' };
      return ok(route, {
        window,
        rows: [],
        coverage: [{ stationId: 'local', state: 'complete', window }],
        receipts: [],
      });
    }
    if (method === 'GET' && pathname === '/api/connections/agents/catalog')
      return ok(route, []);
    if (
      method === 'GET' &&
      (pathname === '/api/connections/agent/claude/accounts' ||
        pathname === '/api/connections/agent/codex/accounts')
    )
      return ok(route, {
        engine: pathname.includes('/claude/') ? 'claude' : 'codex',
        accounts: [],
        activeProfileRef: null,
      } satisfies EngineAccounts);
    if (
      method === 'GET' &&
      pathname === '/api/connections/agent/claude/account-usage'
    )
      return ok(route, {
        status: 'unknown',
        fetchedAt: CHECKED,
        reason: 'The account has not reported usage.',
      } satisfies EngineAccountUsage);
    if (
      method === 'GET' &&
      pathname === '/api/connections/agent/claude/credential-recovery'
    )
      return route.fulfill({
        status: 404,
        json: {
          success: false,
          error: 'Credential recovery is not available for this connection.',
        },
      });
    if (pathname === '/api/plugins/visibility')
      return ok(route, { revision: 1, plugins: [], people: [] });
    if (method === 'GET' && pathname === '/api/connections/models')
      return ok(route, providers);
    if (method === 'GET' && pathname === '/api/connections/agents')
      return route.fulfill({
        json: { success: true, data: engines, failures: [] },
      });
    if (method === 'GET') {
      const found = [...engines, ...providers].find((entry) => entry.id === id);
      return found ? ok(route, found) : route.fallback();
    }
    if (pathname === '/api/connections/check')
      return ok(route, {
        status: 'passed',
        checkedAt: CHECKED,
        models: MODELS,
        modelCount: MODELS.length,
        testMessage: 'not-sent',
        formats: FORMATS,
      });
    if (method === 'POST' && pathname === '/api/connections') {
      const sent = request.postDataJSON() as ModelConnectionConfig;
      const kept = hub(sent.id, sent.name);
      providers.push(kept);
      return ok(route, kept);
    }
    if (pathname.endsWith('/test'))
      return ok(
        route,
        confirms
          ? { healthy: true }
          : { healthy: false, reason: 'No answer in time.' },
      );
    const index = engines.findIndex((entry) => entry.id === id);
    if (method === 'PUT' && index >= 0) {
      const sent = request.postDataJSON() as AgentConnectionView;
      engines[index] = { ...engines[index]!, config: sent.config };
      return ok(route, engines[index]);
    }
    return route.fallback();
  };
}

async function addHub(page: Page, confirmed = true) {
  await page.getByLabel('Name', { exact: true }).fill('CLIProxy');
  await page
    .getByLabel('Address', { exact: true })
    .fill('http://localhost:8317');
  await page
    .getByLabel('Key', { exact: true })
    .fill('placeholder-key-not-real');
  await page.getByRole('button', { name: 'Check and add' }).click();
  await expect(
    confirmed
      ? page.getByRole('region', { name: 'What can use it' })
      : page.getByRole('alert', { name: 'Provider saved, not confirmed' }),
  ).toBeVisible();
}

const routeClaude = (page: Page) =>
  page.getByRole('button', { name: 'Route Claude Code here', exact: true });

async function askToRoute(page: Page) {
  await addHub(page);
  await routeClaude(page).click();
  await expect(page.getByRole('dialog')).toContainText(
    'Route Claude Code through CLIProxy?',
  );
}

const SCENES: ReadonlyArray<{
  name: string;
  title: string;
  path: string;
  answers: HubAnswers;
  act(page: Page): Promise<void>;
}> = [
  {
    name: 'choose',
    title: 'the catalogue starts with it',
    path: '/customize/providers/new',
    answers: {},
    act: (page) =>
      expect(page.getByRole('button', { name: 'Hub or proxy' })).toBeVisible(),
  },
  {
    name: 'address',
    title: 'its address and key',
    path: HUB_SETUP,
    answers: {},
    act: (page) =>
      expect(page.getByLabel('Address', { exact: true })).toBeVisible(),
  },
  {
    name: 'attach',
    title: 'the engines it can carry',
    path: HUB_SETUP,
    answers: {},
    act: async (page) => {
      await addHub(page);
      await expect(routeClaude(page)).toBeVisible();
    },
  },
  {
    name: 'confirm',
    title: 'what routing an engine changes',
    path: HUB_SETUP,
    answers: {},
    act: askToRoute,
  },
  {
    name: 'attached',
    title: 'an engine that goes through it',
    path: HUB_SETUP,
    answers: {},
    act: async (page) => {
      await askToRoute(page);
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Route Claude Code here' })
        .click();
      await expect(
        page.getByText(
          'Every Claude Code chat on this Station goes through CLIProxy.',
        ),
      ).toBeVisible();
    },
  },
  {
    name: 'not-confirmed',
    title: 'the check after saving failed',
    path: HUB_SETUP,
    answers: { confirms: false },
    act: async (page) => {
      await addHub(page, false);
      await expect(
        page.getByRole('button', { name: 'Open provider', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: /^Route / })).toHaveCount(
        0,
      );
    },
  },
  {
    name: 'engine',
    title: 'the way there from an engine',
    path: '/customize/engines/claude',
    answers: {
      saved: [
        hub('home', 'Home hub'),
        hub('team', 'Team hub', {
          config: {
            baseUrl: 'http://localhost:4000',
            apiKeyConfigured: true,
            isProxy: true,
          },
        }),
      ],
    },
    act: async (page) => {
      const picker = page.getByRole('combobox', {
        name: 'Provider',
        exact: true,
      });
      await expect(
        page.getByRole('link', { name: 'All accounts', exact: true }),
      ).toBeVisible();
      await expect(picker).toBeEnabled();
      await expect(
        picker.getByRole('option', { name: /Team hub/ }),
      ).toBeEnabled();
      await page
        .getByRole('link', { name: 'Add a hub or proxy' })
        .scrollIntoViewIfNeeded();
    },
  },
];

const ROUTES =
  /\/api\/(?:connections(?:\/|$|\?)|(?:plugins\/visibility|analytics\/usage-rollup)(?:$|\?))/;

/** Every scene on a computer in light and on a phone in dark. */
export function hubSetupScreens() {
  return SCENES.flatMap((scene) =>
    (
      [
        ['desktop', DESKTOP, 'light'],
        ['mobile', PHONE, 'dark'],
      ] as const
    ).map(([device, viewport, captureTheme]) => {
      let release: () => Promise<void> = async () => {};
      return {
        name: `hub-setup-${scene.name}-${captureTheme}-${device}`,
        title: `Hub setup — ${scene.title} (${device})`,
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
