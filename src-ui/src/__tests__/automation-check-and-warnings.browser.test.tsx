/**
 * #6862 and #6863 at phone width, in Chromium with the shipped stylesheets:
 * a real warning from real reads, with a long server name and two fixes, and
 * the check editor used by keyboard alone. Only the network is stood in for.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const LONG = 'Customer escalations and incident review workspace (EU region)';

const fixture = `
  import React, {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {_setApiBase} from '@kontourai/station-sdk';
  import {WarningsNotice} from './src-ui/src/views/schedule/AutomationFacts';
  import {toolServerWarnings} from './src-ui/src/views/schedule/automationWarnings';
  import {useIntegrationInventoryQuery} from '@kontourai/station-sdk';
  import {CheckScriptField, checkFromValue, checkScriptValue} from './src-ui/src/components/scheduler/CheckScriptField';
  _setApiBase(location.origin);
  const agent = {slug: 'helper', toolsConfig: {mcpServers: ['escalations', 'jira']}};
  function App() {
    const inventory = useIntegrationInventoryQuery();
    const [value, setValue] = useState(checkScriptValue(undefined));
    const warnings = toolServerWarnings(agent, inventory.data);
    return <main style={{padding: 16}}>
      {warnings.length > 0 && <WarningsNotice warnings={warnings} onEdit={() => {}} />}
      <button type="button">Before</button>
      <CheckScriptField value={value} onChange={setValue} supported needsReview={false} />
      <output data-testid="saved">{JSON.stringify(checkFromValue(value))}</output>
    </main>;
  }
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
`;

async function open(colorScheme: 'light' | 'dark') {
  const opened = await scrollBrowserFixture(
    fixture,
    [
      {
        name: 'router-stand-in',
        setup(build) {
          build.onResolve({ filter: /\/NavigationContext$/ }, () => ({
            path: 'router',
            namespace: 'router-stand-in',
          }));
          build.onLoad({ filter: /.*/, namespace: 'router-stand-in' }, () => ({
            loader: 'js',
            contents:
              'export const useNavigation=()=>({navigate(path){window.__went=path}});export const useNavigationOptional=useNavigation;export const navigationStore={};export const isPlainLeftClick=()=>true;',
          }));
        },
      },
    ],
    { colorScheme },
    async (page: Page) => {
      await page.route('**/integrations', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: [{ id: 'escalations', displayName: LONG, enabled: false }],
            inventory: { unreadable: [], complete: true },
          },
        }),
      );
    },
  );
  await opened.page.addStyleTag({
    content: [
      '../index.css',
      '../views/ScheduleView.css',
      '../views/schedule/automation-page.css',
      '../components/PageCallout.css',
    ]
      .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
      .join('\n'),
  });
  return opened;
}

test.each(['light', 'dark'] as const)(
  'phone, %s: a long server name wraps beside its fix, and both fixes can be tapped',
  async (scheme) => {
    const { browser, page, errors } = await open(scheme);
    try {
      const first = page.getByRole('button', { name: `Turn on: ${LONG} is` });
      const second = page.getByRole('button', { name: /^Edit agent: / });
      await first.waitFor();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      ).toBe(0);
      const words = (await page
        .getByText(`${LONG} is turned off.`)
        .boundingBox())!;
      const boxes = [
        (await first.boundingBox())!,
        (await second.boundingBox())!,
      ];
      for (const box of boxes) {
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
      // The name and its button never sit on top of each other.
      expect(
        words.y + words.height <= boxes[0]!.y ||
          words.x + words.width <= boxes[0]!.x,
      ).toBe(true);
      expect(boxes[0]!.y + boxes[0]!.height).toBeLessThanOrEqual(boxes[1]!.y);
      await second.click();
      expect(
        await page.evaluate(() => (window as { __went?: string }).__went),
      ).toBe('/agents/helper');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('phone: the check editor works by keyboard alone', async () => {
  const { browser, page, errors } = await open('light');
  try {
    await page.getByRole('button', { name: 'Before' }).focus();
    await page.keyboard.press('Tab');
    const script = page.getByRole('textbox', {
      name: 'Check first (optional)',
    });
    expect(
      await script.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    // No iOS zoom on focus.
    expect(
      await script.evaluate((node) =>
        parseFloat(getComputedStyle(node).fontSize),
      ),
    ).toBeGreaterThanOrEqual(16);
    await page.keyboard.type('test -s queue || exit 42');
    await page.keyboard.press('Enter');
    await page.keyboard.type('exit 0');
    await page.keyboard.press('Tab');
    const limit = page.getByRole('combobox', { name: 'Stop the check after' });
    expect(
      await limit.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await page.keyboard.type('Stop after 5');
    expect(JSON.parse(await page.getByTestId('saved').innerText())).toEqual({
      script: 'test -s queue || exit 42\nexit 0',
      timeoutSecs: 300,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
