import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

const engineChangeRefusal =
  "Codex can't ask before running a tool. Change the tool servers set to Ask me first, or keep the current engine.";

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { _setApiBase } from '@kontourai/station-sdk';
  import { useConnections } from '@kontourai/station-connect';
  import { PageFrame } from './src-ui/src/components/page-frame';
  import { DetailFooterSlot } from './src-ui/src/components/DetailFooterSlot';
  import { resolveViewFromPath } from './src-ui/src/app-shell/routing';
  import { resolvePageFrame } from './src-ui/src/app-shell/page-frame-registry';
  import { routeSurfaceIdentity } from './src-ui/src/app-shell/route-identity';
  import { NavigationProvider, useNavigation } from './src-ui/src/contexts/NavigationContext';
  import { navigationStore } from './src-ui/src/contexts/navigation-store';
  import { ApiBaseProvider } from './src-ui/src/contexts/ApiBaseContext';
  import { KeyboardShortcutsProvider } from './src-ui/src/contexts/KeyboardShortcutsContext';
  import { ToastProvider } from './src-ui/src/contexts/ToastContext';
  import { ActiveChatsProvider } from './src-ui/src/contexts/ActiveChatsContext';
  import { EngineActivity } from './src-ui/src/views/EngineAccountOverview';
  import { SubscriptionPage } from './src-ui/src/views/providers/SubscriptionPage';
  import { AgentsView } from './src-ui/src/views/AgentsView';

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    mutationCache: new MutationCache({
      onMutate: () => {
        if (window.replaceAccountOnSubmit) window.replaceAccount();
      },
      onSettled: (_, error) => { window.writeOutcome = error?.name ?? 'success'; },
    }),
  });
  const apiBase = 'http://station.test';
  window.creates = 0;
  _setApiBase(apiBase);

  const reports = {
    id: 'reports', name: 'Reports', kind: 'mcp', displayName: 'Reports',
    enabled: true, installed: true, permitted: true, from: 'Example source',
    instanceId: '7933b9c9-5c4f-4b17-8721-1b02262075b7',
    tools: [{ name: 'read_report', title: 'Read a report' }, { name: 'list_reports', title: 'List reports' }],
    probe: { ok: true, toolCount: 2, checkedAt: '2026-12-08T00:00:00.000Z' },
  };
  const skill = {
    id: 'release-check', name: 'release-check', description: 'Review a release.',
    origin: 'user', installed: true,
    stats: { runs: 4, successes: 4, failures: 0, qualityScore: 100 },
  };
  const engine = {
    id: 'claude', name: 'Claude Code', type: 'claude', kind: 'agent', enabled: true, status: 'ready',
    setup: { state: 'ready', detected: true, configured: true },
    capabilities: ['agent-runtime'], config: { engineId: 'claude' },
    prerequisites: [{ id:'claude-auth', name:'Login', status:'installed', category:'required' }],
  };
  const codex = {
    ...engine, id: 'codex', name: 'Codex', type: 'codex', config: { engineId: 'codex' },
  };
  const model = {
    id: 'example-model', name: 'Example provider', type: 'openai-compat',
    kind: 'model', enabled: true, status: 'ready', capabilities: ['llm'], config: {},
  };
  const reviewer = {
    slug: 'reviewer', name: 'Release reviewer', engineId: 'claude', available: true,
    prompt: 'Review the release notes and flag missing evidence.',
    description: 'Checks the work before a release.',
    skills: [skill.name], execution: { agentConnectionId: engine.id, modelId: 'example-model' },
    toolsConfig: {
      mcpServers: [reports.id],
      mcpServerInstances: { reports: reports.instanceId },
      askBeforeUse: ['mcp/reports/*'],
      mcpMode: 'add',
    },
  };
  const station = {
    slug: 'station', name: 'Station Assistant', engineId: 'station', available: true,
    description: 'Helps with work in Station.',
    toolsConfig: { mcpServers: ['station-control', 'station-knowledge', 'station-docs'] },
  };
  const member = {
    ...reviewer, slug: 'member-reviewer', name: 'Project reviewer', project: 'sample',
    audience: { version: 'station.agent-audience/v1', kind: 'project-roles', roles: ['editor', 'owner'] },
  };
  const signIns = ['Linear', 'Tasks', 'Calendar'].map((name) => ({
    id: name.toLowerCase(), displayName: name, kind: 'mcp', enabled: true,
    probe: { ok: false, authorization: { state: 'never-authorized' } },
  }));
  const signInAgents = [
    ['linear'],
    ['linear', 'tasks'],
    ['linear', 'tasks', 'calendar'],
  ].map((ids, index) => ({
    ...reviewer, slug: 'signin-' + index, name: ['Daily planner', 'Team planner', 'Workspace planner'][index],
    ...(index === 0 ? {
      engineId: 'station', icon: '📅',
      execution: { modelConnectionId: model.id, modelId: 'claude-sonnet-4-6' },
      modelOptions: [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }],
    } : index === 1 ? {
      engineId: 'codex', execution: { agentConnectionId: codex.id, modelId: 'gpt-5.4' },
    } : { execution: { agentConnectionId: engine.id } }),
    toolsConfig: { mcpServers: ids },
  }));
  const broken = {
    ...reviewer, slug: 'blocked-reviewer', name: 'Offline reviewer', available: false,
    unavailableReason: 'The engine connection is unavailable.',
  };
  const repairable = {
    ...broken, slug: 'needs-setup', name: 'Review assistant',
    unavailableReason: 'Set up the engine connection before starting a chat.',
    unavailableFix: { kind: 'connection-broken' },
  };
  const agents = [reviewer, station, member, broken, repairable, ...signInAgents];
  const agentsForFixture = () => {
    if (window.setupCase === 'missing')
      return [{...station, available:false, unavailableReason:'Add a provider to start.'}];
    if (window.setupCase === 'ambiguous')
      return [{...broken, engineId:'station', execution:{}, unavailableReason:'Choose a provider.',
        unavailableFix:{kind:'model-connection', code:'model_provider_ambiguous'}}];
    return window.showEmptyAgents ? [station] : agents;
  };
  const calendar = {
    ...reports, id: 'calendar', name: 'Calendar', displayName: 'Calendar',
    instanceId: '894dbac2-d71d-4e53-a053-c1b60e89111a',
  };
  const config = { defaultModel: 'example-model', defaultLLMProvider: model.id, newChatDefault: { agent: reviewer.slug, reason: 'chosen' } };
  window.fetch = async (input, options) => {
    const raw = typeof input === 'string' || input instanceof URL ? input : input.url;
    const path = new URL(String(raw), apiBase).pathname.replace(/^\\/api(?=\\/)/, '');
    if (path === '/agents' && options?.method === 'POST') window.creates++;
    if (path === '/agents/reviewer' && options?.method === 'PUT') {
      const patch = JSON.parse(options.body);
      if (patch.execution?.agentConnectionId !== codex.id)
        throw new Error('Expected the fixture engine change.');
      return Response.json(
        { success: false, persisted: false, code: 'AGENT_TOOL_SETTINGS_REFUSED',
          error: ${JSON.stringify(engineChangeRefusal)} },
        { status: 409 },
      );
    }
    if (options?.method && options.method !== 'GET') throw new Error('Unexpected fixture write.');
    const reply = (data) => Response.json({ success: true, data });
    if (path === '/agents') return reply(agentsForFixture());
    if (path.startsWith('/agents/')) return reply(agents.find((agent) => '/agents/' + agent.slug === path) ?? null);
    if (path === '/connections/agents') return reply([engine, codex]);
    if (path === '/connections/models') return reply(window.setupCase === 'missing' ? [] :
      window.setupCase === 'ambiguous' ? [model, {...model,id:'other',name:'Another provider'}] : [model]);
    if (path === '/system/skills' || path === '/skills') return reply([skill, {
      id: 'summary', name: 'summary', origin: 'package', installed: true,
      command: { enabled: true, name: 'summary', global: true },
    }]);
    if (path === '/auth/authority') return Response.json({
      schemaVersion:'station.authority-observation/v1', environmentId:'test',
      principal:{kind:'human',id:'human:local:operator'}, grant:{kind:'operator'},
    });
    if (path === '/analytics/usage-rollup') {
      const range = {from:'2026-09-25', to:'2026-10-01'};
      return reply({window: range, receipts: [],
        rows: [{key:'day1', stationId:'test', provider:'claude', day:'2026-09-30',
          inputTokens:40,outputTokens:20,receiptCount:1, pricingStatus:'unpriced'}],
        coverage: [{stationId:'test', state:'complete', window:range,
          observedThrough:'2026-10-01T00:05:00Z',
          providers:[{provider:'claude',state:'complete',window:range,observedThrough:'2026-09-30T21:45:00Z'}]}],
      });
    }
    if (path === '/config/app') return reply(config);
    if (path === '/integrations') return reply([reports, ...signIns].map(({instanceId, ...summary}) => summary));
    if (path === '/connections/agent/claude/accounts') return reply({
      engine: 'claude', activeProfileRef: 'example',
      accounts: [
        { ref: null, label: 'Default account', authState: 'authenticated', login: 'browser-code' },
        { ref: 'example', label: 'Example account', authState: 'authenticated', login: 'browser-code' },
      ],
    });
    if (path === '/connections/agent/claude/account-usage' && !new URL(raw, apiBase).searchParams.has('profileRef'))
      return reply({status:'unknown',fetchedAt:new Date().toISOString(),reason:'No allowance reported.'});
    if (path === '/connections/agent/claude/account-usage') return reply({
      status: 'ok', fetchedAt: '2026-12-08T00:00:00.000Z', exhausted: false,
      windows: [
        { id: 'five-hour', scope:'account', label: '5-hour limit', usedPercent: 0, resetsAt:new Date(Date.now()+17880000).toISOString() },
        { id: 'seven-day', scope:'account', label: 'Weekly limit', usedPercent: 31, resetsAt:new Date(Date.now()+147600000).toISOString() },
        { id: 'seven_day_opus', label:'Weekly limit for a model with a long display name', usedPercent:100, durationSeconds:604800 },
      ],
    });
    if (path === '/projects') return reply([{ id: 'sample', slug: 'sample', name: 'Example project' }]);
    if (path === '/tool-library/catalog') return reply({
      canManageAgents: true, operator: true, sources: [reports, calendar].map((source) => ({ ...source, kind: 'integration' })),
    });
    if (path.includes('recovery')) return reply({ profiles: [], application: {capability:'unsupported'}, policy:{automatic:false} });
    return reply([]);
  };
  function Route() {
    const { activeConnection, markDeviceSession, captureRequestAuthority } = useConnections();
    window.replaceAccount = () => {
      const before = captureRequestAuthority();
      markDeviceSession(activeConnection.id);
      const after = captureRequestAuthority();
      window.changedAccount = before.origin === after.origin && before.authorityGeneration !== after.authorityGeneration;
    };
    const { pathname } = useNavigation();
    const current = resolveViewFromPath(pathname);
    return (
      <>
        <PageFrame spec={resolvePageFrame(current)} routeIdentity={routeSurfaceIdentity(current)}>
          {current.type === 'connections-engine-edit' ? <EngineActivity connectionId={current.id} engine="claude"/> :
          current.type === 'connections-subscription' ? <SubscriptionPage engineId={current.id}/> :
          <AgentsView agents={agentsForFixture()} availableModels={[]} route={current} onNavigate={() => undefined} />}
        </PageFrame>
        <DetailFooterSlot />
      </>
    );
  }
  window.openFixture = (path) => navigationStore.navigate(path);
  window.onlyReadyMade = () => {
    window.showEmptyAgents = true;
    client.clear();
    window.openFixture('/agents');
  };
  window.mount = () => {
    window.openFixture('/agents');
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
          <ApiBaseProvider>
            <NavigationProvider>
              <KeyboardShortcutsProvider>
                <ToastProvider>
                  <ActiveChatsProvider>
                    <main className="main-content"><div className="content-view"><Route /></div></main>
                  </ActiveChatsProvider>
                </ToastProvider>
              </KeyboardShortcutsProvider>
            </NavigationProvider>
          </ApiBaseProvider>
      </QueryClientProvider>
    );
  };
