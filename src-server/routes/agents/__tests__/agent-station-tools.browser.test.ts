/**
 * #6067: Station tools in the Agent editor's tool-server list, in a real
 * Chromium with the app's own stylesheet.
 *
 * The production Tools tab is mounted over the production SDK read. Its
 * requests are answered here by the server's own read
 * (`readAgentStationTools`, over the real session resolver), so what the row
 * shows is what a Station would say for the form as it stands, and a choice
 * made in the dialog comes back as the resolver's tool list and guidance.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from '../../../../src-ui/src/__tests__/scroll-browser-fixture.js';
import { resolveCssImports } from '../../../../tests/helpers/css-cascade-fixture.js';
import { builtinStationControlServerPath } from '../../../runtime/bootstrap/station-control-runtime-env.js';
import {
  agentStationToolsRouteDeps,
  readAgentStationTools,
} from '../agent-station-tools.js';

const ROOT = resolve(import.meta.dirname, '../../../..');
const OUT = resolve(ROOT, '.kontourai/agent-station-tools');
const INSTANCE = 'fbc78c48-db21-4e98-a741-f36926372e75';
const ID = 'station-orchestration';

/** Replaces named exports of one module and keeps the rest of it. */
function override(filter: RegExp, exports: string): Plugin {
  return {
    name: `override-${filter.source}`,
    setup(builder) {
      builder.onResolve({ filter }, async (args) => {
        if (args.pluginData?.real) return;
        const real = await builder.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { real: true },
        });
        return { path: real.path, namespace: `override-${filter.source}` };
      });
      builder.onLoad(
        { filter: /.*/, namespace: `override-${filter.source}` },
        (args) => ({
          contents: `export * from ${JSON.stringify(args.path)}; ${exports}`,
          loader: 'tsx',
          resolveDir: dirname(args.path),
        }),
      );
    },
  };
}

// The app's request scope, config and integration list need its startup;
// everything the Tools tab itself owns is production code.
const plugins = [
  override(
    /ApiBaseContext$/,
    `export const useApiBase = () => ({ apiBase: 'http://station.test' });
     export const useHostRequestAuthorityScope = () => undefined;`,
  ),
  override(/ConfigContext$/, 'export const useConfig = () => null;'),
  override(
    /^@kontourai\/station-sdk$/,
    'export const useIntegrationsQuery = () => ({ data: [] });',
  ),
];

