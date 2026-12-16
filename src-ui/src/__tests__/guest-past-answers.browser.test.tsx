import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type SharedWorkCapability,
  TASK_ROOM_CONTEXT_VERSION,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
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

const room = '/api/tasks/review/room';
async function guestBrowser(width: number, responses: Record<string, unknown>) {
  const touch = width === 390;
  const routes: Record<string, unknown> = {
    '/api/account-auth/session': {
      principal: { id: principalId, kind: 'human', display: 'Guest' },
      issuer: 'station:test',
      expiresAt: '2099-01-01T00:00:00.000Z',
      contacts: [],
    },
    ...responses,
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
        ) {
          unexpected.push(request.url());
          return route.abort('failed');
        }
        return route.fulfill({
          json: { success: true, data: routes[url.pathname] },
        });
      });
    },
  );
  return { browser, page, errors, unexpected, routes };
}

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
    const routes: Record<string, unknown> = {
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
      [`${room}/agent-decisions/shared`]: {
        canApprove: true,
        accepted: [
          { reference, approverId: 'teammate', acceptedAt: createdAt },
        ],
      },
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
    const { browser, page, errors, unexpected } = await guestBrowser(
      width,
      routes,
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
      await page.getByText('Accepted by a teammate', { exact: true }).waitFor();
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
            name: /Send|Ask agent|Refine|Resolve|Add comment|Accept this answer/,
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
      await page.getByText('Answer details', { exact: true }).click();
      const details = page
        .locator('dl')
        .filter({ hasText: 'Independent checks' });
      await details.getByText('None attached', { exact: true }).waitFor();
      const layout = await details.evaluate((list) => {
        const bounds = list.getBoundingClientRect();
        const rows = [...list.querySelectorAll('dt')].map((term) => {
          const label = term.getBoundingClientRect();
          const value = term.nextElementSibling!.getBoundingClientRect();
          return (
            label.top === value.top &&
            label.right < value.left &&
            value.right <= bounds.right
          );
        });
        return (
          rows.length === 3 &&
          rows.every(Boolean) &&
          document.documentElement.scrollWidth <= window.innerWidth
        );
      });
      expect(layout).toBe(true);
      const out = process.env.STATION_PAST_ANSWERS_SCREENSHOTS;
      if (out)
        await page.screenshot({
          path: `${out}/${width}-details.png`,
          fullPage: true,
        });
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

test.each([390, 1440])(
  'a changed model at %ipx requires a new choice and returns focus to the draft',
  async (width) => {
    const touch = width === 390;
    const capabilities = `${room}/agent-requests/shared-capabilities`;
    const offer = (modelIds: string[]): SharedWorkCapability => ({
      version: TASK_ROOM_SHARED_WORK_VERSION,
      kind: 'available',
      contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
      resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
      mode: 'model-only',
      nextTurn: 'durable',
      definitionBinding: 'required',
      agents: [
        {
          agentId: 'editor',
          definitionFingerprint: `sha256:${createHash('sha256').update(JSON.stringify(modelIds)).digest('hex')}`,
          modelIds,
        },
      ],
      context: {
        version: TASK_ROOM_CONTEXT_VERSION,
        title: 'Rollout',
        description: '',
        text: 'Friday at 11',
        documentRevision: 'v1',
        digest: createHash('sha256')
          .update(
            JSON.stringify([
              TASK_ROOM_CONTEXT_VERSION,
              'a',
              'review',
              createdAt,
              'Rollout',
              '',
              'v1',
              'Friday at 11',
            ]),
          )
          .digest('hex'),
      },
    });
    const { browser, page, errors, unexpected, routes } = await guestBrowser(
      width,
      {
        [capabilities]: offer(['editor', 'writer']),
        [`${room}/agent-requests/shared`]: {
          version: TASK_ROOM_SHARED_WORK_VERSION,
          records: [],
        },
        [`${room}/agent-results/shared`]: [],
      },
    );
    try {
      const styles = await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      await styles.evaluate((element) => document.head.prepend(element));
      const activate = async (name: string) => {
        const button = page.getByRole('button', { name, exact: true });
        if (touch) await button.tap();
        else await button.press('Enter');
      };
      await activate('Ask agent');
      const draft = page.getByRole('textbox', { name: 'Ask about this Task' });
      const picker = page.getByRole('combobox', { name: 'Agent and model' });
      await draft.fill('Which date should we announce?');
      await activate('Reply');
      routes[capabilities] = offer(['writer']);
      await activate('Ask agent');
      await draft.waitFor();
      const send = page.getByRole('button', { name: 'Send to agent' });
      expect(await send.isEnabled()).toBe(false);
      expect(await picker.inputValue()).toBe('');
      expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if (!touch) await picker.focus();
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
        const out = process.env.STATION_PAST_ANSWERS_SCREENSHOTS;
        if (out) {
          mkdirSync(out, { recursive: true });
          await page.screenshot({
            path: `${out}/reselect-${width}-${theme}.png`,
          });
        }
      }
      if (touch) {
        await picker.tap();
        await picker.selectOption({ label: 'editor · writer' });
      } else {
        expect(
          await picker.evaluate((node) => node.matches(':focus-visible')),
        ).toBe(true);
        // Native typeahead commits the sole matching option across platforms.
        await picker.press('e');
      }
      await page.getByText('editor · writer', { exact: true }).waitFor();
      expect(
        await draft.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(await draft.inputValue()).toBe('Which date should we announce?');
      expect(await send.isEnabled()).toBe(true);
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  45_000,
);
