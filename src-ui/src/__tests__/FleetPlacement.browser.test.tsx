import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FleetPlacementRequest } from '@kontourai/station-contracts/contribution';
import { expect as expectBrowser } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const intent: Omit<FleetPlacementRequest, 'destinations'> = {
  projectSlug: 'client',
  localProjectId: 'local-project',
  portableProjectId: 'prj_client',
  resourceId: 'git.example/acme/customer-delivery-and-reporting-web-client',
  agentId: 'worker',
};
const preferred =
  'Studio-Arm64-Monorepo-ContinuousIntegrationWorkerForCustomerDelivery';
const destinations = [
  { environmentId: 'studio', updatedAt: 42 },
  { environmentId: 'lab', updatedAt: 65 },
];

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {_setApiBase} from '@kontourai/station-sdk';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import {FleetPlacement} from './src-ui/src/components/chat-dock/FleetPlacement';
  import {Dialog} from './src-ui/src/components/Dialog';
  const root=createRoot(document.getElementById('root'));
  const scope={apiBase:window.location.origin,authorityKey:'studio-owner',isCurrent:()=>true};
  _setApiBase(scope.apiBase);
  setClientCredentialResolver(()=>({origin:window.location.origin,requestAuthority:scope}));
  const [studio,lab]=${JSON.stringify(destinations)};
  const operate='orchestration:read orchestration:operate';
  const peers=[
    {...studio,label:${JSON.stringify(preferred)},apiBase:'https://studio-build-station.tailnet.example.com:4112',scope:operate},
    {...lab,label:'Lab mini',apiBase:'https://lab.local',scope:operate},
    {environmentId:'shared',updatedAt:75,label:'Shared office',apiBase:'https://shared.office.example.com',scope:'orchestration:read'},
  ];
  const intent=${JSON.stringify(intent)};
  window.choices=[];
  window.submits=0;
  root.render(<QueryClientProvider client={new QueryClient()}>
    <Dialog title="Delegate a task" subtitle="Start resumable work for Client." size="lg" closeLabel="Close delegation" onClose={()=>{}}>
      <form onSubmit={(event)=>{event.preventDefault();window.submits++;}}>
        <div className="delegation-launcher__body">
          <FleetPlacement scope={scope} peers={peers} intent={intent} resourceName={intent.resourceId} onChoose={input=>window.choices.push(input)} />
        </div>
      </form>
    </Dialog>
  </QueryClientProvider>);