const fixture = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {AgentEditorToolsTab} from './src-ui/src/views/agent-editor/AgentEditorToolsTab';
import {buildAgentPayload, formFromAgent} from './src-ui/src/views/agent-editor/agentsViewUtils';
import './src-ui/src/views/agent-editor/AgentPage.css';
const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
function App() {
  const [form, setForm] = useState(() => formFromAgent(window.agent));
  return (
    <main className="page-measure" style={{padding: 16}}>
      <AgentEditorToolsTab form={form} setForm={setForm} locked={false}
        engineId="claude" engineName="Claude Code" />
      <output id="saved" hidden>{JSON.stringify(buildAgentPayload(form).tools ?? null)}</output>
    </main>
  );
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={client}><NavigationProvider><App /></NavigationProvider></QueryClientProvider>);
`;

const stationControl = async (id: string): Promise<ToolDef | null> =>
  id === 'station-control'
    ? ({
        id,
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
      } as ToolDef)
    : null;

/** One Agent on one Station, answering the tab's reads as a server would. */
async function mount(
  viewport: { width: number; height: number },
  stored: AgentSpec['tools'] = {
    mcpServers: ['docs'],
    mcpServerInstances: { docs: INSTANCE },
  },
  initial: { held?: boolean } = {},
) {
  const station = { on: true, failing: false, held: false, ...initial };
  let release: () => void = () => {};
  const deps = agentStationToolsRouteDeps({
    enabled: () => station.on,
    hosted: () => false,
    loadAgent: async () =>
      ({
        name: 'Claude Code',
        prompt: '',
        tools: structuredClone(stored),
        execution: { agentConnectionId: 'claude' },
      }) as AgentSpec,
    engineIdentities: async () => [
      { id: 'claude', engineId: 'claude', type: 'claude' },
    ],
    resolveToolServer: stationControl,
  });
  const reads: URL[] = [];
  const started = await scrollBrowserFixture(
    fixture,
    plugins,
    {
      viewport,
      hasTouch: viewport.width < 600,
      isMobile: viewport.width < 600,
    },
    async (page) => {
      // Browser-side code is passed as text: this file is checked with
      // the server's types, which have no DOM.
      await page.addInitScript(
        `window.agent = ${JSON.stringify({
          slug: 'claude',
          name: 'Claude Code',
          toolsConfig: stored,
          execution: { agentConnectionId: 'claude' },
        })};`,
      );
      await page.route('http://station.test/api/tool-library/**', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: {
              sources: [
                {
                  id: 'docs',
                  instanceId: INSTANCE,
                  kind: 'integration',
                  name: 'Docs',
                  from: 'Connected account',
                  installed: true,
                  enabled: true,
                  permitted: true,
                  operatorOnly: false,
                  tools: [{ name: 'find', title: 'Find a document' }],
                },
              ],
              operator: true,
              canManageAgents: true,
              canManagePolicy: true,
              policy: { mode: 'all', sources: [], revision: 1 },
            },
          },
        }),
      );
      await page.route(
        'http://station.test/agents/*/station-tools*',
        async (route) => {
          const url = new URL(route.request().url());
          reads.push(url);
          if (station.held)
            await new Promise<void>((resolveHeld) => {
              release = resolveHeld;
            });
          if (station.failing)
            return route.fulfill({
              status: 500,
              json: { success: false, error: 'Station is restarting.' },
            });
          const view = await readAgentStationTools(
            deps,
            'claude',
            url.searchParams,
          );
          return route.fulfill({ json: { success: true, data: view } });
        },
      );
    },
  );
  await started.page.addStyleTag({
    content:
      resolveCssImports(
        resolve(ROOT, 'src-ui/src/components/control-surfaces.css'),
      ) + resolveCssImports(resolve(ROOT, 'src-ui/src/index.css')),
  });
  await started.page.evaluate('document.fonts.ready');
  // A missing element fails its own step, not the whole test's clock.
  started.page.setDefaultTimeout(5_000);
  return { ...started, station, reads, release: () => release(), deps };
}

const saved = (page: Page) =>
  page
    .locator('#saved')
    .textContent()
    .then((text) => JSON.parse(text ?? 'null'));
const row = (page: Page, name: string) =>
  page.locator('.page-row').filter({
    has: page.locator('.page-row__label', { hasText: name }),
  });

async function shoot(page: Page, name: string, fullPage = true) {
  mkdirSync(OUT, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(
      `document.documentElement.setAttribute('data-theme', '${theme}')`,
    );
    // An opening dialog or a theme change is still moving; wait it out. A
    // skeleton's shimmer never finishes, so endless animations are skipped.
    await page.evaluate(
      `Promise.all(document.getAnimations()
        .filter((animation) =>
          animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished))`,
    );
    await page.screenshot({
      path: `${OUT}/${name}-${page.viewportSize()!.width}-${theme}.png`,
      fullPage,
    });
  }
}

const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

test.each(SIZES)(
  'Station tools is an ordinary row, chosen, removed and added back like any server ($width px)',
  async (viewport) => {
    const { browser, page, errors, reads, deps } = await mount(viewport);
    try {
      const stationRow = row(page, 'Station tools');
      await stationRow.waitFor();
      // Attached by default, with a quiet tag and the Station's own status.
      await expect
        .poll(() => stationRow.locator('.tag').textContent())
        .toBe('Added by Station');
      expect(await stationRow.locator('.page-row__status').textContent()).toBe(
        'On · 11 tools',
      );
      // The same row and the same two actions the server beside it has.
      const docsRow = row(page, 'Docs');
      for (const each of [stationRow, docsRow]) {
        expect(
          await each.getByRole('button', { name: 'Choose tools' }).count(),
        ).toBe(1);
        expect(
          await each.getByRole('button', { name: /^Remove / }).count(),
        ).toBe(1);
      }
      expect(await saved(page)).not.toHaveProperty('stationDefaults');
      await shoot(page, 'row');

      // Details: how it is delivered, who gets it, and the exact guidance.
      await stationRow.getByRole('button', { name: 'Details' }).click();
      const detail = stationRow.locator('.agent-page__station-detail');
      expect(await detail.textContent()).toContain(
        'Station runs these tools itself for Claude Code',
      );
      expect(await detail.textContent()).toContain(
        'Chats another agent starts or delegates do not get these tools.',
      );
      expect(await detail.textContent()).toContain(
        'Tools that manage agents, connections, Projects and plugins are not part of it.',
      );
      await stationRow
        .getByRole('button', { name: 'What Station tells the agent' })
        .click();
      const guidance = stationRow.locator('.agent-page__station-guidance pre');
      const whole = await readAgentStationTools(
        deps,
        'claude',
        new URLSearchParams(),
      );
      expect(await guidance.textContent()).toBe(whole?.guidance?.text);
      expect(whole?.guidance?.text).toContain('`list_delegation_targets`');
      expect(
        await stationRow.locator('.agent-page__station-guidance').textContent(),
      ).toContain(
        `${new Intl.NumberFormat('en').format(whole!.guidance!.bytes)} bytes.`,
      );
      await shoot(page, 'details');

      // Choose tools: the ordinary dialog, limited to the set, with a line each.
      await stationRow.getByRole('button', { name: 'Choose tools' }).click();
      const dialog = page.getByRole('dialog', { name: 'Choose tools' });
      await dialog.waitFor();
      const tools = dialog.locator('.page-row');
      expect(await tools.count()).toBe(11);
      expect(await tools.first().textContent()).toContain('list_conversations');
      expect(await tools.first().textContent()).toContain(
        'List visible chat titles and access, optionally by agent.',
      );
      expect(
        await row(page, 'delegate_task')
          .locator('.page-row__control')
          .textContent(),
      ).toBe('Asks first outside this chat’s Project.');
      await shoot(page, 'choose-tools', false);
      await dialog.getByRole('checkbox', { name: 'Use every tool' }).click();
      for (const name of ['read_conversation', 'delegate_task', 'get_task'])
        await dialog.getByRole('checkbox', { name }).click();
      await dialog.getByRole('button', { name: 'Done' }).click();

      // Saved as any server's selection: three entries, and no list entry
      // for the server itself.
      const draft = await saved(page);
      expect(draft.available).toEqual([
        'docs_*',
        `${ID}_read_conversation`,
        `${ID}_delegate_task`,
        `${ID}_get_task`,
      ]);
      expect(draft.mcpServers).toEqual(['docs']);
      await expect
        .poll(() => stationRow.locator('.page-row__status').textContent())
        .toBe('On · 3 tools');
      // The guidance follows the selection before any save.
      await expect
        .poll(() => guidance.textContent())
        .not.toContain('`list_delegation_targets`');
      expect(await guidance.textContent()).toContain('`delegate_task`');
      expect(
        JSON.parse(reads.at(-1)!.searchParams.get('draft')!).available,
      ).toEqual(draft.available.slice(1));
      await shoot(page, 'three-tools');

      // Remove, then add back through the ordinary picker.
      await stationRow
        .getByRole('button', { name: 'Remove Station tools' })
        .click();
      await expect.poll(() => stationRow.count()).toBe(0);
      const removed = await saved(page);
      expect(removed.stationDefaults).toBe(false);
      expect(removed.available).toEqual(['docs_*']);
      expect(await docsRow.count()).toBe(1);
      await shoot(page, 'removed');

      if (viewport.width > 600) {
        await page.getByRole('button', { name: 'Add tool server' }).click();
        const picker = page.getByRole('dialog', { name: 'Add tool server' });
        await picker.getByRole('button', { name: 'Station tools' }).click();
        await stationRow.waitFor();
        const added = await saved(page);
        expect(added.stationDefaults).toBe(true);
        expect(added.available).toEqual(['docs_*', `${ID}_*`]);
        expect(added.mcpServers).toEqual(['docs']);
        // Added by the person now, so the tag is gone.
        await expect
          .poll(() => stationRow.locator('.page-row__status').textContent())
          .toBe('On · 11 tools');
        expect(await stationRow.locator('.tag').count()).toBe(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each(SIZES)(
  'with the Station-wide switch off the row stays, Off, with the reason and the way to turn it on ($width px)',
  async (viewport) => {
    const { browser, page, errors, station } = await mount(viewport);
    try {
      const stationRow = row(page, 'Station tools');
      await stationRow.waitFor();
      station.on = false;
      // Focus returning to the window refreshes the answer, as a visit to
      // Settings and back does.
      await page.evaluate(
        "window.dispatchEvent(new Event('visibilitychange'))",
      );
      await expect
        .poll(() => stationRow.locator('.page-row__status').textContent())
        .toBe('Off');
      expect(
        await stationRow.locator('.page-row__description').textContent(),
      ).toBe(
        'Station tools in chats is off for this Station. Open Feature previews',
      );
      expect(
        await stationRow
          .getByRole('link', { name: 'Open Feature previews' })
          .getAttribute('href'),
      ).toBe('/settings?view=feature-previews&highlight=feature-previews');
      // Still the person's to choose and remove.
      expect(
        await stationRow
          .getByRole('button', { name: 'Choose tools' })
          .isEnabled(),
      ).toBe(true);
      await stationRow.getByRole('button', { name: 'Details' }).click();
      await stationRow
        .getByRole('button', { name: 'What Station tells the agent' })
        .click();
      expect(
        await stationRow.locator('.agent-page__station-guidance').textContent(),
      ).toBe('Nothing, while these tools are unavailable.');
      await shoot(page, 'switch-off');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('loading, a failed read with Retry, and an Agent with no tools chosen each say so', async () => {
  const { browser, page, errors, station, release } = await mount(
    { width: 390, height: 844 },
    { mcpServers: ['docs'], available: ['docs_*'] },
    { held: true },
  );
  try {
    // Loading: a labelled skeleton, not an empty list.
    await page.getByLabel('Loading Station tools').waitFor();
    await shoot(page, 'loading');

    // Failed: the reason is not guessed, and Retry reads again.
    station.failing = true;
    station.held = false;
    release();
    await page.getByText("Couldn't load Station tools").waitFor();
    expect(await row(page, 'Station tools').count()).toBe(0);
    await shoot(page, 'failed');
    station.failing = false;
    await page.getByRole('button', { name: 'Retry' }).click();

    // A tool list narrowed before Station tools existed names none of them.
    const stationRow = row(page, 'Station tools');
    await stationRow.waitFor();
    expect(await stationRow.locator('.page-row__status').textContent()).toBe(
      'No tools',
    );
    expect(
      await stationRow.locator('.page-row__description').textContent(),
    ).toBe('No tools chosen.');
    expect(await page.getByText("Couldn't load Station tools").count()).toBe(0);
    await shoot(page, 'no-tools');

    // Phone: every action is a 44px target, and nothing spills sideways.
    for (const name of ['Choose tools', 'Remove Station tools', 'Details']) {
      const box = await stationRow.getByRole('button', { name }).boundingBox();
      expect(box!.height, name).toBeGreaterThanOrEqual(44);
    }
    expect(
      await page.evaluate(
        'document.documentElement.scrollWidth <= window.innerWidth',
      ),
    ).toBe(true);
    // Keyboard: the folded detail's toggle takes focus and shows it.
    await stationRow
      .getByRole('button', { name: 'Remove Station tools' })
      .focus();
    await page.keyboard.press('Tab');
    const focused = await page.evaluate<{
      text: string | null;
      expanded: string | null;
      outline: string;
      width: number;
    }>(`(() => {
      const active = document.activeElement;
      const style = getComputedStyle(active);
      return {
        text: active.textContent,
        expanded: active.getAttribute('aria-expanded'),
        outline: style.outlineStyle,
        width: parseFloat(style.outlineWidth),
      };
    })()`);
    expect(focused).toMatchObject({ text: 'Details', expanded: 'false' });
    expect(focused.outline).not.toBe('none');
    expect(focused.width).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await stationRow.locator('.agent-page__station-detail').waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
