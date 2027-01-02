import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  loadStationFonts,
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

test.each([320, 1440])(
  'Check now probes this device and drops success on an identity mismatch at %ipx',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      `
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ConnectionStore, ConnectionsProvider } from '@kontourai/station-connect';
    import { StationRoutesSection } from './src-ui/src/views/settings/StationRoutesSection';
    import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
    import { deviceSettingsStore } from './src-ui/src/lib/device-settings-store';
    const store = new ConnectionStore();
    const lan = 'http://192.168.50.16:3774';
    const vpn = 'https://example.tailnet.ts.net';
    const handshake = {
      schemaVersion: 1, environmentId: 'home',
      authentication: {scheme: 'bearer', protocolVersion: 1},
      transports: {http:1,sse:1,websocket:1},
      compatibility: {serverVersion:'0.4.1',protocolVersion:1,minClientProtocol:1},
    };
    const home = store.reconcileHandshake(store.add('Home', lan).id, handshake);
    store.setActive(home.id);
    store.addRoute(home.id, vpn);
    deviceSettingsStore.set('developerToolsEnabled', true);
    deviceSettingsStore.set('experimentalStationRoutesEnabled', true);
    document.documentElement.dataset.theme = ${width} === 320 ? 'dark' : 'light';
    window.identities = [];
    window.fetch = async (input) => {
      const url = new URL(input.url || input, location.href);
      if (url.pathname === '/.well-known/station/v1') {
        if (url.origin === lan && window.offsite) throw new Error('LAN unavailable');
        return Response.json({...handshake,environmentId: window.mismatch ? 'other' : 'home'});
      }
      if (url.pathname === '/api/system/identity') {
        window.identities.push(url.origin);
        return Response.json({bootId: 'boot'});
      }
      if (url.pathname.endsWith('/routes')) return Response.json({environmentId:'home',routes:[]});
      return Response.json([]);
    };
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <NavigationProvider>
          <ConnectionsProvider store={store} defaultUrl={lan}>
            <StationRoutesSection/>
          </ConnectionsProvider>
        </NavigationProvider>
      </QueryClientProvider>
    );
  `,
      [],
      {
        viewport: { width, height: 844 },
        hasTouch: width === 320,
        isMobile: width === 320,
      },
      serveStationFonts,
    );
    try {
      page.setDefaultTimeout(4000);
      const style = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await style.evaluate((el) => document.head.prepend(el));
      await loadStationFonts(page);
      const check = page.getByRole('button', { name: 'Check now' });
      const checkTime = (route: string) =>
        page
          .getByRole('listitem')
          .filter({ hasText: route })
          .getByTitle(/^Checked /);
      await checkTime('Local network').waitFor();
      await page.getByText('Remote access is unconfirmed.').waitFor();
      const checkPosition = await check.boundingBox();
      expect(checkPosition).not.toBeNull();
      await page.evaluate(() => Reflect.set(window, 'offsite', true));
      if (width === 320) {
        expect((await check.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await check.tap();
      } else {
        await check.focus();
        await page.keyboard.press('Enter');
      }
      await checkTime('Tailscale HTTPS').waitFor();
      expect(await checkTime('Local network').count()).toBe(0);
      expect(
        await page
          .locator('.station-routes')
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.mouse.move(1, 1);
      if (process.env.STATION_GUIDE_SCREENSHOTS)
        await page.screenshot({
          path: resolve(
            process.env.STATION_GUIDE_SCREENSHOTS,
            `routes-${width}.png`,
          ),
          animations: 'disabled',
        });
      const identities = () =>
        page.evaluate(() => Reflect.get(window, 'identities'));
      const before = await identities();
      expect(before).toContain('http://192.168.50.16:3774');
      expect(before.at(-1)).toBe('https://example.tailnet.ts.net');
      await page.evaluate(() => Reflect.set(window, 'mismatch', true));
      await check.click();
      await page
        .getByText(/different Station/)
        .first()
        .waitFor();
      expect(await page.getByTitle(/^Checked /).count()).toBe(0);
      expect(await page.getByText('In use').count()).toBe(0);
      expect(await identities()).toEqual(before);
      expect(await check.boundingBox()).toMatchObject({
        x: checkPosition!.x,
        y: checkPosition!.y,
      });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
