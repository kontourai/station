import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * Nothing may move while somebody reads or is about to press: what stands
 * under a request stays where it stood before the card's code and its answer
 * arrived, once they have, and after the request was answered.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {setClientCredentialResolver} from '@kontourai/station-sdk';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {PreviewProvider} from './src-ui/src/contexts/PreviewContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {SessionDetailAttention} from './src-ui/src/components/session-detail/SessionDetailAttention';
  import {AttentionCard} from './src-ui/src/components/attention/AttentionCard';
  import {PluginProposalAttentionActions} from './src-ui/src/components/attention/PluginProposalAttentionActions';
  import './src-ui/src/pages/inbox/InboxPage.css';
  const at = '2026-12-24T10:00:00.000Z';
  const reference = { threadId: 't', requestId: 'r', requestEventId: 'e' };
  const base = { id: 'i', createdAt: at, updatedAt: at, projectSlug: 'docs-site' };
  const ITEMS = {
    approval: { ...base, kind: 'approval', title: 'Tool call awaiting approval: Bash', openHref: '/?chat=t', requestReference: reference, source: { notificationId: 'n', notificationSource: 'approval-inbox' }, actions: [] },
    question: { ...base, kind: 'needs_input', title: 'Which regions should the table cover?', openHref: '/?chat=t', requestType: 'input', inputReference: reference, source: { threadId: 't' } },
    'tool request': { ...base, kind: 'tool-request', title: 'Linear for Docs site', body: 'Maximiliane Hohenstein requested this tool.', openHref: '/inbox?toolRequest=q', source: { requestId: 'q' } },
    'app change': { ...base, kind: 'plugin-lifecycle-proposal', title: 'An agent asks to add an app', openHref: '/apps', proposalKind: 'install', pluginSource: 'https://github.com/example/release-notes', rationale: 'It would draft the release notes from the merged work.', author: { principal: 'agent', agentSlug: 'docs' }, source: { proposalId: 'p' } },
  };
  window.scope = { apiBase: location.origin, authorityKey: 'a', isCurrent: () => true };
  setClientCredentialResolver(() => ({ origin: location.origin, credential: 'fixture', requestAuthority: window.scope }));
  function Card({ kind }) {
    const [receipt, setReceipt] = React.useState();
    window.answer = setReceipt;
    if (kind === 'feedback') {
      const feedback = {
        ...base, kind: 'pull-request-feedback', title: '#42 still failing after 3 rounds',
        body: 'The unit tests failed. Auto-fix is paused.', sessionId: 't', openHref: '/?chat=t',
        source: { conversationId: 't', identity: { provider: 'github', host: 'github.com', repository: { owner: 'example', name: 'reports' }, ref: '42' } },
        reason: 'round-limit', viewerMayChange: true,
      };
      return <SessionDetailAttention checkFailed={false} onRetry={() => {}} items={[
        feedback,
        { ...feedback, id: 'second', pullRequestUrl: 'https://github.com/example/reports/pull/42' },
      ]}/>;
    }
    return <AttentionCard item={ITEMS[kind]} context={[{ kind: 'chat', label: 'Chat', value: 'Check the invoices' }, { kind: 'project', label: 'Project', value: 'Docs site' }]} pendingPairingCount={0} menuItems={[]} confirmedDecision={receipt} proposalActions={PluginProposalAttentionActions} />;
  }
  window.mount = (kind) => createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><PreviewProvider><ToastProvider>
        {kind === 'feedback' ? <Card kind={kind}/> : <div className="inbox-page" data-columns="1"><div className="inbox-page__card inbox-page__card--needs">
          <Card kind={kind} />
          <div data-testid="next" style={{padding: 16}}>The next entry</div>
        </div></div>}
      </ToastProvider></PreviewProvider></NavigationProvider></ConnectionsProvider>
    </QueryClientProvider>);
