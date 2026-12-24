import { resolve } from 'node:path';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * Nothing may move while somebody reads or is about to press: the entry under
 * an approval stands where it stood before the request arrived, once it has
 * arrived and after it was answered, whatever the request holds.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {setClientCredentialResolver} from '@kontourai/station-sdk';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {ExactRequestInline} from './src-ui/src/components/attention/ExactRequestInline';
  const reference = { threadId: 't', requestId: 'r', requestEventId: 'e' };
  window.scope = { apiBase: location.origin, authorityKey: 'a', isCurrent: () => true };
  setClientCredentialResolver(() => ({ origin: location.origin, credential: 'fixture', requestAuthority: window.scope }));
  window.mount = () => createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><ToastProvider>
        <div style={{containerType: 'inline-size', padding: 16}}>
          <ExactRequestInline reference={reference} openHref="/?chat=t" />
          <p data-testid="next">The next entry</p>
        </div>
      </ToastProvider></NavigationProvider></ConnectionsProvider>
    </QueryClientProvider>);
`;

const REQUESTS = {
  'one line': 'npm run lint:check',
  'forty lines': Array.from({ length: 40 }, (_, i) => `echo step ${i}`).join(
    '\n',
  ),
};
const place = (page: Page, selector: string) =>
  page
    .locator(selector)
    .evaluate((node) => Math.round(node.getBoundingClientRect().top));

for (const [label, width] of [
  ['phone', 390],
  ['small phone', 320],
  ['computer', 1000],
] as const)
  for (const [size, body] of Object.entries(REQUESTS))
    test(`${label}, ${size}: what stands below an approval stays put while it loads and once it is answered`, async () => {
      let release = () => {};
      const held = new Promise<void>((done) => {
        release = done;
      });
      const { browser, page, errors } = await scrollBrowserFixture(
        fixture,
        [fixtureRequestScope],
        { hasTouch: width < 600, isMobile: width < 600 },
        async (target) => {
          await target.route('**/api/**', async (route) => {
            if (route.request().method() === 'POST')
              return route.fulfill({
                json: {
                  success: true,
                  receipt: {
                    status: 'accepted',
                    commandType: 'respondToRequest',
                    commandId: 'c',
                    threadId: 't',
                    createdAt: '2026-12-24T10:00:00.000Z',
                  },
                },
              });
            await held;
            return route.fulfill({
              json: {
                success: true,
                data: {
                  state: 'open',
                  reference: {
                    threadId: 't',
                    requestId: 'r',
                    requestEventId: 'e',
                  },
                  requestType: 'approval',
                  provider: 'claude',
                  title: 'Run a shell command',
                  decisionBody: body,
                  openedAt: '2026-12-24T10:00:00.000Z',
                  answerability: { answerable: true },
                  canRespond: true,
                  allowedDecisions: approvalDecisions({
                    onceLabel: 'Allow once',
                  }),
                },
              },
            });
          });
        },
      );
      try {
        await page.addStyleTag({
          content: resolveCssImports(resolve('src-ui/src/index.css')),
        });
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(() =>
          (window as unknown as { mount(): void }).mount(),
        );
        await page.getByText('Open chat').waitFor();
        const picture = (state: string) =>
          page.screenshot({
            path: `test-results/approval-room/${width}-${size.replace(' ', '-')}-${state}.png`,
            clip: { x: 0, y: 0, width, height: 360 },
          });
        await picture('loading');
        const before = {
          next: await place(page, '[data-testid=next]'),
          link: await place(page, '.exact-request__link'),
        };
        release();
        await page.getByRole('button', { name: 'Deny' }).waitFor();
        expect({
          next: await place(page, '[data-testid=next]'),
          link: await place(page, '.exact-request__link'),
        }).toEqual(before);
        // Allow waits until the whole request was on screen; the room around
        // the text must not count as text that was shown.
        const allow = page.getByRole('button', { name: 'Allow once' });
        expect(await allow.isDisabled()).toBe(size === 'forty lines');
        await picture('arrived');

        if (size === 'forty lines') {
          await page.getByRole('button', { name: 'Show all' }).click();
          expect(await allow.isEnabled()).toBe(true);
          await page.getByRole('button', { name: 'Show less' }).click();
          expect(await allow.isDisabled()).toBe(true);
        }

        await page.getByRole('button', { name: 'Deny' }).click();
        await page.getByText('Denied.').waitFor();
        await picture('answered');
        expect(await place(page, '[data-testid=next]')).toBe(before.next);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 60_000);
