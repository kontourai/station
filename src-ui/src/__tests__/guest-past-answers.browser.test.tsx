import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const principalId = `human:deployment:${'a'.repeat(64)}`;
const shareId = '5c43244d-983d-4795-8b12-bf49c02632d6';
const createdAt = '2026-09-20T00:00:00.000Z';
const fixture = `
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
import { GuestTaskAgent } from './src-ui/src/views/account/GuestTaskAgent';
import './src-ui/src/views/account/account-entry.css';
import './src-ui/src/views/page-layout.css';
const shared = {
  shareId: '${shareId}', project: { localProjectId: 'a', localProjectSlug: 'alpha' },
  task: { id:'review', createdAt:'${createdAt}', title:'Rollout' },
};
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}><NavigationProvider>
    <main className="account-entry"><div className="account-entry__card account-entry__card--wide">
      <div className="page page--narrow account-entry__guest-home--task">
        <section className="account-entry__shared-task-detail task-room-guest">
          <GuestTaskAgent apiBase={location.origin} principalId="${principalId}"
            enabled checkingRole={false} shared={shared} recheckRoom={() => {}}>
            <p>Team discussion</p>
          </GuestTaskAgent>
        </section>
      </div>
    </div></main>
  </NavigationProvider></QueryClientProvider>
);
`;

test.each([390, 1440])(
  'past answers at %ipx support touch and keyboard without a request composer',
  async (width) => {
    const touch = width === 390;
    const markdown = 'The **rollout** starts Friday at 10 am.';
    const reference = {
      version: TASK_ROOM_SHARED_RESULT_VERSION,
      projectId: 'a',
      taskId: 'review',
      taskCreatedAt: createdAt,
      conversationId: 'conversation',
      originSessionId: 'session',
      sessionId: 'session',
      turnId: 'published',
      sequence: 5,
      proposalDigest: 'b'.repeat(64),
      contentDigest: createHash('sha256').update(markdown).digest('hex'),
    };
    const room = '/api/tasks/review/room';
    const routes: Record<string, unknown> = {
      '/api/account-auth/session': {
        principal: { id: principalId, kind: 'human', display: 'Guest' },
        issuer: 'station:test',
        expiresAt: '2099-01-01T00:00:00.000Z',
        contacts: [],
      },
      [`${room}/agent-requests/shared-capabilities`]: {
        version: TASK_ROOM_SHARED_WORK_VERSION,
        kind: 'unavailable',
        reason: 'agent',
      },
      [`${room}/agent-results/shared`]: [
        {
          agentId: 'editor',
          modelId: 'writer',
          requesterId: 'teammate',
          reference,
        },
      ],
      [`${room}/agent-results/session/published`]: { reference, markdown },
      [`${room}/agent-results/session/published/review`]: {
        reference,
        threads: [
          {
            threadId: '3a2ba923-fa96-4a99-a0f7-44d92d308467',
            anchor: { kind: 'whole' },
            state: 'open',
            events: [
              {
                actorId: 'teammate',
                createdAt,
                kind: 'comment',
                body: 'Which time zone?',
              },
            ],
          },
        ],
      },
    };
    const unexpected: string[] = [];
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [],
      {
        baseURL: 'https://station.test',
        viewport: { width, height: 844 },
        isMobile: touch,
        hasTouch: touch,
        reducedMotion: 'reduce',
      },
      async (target) => {
        await target.route('https://station.test/api/**', (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (
            !(url.pathname in routes) ||
            request.method() !== 'GET' ||
            (url.pathname.startsWith(room) &&
              url.searchParams.get('share') !== shareId)
          )
            unexpected.push(request.url());
          return route.fulfill({
            json: { success: true, data: routes[url.pathname] },
          });
        });
      },
    );
    try {
      expect(await page.evaluate(() => isSecureContext)).toBe(true);
      const styles = await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      await styles.evaluate((element) => document.head.prepend(element));
      for (const name of [
        'Past answers',
        'Answer 1 · Teammate',
        'Comments · 1',
      ]) {
        const button = page.getByRole('button', { name, exact: true });
        if (touch) await button.tap();
        else await button.press('Enter');
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await page.getByText('Which time zone?').waitFor();
      await page
        .getByRole('region', { name: 'Published answer' })
        .getByText('rollout', { exact: true })
        .waitFor();
      const icon = page
        .getByRole('button', { name: 'Past answers' })
        .locator('svg');
      expect((await icon.boundingBox())!.width).toBeGreaterThan(10);
      expect(await page.getByRole('textbox').count()).toBe(0);
      expect(
        await page
          .getByRole('button', {
            name: /Send|Ask agent|Refine|Resolve|Add comment/,
          })
          .count(),
      ).toBe(0);
      for (const theme of ['dark', 'light']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
        }, theme);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        const alignment = await page
          .getByRole('group', { name: 'Task action' })
          .evaluate((group) => {
            const parent = group.parentElement!;
            return (
              parent.getBoundingClientRect().right -
              Number.parseFloat(getComputedStyle(parent).paddingRight) -
              group.getBoundingClientRect().right
            );
          });
        expect(Math.abs(alignment)).toBeLessThanOrEqual(1);
        const link = page.getByRole('button', {
          name: 'Copy link to thread 1',
        });
        expect((await link.boundingBox())!.width).toBeGreaterThanOrEqual(44);
        if (!touch)
          expect(
            await page
              .getByRole('button', { name: 'Comments · 1' })
              .evaluate((node) => node.matches(':focus-visible')),
          ).toBe(true);
        const out = process.env.STATION_PAST_ANSWERS_SCREENSHOTS;
        if (out) {
          mkdirSync(out, { recursive: true });
          await page.screenshot({ path: `${out}/${width}-${theme}.png` });
        }
      }
      await page.getByRole('button', { name: 'Reply', exact: true }).click();
      await page.getByText('Team discussion').waitFor();
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  45_000,
);
