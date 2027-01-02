import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { _setApiBase } from '@kontourai/station-sdk';
  import { PageFrame } from './src-ui/src/components/page-frame';
  import { DetailFooterSlot } from './src-ui/src/components/DetailFooterSlot';
  import { resolveViewFromPath } from './src-ui/src/app-shell/routing';
  import { routeSurfaceIdentity } from './src-ui/src/app-shell/route-identity';
  import { resolvePageFrame } from './src-ui/src/app-shell/page-frame-registry';
  import { NavigationProvider, useNavigation } from './src-ui/src/contexts/NavigationContext';
  import { navigationStore } from './src-ui/src/contexts/navigation-store';
  import { ConnectionsProvider, ConnectionStore } from '@kontourai/station-connect';
  import { KeyboardShortcutsProvider } from './src-ui/src/contexts/KeyboardShortcutsContext';
  import { ToastProvider } from './src-ui/src/contexts/ToastContext';
  import { ActiveChatsProvider } from './src-ui/src/contexts/ActiveChatsContext';
  import { ApiBaseProvider } from './src-ui/src/contexts/ApiBaseContext';
  import { CustomizeSectionFrame } from './src-ui/src/views/CustomizeSectionFrame';
  import { IntegrationsView } from './src-ui/src/views/IntegrationsView';
  import { SkillsPage } from './src-ui/src/views/SkillsPage';

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const apiBase = 'http://station.test';
  const values = new Map();
  const store = new ConnectionStore({ storage: {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => values.set(key, value),
    remove: (key) => values.delete(key),
  }});
  store.add('Fixture Station', apiBase);
  _setApiBase(apiBase);
  const report = {
    id: 'reports', kind: 'mcp', displayName: 'Reports', description: 'Read team reports.',
    transport: 'stdio', command: 'fixture-report-reader', args: ['show'],
    instanceId: '18837c71-f868-46c5-93fb-fae1d207957d',
    enabled: true, connected: true, origin: { kind: 'local' },
    probe: { ok: true, checkedAt: '2026-12-08T00:00:00.000Z', toolCount: 1, tools: [{ name: 'read_report' }] },
    tools: [{ name: 'reports_read_report', toolName: 'read_report', description: 'Read a saved report.' }],
  };
  const builtIn = {
    id: 'station-docs', kind: 'mcp', displayName: 'Station Docs',
    builtin: true, enabled: true, connected: true, origin: { kind: 'station' },
  };
  const skill = {
    id: 'release-check', name: 'release-check', description: 'Review a release before shipping.',
    origin: 'user', installed: true, writable: true,
    command: { enabled: true, name: 'release-check' },
    body: '## Release review\\n\\nRead the report for {{release}} and summarize the risks.',
    stats: { runs: 4, successes: 3, failures: 1, lastRunAt: '2026-12-08T00:00:00.000Z' },
  };
  const published = {
    id: 'catalog.release-notes', displayName: 'Write release notes', catalogSourceName: 'Example source',
    description: 'Turn the change list into release notes.',
    installed: false, catalog: { kind: 'skills', sourceId: 'fixture', itemId: 'release-notes', revision: '1' },
  };
  const remote = {
    id: 'reference-library', kind: 'mcp', displayName: 'Reference Library',
    transport: 'streamable-http', endpoint: 'https://tools.example.test/mcp',
    enabled: false, executionReview: 'e'.repeat(64),
    oauthClient: { issuer: 'https://accounts.example.test', clientId: 'fixture-client' },
  };
  const catalogueServer = {
    id: remote.id, displayName: remote.displayName, installed: false,
    description: 'Read documents in a shared reference library.',
    toolOrigin: { kind: 'registry', registryId: 'fixture' },
    mcpServer: {
      name: 'test.example/reference-library', version: '1.0',
      authMode: 'pre-registered-required', unavailable: [],
      qualification: { state: 'setup-required', summary: 'Create a sign-in app to connect your account.' },
    },
  };
  const agent = {
    engineId: 'station',
    slug: 'reviewer', name: 'Release reviewer', skills: [skill.name],
    toolsConfig: { mcpServers: ['reports'] },
    execution: { engineId: 'station' },
  };
  const ok = (data) => Response.json({ success: true, data });
  const unavailable = () => Response.json({ success: false, error: 'Fixture request failed.' }, { status: 503 });
  const waiting = () => new Promise(() => {});
  const checkedAt = '2026-12-08T00:00:00.000Z';
  const probe = (state, reason) => ({
    ok: false, checkedAt, toolCount: 0,
    authorization: state && { state, reason }, error: reason,
  });
  const statusRows = [
    { ...remote, enabled: true, probe: probe('never-authorized', 'Sign in to use this account.') },
    { ...remote, id: 'setup', displayName: 'Calendar', enabled: true, probe: probe('client-id-required', 'Enter the sign-in app settings.') },
    { ...report, id: 'needs-check', displayName: 'Notes', probe: probe(undefined, 'The server did not answer.') },
  ];
  const disabled = {
    id: 'web-notes', kind: 'mcp', displayName: 'Web notes', transport: 'streamable-http',
    endpoint: 'https://notes.example.test/mcp', enabled: false, executionReview: 'a'.repeat(64),
  };
  let scene = 'base';
  let savedOff = false;
  let visit = 0;
  window.outsideClientReads = 0;
  const root = createRoot(document.getElementById('root'));
  window.fetch = async (input, init) => {
    const raw = typeof input === 'string' || input instanceof URL ? input : input.url;
    const path = new URL(String(raw), apiBase).pathname.replace(/^\\/api(?=\\/)/, '');
    if (path === '/agents' && scene === 'picker-empty') return ok([]);
    if (path === '/agents' && scene === 'picker-disabled') return ok([
      { slug: 'outside', name: 'Outside project', project: 'outside', engineId: 'station' },
      { slug: 'external', name: 'External runner', engineId: 'codex' },
    ]);
    if (path === '/tool-library/attachments')
      return scene === 'picker-failure' ? unavailable() : ok([{ agent: 'analyst', outcome: 'attached' }]);
    if (path === '/agents') return Response.json({ success: true, data: [
      agent,
      { slug: 'analyst', name: 'Report analyst', engineId: 'station', toolsConfig: { mcpServers: [] } },
    ] });
    if (path === '/tool-library/access') return Response.json({ success: true, data: {
      principalId: 'fixture-operator', name: 'Fixture operator',
      station: { name: 'Fixture Station', operator: true, canInstallTools: true },
      projects: [],
    } });
    if (path === '/outside-agent/clients') {
      window.outsideClientReads++;
      return new Response(null, { status: 404 });
    }
    if (path === '/integrations') {
      if (scene === 'list-error') return unavailable();
      if (scene === 'list-loading') return waiting();
      if (scene === 'list-empty') return ok([]);
      if (scene === 'list-status') return ok(statusRows);
      if (scene === 'list-write' || scene === 'list-restart') return ok([disabled]);
      const listedReport = scene === 'detail-unchecked' ? { ...report, probe: undefined, tools: [] } : report;
      return ok([builtIn, listedReport, remote]);
    }
    if (path === '/integrations/web-notes/enabled') {
      if (scene === 'list-write') return Response.json(
        { success: false, error: 'Fixture refused enable.', persisted: false }, { status: 409 },
      );
      return ok({ ...disabled, restartRequired: true });
    }
    if (path === '/integrations/reports') {
      if (scene === 'save-turns-off') {
        if (init?.method === 'PUT') {
          savedOff = true;
          return ok({ enabled: false });
        }
        return ok({ ...report, enabled: !savedOff, secretEnvKeys: savedOff ? [] : ['REPORT_TOKEN'] });
      }
      return ok(scene === 'detail-unchecked' ? { ...report, probe: undefined, tools: [] } : report);
    }
    if (path === '/integrations/station-docs') return ok(builtIn);
    if (path === '/integrations/needs-check') return ok(statusRows[2]);
    if (path === '/integrations/reference-library/account') {
      const shared = { ownership: 'instance', shared: { usable: true, connected: false }, rememberedScopes: [] };
      if (scene === 'oauth-expired' || scene === 'oauth-not-signed-in') return ok(shared);
      return ok({
        ...shared, connectedAs: 'shared', shared: { usable: true, connected: true },
        hasRefreshToken: scene === 'oauth-renews',
        accessTokenExpiresAt: scene === 'oauth-until' ? Date.UTC(2027, 0, 1, 12, 0) : undefined,
      });
    }
    if (path === '/registry/integrations') {
      if (scene === 'add-error') return unavailable();
      if (scene === 'add-loading') return waiting();
      if (scene === 'add-empty') return ok([]);
      if (scene === 'add-blocked') return ok([{
        ...catalogueServer,
        mcpServer: {
          ...catalogueServer.mcpServer,
          qualification: { state: 'blocked', summary: 'This setup is unavailable.' },
        },
      }]);
      if (scene === 'add-local') return ok([{
        ...catalogueServer, id: report.id, displayName: report.displayName, mcpServer: undefined,
      }]);
      return ok([catalogueServer]);
    }
    if (path === '/registry/integrations/review') return Response.json({ success: true, data: {
      execution: scene === 'add-local'
        ? { transport: 'stdio', command: report.command, args: report.args }
        : { transport: remote.transport, endpoint: remote.endpoint },
      revision: 'fixture-revision',
    } });
    if (path === '/registry/integrations/install-reviewed') {
      if (scene === 'add-save-failure') return unavailable();
      return ok({ ...remote, instanceId: report.instanceId });
    }
    if (path === '/integrations/reference-library') {
      return ok(scene === 'oauth-expired'
        ? { ...remote, probe: probe('token-expired-refresh-failed', 'Sign in again.') }
        : { ...remote, instanceId: report.instanceId });
    }
    if (path === '/integrations/reference-library/reconnect')
      return ok({ ...remote, probe: report.probe, tools: report.tools });
    if (path === '/integrations/reference-library/enabled')
      return ok({ ...remote, enabled: true, probe: report.probe, tools: report.tools });
    if (path === '/integrations/reviewed') {
      if (scene === 'add-save-failure') return unavailable();
      const { id, displayName } = JSON.parse(init.body);
      return ok({ ...report, id, displayName, enabled: false, executionReview: 'e'.repeat(64) });
    }
    if (path === '/integrations/reports/reconnect')
      return ok({ ...report, enabled: false });
    if (path === '/integrations/reports/enabled')
      return ok({ ...report, enabled: true });
    if (path === '/secret-bindings/integrations/reference-library')
      return Response.json({ success: true, data: {
        integrationId: remote.id, secretEnvBindingIds: {},
      } });

    if (path === '/registry/skills') return ok([
      scene === 'browse-added' ? { ...published, installed: true } : published,
    ]);
    if (path.endsWith('/content')) {
      if (scene === 'browse-preview-error') return unavailable();
      return ok({
      markdown: '## Draft the notes\\n\\nList the changes readers need to know.',
        digest: 'e'.repeat(64),
      });
    }
    const currentSkill = scene === 'skills-detail'
      ? {
          ...skill, origin: 'registry', writable: false, statsUnavailable: true,
          provenance: { catalog: { installedAt: checkedAt } },
        }
      : skill;
    if (path === '/system/skills' || path === '/skills')
      return ok(scene === 'skills-empty' ? [] : [currentSkill]);
    if (path === '/skills/release-check') return ok(currentSkill);
    if (path === '/setup-imports/sources') return Response.json({ success: true, data: [{ id: 'codex-prompts', available: false }] });
    if (path.includes('secret-bindings') || path.includes('feature-preview') || path === '/connections/agents' || path === '/registry/sources')
      return Response.json({ success: true, data: [] });
    return Response.json({ success: false, error: 'Fixture does not expose this resource.' }, { status: 404 });
  };
  function Route() {
    const { pathname } = useNavigation();
    const currentView = resolveViewFromPath(pathname + window.location.search);
    const skills = currentView.type === 'guidance';
    return (
      <>
        <PageFrame spec={resolvePageFrame(currentView)} routeIdentity={routeSurfaceIdentity(currentView)}>
          {skills ? <SkillsPage route={currentView} /> : (
            <CustomizeSectionFrame sectionId="tools" phoneAdd="inline">
              <IntegrationsView />
            </CustomizeSectionFrame>
          )}
        </PageFrame>
        <DetailFooterSlot />
      </>
    );
  }
  window.setFixture = (nextScene, path) => {
    scene = nextScene;
    savedOff = false;
    client.clear();
    navigationStore.navigate(path);
    root.render(
      <QueryClientProvider key={++visit} client={client}>
        <ConnectionsProvider store={store} defaultUrl={apiBase}>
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
        </ConnectionsProvider>
      </QueryClientProvider>,
    );
  };
  window.mount = () => window.setFixture('base', '/customize/tools');
  window.openFixture = (path) => navigationStore.navigate(path);
