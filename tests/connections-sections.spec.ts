import type { ConnectionReadinessEvidence } from '@kontourai/station-contracts/tool';
import { expect, type Page, test } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { mockShellRecoveryStatus } from './helpers/station-shell-fixtures';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * Coverage for the Customize page and the connection-backed items it hosts
 * (`src-ui/src/views/connections-hub/connection-sections.ts`,
 * `CustomizeSectionFrame.tsx`, `views/customize/`): the page by address and
 * by Back, old Connections addresses landing on their Customize item, and the
 * frame contract each item shares (one H1, a `Customize` eyebrow that goes
 * back to the list, exactly one add action). Computers left Connections
 * without becoming a Customize item and keeps its own address. Also covers
 * the Providers add+test journey (b) and the Tools built-in-vs-user-server
 * distinction (d) that live inside those items.
 *
 * The E2E regression lane adds (c): the Engines section's rows — named by the
 * ENGINE, carrying the server's state, offering the one inline repair — plus
 * the retired-vocabulary gate DESIGN §7 asks for. It extends `SECTIONS` and
 * `seedRoutes` rather than opening a second Connections spec.
 *
 * Every route is intercepted with `page.route` (house style from
 * `tests/connections-crud.spec.ts` / `tests/ssh-environments-ui.spec.ts`) so
 * this spec never depends on live backend state.
 */

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

interface ModelConnection {
  id: string;
  kind: 'model';
  type: string;
  name: string;
  enabled: boolean;
  capabilities: string[];
  config: Record<string, unknown>;
  status: string;
  prerequisites: unknown[];
  lastCheckedAt: string | null;
  readinessEvidence?: ConnectionReadinessEvidence;
}

/**
 * The shape `/api/connections/agents` serves for one engine. `setup.state` is
 * what `AgentConnectionView` reads for the row's state, so a fixture without
 * it puts the app into a state a real Station never serves (archive#3390).
 */
interface EngineConnection {
  id: string;
  kind: 'agent';
  type: string;
  name: string;
  enabled: boolean;
  capabilities: string[];
  config: Record<string, unknown>;
  status: string;
  prerequisites: unknown[];
  setup: { state: string; detected: boolean; configured: boolean };
}

interface Integration {
  id: string;
  kind: 'mcp';
  builtin?: boolean;
  transport?: string;
  command?: string;
  args?: string[];
  displayName: string;
  description?: string;
  enabled?: boolean;
}

/**
 * The five sections `connection-sections.ts` declares: path, H1 title, and
 * the ACCESSIBLE NAME of the one add action that section is supposed to
 * offer.
 *
 * Verification gap: asserting only that
 * `.page__actions` held exactly one button is satisfied by ANY
 * button — Engines, Tools and Knowledge could each have shipped the wrong
 * add action, or one wired to another section's creator, and this file would
 * still have been green. The name is the claim a user can act on, so the
 * name is what is asserted; the count stays as the "exactly one entry per
 * section" half (design P3).
 */
const SECTIONS: ReadonlyArray<{
  path: string;
  title: string;
  navigationLabel?: string;
  /** Left out for a page with nothing to add: Knowledge is a status page. */
  addLabel?: string;
  addPath?: string;
}> = [
  {
    path: '/customize/providers',
    title: 'Providers',
    addLabel: 'Add provider',
    addPath: '/customize/providers/new',
  },
  {
    path: '/customize/engines',
    title: 'Engines',
    addLabel: 'Add engine',
    addPath: '/customize/engines/new',
  },
  {
    path: '/customize/tools',
    title: 'Tool servers',
    navigationLabel: 'Tools',
    addLabel: 'Add tool server',
    addPath: '/customize/tools/new',
  },
  {
    path: '/customize/knowledge',
    title: 'Knowledge',
  },
  // Not a Customize item and no longer listed anywhere: devices are on the
  // Station page. The address still opens its screen (relay invites name it).
  {
    path: '/connections/computers',
    title: 'Computers',
    addLabel: 'Add computer',
  },
];

const CUSTOMIZE_ITEMS = [
  ['Agents', '/agents'],
  ['Skills', '/skills'],
  ['Engines', '/customize/engines'],
  ['Providers', '/customize/providers'],
  ['Tools', '/customize/tools'],
  ['Knowledge', '/customize/knowledge'],
] as const;

function address(url: URL) {
  return `${url.pathname}${url.search}`;
}

