import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The Gallery's phone audit (`HIT_TARGET_AUDIT`, 44px under 600px wide) over
// the real Settings › Advanced › Computer access section. Only the Station
// reads are stubbed; the section, its Toggle and their styles are real.
const section = `
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { ComputerAccessSection } from './src-ui/src/views/settings/ComputerAccessSection';

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={client}>
      <ComputerAccessSection />
    </QueryClientProvider>
  );
`;

const status = {
  enabled: true,
  host: {
    platform: 'darwin',
    blockers: [],
    driver: {
      source: 'path',
      path: '/usr/local/bin/cua-driver',
      version: '0.79.3',
    },
    permissions: { accessibility: 'granted', screenRecording: 'granted' },
  },
  requests: [],
  bindings: [],
};

const computerReads: Plugin = {
  name: 'computer-access-reads',
  setup(build) {
    const modules: Record<string, string> = {
      '../../contexts/ApiBaseContext':
        "export const useApiBase = () => ({ apiBase: 'http://station.test' });",
      // Everything but the client is the real module.
      './computerAccessApi': `
        export {
          COMPUTER_BLOCKER_COPY, ComputerAccessApiError, computerAccessKeys,
          describeComputerFailure,
        } from ${JSON.stringify(resolve('src-ui/src/views/settings/computerAccessApi.ts'))};
        export const computerAccessApi = () => ({
          status: async () => (${JSON.stringify(status)}),
          setEnabled: async () => (${JSON.stringify(status)}),
        });
      `,
    };
    build.onResolve({ filter: /.*/ }, ({ path, importer }) => {
      if (
        /[/\\]settings[/\\]ComputerAccessSection\.tsx$/.test(importer) &&
        Object.hasOwn(modules, path)
      )
        return { path, namespace: 'computer-access-reads' };
    });
    build.onLoad(
      { filter: /.*/, namespace: 'computer-access-reads' },
      ({ path }) => ({
        contents: modules[path],
        loader: 'tsx',
        // The stub re-exports the real module, so it resolves from its folder.
        resolveDir: resolve('src-ui/src/views/settings'),
      }),
    );
  },
};

for (const width of [320, 390]) {
  test(`a ${width}px phone gives the Computer access switch a 44px target beside its state`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      section,
      [computerReads],
      { hasTouch: true, isMobile: true, viewport: { width, height: 844 } },
    );
    try {
      const base = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await base.evaluate((style) => document.head.prepend(style));
      const toggle = page.getByRole('switch', {
        name: 'Let agents ask to use a window',
      });
      await toggle.waitFor();
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        // The switch is measured, not skipped.
        expect(audit.count).toBeGreaterThanOrEqual(1);
        expect(audit.smallTargets).toEqual([]);
        expect(audit.overlaps).toEqual([]);
      }
      // The On word sits beside the switch on its line, not stacked under it.
      const track = (await toggle.boundingBox())!;
      const state = (await page
        .locator('.station-toggle__state')
        .boundingBox())!;
      expect(state.x).toBeGreaterThanOrEqual(track.x + track.width);
      expect(state.y).toBeLessThan(track.y + track.height);
      await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}