`;

test.each([1440, 390])(
  'fixture renders Skills and tool servers across the changed screens at %i px',
  async (width) => {
    const out = process.env.FRS2_SCREENSHOTS;
    if (out) await mkdir(out, { recursive: true });
    const height = width === 390 ? 844 : 920;
    const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
      viewport: { width, height },
      isMobile: width === 390,
      hasTouch: width === 390,
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(6000);
    try {
      await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ),
      });
      await page.addStyleTag({
        content:
          '#root { height: 100dvh; display: flex; flex-direction: column; }',
      });
      await page.evaluate(() => Reflect.get(window, 'mount')());
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        const capture = async (name: string) => {
          // biome-ignore lint/performance/useDomNodeTextContent: screenshot checks need rendered text.
          const visible = await page.locator('body').innerText();
          expect(visible).not.toMatch(
            /(?:\/Users\/|\/home\/|\.local\b|\.lan\b|[A-Z0-9-]+'s (?:Mac|PC))/i,
          );
          if (out)
            await page.screenshot({
              path: join(out, `${name}-${width}-${theme}.png`),
              animations: 'disabled',
            });
        };
        const open = (path: string) =>
          page.evaluate(
            (address) => Reflect.get(window, 'openFixture')(address),
            path,
          );
        await open('/customize/tools');
        await page.getByRole('button', { name: /^Reports/ }).waitFor();
        expect(
          await page.evaluate(() => Reflect.get(window, 'outsideClientReads')),
        ).toBe(0);
        await capture('tool-servers');
        await page.getByRole('button', { name: /^Reports/ }).click();
        await page
          .getByRole('region', { name: 'Sign-in and secrets' })
          .waitFor();
        await capture('tool-server-detail');
        if (width === 390) {
          const usedBy = await page
            .getByRole('region', { name: 'Used by' })
            .boundingBox();
          const tools = await page
            .getByRole('region', { name: 'Tools it provides' })
            .boundingBox();
          const action = await page
            .getByRole('button', { name: 'Add to agent', exact: true })
            .boundingBox();
          expect(usedBy!.height).toBeGreaterThan(action!.height);
          expect(usedBy!.y + usedBy!.height).toBeLessThan(tools!.y);
          expect(action!.width).toBeGreaterThan(usedBy!.width - 48);
        }
        await page
          .getByRole('button', { name: 'Add to agent', exact: true })
          .click();
        await page.getByRole('checkbox', { name: 'Report analyst' }).check();
        await capture('give-tool-server-to-agents');
        await page
          .getByRole('button', { name: 'Close agent selection' })
          .click();

        await page
          .getByRole('button', { name: 'Advanced', exact: true })
          .click();
        await page.getByRole('button', { name: 'Raw JSON' }).click();
        await page
          .getByRole('textbox', { name: 'Raw MCP configuration' })
          .waitFor();
        await capture('tool-server-advanced');

        await open('/customize/tools/new?from=list');
        const addDialog = page.getByRole('dialog', { name: 'Add tool server' });
        const listing = addDialog.getByRole('button', {
          name: 'Reference Library',
        });
        await listing.waitFor();
        // Even reduced motion can finish the panel's entrance between reads.
        await addDialog.evaluate(async (panel) => {
          await Promise.all(
            panel.getAnimations().map((animation) => animation.finished),
          );
        });
        const sourceToolbar = addDialog.locator('.marketplaces__toolbar');
        expect(
          await sourceToolbar.evaluate((el) => getComputedStyle(el).display),
        ).toBe('flex');
        const picker = await sourceToolbar.getByRole('combobox').boundingBox();
        const addSource = await sourceToolbar
          .getByRole('button', { name: 'Add source' })
          .boundingBox();
        if (width === 390) {
          const toolbar = await sourceToolbar.boundingBox();
          expect(picker!.width).toBeCloseTo(toolbar!.width, 0);
          expect(addSource!.y).toBeGreaterThan(picker!.y + picker!.height);
        } else {
          expect(addSource!.y).toBeCloseTo(picker!.y, 0);
          expect(addSource!.height).toBeCloseTo(picker!.height, 0);
        }
        await capture('add-tool-server-list');
        await listing.click();
        await page.getByRole('heading', { name: 'About' }).waitFor();
        await addDialog.getByText('Address', { exact: true }).waitFor();
        const issuer = await addDialog
          .getByLabel('Authorization server')
          .boundingBox();
        const clientId = await addDialog
          .getByText('Client ID', { exact: true })
          .boundingBox();
        expect(clientId!.y - (issuer!.y + issuer!.height)).toBeGreaterThan(2);
        await capture('add-tool-server-review');
        await page
          .getByLabel('Authorization server')
          .fill('https://accounts.example.test');
        await page.getByLabel('Client ID').fill('fixture-client');
        await page
          .getByRole('button', { name: 'Add and check', exact: true })
          .click();
        await page.getByLabel('Client secret').waitFor();
        await capture('add-tool-server-signin');
        await page
          .getByRole('button', { name: 'Close add tool server' })
          .click();
        await open('/customize/tools/new');
        await page.getByRole('tab', { name: 'Your own' }).click();
        const config = addDialog.getByRole('textbox', { name: 'Config' });
        await config.waitFor();
        await capture('add-tool-server-own');
        const url = 'https://fixture.example.test/mcp';
        await config.fill(JSON.stringify({ mcpServers: { reports: { url } } }));
        await addDialog.getByRole('button', { name: 'Review config' }).click();
        await addDialog.getByRole('button', { name: 'Clear config' }).waitFor();
        expect(await config.inputValue()).toContain(url);
        await capture('add-tool-server-reviewed');
        expect(
          await config.evaluate(
            (field) => field.scrollHeight <= field.clientHeight,
          ),
          'A single reviewed endpoint should be readable without scrolling the field',
        ).toBe(true);
        await page
          .getByRole('button', { name: 'Close add tool server' })
          .click();

        await open('/skills');
        await page.getByRole('button', { name: 'Has a command' }).waitFor();
        await capture('your-skills');
        await page.getByRole('button', { name: /^release-check/ }).click();
        await page.getByRole('region', { name: 'Skill overview' }).waitFor();
        if (width === 390) {
          const bar = page.locator('.detail-header__mobile-footer');
          await bar
            .getByRole('button', { name: 'Edit', exact: true })
            .waitFor();
          await bar.getByRole('button', { name: 'Use', exact: true }).waitFor();
          const rect = await bar.boundingBox();
          expect(rect!.y + rect!.height).toBeGreaterThan(height - 60);
        }
        await capture('skill-detail');

        await open('/skills?tab=browse');
        await page
          .getByRole('button', { name: /^Write release notes/ })
          .click();
        await page.getByRole('heading', { name: 'Draft the notes' }).waitFor();
        if (width === 390) {
          const footer = page.locator('.detail-header__mobile-footer');
          const button = footer.getByRole('button', {
            name: 'Add to my skills',
          });
          expect(await button.isVisible()).toBe(true);
          const rect = await footer.boundingBox();
          expect(rect!.y + rect!.height).toBeGreaterThan(height - 60);
        }
        await capture('browse-skills');
        if (theme === 'light' || out) {
          const scene = (name: string, path: string) =>
            page.evaluate(
              ([fixtureName, address]) =>
                Reflect.get(window, 'setFixture')(fixtureName, address),
              [name, path],
            );
          const button = (name: string | RegExp) =>
            page.getByRole('button', { name, exact: typeof name === 'string' });
          async function expectPhoneServerActions(name: string) {
            if (width !== 390) return;
            const header = page.locator('.page-frame__header');
            const action = header.getByRole('button', { name, exact: true });
            const overflow = header.getByRole('button', {
              name: 'More tool server actions',
            });
            await action.waitFor({ state: 'visible' });
            const primary = (await action.boundingBox())!;
            const menu = (await overflow.boundingBox())!;
            const title = (await header
              .getByRole('heading', { level: 1 })
              .boundingBox())!;
            const content = (await page
              .locator('.tool-server-page')
              .boundingBox())!;
            const gap = await action.evaluate((el) =>
              Number.parseFloat(getComputedStyle(el.parentElement!).columnGap),
            );

            expect(
              Math.abs(primary.x - title.x),
              'action starts at the title edge',
            ).toBeLessThan(3);
            expect(
              Math.abs(menu.x + menu.width - content.x - content.width),
              'menu ends at the content edge',
            ).toBeLessThan(3);
            expect(
              Math.abs(primary.x + primary.width + gap - menu.x),
              'action fills the row up to the menu gap',
            ).toBeLessThan(3);
            expect(Math.abs(primary.y - menu.y)).toBeLessThan(3);
            expect(menu.width).toBeCloseTo(44, 0);
            expect(menu.height).toBeCloseTo(44, 0);
          }
          const toolList = '/customize/tools';
          const detail = '/customize/tools/reports';
          const add = '/customize/tools/new';
          const browse = '/skills?tab=browse';
          const submitScreenshot = async (
            name: string,
            target: string | RegExp,
          ) => {
            await page
              .getByText(target, { exact: typeof target === 'string' })
              .first()
              .waitFor();
            await capture(name);
          };
          const pasteConfig = (text: string) =>
            page
              .getByRole('textbox', { name: 'Config', exact: true })
              .evaluate((node, contents) => {
                const transfer = new DataTransfer();
                transfer.setData('text/plain', contents);
                node.dispatchEvent(
                  new ClipboardEvent('paste', {
                    clipboardData: transfer,
                    bubbles: true,
                  }),
                );
              }, text);

          await scene('list-empty', toolList);
          await submitScreenshot('tool-list-empty', 'No tool servers yet');
          await scene('list-loading', toolList);
          await page.getByLabel('Loading tool servers').waitFor();
          await capture('tool-list-loading');
          await scene('list-error', toolList);
          await submitScreenshot(
            'tool-list-error',
            "Couldn't load tool servers",
          );
          await scene('base', toolList);
          const search = page.getByRole('searchbox', {
            name: 'Search tool servers',
          });
          await search.fill('nonmatching tool');
          await submitScreenshot('tool-list-no-match', /nonmatching tool/);
          await scene('list-status', toolList);
          await page.getByText('Needs sign-in', { exact: true }).waitFor();
          await page.getByText('Needs setup', { exact: true }).waitFor();
          await submitScreenshot('tool-list-status-reasons', 'Needs attention');
          await scene('list-write', toolList);
          await button('Turn on').waitFor();
          await capture('tool-list-off');
          await button('Turn on').click();
          await submitScreenshot(
            'tool-list-write-outcome',
            'Could not apply: Fixture refused enable.',
          );
          await scene('list-restart', toolList);
          await button('Turn on').click();
          await submitScreenshot(
            'tool-list-restart-required',
            'Restart Station to apply',
          );

          await scene('list-status', '/customize/tools/needs-check');
          await button('See why').click();
          await expectPhoneServerActions('Check now');
          await submitScreenshot(
            'tool-detail-reason',
            'The server did not answer.',
          );
          await scene('base', detail);
          await page
            .getByRole('heading', { level: 1, name: /Reports/ })
            .waitFor();
          const tools = page.getByRole('region', { name: 'Tools it provides' });
          const readSize = await tools
            .getByText('read_report', { exact: true })
            .evaluate((el) => getComputedStyle(el).fontSize);
          await button('Choose tools').click();
          await page.getByRole('checkbox', { name: 'read_report' }).uncheck();
          const chooseName = tools.getByText('read_report', { exact: true });
          expect(
            await chooseName.evaluate((el) => getComputedStyle(el).fontSize),
          ).toBe(readSize);
          expect(
            await chooseName.evaluate(
              (el) => getComputedStyle(el.closest('li')!).listStyleType,
            ),
          ).toBe('none');
          await button('Save').scrollIntoViewIfNeeded();
          await capture('tool-detail-choose-tools');
          await button('Discard').click();
          await scene('save-turns-off', detail);
          await button('Remove REPORT_TOKEN').click();
          await button('Save').click();
          await expectPhoneServerActions('Turn on');
          await submitScreenshot(
            'tool-save-turns-off',
            'Saved. It’s off until you turn it on again.',
          );
          await scene('base', '/customize/tools/station-docs');
          await page.getByRole('region', { name: 'Used by' }).waitFor();
          expect(await button('Add to agent').count()).toBe(0);
          await expectPhoneServerActions('Check now');
          await capture('tool-detail-builtin');
          await scene('detail-unchecked', detail);
          await submitScreenshot(
            'tool-detail-unchecked',
            'Check it to see its tools.',
          );
          for (const [name, status] of [
            ['oauth-not-signed-in', 'Not signed in yet.'],
            ['oauth-expired', "The sign-in ended and couldn't be renewed."],
            ['oauth-renews', /Station can renew this sign-in/],
            ['oauth-until', /Signed in until/],
            ['oauth-connected', 'Signed in.'],
          ] as const) {
            await scene(name, '/customize/tools/reference-library');
            await page
              .getByRole('region', { name: 'Your connected account' })
              .scrollIntoViewIfNeeded();
            const account = page.getByRole('region', {
              name: 'Your connected account',
            });
            await account
              .getByText('This tool server uses the shared Station account.')
              .waitFor();
            const line = await account
              .getByText(status, { exact: typeof status === 'string' })
              .boundingBox();
            const scopes = await account
              .getByText('Scopes', { exact: true })
              .boundingBox();
            expect(scopes!.y - (line!.y + line!.height)).toBeGreaterThan(2);
            await submitScreenshot(name, status);
          }

          for (const [name, status] of [
            ['picker-disabled', 'No edit access'],
            ['picker-empty', /Create an agent in Customize/],
            ['picker-success', /Added · Asks first/],
            ['picker-failure', 'No answer yet'],
          ] as const) {
            await scene(name, detail);
            await button('Add to agent').click();
            if (name === 'picker-success' || name === 'picker-failure') {
              const picker = page.getByRole('dialog', {
                name: 'Give it to agents',
              });
              const analyst = picker.getByRole('checkbox', {
                name: 'Report analyst',
              });
              const submit = picker.getByRole('button', {
                name: 'Add to agents',
              });
              await analyst.check();
              await submit.click();
              if (name === 'picker-failure') {
                // A 503 leaves the outcome unknown. Keep the selection and
                // prevent a second submission while Station checks the result.
                await picker
                  .getByRole('status')
                  .getByText(status, { exact: true })
                  .waitFor();
                expect(await analyst.isChecked()).toBe(true);
                expect(await analyst.isDisabled()).toBe(true);
                expect(await submit.isDisabled()).toBe(true);
                await capture(name);
                continue;
              }
            }
            if (name === 'picker-disabled') {
              const disabled = page.getByText('No edit access', {
                exact: true,
              });
              expect(
                await disabled.evaluate((el) => el.closest('label')),
              ).toBeNull();
            }
            if (name === 'picker-success') {
              const row = page
                .getByRole('listitem')
                .filter({ hasText: 'Added · Asks first' });
              expect(
                await row.evaluate((el) => getComputedStyle(el).listStyleType),
              ).toBe('none');
            }
            await submitScreenshot(name, status);
          }

          for (const [name, status] of [
            ['add-empty', 'Try a different source'],
            ['add-error', "Couldn't load the tool server list"],
            ['add-blocked', 'Not available yet'],
          ] as const) {
            await scene(name, add);
            await submitScreenshot(name, status);
          }
          await scene('add-loading', add);
          await page.getByLabel('Loading the tool server list').waitFor();
          await capture('add-loading');
          await scene('add-local', add);
          await addDialog
            .getByRole('button', { name: 'Reports', exact: true })
            .click();
          const runs = addDialog.getByText('fixture-report-reader show', {
            exact: true,
          });
          expect(await runs.evaluate((el) => el.tagName)).toBe('CODE');
          await addDialog.getByText('Runs', { exact: true }).waitFor();
          await submitScreenshot(
            'add-local-catalogue',
            /This program runs on this computer/,
          );

          await scene('base', `${add}?from=own`);
          await pasteConfig(
            JSON.stringify({
              mcpServers: {
                reports: {
                  command: 'fixture-report-reader',
                  env: { REPORT_TOKEN: 'fixture-only-value' },
                },
                notes: { command: 'fixture-note-reader' },
              },
            }),
          );
          await page
            .getByRole('combobox', { name: 'Which one?' })
            .selectOption('reports');
          await submitScreenshot(
            'add-paste-cleaned',
            /Moved 1 secret to secure fields/,
          );
          for (const [name, config, message] of [
            [
              'add-refused-header',
              {
                url: 'https://reports.example.test/mcp',
                headers: { Authorization: 'fixture-value' },
              },
              /literal headers/,
            ],
            [
              'add-refused-args',
              {
                command: 'fixture-report-reader',
                args: ['-e', 'API_KEY=fixture-value'],
              },
              /Station can’t keep a secret in argument/,
            ],
            [
              'add-refused-url',
              { url: 'https://example.test/mcp?token=fixture-value' },
              /can’t keep credentials/,
            ],
          ] as const) {
            await scene('base', `${add}?from=own`);
            await pasteConfig(
              JSON.stringify({ mcpServers: { reports: config } }),
            );
            await submitScreenshot(name, message);
            const refusal = addDialog
              .getByRole('alert')
              .filter({ hasText: message });
            const configField = addDialog.getByRole('textbox', {
              name: 'Config',
            });
            const description = await configField.evaluate(
              (field) =>
                document.getElementById(
                  field.getAttribute('aria-describedby') ?? '',
                )?.textContent,
            );
            expect(description).toBe(await refusal.textContent());
            expect(
              await addDialog.getByLabel('Local program caution').count(),
            ).toBe(0);
          }
          await scene('add-save-failure', `${add}?from=own`);
          await button('Fill in a form').click();
          await page.getByLabel('Name', { exact: true }).fill('Reports');
          await page
            .getByLabel('Command', { exact: true })
            .fill('fixture-report-reader');
          await addDialog
            .getByText(/Arguments are saved as settings/)
            .waitFor();
          await capture('add-form-local');
          await button('Add and run a check').click();
          const failure = addDialog
            .getByRole('alert')
            .filter({ hasText: /Could not finish adding/ });
          await failure.waitFor({ state: 'visible' });
          const failureRect = await failure.boundingBox();
          const addAction = await button('Add and run a check').boundingBox();
          expect(failureRect!.y).toBeGreaterThanOrEqual(0);
          expect(failureRect!.y + failureRect!.height).toBeLessThan(
            addAction!.y,
          );
          expect(
            await addDialog.getByLabel('Name', { exact: true }).inputValue(),
          ).toBe('Reports');
          await capture('add-save-failure');

          await scene('base', `${add}?from=own`);
          await button('Fill in a form').click();
          await page
            .getByRole('combobox', { name: 'Where it runs' })
            .selectOption('streamable-http');
          await addDialog
            .getByText(
              'The address is saved with the tool server’s settings. Keep secrets out of it and use sign-in.',
            )
            .waitFor();
          await capture('add-form-web');
          await scene('base', `${add}?from=own`);
          await pasteConfig(
            JSON.stringify({
              mcpServers: { reports: { command: 'fixture-report-reader' } },
            }),
          );
          await button('Add and run a check').click();
          await addDialog
            .getByRole('button', { name: 'Turn on', exact: true })
            .click();
          await addDialog
            .getByRole('button', { name: 'Give it to agents' })
            .waitFor();
          await capture('add-connected');

          await scene('skills-empty', '/skills');
          await submitScreenshot('skills-empty', 'No skills yet');
          await scene('base', '/skills?filter=apps');
          await submitScreenshot(
            'skills-filter-no-match',
            'No skills match this filter',
          );
          await scene('base', '/skills');
          await button('New skill').click();
          await page.getByRole('menuitem', { name: 'Write one' }).waitFor();
          await capture('skills-new-menu');
          await scene('skills-detail', '/skills/release-check');
          await page.getByRole('region', { name: 'About' }).waitFor();
          await button('Source').click();
          const about = page.getByRole('region', { name: 'About' });
          const attached = about.getByRole('link', {
            name: 'Release reviewer',
          });
          expect(
            await attached.evaluate(
              (el) => getComputedStyle(el.closest('li')!).listStyleType,
            ),
          ).toBe('none');
          await capture('skills-source-added-readonly-unavailable-stats');
          await scene('browse-added', browse);
          await button(/^Write release notes/).click();
          await button('Open').waitFor();
          await capture('browse-added');
          await button('Remove').click();
          const remove = page.getByRole('alertdialog', { name: /Remove/ });
          await remove
            .getByRole('button', { name: 'Remove', exact: true })
            .waitFor({ state: 'visible' });
          await page.waitForFunction(() => {
            const panel = document.querySelector('[role="alertdialog"]');
            return (
              panel &&
              getComputedStyle(panel).opacity === '1' &&
              panel.getBoundingClientRect().height > 0
            );
          });
          await capture('browse-remove-confirmation');
          await scene('browse-preview-error', browse);
          await button(/^Write release notes/).click();
          await submitScreenshot(
            'browse-preview-unavailable',
            "Couldn't load the verified preview",
          );
          await scene('base', browse);
          await button('Sources…').click();
          const skillSources = page.getByRole('dialog', {
            name: 'Skill sources',
          });
          await skillSources.waitFor();
          expect(
            await skillSources
              .locator('.marketplaces__toolbar')
              .evaluate((el) => getComputedStyle(el).display),
          ).toBe('flex');
          await capture('browse-sources');
          await scene('base', toolList);
        }
      }
      expect(errors).toEqual([]);
    } catch (error) {
      throw new Error(`${String(error)}
${errors.join('\n')}
${await page.locator('body').textContent()}`);
    } finally {
      await browser.close();
    }
  },
  240_000,
);
