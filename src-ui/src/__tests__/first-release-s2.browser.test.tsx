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
  window.fetch = async (input) => {
    const raw = typeof input === 'string' || input instanceof URL ? input : input.url;
    const path = new URL(String(raw), apiBase).pathname.replace(/^\\/api(?=\\/)/, '');
    if (path === '/agents') return Response.json({ success: true, data: [
      agent,
      { slug: 'analyst', name: 'Report analyst', engineId: 'station', toolsConfig: { mcpServers: [] } },
    ] });
    if (path === '/tool-library/access') return Response.json({ success: true, data: {
      principalId: 'fixture-operator', name: 'Fixture operator',
      station: { name: 'Fixture Station', operator: true, canInstallTools: true },
      projects: [],
    } });
    if (path === '/outside-agent/clients') return Response.json({
      resource: apiBase + '/mcp',
      pending: [],
      grants: [],
    });
    if (path === '/integrations') return Response.json({ success: true, data: [builtIn, report] });
    if (path === '/integrations/reports') return Response.json({ success: true, data: report });
    if (path === '/registry/integrations') return Response.json({ success: true, data: [catalogueServer] });
    if (path === '/registry/integrations/review') return Response.json({ success: true, data: {
      execution: { transport: remote.transport, endpoint: remote.endpoint },
      revision: 'fixture-revision',
    } });
    if (path === '/registry/integrations/install-reviewed' ||
        path === '/integrations/reference-library' ||
        path === '/integrations/reference-library/reconnect')
      return Response.json({ success: true, data: remote });
    if (path === '/secret-bindings/integrations/reference-library')
      return Response.json({ success: true, data: {
        integrationId: remote.id, secretEnvBindingIds: {},
      } });

    if (path === '/registry/skills') return Response.json({ success: true, data: [published] });
    if (path.endsWith('/content')) return Response.json({ success: true, data: {
      markdown: '## Draft the notes\\n\\nList the changes readers need to know.',
      digest: 'e'.repeat(64),
    } });
    if (path === '/system/skills' || path === '/skills') return Response.json({ success: true, data: [skill] });
    if (path === '/skills/release-check') return Response.json({ success: true, data: skill });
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
  window.mount = () => {
    navigationStore.navigate('/customize/tools');
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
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
            });
        };
        const open = (path: string) =>
          page.evaluate(
            (address) => Reflect.get(window, 'openFixture')(address),
            path,
          );
        await open('/customize/tools');
        await page.getByRole('button', { name: /^Reports/ }).waitFor();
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
        const listing = page.getByRole('button', { name: 'Reference Library' });
        await listing.waitFor();
        await capture('add-tool-server-list');
        await listing.click();
        await page.getByRole('heading', { name: 'About' }).waitFor();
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
        await page
          .getByRole('textbox', { name: 'MCP configuration' })
          .waitFor();
        await capture('add-tool-server-own');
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
        await capture('browse-skills');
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
  60_000,
);