const MODEL_TEST_FAILURE_REASON =
  'The endpoint returned 401 Unauthorized for the configured API key.';

async function seedRoutes(
  page: Page,
  opts: {
    integrations?: Integration[];
    models?: ModelConnection[];
    engines?: EngineConnection[];
  } = {},
) {
  const state: {
    models: ModelConnection[];
    integrations: Integration[];
    engines: EngineConnection[];
    /** Each candidate the page asked to have checked before it was saved. */
    checks: ModelConnection[];
  } = {
    models: opts.models ?? [],
    integrations: opts.integrations ?? [],
    engines: opts.engines ?? [],
    checks: [],
  };

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();

    if (path === '/api/auth/status') {
      await route.fulfill(json({ authenticated: true, user: null }));
      return;
    }
    if (path === '/api/branding') {
      await route.fulfill(json({ success: true, data: {} }));
      return;
    }
    if (path === '/config/app') {
      await route.fulfill(
        json({
          success: true,
          data: { defaultModel: '', region: 'us-east-1' },
        }),
      );
      return;
    }
    if (path === '/api/projects') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }
    if (path === '/api/agents') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }
    if (path === '/api/models') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }
    if (path === '/api/knowledge/status') {
      await route.fulfill(
        json({
          success: true,
          data: {
            vectorDb: null,
            embedding: null,
            stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
          },
        }),
      );
      return;
    }
    if (path === '/api/system/identity') {
      await route.fulfill(
        json({
          environmentId: 'e2e-connections-sections',
          instanceId: 'e2e-connections-sections-instance',
          bootId: 'e2e-connections-sections-boot',
          sha: '2222222222222222222222222222222222222222',
        }),
      );
      return;
    }
    if (path === '/api/system/status') {
      await route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: { chat: { ready: true, source: null } },
        }),
      );
      return;
    }
    if (path === '/api/system/capabilities') {
      await route.fulfill(
        json({
          runtime: 'voltagent',
          voice: { stt: [], tts: [] },
          context: { providers: [] },
          scheduler: true,
        }),
      );
      return;
    }

    if (path === '/api/connections' && method === 'GET') {
      await route.fulfill(json({ success: true, data: state.models }));
      return;
    }
    if (path === '/api/connections' && method === 'POST') {
      const body = request.postDataJSON() as ModelConnection;
      state.models.push(body);
      await route.fulfill(json({ success: true, data: body }));
      return;
    }
    if (path === '/api/connections/models') {
      await route.fulfill(json({ success: true, data: state.models }));
      return;
    }
    if (path === '/api/connections/agents') {
      await route.fulfill(json({ success: true, data: state.engines }));
      return;
    }
    // The check before a save is answered here, never by a real provider: a
    // local stub that lists two models and records what it was asked.
    if (path === '/api/connections/check' && method === 'POST') {
      state.checks.push(request.postDataJSON() as ModelConnection);
      await route.fulfill(
        json({
          success: true,
          data: {
            status: 'passed',
            checkedAt: new Date().toISOString(),
            models: [
              { id: 'stub-large', name: 'Stub Large' },
              { id: 'stub-small', name: 'Stub Small' },
            ],
            modelCount: 2,
            testMessage: 'not-sent',
          },
        }),
      );
      return;
    }
    const testMatch = path.match(/^\/api\/connections\/([^/]+)\/test$/);
    if (testMatch && method === 'POST') {
      // The seeded connection fails its test; a provider added in the journey
      // answers its repeat check.
      const seeded = testMatch[1] === 'oa-compat-1';
      const tested = state.models.find((model) => model.id === testMatch[1]);
      if (seeded && tested) {
        // The check records what it saw, as the Station does: the page reads
        // the saved record, so a refusal only shows once the record carries it.
        const checkedAt = new Date().toISOString();
        tested.lastCheckedAt = checkedAt;
        tested.status = 'missing_prerequisites';
        tested.readinessEvidence = {
          evidenceVersion: 1,
          level: 'discovered',
          observedAt: checkedAt,
          freshness: 'fresh',
          summary: MODEL_TEST_FAILURE_REASON,
          check: {
            status: 'failed',
            checkedAt,
            reason: MODEL_TEST_FAILURE_REASON,
            source: 'explicit-test',
          },
          smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
        };
      }
      await route.fulfill(
        json({
          success: true,
          data: seeded
            ? { healthy: false, reason: MODEL_TEST_FAILURE_REASON }
            : { healthy: true },
        }),
      );
      return;
    }

    await route.fulfill(json({ success: true, data: [] }));
  });
  await mockShellRecoveryStatus(page);

  await page.route(
    /\/(?:api\/)?integrations(?:\/[^/?#]+)?(?:\?.*)?$/,
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace(/^\/api(?=\/)/, '');
      const method = request.method();

      if (path === '/integrations' && method === 'GET') {
        await route.fulfill(json({ success: true, data: state.integrations }));
        return;
      }
      const idMatch = path.match(/^\/integrations\/([^/]+)$/);
      if (idMatch && method === 'GET') {
        const found = state.integrations.find(
          (entry) => entry.id === decodeURIComponent(idMatch[1]),
        );
        if (!found) {
          await route.fulfill(
            json({ success: false, error: 'Not found' }, 404),
          );
          return;
        }
        await route.fulfill(json({ success: true, data: found }));
        return;
      }

      await route.fallback();
    },
  );

  await page.route('**/acp/**', async (route) => {
    await route.fulfill(json({ success: true, data: [] }));
  });
  return state;
}

