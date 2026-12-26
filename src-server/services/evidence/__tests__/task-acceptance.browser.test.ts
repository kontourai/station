import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from '../../../../src-ui/src/__tests__/scroll-browser-fixture.js';
import { resolveCssImports } from '../../../../tests/helpers/css-cascade-fixture.js';
import { createTaskCodeReviewRoutes } from '../../../routes/evidence/task-code-reviews.js';
import { fixture } from './task-code-review-fixture.js';

test('the Task sends selected requirements to a fresh checkout and keeps attempts across fixes, reordering and reload', async () => {
  const f = await fixture();
  const first = 'Accept a positive amount';
  const second = 'Reject a negative amount';
  let revision = 'plan-1';
  let lines = [first, second, 'Try a live payment', first];
  f.scope.readRequirements = async () => ({
    revision,
    text: ['## Done when', ...lines.map((text) => `- [ ] ${text}`)].join('\n'),
    records: [],
  });
  const update = async (fix: boolean) => {
    await writeFile(
      join(f.root, 'amount.cjs'),
      `console.log(Number(process.argv[2]) ${fix ? '>' : '!=='} 0 ? "accepted" : "rejected")`,
    );
    await f.git('add', 'amount.cjs');
    await f.git('commit', '-m', fix ? 'fix' : 'add');
  };
  await update(false);
  // Stand in for the provider only. Exercise a real program from the detached Git target.
  f.execute.mockImplementation(async ({ workspace, prompt }) => {
    const answers = [];
    for (const [line, amount] of [
      [2, 1],
      [3, -1],
    ] as const) {
      const text = lines[line - 2];
      if (!prompt.includes(text)) throw new Error('Selected item missing');
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['amount.cjs', String(amount)],
        { cwd: workspace.root },
      );
      answers.push({
        line,
        observation: {
          outcome:
            stdout.trim() === (amount > 0 ? 'accepted' : 'rejected')
              ? 'observed'
              : 'failed',
          command: `node amount.cjs ${amount}`,
          detail: `Amount ${amount} was ${stdout.trim()}`,
        },
      });
    }
    if (revision === 'plan-1')
      answers.push({
        line: 4,
        observation: { outcome: 'unverified', detail: 'No live account' },
      });
    return {
      kind: 'completed',
      workspaceRelease: 'safe',
      output: { headSha: workspace.target.headSha, items: answers },
    };
  });
  const api = createTaskCodeReviewRoutes({
    module: f.module,
    authorize: async () => f.scope,
    reportError(error) {
      throw error;
    },
  });
  const { page, browser, errors } = await scrollBrowserFixture(
    `
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {_setApiBase} from '@kontourai/station-sdk';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {TaskRoomVerification} from './src-ui/src/views/task-workspace/TaskRoomVerification';
    import './src-ui/src/components/control-surfaces.css';
    import './src-ui/src/views/TaskWorkspaceView.css';
    const authority={apiBase:location.origin,authorityKey:'operator',isCurrent:()=>true};
    _setApiBase(location.origin);
    setClientCredentialResolver(()=>({origin:location.origin,requestAuthority:authority}));
    const graph={task:{id:'task-1',createdAt:'2026-01-02T00:00:00Z',workspaceBinding:{repoRoot:'fixture'}},links:[]};
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><NavigationProvider>
        <main className="task-workspace__body" style={{width:'100%',maxWidth:720,marginInline:'auto',overflow:'visible'}}><TaskRoomVerification graph={graph} authority={authority} projectId="project-1" projectSlug="project" visible/></main>
      </NavigationProvider></QueryClientProvider>);
  `,
    [],
    { hasTouch: true, baseURL: 'https://station.test' },
    async (page) => {
      await page.route('**/api/tasks/task-1/review/code**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const response = await api.request(
          url.pathname.replace('/api/tasks', '') + url.search,
          { method: req.method(), body: req.postData() },
        );
        await route.fulfill({
          status: response.status,
          contentType: 'application/json',
          body: await response.text(),
        });
      });
    },
  );
  try {
    page.setDefaultTimeout(6000);
    const style = async () => {
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.evaluate(
        "document.head.prepend([...document.querySelectorAll('style')].at(-1))",
      );
    };
    await style();
    const choose = page.getByRole('button', { name: 'Check requirements' });
    const run = page.getByRole('button', { name: 'Run check' });
    const results = page.getByRole('button', { name: /Requirement check/ });
    const checkout = page.getByRole('button', {
      name: 'Checkout and comparison',
    });
    await checkout.tap();
    const head = page.locator('.task-code-review__details code');
    expect(await head.textContent()).toBe(await f.git('rev-parse', 'HEAD'));
    const base = page.getByRole('textbox', { name: 'Base commit' });
    for (const revision of [head, base]) {
      expect(
        await revision.evaluate((el) => getComputedStyle(el).fontFamily),
      ).toMatch(/^"JetBrains Mono"/);
    }
    expect(await base.inputValue()).toMatch(/^[a-f0-9]{40}$/);
    expect(
      await base.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.scrollHeight <= el.clientHeight,
      ),
    ).toBe(true);
    await checkout.tap();
    await choose.tap();
    expect(
      (
        await page
          .locator('.task-code-review__requirement')
          .first()
          .boundingBox()
      )?.height,
    ).toBeGreaterThanOrEqual(44);
    expect(await run.isDisabled()).toBe(true);
    for (const label of [/Line 2/, /Line 3/, /Line 4/])
      await page.getByRole('checkbox', { name: label }).tap();
    expect(await page.getByText('3 selected · 8 max').isVisible()).toBe(true);
    await run.tap();
    await results.tap();
    await page.getByText('Amount -1 was accepted').waitFor();
    expect(await page.getByText('No live account').isVisible()).toBe(true);
    expect(await page.getByText('Failed', { exact: true }).isVisible()).toBe(
      true,
    );
    expect(await page.getByText('Observed', { exact: true }).isVisible()).toBe(
      true,
    );
    expect(
      await page.getByText('Unverified', { exact: true }).isVisible(),
    ).toBe(true);
    const details = page.getByRole('button', {
      name: 'Commands and revisions',
    });
    const command = page.getByText('node amount.cjs -1', { exact: true });
    expect(await command.isVisible()).toBe(false);
    await details.press('Enter');
    await command.waitFor();
    expect(await page.getByText('plan-1', { exact: true }).isVisible()).toBe(
      true,
    );
    expect(
      await page
        .getByText(await f.git('rev-parse', 'HEAD'), { exact: true })
        .isVisible(),
    ).toBe(true);
    await details.tap();
    expect(await command.isVisible()).toBe(false);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 950 });
      for (const theme of ['dark', 'light']) {
        await page.evaluate(
          `document.documentElement.dataset.theme = '${theme}'`,
        );
        expect(
          await page.evaluate(
            "document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth",
          ),
        ).toBe(true);
        const reviewer = page.getByRole('button', {
          name: 'Independent reviewer, Reviewer',
        });
        expect(
          await reviewer.locator('.choice-menu__value').evaluate((el) => {
            const text = document.createRange();
            text.selectNodeContents(el);
            return text.getClientRects().length;
          }),
        ).toBe(1);
        const actionType = await page
          .locator('.task-code-review__controls')
          .evaluate((row) => {
            const type = (element: Element) => {
              const style = getComputedStyle(element);
              return [
                style.fontFamily,
                style.fontSize,
                style.fontWeight,
                style.lineHeight,
              ];
            };
            return {
              picker: type(row.querySelector('.choice-menu__value')!),
              request: type(row.querySelector('.action-row button')!),
            };
          });
        expect(actionType.picker).toEqual(actionType.request);
        const picker = (await reviewer.boundingBox())!;
        const request = (await page
          .getByRole('button', { name: 'Request review', exact: true })
          .boundingBox())!;
        expect(picker.height).toBeGreaterThanOrEqual(44);
        expect(request.height).toBeGreaterThanOrEqual(44);
        if (picker.y !== request.y) {
          expect(request.x).toBe(picker.x);
          expect(request.width).toBe(picker.width);
        }
        if (process.env.STATION_GUIDE_SCREENSHOTS)
          await page.screenshot({
            path: resolve(
              process.env.STATION_GUIDE_SCREENSHOTS,
              `acceptance-${width}-${theme}.png`,
            ),
            fullPage: true,
            animations: 'disabled',
          });
      }
    }
    await update(true);
    revision = 'plan-2';
    lines = [first, second, first];
    await page.reload();
    await style();
    await results.press('Enter');
    await page.getByText(/Task requirements changed/).waitFor();
    expect(await page.getByText(/Checkout revision changed/).isVisible()).toBe(
      true,
    );
    await choose.press('Enter');
    for (const label of [/Line 2/, /Line 3/])
      await page.getByRole('checkbox', { name: label }).press('Space');
    await run.press('Enter');
    await results.nth(1).waitFor();
    await results.first().press('Enter');
    await page.getByText('Amount -1 was rejected').waitFor();
    expect(await page.getByText('Failed', { exact: true }).count()).toBe(0);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
