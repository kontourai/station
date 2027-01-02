import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// A cold route must supply its own row styles. Keep the real PageRow, links
// and router, without loading any unrelated page that could bring them in.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import { StationOverview } from './src-ui/src/views/station/StationOverview';
  import './src-ui/src/views/station/station.css';

  createRoot(document.getElementById('root')).render(
    <NavigationProvider>
      <StationOverview phone renaming={false} onRenameDone={() => {}} onOpenUpdates={() => {}} />
    </NavigationProvider>
  );
`;

const stationData: Plugin = {
  name: 'station-overview-data',
  setup(build) {
    const modules: Record<string, string> = {
      './useStationData': `
        export { deviceScopeLabel } from './useStationData';
        export const useDevicesWithAccess = () => ({devices: []});
        export const useStationCounts = () => ({devices: 0, people: 1, otherStations: 2, saved: 1});
      `,
      './useThisDevice': 'export const useThisDeviceId = () => null;',
      '../../hooks/useActiveStationName':
        "export const useThisStationName = () => 'Studio';",
      '../../hooks/useSurfaceVisibilityFlags':
        'export const useSurfaceVisibilityFlags = () => new Set();',
      // One Station: no Fleet row, as before the preview retired.
      '../../hooks/useSecondStation':
        'export const useFleetVisible = () => false;',
      '../settings/StationNameControl':
        'export const StationNameControl = () => null;',
      './PendingAccessRequests':
        'export const PendingAccessRequests = () => null;',
      './StationDetails': 'export const StationDetails = () => null;',
    };
    build.onResolve({ filter: /.*/ }, ({ path, importer }) => {
      if (
        /[/\\]station[/\\]Station(Overview|Nav)\.tsx$/.test(importer) &&
        Object.hasOwn(modules, path)
      )
        return { path, namespace: 'station-data' };
    });
    build.onLoad({ filter: /.*/, namespace: 'station-data' }, ({ path }) => ({
      contents: modules[path],
      resolveDir: resolve('src-ui/src/views/station'),
    }));
  },
};

test('a cold Station overview opens each section from the far edge of its phone row', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [stationData],
    { hasTouch: true },
  );
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const links = [
      ['Devices with access', '/station/devices'],
      ['People', '/station/people'],
      ['Other Stations', '/station/other-stations'],
      ['Stations you can open', '/station/saved'],
    ] as const;
    await page.getByRole('link', { name: 'Devices with access' }).waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
      expect(audit.small).toEqual([]);
      expect(audit.overlaps).toEqual([]);
      for (const [name, path] of links) {
        const link = page.getByRole('link', { name, exact: true });
        const row = page.locator('.page-row').filter({ has: link });
        const { width, height } = (await row.boundingBox())!;
        expect(height).toBeGreaterThanOrEqual(44);
        await row.tap({ position: { x: width - 8, y: height - 8 } });
        await page.waitForURL((url) => url.pathname === path, {
          timeout: 3000,
        });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
