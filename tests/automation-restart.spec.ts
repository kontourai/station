import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { RunSummary } from '@kontourai/station-contracts/runs';
import { expect, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { apiJson } from './helpers/live-station-task';
import {
  type StandInStation,
  startStandInStation,
} from './helpers/stand-in-engine';

/**
 * Station restarts while automations run. Each run says what happened, its
 * chat stands once under Needs you until somebody deals with it, and Continue
 * there gives the run its result. The engine is a stand-in program; the
 * restarts are real ones.
 */
const WAITED = 'Station restarted before you answered.';
const WORKED_ON = 'Station restarted while this was running.';

test.use({ locale: 'en-US', timezoneId: 'UTC' });
test.describe
  .serial('a restart while automations run', () => {
    test.setTimeout(420_000);
    let station: StandInStation;
    let model: Server;

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(600_000);
      station = await startStandInStation(testInfo, {
        name: 'automation-restart',
        installed: true,
        mode: 'signed-in',
      });
      // A local model that starts to answer and never ends, for the automation
      // that runs without a chat on Station's own engine.
      model = createServer((request, response) => {
        if (request.url?.startsWith('/api/tags')) {
          response.setHeader('content-type', 'application/json');
          response.end(
            JSON.stringify({ models: [{ name: 'stand-in:latest' }] }),
          );
          return;
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'One moment. ' }, finish_reason: null }] })}\n\n`,
        );
      });
      await new Promise<void>((resolve) =>
        model.listen(0, '127.0.0.1', resolve),
      );
      const config = join(station.live.home, 'config');
      const providers = join(config, 'providers.json');
      mkdirSync(config, { recursive: true });
      writeFileSync(
        providers,
        JSON.stringify([
          ...(existsSync(providers)
            ? JSON.parse(readFileSync(providers, 'utf8'))
            : []),
          {
            id: 'stand-in-model',
            type: 'ollama',
            name: 'Stand-in model',
            enabled: true,
            capabilities: ['llm'],
            config: {
              baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
              defaultModel: 'stand-in:latest',
            },
          },
        ]),
      );
      await station.restart();
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      model?.closeAllConnections();
      model?.close();
      await station?.stop(testInfo);
    });

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await station.open(page);
    });

    const chat = (page: Page) => page.locator('.chat-dock__body').first();
    const carryOn = (page: Page) =>
      chat(page).getByRole('button', { name: 'Continue', exact: true }).first();
    const automation = (name: string) =>
      `${station.live.ui}/automations/${name}`;
    const runs = (page: Page) =>
      page.getByRole('list', { name: 'Runs' }).getByRole('listitem');

    const listed = async (page: Page) =>
      (
        await apiJson<{
          data: {
            items: Array<{ interrupted?: unknown; acknowledgedAt?: string }>;
          };
        }>(page, '/api/attention')
      ).data.items
        .filter(({ acknowledgedAt }) => !acknowledgedAt)
        .map(({ interrupted }) => (interrupted ? 'cut off' : 'question'));

    async function add(
      page: Page,
      job: Record<string, unknown> & { name: string },
    ) {
      const made = await apiJson<{ success: boolean; error?: string }>(
        page,
        '/scheduler/jobs',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(job),
        },
      );
      expect(made, JSON.stringify(made)).toMatchObject({ success: true });
    }

    /** Run now answers when the run is over, so nobody waits for it here. */
    const runNow = (page: Page, name: string) =>
      page.evaluate((job) => {
        void fetch(`/scheduler/jobs/${job}/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }).catch(() => undefined);
      }, name);

    /** The agent of the stand-in engine, in a chat of the automation's own. */
    async function ownChat(page: Page) {
      const { data } = await apiJson<{
        data: Array<{ slug: string; name: string }>;
      }>(page, '/api/agents');
      const agent = data.find(({ name }) => /claude/i.test(name));
      expect(agent, data.map(({ slug }) => slug).join()).toBeTruthy();
      return { kind: 'dedicated', agent: agent!.slug };
    }

    /** At both widths and in both looks, for a person to look at. */
    async function pictures(page: Page, name: string) {
      const testInfo = test.info();
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme });
          await page.waitForTimeout(700);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth - innerWidth,
            ),
            `${name} is wider than ${width}`,
          ).toBeLessThanOrEqual(1);
          await page.screenshot({
            path: testInfo.outputPath(`${name}-${width}-${colorScheme}.png`),
            animations: 'disabled',
          });
        }
      }
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    async function says(page: Page, name: string, ...words: string[]) {
      await page.goto(automation(name));
      for (const word of words)
        await expect(runs(page).first()).toContainText(word, {
          timeout: 30_000,
        });
      await expect(runs(page)).toHaveCount(1);
      await expect(page.getByRole('main')).not.toContainText(
        /Outcome unknown|invocation/,
      );
    }

    test('one that asked stands once under Needs you, through every restart, until it is dealt with', async ({
      page,
    }) => {
      const target = await ownChat(page);
      await add(page, {
        name: 'gate-check',
        displayName: 'Evening gate check',
        cron: '0 19 * * *',
        prompt: 'Ask which gate.',
        target,
      });
      await runNow(page, 'gate-check');
      await expect
        .poll(() => listed(page), { timeout: 45_000 })
        .toEqual(['question']);
      // Its chat is on the screen when Station restarts.
      await page.goto(automation('gate-check'));
      await runs(page)
        .first()
        .getByRole('button', { name: /answer in chat|open in chat/i })
        .click();
      await expect(
        chat(page).getByText('Which gate should I name?').first(),
      ).toBeVisible({ timeout: 45_000 });
      await station.restart();
      await expect(carryOn(page)).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(() => listed(page), { timeout: 30_000 })
        .toEqual(['cut off']);
      await page.reload();
      await expect(carryOn(page)).toBeVisible({ timeout: 45_000 });
      expect(await listed(page)).toEqual(['cut off']);
      const address = page.url();
      await pictures(page, 'chat-cut-off');
      await says(page, 'gate-check', 'Interrupted', WAITED);
      await pictures(page, 'page-waiting');
      await page.goto(`${station.live.ui}/inbox`);
      await expect(
        page.getByRole('region', { name: 'Needs you 1' }).first(),
      ).toContainText('Evening gate check', { timeout: 30_000 });
      await pictures(page, 'inbox-needs-you');

      // After Mark done the list is already empty. Leaving the chat before
      // Station accepts Continue can cancel the request.
      const continueChat = async () => {
        const sent = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === '/api/orchestration/chat',
        );
        await carryOn(page).click();
        expect((await sent).ok()).toBe(true);
        await expect.poll(() => listed(page), { timeout: 30_000 }).toEqual([]);
      };

      // Cut off again while Continue works: one entry, with the newest reason.
      const continueAndRestart = async () => {
        station.hold(true);
        await page.goto(address);
        await continueChat();
        await page.goto(automation('gate-check'));
        await expect(runs(page).first()).toContainText('Working', {
          timeout: 30_000,
        });
        await station.restart();
        await expect
          .poll(() => listed(page).catch(() => []), { timeout: 60_000 })
          .toEqual(['cut off']);
        await says(page, 'gate-check', 'Interrupted', WORKED_ON);
      };
      await continueAndRestart();

      // Marked done, the entry goes; the run is still what it was.
      await page.goto(`${station.live.ui}/?dock=open&maximize=true`);
      await page
        .getByRole('complementary', { name: 'Chats', exact: true })
        .getByRole('region', { name: /^Needs you/ })
        .getByRole('button', { name: /^Evening gate check\b/ })
        .click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Mark done' }).click();
      await page.getByRole('button', { name: 'Dismiss notification' }).click();
      await expect.poll(() => listed(page), { timeout: 15_000 }).toEqual([]);
      await says(page, 'gate-check', 'Interrupted', WORKED_ON);

      // Continued and cut off once more, it is back, once.
      await continueAndRestart();

      station.hold(false);
      await page.goto(address);
      await continueChat();
      await says(page, 'gate-check', 'Worked');
      await expect(runs(page).first()).not.toContainText('Station restarted');
      await pictures(page, 'page-after-continue');
    });

    test('one that worked, one that runs once and one without a chat say so, and nothing starts again', async ({
      page,
    }) => {
      const target = await ownChat(page);
      await add(page, {
        name: 'stock-check',
        displayName: 'Weekly stock check',
        cron: '0 9 * * 1',
        prompt: 'Work until it stops.',
        target,
      });
      await add(page, {
        name: 'move-the-files',
        displayName: 'Move the old files',
        schedule: { kind: 'at', timeMs: Date.now() + 5_000 },
        prompt: 'Work until it stops.',
        target,
      });
      await add(page, {
        name: 'nightly-report',
        displayName: 'Nightly report',
        cron: '0 2 * * *',
        prompt: 'Write the report.',
      });
      station.clearLog();
      await runNow(page, 'stock-check');
      await runNow(page, 'nightly-report');
      // Navigation cancels in-flight requests. Wait for both manual runs
      // to reach the scheduler before leaving the page that started them.
      await expect
        .poll(
          async () => {
            const { data } = await apiJson<{ data: RunSummary[] }>(
              page,
              '/api/runs?source=schedule',
            );
            return data
              .filter((run) => run.status === 'running')
              .map((run) => run.sourceId);
          },
          { timeout: 30_000 },
        )
        .toEqual(expect.arrayContaining(['stock-check', 'nightly-report']));
      for (const name of ['stock-check', 'move-the-files', 'nightly-report']) {
        await page.goto(automation(name));
        await expect(runs(page).first()).toContainText('Working', {
          timeout: 90_000,
        });
      }
      const started = () =>
        station.log().filter((line) => line.includes('Work until it stops.'))
          .length;
      await expect.poll(started, { timeout: 30_000 }).toBe(2);
      await station.restart();

      await says(page, 'stock-check', 'Interrupted', WORKED_ON);
      await pictures(page, 'page-working');
      await says(page, 'move-the-files', 'Interrupted', WORKED_ON);
      await expect(page.getByRole('main')).not.toContainText('Done');
      await pictures(page, 'page-one-time');
      await says(page, 'nightly-report', 'Interrupted', WORKED_ON);
      await page.goto(`${station.live.ui}/automations`);
      await expect(
        page.getByRole('list', { name: 'Run outcomes' }),
      ).toContainText('Interrupted', { timeout: 30_000 });
      await pictures(page, 'list-and-legend');

      // Two chats need the person; the run without one has its one notice.
      await expect
        .poll(() => listed(page), { timeout: 30_000 })
        .toEqual(['cut off', 'cut off']);
      const notices = await apiJson<{
        data: Array<{ category: string; title: string; body?: string }>;
      }>(page, '/notifications?inbox=1');
      expect(
        notices.data
          .filter(({ category }) => category.startsWith('job-'))
          .map(({ category, title, body }) => [category, title, body]),
      ).toEqual([['job-interrupted', 'Nightly report', WORKED_ON]]);
      await page.goto(`${station.live.ui}/inbox`);
      await expect(page.getByRole('main')).toContainText('Nightly report', {
        timeout: 30_000,
      });
      await expect(page.getByRole('main')).not.toContainText('Failed');
      await pictures(page, 'inbox-notice');

      // Whoever pauses or deletes one is done with it: its entry goes, and only
      // its own.
      const act = (method: string, path: string) =>
        apiJson<{ success: boolean }>(page, `/scheduler/jobs/${path}`, {
          method,
        });
      expect(await act('PUT', 'stock-check/disable')).toEqual({
        success: true,
      });
      expect(await listed(page)).toEqual(['cut off']);
      await page.goto(`${station.live.ui}/inbox`);
      await expect(
        page.getByRole('region', { name: 'Needs you 1' }).first(),
      ).not.toContainText('Weekly stock check', { timeout: 30_000 });
      await pictures(page, 'inbox-after-pause');
      await says(page, 'stock-check', 'Interrupted', WORKED_ON);

      // Long enough for the scheduler to look once more by itself.
      await page.waitForTimeout(65_000);
      expect(started()).toBe(2);
      for (const name of ['stock-check', 'move-the-files'])
        await says(page, name, 'Interrupted');
      expect(await act('DELETE', 'move-the-files')).toEqual({ success: true });
      expect(await listed(page)).toEqual([]);
    });
  });