`;

async function expectStationFonts(page: Page) {
  for (const family of ['DM Sans', 'Hanken Grotesk']) {
    expect(
      await page.evaluate(async (name) => {
        const faces = await document.fonts.load(`600 16px "${name}"`, 'Agents');
        return (
          faces.length > 0 &&
          faces.every(
            (face) =>
              face.status === 'loaded' &&
              face.family.replaceAll('"', '') === name,
          )
        );
      }, family),
      family,
    ).toBe(true);
  }
}

async function expectTapHeight(control: Locator) {
  const edges = await control.evaluate((element) => {
    element.scrollIntoView({ block: 'center' });
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return [-21.5, 21.5].map((offset) =>
      element.contains(document.elementFromPoint(x, y + offset)),
    );
  });
  expect.soft(edges, control.toString()).toEqual([true, true]);
}

test.each([1440, 390, 320])(
  'fixture renders Agent pages and the dialog at %i px',
  async (width) => {
    const out = process.env.FRS1_SCREENSHOTS;
    if (out) await mkdir(out, { recursive: true });
    const mobile = width <= 390;
    const height = mobile ? 844 : 920;
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [],
      {
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
      },
      serveStationFonts,
    );
    page.setDefaultTimeout(8000);
    try {
      for (const css of ['index.css', 'components/editor-controls.css']) {
        await page.addStyleTag({
          content: resolveCssImports(resolve(import.meta.dirname, '..', css)),
        });
      }
      await page.addStyleTag({
        content:
          '#root { height: 100dvh; display: flex; flex-direction: column; }',
      });
      await expectStationFonts(page);
      await page.evaluate(() => Reflect.get(window, 'mount')());
      if (mobile) {
        await page.evaluate(() =>
          document.documentElement.style.setProperty('--st-font-scale', '1.25'),
        );
      }
      const open = (path: string) =>
        page.evaluate(
          (address) => Reflect.get(window, 'openFixture')(address),
          path,
        );
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: 'reduce',
        });
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        const capture = async (name: string) => {
          // biome-ignore lint/performance/useDomNodeTextContent: check what the captured frame shows.
          expect(await page.locator('body').innerText()).not.toMatch(
            /(?:\/Users\/|\/home\/|\.local\b|\.lan\b|[A-Z0-9-]+'s (?:Mac|PC))/i,
          );
          if (out)
            await page.screenshot({
              path: join(out, `${name}-${width}-${theme}.png`),
              animations: 'disabled',
            });
        };
        await open('/agents');
        await page.getByRole('link', { name: 'Release reviewer' }).waitFor();
        const planner = page.locator('.agents-list__row').filter({
          has: page.getByRole('link', { name: 'Daily planner' }),
        });
        await planner.getByText(/Claude Sonnet 4.6/).waitFor();
        await page
          .getByText(/Example account/)
          .first()
          .waitFor();
        await page
          .getByRole('button', { name: 'New agent', exact: true })
          .scrollIntoViewIfNeeded();
        const runsOn = planner.locator('.agents-list__runs-on');
        await runsOn.locator('[data-brand-key="claude"] svg').waitFor();
        expect(
          await runsOn.locator('[data-brand-key="station"] svg').isVisible(),
        ).toBe(true);
        expect(await runsOn.getByText('Example provider').isVisible()).toBe(
          true,
        );
        expect(
          await runsOn.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              [...el.children].every(
                (part) => part.scrollWidth <= part.clientWidth,
              ),
          ),
        ).toBe(true);
        const marks = await page
          .locator('.agents-list__runs-on .brand-icon')
          .evaluateAll((icons) =>
            icons.map((icon) => {
              const mark = icon.getBoundingClientRect();
              const group = icon.parentElement!.getBoundingClientRect();
              return {
                centered:
                  Math.abs(
                    mark.y + mark.height / 2 - group.y - group.height / 2,
                  ) < 1,
                fits: mark.left >= group.left && mark.right <= group.right,
              };
            }),
          );
        expect(marks.length).toBeGreaterThan(2);
        expect(marks.every((mark) => mark.centered && mark.fits)).toBe(true);
        if (mobile)
          await expectTapHeight(
            page.getByRole('button', { name: 'New agent', exact: true }),
          );
        const roster = page.locator('.agents-list__row');
        const columns = page.locator('.agents-list__columns');
        expect(await columns.count()).toBe(2);
        expect(await columns.first().isVisible()).toBe(!mobile);
        const rows = await roster.evaluateAll((nodes, compact) => {
          function textLeft(element: Element) {
            const walker = document.createTreeWalker(
              element,
              NodeFilter.SHOW_TEXT,
            );
            while (walker.nextNode()) {
              const text = walker.currentNode;
              if (
                !text.textContent?.trim() ||
                text.parentElement?.closest('svg,.brand-icon')
              )
                continue;
              const range = document.createRange();
              range.selectNodeContents(text);
              return range.getClientRects()[0]?.left;
            }
          }
          return nodes.map((node) => {
            const get = (part: string) => node.querySelector(part);
            const rect = (part: string) => get(part)?.getBoundingClientRect();
            const headings = Array.from(
              node
                .closest('.page-group__list')!
                .querySelectorAll('.agents-list__columns > span'),
              textLeft,
            );
            const link = get('.page-row__link')!;
            const title = textLeft(link)!;
            const heading = rect('.page-row__heading')!;
            const avatar = rect('.page-row__icon .brand-icon')!;
            const status = rect('.page-row__status');
            const arrow = rect('.page-row__chevron');
            const details = Array.from(
              node.querySelectorAll(
                '.agents-list__description,.agents-list__issues > span,.agents-list__engine,.agents-list__model,.agents-list__access > span',
              ),
              (part) => {
                const box = part.getBoundingClientRect();
                const icon = part.firstElementChild!.getBoundingClientRect();
                const left = textLeft(part)!;
                const engine = part.classList.contains('agents-list__engine');
                const model = part.classList.contains('agents-list__model');
                const access = part.parentElement?.classList.contains(
                  'agents-list__access',
                );
                const column =
                  model || (access && part.previousElementSibling)
                    ? 2
                    : engine || access
                      ? 1
                      : 0;
                const expected =
                  compact || !column ? title + 28 : headings[column]!;
                const fits =
                  icon.width >= 16 &&
                  icon.right < left &&
                  part.scrollWidth <= part.clientWidth;
                const aligned =
                  Math.abs(expected - left) < 1 &&
                  (compact
                    ? box.top >= heading.bottom
                    : (!engine && !model) ||
                      Math.abs(box.top - heading.top) < 1);
                return { left, expected, fits, aligned };
              },
            );
            const fits =
              node.scrollWidth <= node.clientWidth &&
              avatar.width >= 36 &&
              avatar.right <= title &&
              (!arrow || arrow.right <= node.getBoundingClientRect().right + 1);
            const consistent = compact
              ? !status || status.top >= link.getBoundingClientRect().bottom - 1
              : Math.abs(title - headings[0]!) < 1;
            return {
              title,
              name: link.textContent,
              fits,
              consistent,
              details,
              hasEngine: !!get('.agents-list__engine'),
              hasModel: !!get('.agents-list__model'),
            };
          });
        }, mobile);
        expect(rows.some((row) => row.hasEngine && row.hasModel)).toBe(true);
        expect(rows.some((row) => row.hasEngine && !row.hasModel)).toBe(true);
        expect(rows.some((row) => !row.hasEngine && !row.hasModel)).toBe(true);
        expect
          .soft(
            rows.filter(
              (row) =>
                !row.fits ||
                !row.consistent ||
                Math.abs(row.title - rows[0]!.title) >= 1 ||
                row.details.some((part) => !part.fits || !part.aligned),
            ),
          )
          .toEqual([]);
        await capture('agents');
        if (!mobile) {
          const link = planner.getByRole('link', { name: 'Daily planner' });
          await link.focus();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
          expect(
            await link.evaluate(
              (el) =>
                el.matches(':focus-visible') &&
                getComputedStyle(el, '::after').outlineStyle !== 'none',
            ),
          ).toBe(true);
          await capture('agents-focus-row');
          const setup = page.getByRole('button', {
            name: /^Set up Review assistant/,
          });
          await setup.focus();
          expect(
            await setup.evaluate((el) => el.matches(':focus-visible')),
          ).toBe(true);
          await capture('agents-focus-action');
        }
        await page
          .getByRole('region', { name: 'Ready-made' })
          .scrollIntoViewIfNeeded();
        await capture('agents-ready-made');
        await planner.scrollIntoViewIfNeeded();
        for (const [agent, status, shot] of [
          ['Daily planner', 'Linear needs sign-in', 'agents-sign-in-one'],
          [
            'Team planner',
            'Linear and Tasks need sign-in',
            'agents-sign-in-two',
          ],
          [
            'Workspace planner',
            '3 tool servers need sign-in',
            'agents-sign-in-many',
          ],
          ['Offline reviewer', "Can't start", 'agents-cannot-start'],
          ['Review assistant', "Can't start", 'agents-cannot-start-fix'],
        ] as const) {
          const row = page.locator('.page-row').filter({
            has: page.getByRole('link', { name: agent, exact: true }),
          });
          await row.getByText(status, { exact: true }).waitFor();
          if (agent === 'Offline reviewer') {
            expect(await row.getByRole('button').count()).toBe(0);
            expect(await row.locator('.page-row__chevron').count()).toBe(1);
          }
          if (agent === 'Review assistant') {
            const setup = row.getByRole('button', { name: /^Set up/ });
            await setup.waitFor();
            if (mobile) await expectTapHeight(setup);
          }
          await row.scrollIntoViewIfNeeded();
          await capture(shot);
        }

        // Hit the arrow itself. The row link's stretched target must include it.
        const arrow = roster
          .filter({
            has: page.getByRole('link', {
              name: 'Release reviewer',
              exact: true,
            }),
          })
          .locator('.page-row__chevron');
        await arrow.scrollIntoViewIfNeeded();
        const box = (await arrow.boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        if (mobile) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        if (mobile)
          await page.getByRole('link', { name: /Overview/ }).waitFor();
        else
          await page
            .getByRole('heading', { name: 'What Release reviewer is made of' })
            .waitFor();

        await open('/agents/needs-setup');
        const repair = page.getByRole('button', {
          name: 'Configure in Customize',
        });
        await repair.waitFor();
        const reason = page.getByText(
          'Not set up: Set up the engine connection before starting a chat.',
        );
        await reason.waitFor();
        if (mobile) {
          const message = await reason.boundingBox();
          const action = await repair.boundingBox();
          expect
            .soft(action!.y)
            .toBeGreaterThanOrEqual(message!.y + message!.height);
          expect
            .soft(action!.x + action!.width)
            .toBeCloseTo(message!.x + message!.width, 0);
        }
        await capture('agent-setup-required');
        if (mobile) {
          await open('/agents/reviewer');
          await page.getByRole('link', { name: /Overview/ }).waitFor();
          await capture('agent-sections');
        }
        await open(mobile ? '/agents/reviewer/overview' : '/agents/reviewer');
        await page
          .getByRole('heading', { name: 'What Release reviewer is made of' })
          .waitFor();
        // The picker drops malformed engine rows. A ready editor capture
        // must also have the engine needed to open Chat.
        await page.getByRole('button', { name: 'Chat', exact: true }).waitFor();
        if (!mobile) {
          const tops = await page
            .locator('.agent-overview__parts .page-row__label')
            .evaluateAll((labels) =>
              labels.map((label) => label.getBoundingClientRect().top),
            );
          expect(tops).toHaveLength(4);
          expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(2);
        }
        await capture('agent-overview');
        for (const [label, href] of [
          ['release-check', '/skills/release-check'],
          ['Reports', '/customize/tools/reports'],
          ['Claude Code', '/customize/engines/claude'],
        ]) {
          const source = page.getByRole('link', { name: label, exact: true });
          await source.waitFor();
          expect(await source.getAttribute('href')).toBe(href);
          if (mobile) await expectTapHeight(source);
        }
        const allowance = page.getByText(
          '69% left this week on Example account',
          { exact: true },
        );
        await allowance.evaluate((node) =>
          node.scrollIntoView({ block: 'center' }),
        );
        await capture('agent-weekly-allowance');
        const engineLink = page.getByRole('link', {
          name: 'Claude Code',
          exact: true,
        });
        if (mobile) await engineLink.tap();
        else await engineLink.press('Enter');
        await page
          .getByRole('img', { name: /from 2026-09-25 to 2026-10-01 UTC$/ })
          .waitFor();
        await page.getByText('Token breakdown & capture coverage').click();
        for (const label of ['Source observed through', 'Observed through']) {
          const term = page.getByText(label, { exact: true });
          const value = await term.evaluate(
            (node) => node.nextElementSibling?.textContent,
          );
          expect(value).toContain('2026');
          expect(value).not.toMatch(/T\d\d:|Invalid Date/);
        }
        const facts = page.locator('.engine-account-overview__facts').last();
        await facts.evaluate((node) =>
          node.scrollIntoView({ block: 'center' }),
        );
        expect(
          await facts.evaluate(
            (node) => node.scrollWidth <= node.clientWidth + 1,
          ),
        ).toBe(true);
        await capture('agent-engine-coverage');
        await open(mobile ? '/agents/reviewer/overview' : '/agents/reviewer');
        const provider = page.getByRole('link', {
          name: 'Claude subscription',
          exact: true,
        });
        if (mobile) await provider.tap();
        else {
          await provider.focus();
          await page.keyboard.press('Enter');
        }
        const limits = page.locator('.account-windows');
        const activeAccount = page
          .locator('.subscription-account')
          .filter({ hasText: 'In use by Claude Code' });
        await activeAccount
          .getByText('Example account', { exact: true })
          .waitFor();
        expect(
          await page.getByText('Default account', { exact: true }).count(),
        ).toBe(1);
        const weekly = limits.getByRole('meter', {
          name: 'Weekly limit: 69% left',
        });
        await weekly.waitFor();
        expect(
          await limits
            .getByRole('meter')
            .evaluateAll((nodes) =>
              nodes.map((node) => node.getAttribute('value')),
            ),
        ).toEqual(['100', '69', '0']);
        await limits.getByText('No reset time reported').waitFor();
        expect(await limits.getByText(/^Resets in /).count()).toBe(2);
        expect(
          await limits.evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
        await limits.evaluate((node) =>
          node.scrollIntoView({ block: 'center' }),
        );
        // The native track can report full height while painting a half-height fill.
        const bar = PNG.sync.read(await weekly.screenshot());
        const pixel = (x: number, y: number) => {
          const offset =
            4 *
            (Math.floor(y * bar.height) * bar.width +
              Math.floor(x * bar.width));
          return bar.data.readUInt32BE(offset);
        };
        const fill = pixel(0.25, 0.5);
        expect.soft(pixel(0.25, 0.2)).toBe(fill);
        expect.soft(pixel(0.25, 0.8)).toBe(fill);
        expect.soft(pixel(0.66, 0.5)).toBe(fill);
        expect.soft(pixel(0.72, 0.5)).not.toBe(fill);
        await capture('provider-allowances');
        const settings = await page.evaluate(() => {
          const root = document.documentElement;
          const previous = {
            density: root.dataset.density,
            scale: root.style.getPropertyValue('--st-font-scale'),
          };
          root.dataset.density = 'compact';
          root.style.setProperty('--st-font-scale', '1.25');
          return previous;
        });
        expect(
          await limits
            .locator('li, li > *')
            .evaluateAll((fields) =>
              fields.every(
                (field) => field.scrollWidth <= field.clientWidth + 1,
              ),
            ),
        ).toBe(true);
        await capture('provider-allowances-compact');
        await page.evaluate(({ density, scale }) => {
          const root = document.documentElement;
          if (density) root.dataset.density = density;
          else delete root.dataset.density;
          root.style.setProperty('--st-font-scale', scale);
        }, settings);
        await open(
          mobile
            ? '/agents/member-reviewer/overview'
            : '/agents/member-reviewer',
        );
        await page
          .getByText('People with these roles in its project: editor and owner')
          .waitFor();
        await capture('agent-member-audience');
        await open('/agents/member-reviewer/permissions');
        expect(
          await page
            .getByLabel('Belongs to project', { exact: true })
            .isDisabled(),
        ).toBe(true);
        await capture('agent-member-owner');
        await open('/agents/reviewer/instructions');
        await page
          .getByRole('textbox', { name: 'Instructions', exact: true })
          .fill('Review this fixture draft.');
        await page
          .getByRole('button', { name: 'Discard', exact: true })
          .waitFor();
        await capture('agent-dirty');
        await page
          .getByRole('button', { name: 'Discard', exact: true })
          .click();
        await open('/agents/station/tools');
        await page
          .getByRole('heading', { name: 'Built into Station' })
          .waitFor();
        await page.getByText('Ready-made', { exact: true }).waitFor();
        expect(
          await page.getByText('Provided by Station', { exact: true }).count(),
        ).toBe(3);
        expect(
          await page.getByText('station-knowledge', { exact: true }).count(),
        ).toBe(0);
        await capture('agent-station-assistant');
        if (!mobile) {
          const actions = page.getByRole('button', {
            name: 'More actions',
            exact: true,
          });
          await actions.click();
          const menu = page.getByRole('menu', { name: 'More actions' });
          await menu
            .getByRole('menuitem', { name: 'Duplicate', exact: true })
            .waitFor();
          expect(
            await menu
              .getByRole('menuitem', { name: 'Delete', exact: true })
              .count(),
          ).toBe(0);
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
        } else {
          expect(
            await page
              .getByRole('button', { name: 'Delete', exact: true })
              .count(),
          ).toBe(0);
        }

        for (const [section, label] of [
          ['instructions', 'Instructions'],
          ['skills', 'release-check'],
          ['tools', 'Reports'],
          ['runs-on', 'Engine'],
          ['permissions', 'Approval mode'],
          ['advanced', 'Agent ID'],
        ] as const) {
          await open(`/agents/reviewer/${section}`);
          if (section === 'skills') {
            await page
              .getByRole('button', { name: 'Remove release-check' })
              .waitFor();
          } else {
            await page.getByText(label, { exact: true }).first().waitFor();
          }
          if (section === 'tools' || section === 'skills') {
            const source = page.getByRole('link', { name: label, exact: true });
            expect(await source.getAttribute('href')).toBe(
              section === 'tools'
                ? '/customize/tools/reports'
                : '/skills/release-check',
            );
            if (mobile) await expectTapHeight(source);
          }
          if (section === 'instructions') {
            const field = page.getByRole('textbox', {
              name: 'Instructions',
              exact: true,
            });
            const measure = page.locator('.page-measure');
            const [inputBox, measureBox] = await Promise.all([
              field.boundingBox(),
              measure.boundingBox(),
            ]);
            expect(inputBox?.x).toBe(measureBox?.x);
          }
          if (section === 'runs-on' || section === 'advanced') {
            const targets = [
              '.page-measure',
              ...(mobile ? ['.agent-page__mobile-actions'] : []),
            ];
            for (const selector of targets) {
              expect(
                await page.locator(selector).evaluate((target) => {
                  if (!(target instanceof HTMLElement))
                    throw new Error('Expected a focus target');
                  // Dialog and route transitions can return focus to this non-control.
                  target.tabIndex = -1;
                  target.focus();
                  return {
                    focused: target === document.activeElement,
                    outline: getComputedStyle(target).outlineStyle,
                  };
                }),
              ).toEqual({ focused: true, outline: 'none' });
            }
          }
          if (section === 'advanced') {
            for (const field of ['Agent ID', 'Icon', 'Description']) {
              const input = page.getByRole('textbox', {
                name: field,
                exact: true,
              });
              expect(
                (await input.boundingBox())?.height,
              ).toBeGreaterThanOrEqual(44);
            }
          }
          await capture(`agent-${section}`);

          if (section === 'runs-on') {
            const engine = page.getByRole('combobox', {
              name: 'Engine',
              exact: true,
            });
            await engine.selectOption('codex');
            await page
              .getByRole('button', { name: 'Save', exact: true })
              .click();
            const refusal = page.locator('.settled-outcome > [data-tone]');
            await refusal
              .getByText(`Not saved: ${engineChangeRefusal}`)
              .waitFor();
            const [strip, save] = await Promise.all([
              refusal.boundingBox(),
              page
                .getByRole('button', { name: 'Save', exact: true })
                .boundingBox(),
            ]);
            expect(strip!.x).toBeGreaterThanOrEqual(0);
            expect(strip!.x + strip!.width).toBeLessThanOrEqual(width);
            // Beside its button, never on it.
            expect(
              strip!.y >= save!.y + save!.height - 1 ||
                strip!.y + strip!.height <= save!.y + 1,
            ).toBe(true);
            await capture('agent-engine-change-refusal');
            await page
              .getByRole('button', { name: 'Discard', exact: true })
              .click();
          }

          if (section === 'tools') {
            if (mobile) {
              const remove = page.getByRole('button', {
                name: 'Remove Reports',
              });
              const size = await remove.evaluate((button) => {
                const style = document.documentElement.style;
                const previous = style.getPropertyValue('--st-font-scale');
                style.setProperty('--st-font-scale', '0.9');
                const { width, height } = button.getBoundingClientRect();
                style.setProperty('--st-font-scale', previous);
                return Math.min(width, height);
              });
              expect(size).toBeGreaterThanOrEqual(44);
            }
            const server = page.getByText('Reports', { exact: true });
            const chooseTools = page.getByRole('button', {
              name: 'Choose tools',
            });
            const [serverBox, actionBox] = await Promise.all([
              server.boundingBox(),
              chooseTools.boundingBox(),
            ]);
            expect(Math.abs(serverBox!.x - actionBox!.x)).toBeLessThan(2);
            await page
              .getByRole('combobox', { name: 'Approval for Reports' })
              .selectOption('always');
            const consent = page.getByRole('dialog', {
              name: 'Run without asking?',
            });
            await consent.waitFor();
            await capture('agent-tool-consent');
            await consent.getByRole('button', { name: 'Cancel' }).click();
            await page.getByRole('button', { name: 'Choose tools' }).click();
            const chooser = page.getByRole('dialog', { name: /Choose tools/ });
            await chooser.waitFor();
            await capture('agent-tool-chooser');
            await page.keyboard.press('Escape');
            await chooser.waitFor({ state: 'hidden' });
            await page.getByRole('button', { name: 'Add tool server' }).click();
            const picker = page.getByRole('dialog', {
              name: 'Add tool server',
            });
            await picker.getByText('Calendar', { exact: true }).waitFor();
            await capture('agent-tool-picker');
            await page.keyboard.press('Escape');
            await picker.waitFor({ state: 'hidden' });
          }
          if (mobile && (section === 'skills' || section === 'tools')) {
            await expectTapHeight(
              page.getByRole('link', {
                name:
                  section === 'skills'
                    ? 'Turn it on, or write a new skill, in Customize › Skills'
                    : 'Add and sign in to servers in Customize › Tools',
              }),
            );
            const action = page.getByRole('button', {
              name: section === 'skills' ? 'Add skill' : 'Add tool server',
              exact: true,
            });
            const box = await action.boundingBox();
            expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(
              height - 100,
            );
            const chat = await page
              .getByRole('button', { name: 'Chat', exact: true })
              .boundingBox();
            expect(chat!.y).toBeCloseTo(box!.y, 0);
            const more = page.getByRole('button', {
              name: 'More agent actions',
            });
            await more.tap();
            const duplicate = page.getByRole('menuitem', { name: 'Duplicate' });
            await duplicate.waitFor();
            await capture(`agent-${section}-actions`);
            await page.keyboard.press('Escape');
            await duplicate.waitFor({ state: 'hidden' });
            if (section === 'tools') {
              const posture = await page
                .getByRole('combobox', { name: 'Approval for Reports' })
                .boundingBox();
              expect(posture?.width).toBeGreaterThan(width - 80);
              const engineServers = await page
                .getByRole('group', { name: 'Engine tool servers' })
                .boundingBox();
              expect(engineServers?.width).toBeGreaterThan(width - 80);
            }
          }
        }
        await open('/agents/new');
        const dialog = page.getByRole('dialog', { name: 'New agent' });
        const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
        await name.waitFor();
        expect((await name.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        const copy = dialog.getByRole('button', { name: 'Copy an agent' });
        expect(
          await copy.evaluate((button) => {
            const text = document.createRange();
            text.selectNodeContents(button);
            return (
              button.getBoundingClientRect().width -
              text.getBoundingClientRect().width
            );
          }),
        ).toBeGreaterThanOrEqual(20);
        await capture('new-agent');
        await dialog.getByRole('button', { name: 'Create' }).click();
        await dialog
          .getByText('Give the agent a name.', { exact: true })
          .waitFor();
        await capture('new-agent-name-error');
        await dialog
          .getByRole('button', { name: 'Change', exact: true })
          .click();
        const account = dialog.getByLabel('Account', { exact: true });
        await account.waitFor();
        expect(await account.textContent()).toBe("Uses the engine's account");
        expect(
          await account.evaluate(
            (field) =>
              field.tagName === 'OUTPUT' &&
              field.scrollWidth <= field.clientWidth,
          ),
        ).toBe(true);
        await capture('new-agent-change');
        await copy.click();
        const copySelect = dialog.getByRole('combobox', {
          name: 'Agent to copy',
        });
        await copySelect.waitFor();
        await copySelect.scrollIntoViewIfNeeded();
        await capture('new-agent-copy');
        await expectTapHeight(dialog.getByRole('button', { name: 'Blank' }));
        await expectTapHeight(copy);

        if (mobile) {
          const panel = await dialog.boundingBox();
          expect(panel?.width).toBe(width);
          expect(panel?.height).toBeGreaterThan(height - 36);
          const create = await dialog
            .getByRole('button', { name: 'Create' })
            .boundingBox();
          expect((create?.y ?? 0) + (create?.height ?? 0)).toBeGreaterThan(
            height - 54,
          );
        }
      }
      await page.evaluate(() => Reflect.get(window, 'onlyReadyMade')());
      await page
        .getByText('No agents of your own yet', { exact: true })
        .waitFor();
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: 'reduce',
        });
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        expect(await page.locator('body').innerText()).not.toMatch(
          /(?:\/Users\/|\/home\/|\.local\b|\.lan\b)/i,
        );
        if (out)
          await page.screenshot({
            path: join(out, `agents-empty-${width}-${theme}.png`),
            animations: 'disabled',
          });
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  150000,
);

test('New agent cannot post a queued draft after the device account changes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.evaluate(() => {
      Reflect.get(window, 'mount')();
      Reflect.set(window, 'replaceAccountOnSubmit', true);
      Reflect.get(window, 'openFixture')('/agents/new');
    });
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
    await dialog
      .getByText(/Claude Code/)
      .first()
      .waitFor();
    await name.fill('Private draft');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await page.waitForFunction(() => Reflect.get(window, 'writeOutcome'));
    expect(
      await page.evaluate(() => Reflect.get(window, 'changedAccount')),
    ).toBe(true);
    expect(await page.evaluate(() => Reflect.get(window, 'creates'))).toBe(0);
    expect(await page.evaluate(() => Reflect.get(window, 'writeOutcome'))).toBe(
      'StationRequestAuthorityError',
    );
    await expect.poll(() => name.inputValue()).toBe('');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);

test.each(['missing', 'ambiguous'])(
  'Agent setup fits at 320 px with a %s provider',
  async (problem) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [],
      {
        viewport: { width: 320, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
      serveStationFonts,
    );
    try {
      page.setDefaultTimeout(5000);
      await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '..', 'index.css'),
        ),
      });
      await expectStationFonts(page);
      await page.evaluate((value) => {
        document.documentElement.style.setProperty('--st-font-scale', '1.25');
        Reflect.set(window, 'setupCase', value);
        Reflect.get(window, 'mount')();
      }, problem);
      const row = page.locator('.agents-list__row').filter({
        has: page.getByRole('link', {
          name:
            problem === 'missing' ? 'Station Assistant' : 'Offline reviewer',
          exact: true,
        }),
      });
      const control = row.locator('.page-row__control');
      await control.waitFor();
      if (problem === 'missing') {
        await expectTapHeight(
          control.getByRole('link', { name: 'Add a provider' }),
        );
        await expectTapHeight(
          control.getByRole('button', {
            name: 'More actions for Station Assistant',
          }),
        );
      } else {
        await control
          .getByText('Ask the Station owner to turn one off.')
          .waitFor();
      }
      await row.scrollIntoViewIfNeeded();
      const content = (await row.locator('.page-row__content').boundingBox())!;
      expect(content.width).toBeGreaterThan(200);
      expect((await control.boundingBox())!.y).toBeGreaterThanOrEqual(
        content.y + content.height,
      );
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      );
      const out = process.env.FRS1_SCREENSHOTS;
      if (out) {
        await mkdir(out, { recursive: true });
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => {
            document.documentElement.dataset.theme = t;
          }, theme);
          await page.screenshot({
            path: join(out, `agents-${problem}-320-${theme}.png`),
            animations: 'disabled',
          });
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