`;

test('owner compares only checked Stations, reads long names and chooses one without submitting the task', async () => {
  const requests: unknown[] = [];
  let paused = false;
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    {},
    async (page) => {
      await page.route('http://station.test/api/**', async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const success = (data: unknown) =>
          route.fulfill({ json: { success: true, data } });
        if (
          path === '/api/project-contributions/offer' &&
          request.method() === 'GET'
        )
          return success({ canManage: true });
        if (
          path !== '/api/project-contributions/placement' ||
          request.method() !== 'POST'
        )
          return route.abort();
        requests.push(request.postDataJSON());
        const checkedAt = Date.now();
        const capacity = {
          maxConcurrent: 4,
          draining: false,
          active: 1,
          available: 3,
          unresolved: 0,
          revision: 1,
          observedAt: checkedAt,
        };
        return success({
          checkedAt,
          recommendedId: paused ? null : 'studio',
          candidates: [
            {
              environmentId: 'studio',
              outcome: paused ? 'draining' : 'available',
              capacity: paused
                ? { ...capacity, draining: true, available: 0 }
                : capacity,
            },
            {
              environmentId: 'lab',
              outcome: 'full',
              capacity: { ...capacity, active: 4, available: 0 },
            },
          ],
        });
      });
    },
  );
  try {
    const artifacts = resolve('.surface/fleet-placement');
    await mkdir(artifacts, { recursive: true });
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    const disclosure = button('Find an available Station');
    await disclosure.click();
    await expectBrowser(disclosure).toHaveAttribute('aria-expanded', 'true');
    const compare = button('Check availability');
    await expectBrowser(compare).toBeDisabled();
    const first = page.getByRole('checkbox', { name: /Studio-Arm64/ });
    const second = page.getByRole('checkbox', { name: /Lab mini/ });
    await expectBrowser(
      page.getByRole('checkbox', { name: /Shared office/ }),
    ).toBeDisabled();
    await page.keyboard.press('Tab');
    await expectBrowser(first).toBeFocused();
    await expectBrowser(first).toHaveCSS('appearance', 'none');
    const mark = () =>
      first.evaluate((input) => ({
        box: getComputedStyle(input, '::before').width,
        tick: getComputedStyle(input, '::after').borderBottomWidth,
      }));
    expect(await mark()).toEqual({ box: '18px', tick: '0px' });
    await first.press('Space');
    expect(await mark()).toEqual({ box: '18px', tick: '2px' });
    await expectBrowser(first).toBeChecked();
    await page.emulateMedia({ forcedColors: 'active' });
    await expectBrowser(first).toHaveCSS('appearance', 'auto');
    expect(
      await first.evaluate(
        (input) => getComputedStyle(input, '::after').display,
      ),
    ).toBe('none');
    await expectBrowser(first).toBeChecked();
    await page.emulateMedia({ forcedColors: 'none' });
    await expectBrowser(first).toHaveCSS('appearance', 'none');
    await second.check();
    expect(requests).toEqual([]);
    await compare.click();
    const use = button('Use recommendation');
    await expectBrowser(use).toBeVisible();
    await expectBrowser(first).toHaveAccessibleName(/Recommended/);
    await expectBrowser(use).toHaveAccessibleDescription(
      /Studio-Arm64.*studio-build-station/,
    );
    await expectBrowser(page.getByRole('status')).toContainText(
      'fewest active remote tasks',
    );
    await expectBrowser(page.getByText('1 active · 3 free')).toBeVisible();
    await expectBrowser(page.getByText('4 active · 0 free')).toBeVisible();
    expect(requests).toEqual([{ ...intent, destinations }]);
    const layouts = [];
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['dark', 'light']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await page.screenshot({
          animations: 'disabled',
          path: resolve(artifacts, `comparison-${width}-${theme}.png`),
        });
        layouts.push(
          await page.getByRole('dialog').evaluate((panel) => {
            const rows = Array.from(panel.querySelectorAll('label'));
            const elements = [
              panel,
              ...panel.querySelectorAll(
                'form, label, button, .delegation-launcher__comparison, .action-row',
              ),
            ];
            return {
              fits: elements.every(
                (el) =>
                  el.scrollWidth <= el.clientWidth + 1 &&
                  el.getBoundingClientRect().right <= window.innerWidth + 1,
              ),
              touchTargets:
                rows.length === 3 &&
                rows.every((row) => row.getBoundingClientRect().height >= 44),
            };
          }),
        );
      }
    }
    paused = true;
    await button('Check again').click();
    await expectBrowser(page.getByRole('status')).toContainText(
      'No selected Station is ready',
    );
    await expectBrowser(use).toHaveCount(0);
    expect(await page.evaluate('window.choices')).toEqual([]);
    paused = false;
    await button('Check again').click();
    await expectBrowser(use).toBeVisible();
    await second.uncheck();
    await expectBrowser(use).toHaveCount(0);
    await second.check();
    await compare.click();
    await use.click();
    expect(await page.evaluate('window.choices')).toEqual([
      { ...intent, destinations: [destinations[0]] },
    ]);
    expect(await page.evaluate('window.submits')).toBe(0);
    expect(requests).toHaveLength(4);
    expect(errors).toEqual([]);
    expect(layouts).toEqual(Array(4).fill({ fits: true, touchTargets: true }));
  } finally {
    await browser.close();
  }
}, 60000);
