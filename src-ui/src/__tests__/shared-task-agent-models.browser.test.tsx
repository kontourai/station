import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const authority: Plugin = {
  name: 'operator-scope',
  setup(build) {
    build.onResolve({ filter: /contexts\/ApiBaseContext$/ }, () => ({
      path: 'operator',
      namespace: 'scope',
    }));
    build.onLoad({ filter: /.*/, namespace: 'scope' }, () => ({
      contents: `export const useHostRequestAuthorityScope = () => window.scope;`,
    }));
  },
};
const fixture = `
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
import { DialogHistoryHostBoundary } from './src-ui/src/components/DialogHistoryHost';
import { PageSection } from './src-ui/src/components/PageSection';
import { SharedTaskAgentSetup } from './src-ui/src/views/project-settings/SharedTaskAgentSetup';
import './src-ui/src/views/page-layout.css';
import './src-ui/src/views/ProjectSettingsView.css';
window.scope = { apiBase: location.origin, authorityKey: 'operator', isCurrent: () => true };
_setApiBase(location.origin);
setClientCredentialResolver(() => ({ origin: location.origin, requestAuthority: window.scope }));
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={client}><NavigationProvider><DialogHistoryHostBoundary>
    <div className="project-settings__body"><div className="project-settings__panel">
      <PageSection title="Agents" className="project-settings__section">
        <SharedTaskAgentSetup project={{ name: 'Scout', slug: 'scout', id: 'project' }} />
      </PageSection>
    </div></div>
  </DialogHistoryHostBoundary></NavigationProvider></QueryClientProvider>
);
`;

test.each([390, 1440])(
  'shared models at %ipx keep exact IDs readable, choices reachable and turn-off deliberate',
  async (width) => {
    const touch = width === 390;
    const longTag = `studio/${'a'.repeat(105)}:local`;
    const agent = {
      slug: 'helper',
      project: 'scout',
      name: 'Task helper for Scout',
      definitionFingerprint: `sha256:${'a'.repeat(64)}`,
      audience: {
        version: 'station.agent-audience/v1',
        kind: 'project-permission',
        permission: 'execute',
      },
      execution: {
        modelConnectionId: 'studio',
        modelId: 'tiny:1b',
        sharedTurns: {
          version: 'station.agent-shared-turns/v1',
          mode: 'model-only',
          allowedModelIds: ['tiny:1b', longTag],
        },
      },
    };
    const data: Record<string, unknown> = {
      '/api/agents': [agent],
      '/api/tool-library/access': {
        principalId: 'operator',
        station: { operator: true },
        projects: [
          {
            role: 'operator',
            canManageAgents: true,
            id: 'project',
            slug: 'scout',
          },
        ],
      },
      '/api/feature-previews': [{ id: 'shared-task-agents', enabled: true }],
      '/api/connections/models': [
        {
          id: 'studio',
          name: 'Studio',
          kind: 'model',
          enabled: true,
          capabilities: ['llm'],
          type: 'ollama',
          config: {
            modelOptions: ['tiny:1b', 'writer:7b'].map((id) => ({
              id,
              originalId: id,
              sizeBytes: 1024,
            })),
          },
        },
      ],
    };
    const writes: unknown[] = [];
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [authority],
      {
        viewport: { width, height: 844 },
        isMobile: touch,
        hasTouch: touch,
        reducedMotion: 'reduce',
      },
      async (target) => {
        await target.route('http://station.test/api/**', (route) =>
          route.fulfill({
            json: {
              success: true,
              data: data[new URL(route.request().url()).pathname],
            },
          }),
        );
        await target.route('http://station.test/agents/helper', (route) => {
          const body = route.request().postDataJSON();
          writes.push(body.editorSave.sharedTaskModels.allowedModelIds);
          const { sharedTurns, ...execution } = agent.execution;
          const updated = { ...agent, execution };
          data['/api/agents'] = [updated];
          return route.fulfill({ json: { success: true, data: updated } });
        });
      },
    );
    try {
      const styles = await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      await styles.evaluate((element) => document.head.prepend(element));
      const manage = page.getByRole('button', { name: 'Manage models' });
      await manage.waitFor();
      expect(await page.getByText('Check setup').count()).toBe(0);
      if (touch) await manage.tap();
      else await manage.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Shared Task models' });
      const other = dialog.getByRole('checkbox', { name: 'writer:7b' });
      const unavailable = dialog.getByRole('checkbox', { name: longTag });
      const save = dialog.getByRole('button', { name: 'Save', exact: true });
      await other.waitFor();
      expect(await save.isEnabled()).toBe(false);
      if (touch) await unavailable.tap();
      else await unavailable.press('Space');
      if (touch) await other.tap();
      else await other.press('Space');
      expect(await other.isChecked()).toBe(true);
      expect(await save.isEnabled()).toBe(true);
      for (const theme of ['light', 'dark']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
        }, theme);
        expect(
          await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
        const box = (await other.boundingBox())!;
        const bounds = (await dialog.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThan(bounds.x + bounds.width / 2);
        const placement = await save.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          const footer = button.closest('.station-dialog__footer')!;
          const padding = Number.parseFloat(
            getComputedStyle(footer).paddingRight,
          );
          return {
            height: rect.height,
            endGap: footer.getBoundingClientRect().right - padding - rect.right,
          };
        });
        expect(placement.height).toBeGreaterThanOrEqual(touch ? 44 : 32);
        expect(Math.abs(placement.endGap)).toBeLessThanOrEqual(1);
        expect(
          await dialog
            .getByText(longTag)
            .evaluate((node) => node.getBoundingClientRect().right),
        ).toBeLessThan(box.x);
        if (!touch)
          expect(
            await other.evaluate((node) => node.matches(':focus-visible')),
          ).toBe(true);
        const out = process.env.STATION_SHARED_MODELS_SCREENSHOTS;
        if (out) {
          mkdirSync(out, { recursive: true });
          await page.screenshot({ path: `${out}/${width}-${theme}.png` });
        }
      }
      await dialog.getByRole('button', { name: 'Turn off…' }).click();
      const prompt = page.getByRole('alertdialog');
      await prompt.waitFor();
      expect(writes).toEqual([]);
      await prompt
        .getByRole('button', { name: 'Turn off', exact: true })
        .click();
      const setup = page.getByRole('button', { name: 'Set up' });
      await setup.waitFor();
      expect((await setup.boundingBox())!.height).toBeGreaterThanOrEqual(
        touch ? 44 : 32,
      );
      await page.getByText('Shared requests off').waitFor();
      await page.getByRole('link', { name: agent.name }).waitFor();
      for (const theme of ['dark', 'light']) {
        await page.evaluate(
          (theme) => (document.documentElement.dataset.theme = theme),
          theme,
        );
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        const out = process.env.STATION_SHARED_MODELS_SCREENSHOTS;
        if (out)
          await page.screenshot({ path: `${out}/off-${width}-${theme}.png` });
      }
      if (touch) await setup.tap();
      else await setup.press('Enter');
      const name = page.getByLabel('Agent name');
      await name.waitFor();
      expect(await name.inputValue()).toBe('Task helper for Scout 2');
      expect(writes).toEqual([null]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  45_000,
);