test.describe('Customize page', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('the sidebar opens Customize, each item opens from its list, and Back returns through them', async ({
    page,
  }) => {
    await page.goto('/');
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: 'Customize', exact: true })
      .click();
    await expect(page).toHaveURL((url) => url.pathname === '/customize');
    await expect(
      page.getByRole('heading', { name: 'Customize', level: 1, exact: true }),
    ).toBeVisible();
    const list = page.getByRole('navigation', { name: 'Customize' });
    for (const group of [
      'Your agents',
      'What they run on',
      'What they can reach',
    ]) {
      await expect(
        list.getByRole('heading', { name: group, exact: true }),
      ).toBeVisible();
    }
    await expect(list.getByRole('link', { name: /^Plugins/ })).toHaveCount(0);
    for (const [label, path] of CUSTOMIZE_ITEMS) {
      await list
        .getByRole('link', { name: new RegExp(`^${label}\\b`) })
        .click();
      await expect(page).toHaveURL((url) => address(url) === path);
      await expect(
        list.getByRole('link', { name: new RegExp(`^${label}\\b`) }),
      ).toHaveAttribute('aria-current', 'page');
    }
    // One item per press, both ways: no item adds a second history entry
    // (Skills used to rewrite /guidance to /guidance?tab=skills, so Back
    // stayed on Skills).
    for (const [label, path] of [...CUSTOMIZE_ITEMS].reverse().slice(1)) {
      await page.goBack();
      await expect(page).toHaveURL((url) => address(url) === path);
      await expect(
        list.getByRole('link', { name: new RegExp(`^${label}\\b`) }),
      ).toHaveAttribute('aria-current', 'page');
    }
    await page.goBack();
    await expect(page).toHaveURL((url) => address(url) === '/customize');
    for (const [label, path] of CUSTOMIZE_ITEMS) {
      await page.goForward();
      await expect(page).toHaveURL((url) => address(url) === path);
      await expect(
        list.getByRole('link', { name: new RegExp(`^${label}\\b`) }),
      ).toHaveAttribute('aria-current', 'page');
    }
  });

  test('the landing leads to the Station page, not Computers, which stays reachable at its own address', async ({
    page,
  }) => {
    await page.goto('/customize');
    const landing = page.locator('.customize-landing');
    await expect(
      landing.getByRole('link', { name: 'Computers', exact: true }),
    ).toHaveCount(0);
    await landing.getByRole('link', { name: 'Station', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/station');
    await expect(
      page
        .getByRole('navigation', { name: 'Station' })
        .getByRole('link', { name: /^Devices with access\b/ }),
    ).toBeVisible();
    // The old addresses still open the screen the relay invites name.
    await page.goto('/connections/computers');
    await expect(
      page.getByRole('heading', { name: 'Computers', level: 1, exact: true }),
    ).toBeVisible();
    await page.goto('/connections?section=computers');
    await expect(page).toHaveURL(
      (url) => url.pathname === '/connections/computers',
    );
  });

  test('old Connections addresses land on the matching Customize item', async ({
    page,
  }) => {
    for (const [legacy, current, title] of [
      ['/connections', '/customize', 'Customize'],
      ['/connections/models', '/customize/providers', 'Providers'],
      ['/connections/providers', '/customize/providers', 'Providers'],
      ['/connections/engines', '/customize/engines', 'Engines'],
      ['/connections/acp', '/customize/engines', 'Engines'],
      ['/connections/tools', '/customize/tools', 'Tool servers'],
      ['/connections/knowledge', '/customize/knowledge', 'Knowledge'],
    ] as const) {
      await page.goto(legacy);
      await expect(page).toHaveURL((url) => url.pathname === current);
      await expect(
        page.getByRole('heading', { name: title, level: 1, exact: true }),
      ).toBeVisible();
    }
  });

  test('each item renders its own H1, a Customize eyebrow back to the list, and exactly one add action', async ({
    page,
  }) => {
    for (const section of SECTIONS) {
      await page.goto(section.path);
      await expect(
        page.getByRole('heading', {
          name: section.title,
          level: 1,
          exact: true,
        }),
      ).toBeVisible();
      // The old section rail is gone: the Customize list replaces it.
      await expect(page.getByRole('tab')).toHaveCount(0);
      if (section.path === '/connections/computers') {
        // Not a Customize item: no eyebrow into it, no Customize list.
        await expect(page.locator('.page__label')).toHaveCount(0);
        await expect(
          page.getByRole('navigation', { name: 'Customize' }),
        ).toHaveCount(0);
      } else {
        await expect(
          page.locator('.page__label').getByRole('link', {
            name: 'Customize',
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page
            .getByRole('navigation', { name: 'Customize' })
            .getByRole('link', {
              name: new RegExp(
                `^${section.navigationLabel ?? section.title}\\b`,
              ),
            }),
        ).toHaveAttribute('aria-current', 'page');
      }

      const actionButtons = page.locator('.page__actions').getByRole('button');
      if (!section.addLabel) {
        // A page with nothing to add draws no add control at all.
        await expect(actionButtons).toHaveCount(0);
        continue;
      }
      await expect(actionButtons).toHaveCount(1);
      // The action is NAMED, not merely present — see SECTIONS above.
      await expect(
        actionButtons.filter({ hasText: section.addLabel }),
      ).toHaveCount(1);
      await expect(
        page
          .locator('.page__actions')
          .getByRole('button', { name: section.addLabel, exact: true }),
      ).toBeVisible();
    }
    // The eyebrow goes back to the Customize landing.
    await page.goto('/customize/tools');
    await page
      .locator('.page__label')
      .getByRole('link', { name: 'Customize', exact: true })
      .click();
    await expect(page).toHaveURL((url) => url.pathname === '/customize');
  });

  test("the Add-provider catalogue checks a custom endpoint before saving it, and re-checking an existing model connection renders the server's own failure sentence", async ({
    page,
  }) => {
    const stub: ModelConnection = {
      id: 'oa-compat-1',
      kind: 'model',
      type: 'openai-compat',
      name: 'Custom OpenAI',
      enabled: true,
      capabilities: ['llm', 'embedding'],
      config: { baseUrl: 'https://api.example.test/v1', apiKey: '' },
      status: 'ready',
      prerequisites: [],
      lastCheckedAt: null,
    };
    const served = await seedRoutes(page, { models: [stub] });
    await page.goto('/customize/providers');

    // Drive the real Add affordance: it opens the catalogue, where a custom
    // endpoint is one choice.
    await page.getByRole('button', { name: 'Add provider' }).click();
    await expect(page).toHaveURL(/\/customize\/providers\/new$/);
    await expect(
      page.getByRole('heading', { name: 'Add a provider' }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Add a custom endpoint', exact: true })
      .click();

    // The check is the first thing sent, and a save follows only its pass.
    await page
      .getByRole('textbox', { name: 'Address', exact: true })
      .fill('http://127.0.0.1:8317/v1');
    await page.getByLabel('Key', { exact: true }).fill('not-a-real-key');
    expect(served.checks).toHaveLength(0);
    await page.getByRole('button', { name: 'Check and add' }).click();
    await expect(page.getByText(/Connected\. .* answered/)).toBeVisible();
    expect(served.checks).toHaveLength(1);
    expect(served.checks[0].config.baseUrl).toBe('http://127.0.0.1:8317/v1');
    // The real persistence: the provider is in the saved list after the pass.
    expect(served.models.map((model) => model.name)).toContain(
      'Custom endpoint',
    );

    await page.goto('/customize/providers');

    // Drive the provider's own re-check against the seeded connection. The
    // check records its refusal on the saved record, which the page then reads:
    // the provider's own words sit folded under Technical detail.
    await page.getByRole('link', { name: /Custom OpenAI/ }).click();
    await expect(page).toHaveURL(/\/customize\/providers\/oa-compat-1$/);

    const retryCheck = page.getByRole('button', {
      name: 'Retry check',
      exact: true,
    });
    await expect(retryCheck).toBeVisible();
    const rechecked = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          '/api/connections/oa-compat-1/test' &&
        response.request().method() === 'POST',
    );
    await retryCheck.click();
    await rechecked;

    // Assertion is on rendered UI text, not on the mocked response object.
    await page.getByRole('button', { name: /^Technical detail/ }).click();
    await expect(page.locator('.provider-page__raw')).toContainText(
      MODEL_TEST_FAILURE_REASON,
    );
  });

  test('a built-in tool server has Turn off and an added tool server has Remove', async ({
    page,
  }) => {
    const builtin: Integration = {
      id: 'station-docs',
      kind: 'mcp',
      builtin: true,
      displayName: 'Station Docs',
      description: 'Built-in Station documentation search.',
      enabled: true,
      transport: 'stdio',
    };
    const userServer: Integration = {
      id: 'browser-tools',
      kind: 'mcp',
      builtin: false,
      displayName: 'Browser Tools',
      description: 'Headless browser automation.',
      enabled: true,
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@example/browser-tools'],
    };
    await seedRoutes(page, { integrations: [builtin, userServer] });

    await page.goto('/customize/tools');
    const open = async (name: string, slug: string) => {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/customize/tools/${slug}$`));
      await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
    };
    const moreActions = page.getByRole('button', {
      name: 'More tool server actions',
      exact: true,
    });
    const actions = page.getByRole('menu', {
      name: 'More tool server actions',
      exact: true,
    });
    const remove = actions.getByRole('menuitem', {
      name: 'Remove',
      exact: true,
    });
    const builtInTag = page
      .getByRole('heading', { level: 1 })
      .getByText('Built into Station', { exact: true });

    await open('Station Docs', 'station-docs');
    await expect(builtInTag).toBeVisible();
    await moreActions.click();
    await expect(
      actions.getByRole('menuitem', { name: 'Turn off' }),
    ).toBeVisible();
    await expect(remove).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(actions).toBeHidden();

    await page.goBack();
    await expect(page).toHaveURL(/\/customize\/tools$/);
    await open('Browser Tools', 'browser-tools');
    await expect(builtInTag).toHaveCount(0);
    await moreActions.click();
    await expect(remove).toBeVisible();
  });
});

/**
 * Engine connections as a real Station serves them: one whose `type` the UI has
 * a name for (`claude` -> "Claude Code") and one whose `type` it does
 * not (`muse`). Both ship in Station today.
 */
const ENGINES: readonly EngineConnection[] = [
  {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    capabilities: ['agent-runtime'],
    config: {},
    status: 'ready',
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
  },
  {
    id: 'muse',
    kind: 'agent',
    type: 'muse',
    name: 'Muse Code',
    enabled: true,
    capabilities: ['agent-runtime'],
    config: {},
    status: 'ready',
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
  },
];

/**
 * The words DESIGN §7 retires from this hub. They are checked against the
 * rendered SECTION, not the whole document, so the sidebar's own labels do not
 * decide the result. "Providers" left this list: the first-release design
 * makes it the name of a Customize item.
 */
const RETIRED_HUB_WORDS = [
  'ACP',
  'agent app',
  'Agent app',
  'Remote work',
  'Developer services',
];

function installedEngineGroup(page: Page) {
  return page.getByRole('region', { name: /^Installed, sign-in not checked/ });
}

test.describe('Customize — Engines item', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page, { engines: [...ENGINES] });
  });

  test('every engine row is named by its engine and prints no internal type slug', async ({
    page,
  }) => {
    await page.goto('/customize/engines');
    await expect(
      page.getByRole('heading', { name: 'Engines', level: 1, exact: true }),
    ).toBeVisible();

    const rows = installedEngineGroup(page).locator('.page-row');
    await expect(rows).toHaveCount(ENGINES.length);

    for (const engine of ENGINES) {
      const row = rows.filter({ hasText: engine.name });
      await expect(row).toHaveCount(1);
      // DESIGN P2/§4: the row says the engine's own name. `type` is an
      // internal connection kind and `id` is a connection id — neither is a
      // word this surface may print (the audit's CI-R10 vocabulary rule).
      await expect(row).not.toContainText(engine.type);
    }
  });

  test('the Engines section speaks none of the retired hub vocabulary', async ({
    page,
  }) => {
    await page.goto('/customize/engines');
    await expect(
      page.getByRole('heading', { name: 'Engines', level: 1, exact: true }),
    ).toBeVisible();
    await expect(
      installedEngineGroup(page).locator('.page-row').first(),
    ).toBeVisible();

    // The item's page only: the Customize list beside it names its siblings
    // (Providers among them), which is the first-release design's word.
    const section = await page.locator('.customize-shell__main').innerText();
    for (const word of RETIRED_HUB_WORDS) {
      expect(section, `the Engines section still says "${word}"`).not.toContain(
        word,
      );
    }
  });
});

test.describe('Customize items at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('the landing is the list: the left list is hidden, and each item opens from the landing and comes back', async ({
    page,
  }) => {
    await page.goto('/customize');
    await expect(
      page.getByRole('navigation', { name: 'Customize' }),
    ).toBeHidden();
    const landing = page.locator('.customize-landing');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    for (const [label, path] of CUSTOMIZE_ITEMS) {
      const link = landing.getByRole('link', {
        name: new RegExp(`^${label}\\b`),
      });
      const box = (await link.boundingBox())!;
      expect(box.height, `${label} row`).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX - 0.001,
      );
      await link.tap();
      await expect(page).toHaveURL((url) => address(url) === path);
      // The way back on a phone is the page's own Customize eyebrow, at the
      // touch floor; Agents and Skills carry it too.
      const back = page
        .locator('.page__label')
        .getByRole('link', { name: 'Customize', exact: true });
      await expect(back).toBeVisible();
      await expect
        .poll(async () => (await back.boundingBox())?.height ?? 0, {
          message: `${label} way back`,
        })
        .toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX - 0.001);
      await back.tap();
      await expect(page).toHaveURL((url) => address(url) === '/customize');
    }
  });

  test('every section opens its single visible add action without horizontal scroll', async ({
    page,
  }) => {
    const measuredActionHeights: Record<string, number> = {};
    for (const section of SECTIONS) {
      await page.goto(section.path);
      await expect(
        page.getByRole('heading', {
          name: section.title,
          level: 1,
          exact: true,
        }),
      ).toBeVisible();

      if (!section.addLabel) {
        // Knowledge has nothing to add: no button, and no sideways scroll.
        await expect(page.getByRole('button', { name: /^Add\b/ })).toHaveCount(
          0,
        );
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        continue;
      }
      const add = page.getByRole('button', {
        name: section.addLabel,
        exact: true,
      });
      await expect(add).toHaveCount(1);
      await expect(add).toBeVisible();

      const actionBox = await add.boundingBox();
      expect(actionBox).not.toBeNull();
      measuredActionHeights[section.title] = actionBox?.height ?? 0;

      const noHorizontalScroll = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(noHorizontalScroll).toBe(true);

      await add.tap();
      if (section.addPath)
        await expect(page).toHaveURL(
          (url) => url.pathname + url.search === section.addPath,
        );
      else
        await expect(
          page.getByRole('dialog', { name: 'What do you want to do?' }),
        ).toBeVisible();
    }
    console.log('PAGE_ACTION_HEIGHTS', JSON.stringify(measuredActionHeights));
    for (const [sectionTitle, height] of Object.entries(
      measuredActionHeights,
    )) {
      expect(
        height,
        `${sectionTitle} page action must meet the mobile touch-target floor`,
      ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    }
  });

  test('the Add-provider catalogue opens and re-checking an existing model connection shows the server failure sentence at 390 too', async ({
    page,
  }) => {
    const stub: ModelConnection = {
      id: 'oa-compat-1',
      kind: 'model',
      type: 'openai-compat',
      name: 'Custom OpenAI',
      enabled: true,
      capabilities: ['llm', 'embedding'],
      config: { baseUrl: 'https://api.example.test/v1', apiKey: '' },
      status: 'ready',
      prerequisites: [],
      lastCheckedAt: null,
    };
    await seedRoutes(page, { models: [stub] });
    await page.goto('/customize/providers');

    await page.getByRole('button', { name: 'Add provider' }).click();
    await expect(
      page.getByRole('button', { name: 'Add a custom endpoint', exact: true }),
    ).toBeVisible();

    // At 390 the list and the open catalogue occupy separate mobile sheets —
    // return to the list before selecting the existing connection.
    await page.goto('/customize/providers');
    await page.getByRole('link', { name: /Custom OpenAI/ }).click();
    await expect(page).toHaveURL(/\/customize\/providers\/oa-compat-1$/);

    const retryCheck = page.getByRole('button', {
      name: 'Retry check',
      exact: true,
    });
    await expect(retryCheck).toBeVisible();
    const rechecked = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          '/api/connections/oa-compat-1/test' &&
        response.request().method() === 'POST',
    );
    await retryCheck.click();
    await rechecked;

    await page.getByRole('button', { name: /^Technical detail/ }).click();
    await expect(page.locator('.provider-page__raw')).toContainText(
      MODEL_TEST_FAILURE_REASON,
    );

    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(noHorizontalScroll).toBe(true);
  });

  test('a built-in tool server keeps Remove out of the menu at 390 too', async ({
    page,
  }) => {
    const builtin: Integration = {
      id: 'station-docs',
      kind: 'mcp',
      builtin: true,
      displayName: 'Station Docs',
      description: 'Built-in Station documentation search.',
      enabled: true,
    };
    await seedRoutes(page, { integrations: [builtin] });

    await page.goto('/customize/tools/station-docs');
    await expect(
      page.getByRole('heading', { name: /Station Docs/ }),
    ).toBeVisible();

    await page
      .getByRole('button', { name: 'More tool server actions' })
      .click();
    await expect(
      page.getByRole('menuitem', { name: 'Turn off' }),
    ).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Remove' })).toHaveCount(0);
  });

  test('the Engines rows render at 390 with no horizontal document scroll', async ({
    page,
  }) => {
    await seedRoutes(page, { engines: [...ENGINES] });
    await page.goto('/customize/engines');
    await expect(
      page.getByRole('heading', { name: 'Engines', level: 1, exact: true }),
    ).toBeVisible();

    const rows = installedEngineGroup(page).locator('.page-row');
    await expect(rows).toHaveCount(ENGINES.length);

    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(noHorizontalScroll).toBe(true);

    // No engine row prints its internal type slug on the phone either.
    for (const engine of ENGINES) {
      await expect(rows.filter({ hasText: engine.name })).not.toContainText(
        engine.type,
      );
    }
  });
});

/**
 * archive#3739: the Engines list read
 *
 *     Muse Code   Ready · None catalog · muse
 *
 * The third segment either repeated the row's own name or, for an engine
 * Station itself ships, printed the raw `type` slug that
 * `connectionTypeLabel`'s `default: return type` fell through to. "None
 * catalog" was `runtimeCatalogSourceLabel('none')` read out loud.
 */
test.describe('Engines vocabulary', () => {
  test('engine rows name an engine once and report known model counts', async ({
    page,
  }) => {
    await seedRoutes(page);
    // Registered after `seedRoutes`, so it wins for this one path.
    await page.route('**/api/connections/agents', async (route) => {
      await route.fulfill(
        json({
          success: true,
          data: [
            agentConnectionFixture({
              id: 'muse',
              type: 'muse',
              name: 'Muse Code',
              runtimeCatalog: { source: 'none', models: [], builtInModels: [] },
            }),
            agentConnectionFixture({
              id: 'claude',
              type: 'claude',
              name: 'Claude Code',
              runtimeCatalog: {
                source: 'live',
                models: [
                  { id: 'opus', name: 'Opus', originalId: 'opus' },
                  { id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' },
                ],
                builtInModels: [],
              },
            }),
          ],
        }),
      );
    });

    await page.goto('/customize/engines');
    const list = installedEngineGroup(page);
    const muse = list.locator('.page-row').filter({ hasText: 'Muse Code' });
    const claude = list.locator('.page-row').filter({ hasText: 'Claude Code' });
    await expect(
      muse.getByRole('link', { name: 'Muse Code', exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(claude).toContainText('2 models');
    await expect(muse).not.toContainText(/\d+ models?/);
    const listing = await list.innerText();
    expect(listing).not.toContain('muse');
    expect(listing).not.toContain('No model catalog');
    expect(listing).not.toContain('Live model catalog');
    expect(listing).not.toContain('None catalog');
    // The row is already named; the subtitle must not repeat it.
    expect(listing.match(/Claude Code/g)?.length).toBe(1);
  });
});