`;

/** Holds the code a card loads on demand until the test lets it arrive. */
const lateCode: Plugin = {
  name: 'late-code',
  setup(build) {
    build.onResolve(
      { filter: /\/(NeedsInputReply|ToolRequestsPanel)$/ },
      async (args) => {
        if (args.kind !== 'dynamic-import') return;
        const real = await build.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: 'import-statement',
        });
        return { path: real.path, namespace: 'late-code' };
      },
    );
    build.onLoad({ filter: /.*/, namespace: 'late-code' }, (args) => ({
      contents: `await window.codeArrives; export * from ${JSON.stringify(args.path)};`,
      resolveDir: resolve('.'),
      loader: 'ts',
    }));
  },
};

const LONG = Array.from({ length: 40 }, (_, i) => `echo step ${i}`).join('\n');
const reference = { threadId: 't', requestId: 'r', requestEventId: 'e' };
const at = '2026-12-24T10:00:00.000Z';

/** What the Station answers, by the end of the address that is read. */
const answers = (body: string): [RegExp, unknown][] => [
  [
    /\/requests\/r$/,
    {
      state: 'open',
      reference,
      requestType: 'approval',
      provider: 'claude',
      title: 'Run a shell command',
      decisionBody: body,
      openedAt: at,
      answerability: { answerable: true },
      canRespond: true,
      allowedDecisions: approvalDecisions({
        sessionGrantLabel: 'This tool',
        ruleGrantLabel: 'Commands like this',
      }),
    },
  ],
  [
    /\/input-requests\/r$/,
    {
      state: 'open',
      reference,
      agentId: 'docs',
      conversationId: 't',
      provider: 'claude',
      engineId: 'claude',
      capabilities: [],
    },
  ],
  [
    /\/access$/,
    {
      principalId: 'o',
      name: 'Owner',
      station: { name: 'Station', operator: true, canInstallTools: true },
      projects: [],
    },
  ],
  [
    /\/catalog$/,
    {
      sources: [
        {
          id: 'linear',
          kind: 'integration',
          name: 'Linear',
          from: 'MCP Registry',
          installed: true,
          enabled: true,
          permitted: true,
          operatorOnly: false,
          tools: [{ name: 'list_issues', readOnly: true }],
        },
      ],
    },
  ],
  [
    /\/requests$/,
    [
      {
        id: 'q',
        projectId: 'd',
        projectSlug: 'docs-site',
        projectName: 'Docs site',
        requesterId: 'u',
        requesterName: 'Maximiliane Hohenstein',
        sourceId: 'linear',
        sourceKind: 'integration',
        sourceName: 'Linear',
        status: 'pending',
        createdAt: at,
        updatedAt: at,
      },
    ],
  ],
];

const WIDTHS = [
  ['phone', 390],
  ['small phone', 320],
  ['computer', 1000],
] as const;

async function start(width: number, body = LONG) {
  let answer = () => {};
  const answered = new Promise<void>((done) => {
    answer = done;
  });
  const sent: string[] = [];
  const phone = width < 600;
  const touch = width < 1000;
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope, lateCode],
    { hasTouch: touch, isMobile: phone },
    async (target) => {
      await target.addInitScript(() => {
        const held = window as unknown as Record<string, unknown>;
        held.codeArrives = new Promise<void>((done) => {
          held.letCodeArrive = done;
        });
      });
      await target.route('**/fonts/*', (route) => {
        const file = resolve(
          'src-ui/public/fonts',
          new URL(route.request().url()).pathname.split('/').pop()!,
        );
        return existsSync(file)
          ? route.fulfill({ body: readFileSync(file) })
          : route.abort();
      });
      await target.route('**/api/**', async (route) => {
        const request = route.request();
        if (request.method() !== 'GET') {
          sent.push(request.url());
          return route.fulfill({
            json: {
              success: true,
              receipt: {
                status: 'accepted',
                commandType: 'respondToRequest',
                commandId: 'c',
                threadId: 't',
                createdAt: at,
              },
            },
          });
        }
        await answered;
        const { pathname } = new URL(request.url());
        const data = answers(body).find(([end]) => end.test(pathname))?.[1];
        return data
          ? route.fulfill({ json: { success: true, data } })
          : route.fulfill({ status: 404, json: { success: false } });
      });
    },
  );
  await page.addStyleTag({
    // Text is set wider on some systems, which must not start another row.
    content: `${resolveCssImports(resolve('src-ui/src/index.css'))}
      * { letter-spacing: 0.4px !important; }`,
  });
  await page.setViewportSize({ width, height: 700 });
  return { browser, page, errors, answer, sent };
}

const mount = (page: Page, kind: string) =>
  page.evaluate(
    (name) => (window as unknown as { mount(k: string): void }).mount(name),
    kind,
  );
const nextEntry = (page: Page) =>
  page.getByTestId('next').evaluate((node) => node.getBoundingClientRect().top);
const picture = (page: Page, name: string) =>
  page.screenshot({
    path: `test-results/approval-room/${name}.png`,
    animations: 'disabled',
  });

/** What shows that a card has everything. */
const READY = {
  approval: (page: Page) => page.getByRole('button', { name: 'Deny' }),
  // Its field is locked until the Station says that the question is open.
  question: (page: Page) => page.locator('textarea:enabled'),
  'tool request': (page: Page) =>
    page.getByRole('button', { name: 'Let them add it' }),
  'app change': (page: Page) => page.getByRole('button', { name: 'Dismiss' }),
} as const;

/** A line of a request's text: 13 px at 1.5. */
const LINE_PX = 19.5;

/** What the app says once each kind was decided. */
const RECEIPT = {
  approval: 'Allowed once.',
  question: 'Answer sent.',
  'tool request': 'Maximiliane Hohenstein can add it now.',
  'app change': 'Dismissed.',
} as const;

for (const [label, width] of [...WIDTHS, ['tablet', 834]] as const) {
  // A tablet has a finger's sizes in a computer's layout: the answer box differs.
  for (const kind of (label === 'tablet'
    ? ['question']
    : Object.keys(READY)) as (keyof typeof READY)[])
    for (const [size, body] of kind === 'approval'
      ? [
          ['one line', 'npm run lint:check'],
          ['forty lines', LONG],
        ]
      : kind === 'tool request' && width < 600
        ? [
            ['', LONG],
            ['Compact 125%', LONG],
          ]
        : [['', LONG]])
      test(`${label}: what stands below stays put for ${kind} ${size}`.trim(), async () => {
        const { browser, page, errors, answer } = await start(width, body);
        try {
          if (size === 'Compact 125%') {
            await page.evaluate(() => {
              const root = document.documentElement;
              root.dataset.density = 'compact';
              root.style.setProperty('--st-font-scale', '1.25');
            });
          }
          await mount(page, kind);
          await page.getByTestId('next').waitFor();
          await page.evaluate(() => document.fonts.ready.then(() => {}));
          const seen = { first: await nextEntry(page) } as Record<
            string,
            number
          >;
          const name = `${width}-${kind}-${size}`.replaceAll(' ', '-');
          await picture(page, `${name}1-first`);
          await page.evaluate(() =>
            (window as unknown as { letCodeArrive(): void }).letCodeArrive(),
          );
          await page.waitForTimeout(250);
          seen.code = await nextEntry(page);
          answer();
          await READY[kind](page).waitFor();
          await page.waitForTimeout(250);
          seen.answer = await nextEntry(page);
          await picture(page, `${name}2-ready`);
          await page.evaluate(
            (words) =>
              (window as unknown as { answer(w: string): void }).answer(words),
            RECEIPT[kind],
          );
          await page.getByText(RECEIPT[kind]).waitFor();
          seen.receipt = await nextEntry(page);
          await picture(page, `${name}3-answered`);
          // One line of a command has its room from the start. More of it moves
          // what stands below once, by three lines and the one that says why it
          // can't be allowed yet; then it stays.
          const more = size === 'forty lines' ? 4 * LINE_PX : 0;
          const moved = {
            code: seen.code! - seen.first!,
            answer: seen.answer! - seen.first! - more,
            receipt: seen.receipt! - seen.first! - more,
          };
          for (const by of Object.values(moved))
            expect(Math.abs(by), JSON.stringify({ seen, moved })).toBeLessThan(
              0.4,
            );
          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      }, 60_000);

  if (label === 'tablet') continue;
  test(`${label}: nothing is allowed while part of the request is hidden, and the card says why`, async () => {
    const { browser, page, errors, answer, sent } = await start(width);
    try {
      await mount(page, 'approval');
      answer();
      const allow = page.getByRole('button', { name: 'Allow once' });
      await allow.waitFor();
      // Drawn as locked from its first moment, not faded into it.
      expect(
        await allow.evaluate((button) => {
          const { backgroundColor, borderTopStyle } = getComputedStyle(button);
          return { backgroundColor, borderTopStyle };
        }),
      ).toEqual({
        backgroundColor: 'rgba(0, 0, 0, 0)',
        borderTopStyle: 'dashed',
      });
      const press = async () => {
        const box = (await allow.boundingBox())!;
        const middle = [box.x + box.width / 2, box.y + box.height / 2] as const;
        await page.mouse.click(...middle);
        if (width < 600) await page.touchscreen.tap(...middle);
        await allow.evaluate((button: HTMLButtonElement) => {
          button.focus();
          button.click();
        });
        await page.keyboard.press('Enter');
        await page.keyboard.press('Space');
        await page.waitForTimeout(200);
      };
      const reason = page.getByText('Show all first').first();
      await reason.waitFor();
      await picture(page, `${width}-locked`);
      await press();
      expect(sent).toEqual([]);

      // The grants for this session are locked with it, and say so too.
      await page.getByRole('button', { name: /this session/ }).click();
      const grants = page.getByRole('menuitem');
      expect(await grants.count()).toBe(2);
      for (const grant of await grants.all()) {
        expect(await grant.getAttribute('aria-disabled')).toBe('true');
        await grant.click({ force: true });
      }
      await picture(page, `${width}-locked-menu`);
      expect(sent).toEqual([]);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Show all' }).click();
      await page.getByRole('button', { name: 'Show less' }).click();
      await press();
      expect(sent).toEqual([]);

      // The same press does allow it once the whole request is on screen.
      await page.getByRole('button', { name: 'Show all' }).click();
      expect(await reason.count()).toBe(0);
      await allow.click();
      await expect.poll(() => sent.length).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}

test('phone feedback actions wrap in tab order with Mark done last', async () => {
  const { browser, page, errors } = await start(390);
  try {
    await mount(page, 'feedback');
    await page.getByTestId('session-attention').waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const footers = page.locator('.attention-item__footer');
    expect(await footers.count()).toBe(2);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const index of [0, 1]) {
        const actions = footers.nth(index).locator('button, a[href]');
        const boxes = await actions.evaluateAll((buttons) =>
          buttons.map((button) => {
            const { left, right, top, bottom, height } =
              button.getBoundingClientRect();
            return {
              label: button.textContent,
              left,
              right,
              top,
              bottom,
              height,
            };
          }),
        );
        expect(boxes.map(({ label }) => label)).toEqual([
          'Send again',
          ...(index ? ['Open pull request'] : []),
          'Turn off agent feedback',
          'Mark done',
        ]);
        for (const [i, box] of boxes.entries()) {
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.right).toBeLessThanOrEqual(width);
          const previous = boxes[i - 1];
          if (previous && box.top < previous.bottom)
            expect(box.left).toBeGreaterThanOrEqual(previous.right);
          else expect(box.left).toBe(boxes[0]!.left);
        }
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const controls = footers.locator('button, a[href]');
    for (const control of await controls.all()) {
      await page.keyboard.press('Tab');
      expect(
        await control.evaluate((el) => {
          const style = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          return (
            el.matches(':focus-visible') &&
            style.outlineStyle !== 'none' &&
            el.contains(hit)
          );
        }),
      ).toBe(true);
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
      }, theme);
      await picture(page, 'feedback-' + theme);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
