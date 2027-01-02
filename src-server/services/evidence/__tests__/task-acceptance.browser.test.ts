import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import {
  loadStationFonts,
  scrollBrowserFixture,
  serveStationFonts,
} from '../../../../src-ui/src/__tests__/scroll-browser-fixture.js';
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
      await serveStationFonts(page);
      let refuseFirstCheck = true;
      await page.route('**/api/tasks/task-1/review/code**', async (route) => {
        const req = route.request();
        if (refuseFirstCheck && req.method() === 'POST') {
          refuseFirstCheck = false;
          await route.fulfill({
            status: 400,
            json: {
              success: false,
              error: 'Check refused.',
              code: 'invalid-request',
            },
          });
          return;
        }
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
      await loadStationFonts(page);
    };
    async function checkLayouts(name: string, check: () => Promise<void>) {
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
          await check();
          if (process.env.STATION_GUIDE_SCREENSHOTS)
            await page.screenshot({
              path: resolve(
                process.env.STATION_GUIDE_SCREENSHOTS,
                `${name}-${width}-${theme}.png`,
              ),
              fullPage: true,
              animations: 'disabled',
            });
        }
      }
    }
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
    expect(await base.inputValue()).toMatch(/^[a-f0-9]{40}$/);
    const revisions = await page.evaluate(`(() => {
      const details = document.querySelector('.task-code-review__details');
      const base = details.querySelector('textarea');
      return {
        head: getComputedStyle(details.querySelector('code')).fontFamily,
        base: getComputedStyle(base).fontFamily,
        fits: base.scrollWidth <= base.clientWidth && base.scrollHeight <= base.clientHeight,
      };
    })()`);
    expect(revisions).toEqual({
      head: expect.stringMatching(/^"JetBrains Mono"/),
      base: expect.stringMatching(/^"JetBrains Mono"/),
      fits: true,
    });
    await checkout.tap();
    const charges = page.getByText(/Charges may apply/);
    const general = page.getByRole('button', { name: 'General code review' });
    const requestReview = page.getByRole('button', {
      name: 'Request review',
      exact: true,
    });
    expect(await charges.count()).toBe(0);
    await general.tap();
    await requestReview.waitFor();
    expect(await charges.count()).toBe(1);
    expect(await run.count()).toBe(0);
    await choose.tap();
    expect(await requestReview.count()).toBe(0);
    expect(await charges.count()).toBe(1);
    const how = page.getByRole('button', { name: 'How checks run' });
    const scope = page.getByText('Read-only · Local commands', { exact: true });
    expect(await scope.count()).toBe(0);
    await how.tap();
    await scope.waitFor();
    expect(
      await page
        .getByText(await f.git('rev-parse', 'HEAD'), { exact: true })
        .isVisible(),
    ).toBe(true);
    await how.tap();
    expect(await scope.count()).toBe(0);
    expect(f.execute).not.toHaveBeenCalled();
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
    await checkout.tap();
    await checkout.tap();
    expect(await page.getByRole('checkbox', { checked: true }).count()).toBe(3);
    await expect.poll(() => run.isEnabled()).toBe(true);
    await run.press('Enter');
    await page.getByText('Request could not complete').waitFor();
    expect(f.execute).not.toHaveBeenCalled();
    expect(await choose.getAttribute('aria-expanded')).toBe('true');
    expect(await page.getByRole('checkbox', { checked: true }).count()).toBe(3);
    await expect.poll(() => run.isEnabled()).toBe(true);
    await run.press('Enter');
    await results.waitFor();
    await expect.poll(() => choose.getAttribute('aria-expanded')).toBe('false');
    expect(await run.count()).toBe(0);
    expect(await charges.count()).toBe(0);
    expect(await results.getAttribute('aria-expanded')).toBe('false');
    for (const total of ['1 failed', '1 passed', '1 not checked'])
      expect(await results.getByText(total, { exact: true }).isVisible()).toBe(
        true,
      );
    await checkLayouts('acceptance-keyboard-success', async () => {
      expect(await choose.and(page.locator(':focus-visible')).isVisible()).toBe(
        true,
      );
      const focus = await page.evaluate<{
        outline: string;
        width: number;
        color: string;
      }>(`(() => {
        const style = getComputedStyle(document.activeElement);
        return {
          outline: style.outlineStyle,
          width: Number.parseFloat(style.outlineWidth),
          color: style.outlineColor,
        };
      })()`);
      expect(focus.outline).toBe('solid');
      expect(focus.width).toBeGreaterThan(0);
      expect(focus.color).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
    });
    await results.tap();
    await page.getByText('Amount -1 was accepted').waitFor();
    expect(await page.getByText('No live account').isVisible()).toBe(true);
    expect(await page.getByText('Failed', { exact: true }).isVisible()).toBe(
      true,
    );
    expect(await page.getByText('Passed', { exact: true }).isVisible()).toBe(
      true,
    );
    expect(
      await page.getByText('Not checked', { exact: true }).isVisible(),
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
    await choose.tap();
    expect(await page.getByRole('checkbox', { checked: true }).count()).toBe(0);
    expect(await run.isDisabled()).toBe(true);
    await checkLayouts('acceptance', async () => {
      const reviewer = page.getByRole('button', {
        name: 'Independent reviewer, Reviewer',
      });
      const controls = await page.evaluate<{
        lines: number;
        picker: string[];
        request: string[];
      }>(`(() => {
        const row = document.querySelector('.task-code-review__controls');
        const label = row.querySelector('.choice-menu__value');
        const text = document.createRange();
        text.selectNodeContents(label);
        const type = element => {
          const style = getComputedStyle(element);
          return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight];
        };
        return {
          lines: text.getClientRects().length,
          picker: type(label),
          request: type(row.querySelector('.action-row button')),
        };
      })()`);
      expect(controls.lines).toBe(1);
      expect(controls.picker).toEqual(controls.request);
      const picker = (await reviewer.boundingBox())!;
      const request = (await run.boundingBox())!;
      expect(picker.height).toBeGreaterThanOrEqual(44);
      expect(request.height).toBeGreaterThanOrEqual(44);
      if (picker.y !== request.y) {
        expect(request.x).toBe(picker.x);
        expect(request.width).toBe(picker.width);
      }
    });
    await update(true);
    revision = 'plan-2';
    lines = [first, second, first];
    await page.reload();
    await style();
    await results.getByText('Recheck', { exact: true }).waitFor();
    expect(
      await results.getByText(/1 failed|1 passed|1 not checked/).count(),
    ).toBe(0);
    await results.press('Enter');
    await page.getByText(/Task requirements changed/).waitFor();
    expect(await page.getByText(/Checkout revision changed/).isVisible()).toBe(
      true,
    );
    await choose.press('Enter');
    for (const label of [/Line 2/, /Line 3/])
      await page.getByRole('checkbox', { name: label }).press('Space');
    await expect.poll(() => run.isEnabled()).toBe(true);
    expect(await page.getByRole('checkbox', { checked: true }).count()).toBe(2);
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          res.url().endsWith('/review/code'),
      ),
      run.press('Enter'),
    ]);
    expect(response.request().postDataJSON()).toMatchObject({
      check: { revision, lines: [2, 3] },
      headSha: await f.git('rev-parse', 'HEAD'),
    });
    expect(await response.json()).toMatchObject({
      success: true,
      data: { state: 'completed' },
    });
    await results.nth(1).waitFor();
    await results.first().getByText('2 passed', { exact: true }).waitFor();
    await results.first().press('Enter');
    await page.getByText('Amount -1 was rejected').waitFor();
    expect(await page.getByText('Failed', { exact: true }).count()).toBe(0);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
