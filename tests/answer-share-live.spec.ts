import { rmSync } from 'node:fs';
import {
  ANSWER_SHARE_DEFAULT_TTL_MS,
  ANSWER_SHARE_PERMALINK_PATH,
  ANSWER_SHARE_ROUTE_PREFIX,
  type AnswerShareMintResult,
  type AnswerSharePayload,
  answerSharePermalink,
  PUBLIC_ANSWER_SHARE_VIEW_PATH,
} from '@kontourai/station-contracts/answer-share';
import { expect, type Page } from '@playwright/test';
import { localLabEnvironment } from '../scripts/lib/local-collaboration-process.mjs';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import { ensureChatDockOpen } from './helpers/agents-journey';
import { modelConnectionFixture } from './helpers/connection-fixtures';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import {
  allocateLiveStation,
  apiJson,
  prepareLiveStationBuild,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';
import { pairBrowser } from './live/helpers/station-instance.mjs';

const PROMPT = 'Private planning question 492. When can we launch?';
const INSTRUCTION = 'Private instruction 783. Answer briefly.';
const ANSWER = '**Launch on Friday**\n\n<em>Morning</em>';

// The browser briefly holds the single-use bootstrap and the live answer link.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function post<T>(page: Page, path: string, body: unknown) {
  const result = await apiJson<{ success: boolean; data: T }>(page, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(result.success).toBe(true);
  return result.data;
}

async function openLink(page: Page, permalink: string, expectedStatus: number) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === PUBLIC_ANSWER_SHARE_VIEW_PATH,
    ),
    page.goto(permalink),
  ]);
  expect(response.status()).toBe(expectedStatus);
  expect(await response.request().headerValue('authorization')).toBeNull();
  expect(new URL(page.url()).hash.length).toBe(0);
  const body = await response.text();
  expect(body).not.toContain(PROMPT);
  expect(body).not.toContain(INSTRUCTION);
  return JSON.parse(body);
}

test('an unpaired reader can open exactly one chat answer until revocation or expiry', async ({
  page: operator,
  browser,
  browserName,
}, testInfo) => {
  testInfo.setTimeout(420_000);
  const live = await allocateLiveStation(
    'station-answer-share-',
    'e2e-extended',
  );
  const environment = {
    ...localLabEnvironment(),
    STATION_E2E_SUPPRESS_NATIVE_ENGINE_ADOPTION: '1',
    OTEL_SDK_DISABLED: 'true',
    AWS_EC2_METADATA_DISABLED: 'true',
  };
  const prompts: string[] = [];
  const model = await startOllamaFixture(
    'answer-share:latest',
    (body) => prompts.push(JSON.stringify(body)),
    ANSWER,
  );
  const reader = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
  });
  try {
    await prepareLiveStationBuild(live, environment);
    await startStation(live, false, {
      logFile: testInfo.outputPath('answer-share.log'),
      environment,
    });
    const credential = readE2EOperatorCredential(live.home);
    await seedE2EFirstRunDecision(live.api, credential);
    await seedE2EUsageTelemetryDisclosure(live.api, credential);
    await pairBrowser(operator, {
      root: process.cwd(),
      instance: live.instance,
      serverPort: live.serverPort,
      uiOrigin: live.ui,
    });
    await post(
      operator,
      '/api/connections',
      modelConnectionFixture({
        id: 'answer-share-model',
        config: { baseUrl: model.origin, defaultModel: model.model },
      }),
    );
    await post(operator, '/agents', {
      slug: 'answer-share',
      name: 'Launch planner',
      prompt: INSTRUCTION,
    });
    await operator.goto(live.ui);
    const draft = operator.getByRole('form', { name: 'Start work' });
    await (
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', { name: /^Agent:/ }),
      )
    ).click();
    await operator
      .getByRole('dialog', { name: 'Choose agent' })
      .locator('[data-agent-slug="answer-share"]')
      .click();
    await closeRunSetup(operator);
    await draft
      .getByRole('textbox', { name: 'What would you like done?', exact: true })
      .fill(PROMPT);
    await draft.getByRole('button', { name: 'Start', exact: true }).click();
    await ensureChatDockOpen(operator);
    const chat = operator.locator('#chat-dock');
    const answer = chat.getByRole('article').filter({
      has: operator.getByText('Launch on Friday', { exact: true }),
    });
    await expect(answer).toBeVisible({ timeout: 30_000 });
    for (const marker of [PROMPT, INSTRUCTION]) {
      expect(prompts.some((request) => request.includes(marker))).toBe(true);
    }
    await answer
      .getByRole('button', { name: 'More answer actions' })
      .press('Enter');
    await operator.getByRole('menuitem', { name: 'Answer details' }).click();
    const dialog = operator.getByRole('dialog', { name: 'Provenance' });
    const share = dialog.getByRole('button', { name: /^Share answer \(turn / });
    await expect(
      dialog.getByText(/Anyone with the link.*reader’s own computer/),
    ).toBeVisible();
    await dialog.screenshot({
      path: testInfo.outputPath('before-sharing.png'),
    });
    await share.click();
    const output = dialog.getByLabel('Answer link', { exact: true });
    const permalink = await output.textContent();
    if (!permalink) throw new Error('Share answer did not display a link');
    const url = new URL(permalink);
    expect(url.origin + url.pathname + url.search).toBe(
      live.ui + ANSWER_SHARE_PERMALINK_PATH,
    );
    expect(url.hash.startsWith('#t=')).toBe(true);

    const copy = dialog.getByRole('button', { name: /^Copy link \(turn / });
    await expect(copy).toBeEnabled();
    await expect(copy).not.toHaveAttribute('aria-busy', 'true');
    await copy.click();
    await expect(copy).toBeEnabled();
    await expect(
      dialog.getByText(/expires .*Revoke it in Settings/),
    ).toBeVisible();
    expect((await output.textContent()) === permalink).toBe(true);
    const row = await dialog.locator('.share-answer__row').boundingBox();
    const button = await copy.boundingBox();
    if (!row || !button) throw new Error('The copy action is missing');
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(
      Math.abs(row.x + row.width - button.x - button.width),
    ).toBeLessThanOrEqual(1);
    await dialog.screenshot({
      path: testInfo.outputPath('after-sharing.png'),
      mask: [output],
      maskColor: '#9698a2',
    });

    const page = await reader.newPage();
    const result: AnswerSharePayload = await openLink(page, permalink, 200);
    expect(result).toMatchObject({
      state: 'ok',
      answer: { blocks: [{ type: 'text', text: ANSWER }], omittedBlocks: 0 },
      provenance: {
        sources: { state: 'unavailable' },
        routingReceipt: { state: 'unavailable' },
        trustReport: { state: 'unavailable' },
      },
    });
    const { sessionId, turnId } = result.answer;
    const label = `Link ${result.share.id.slice(-8)}`;
    await expect(dialog.getByText(label, { exact: false })).toBeVisible();
    expect(
      Date.parse(result.share.expiresAt) - Date.parse(result.share.createdAt),
    ).toBe(ANSWER_SHARE_DEFAULT_TTL_MS);
    const main = page.getByRole('main', { name: 'Shared answer' });
    const article = main.getByRole('article');
    await expect(article).toHaveText(ANSWER);
    await expect(article.locator('strong, em, a')).toHaveCount(0);
    const sources = main.getByRole('region', {
      name: `Answer provenance for turn ${turnId}`,
    });
    await expect(main.getByText('Read-only', { exact: true })).toBeVisible();
    const disclosure = sources.getByRole('button', { expanded: false });
    // macOS WebKit uses Option-Tab to include buttons in keyboard navigation.
    const focusKey =
      process.platform === 'darwin' && browserName === 'webkit'
        ? 'Alt+Tab'
        : 'Tab';
    await page.keyboard.press(focusKey);
    await expect(disclosure).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      sources.getByText('Model requested', { exact: true }),
    ).toBeVisible();
    await expect(sources).toContainText(model.model);
    await expect(main.getByText(/Shared .*expires/)).toBeVisible();
    await expect(page.locator('body')).not.toContainText(PROMPT);
    await expect(page.locator('body')).not.toContainText(INSTRUCTION);
    await expect(page.getByRole('textbox')).toHaveCount(0);
    expect(
      (await reader.request.get(live.ui + ANSWER_SHARE_ROUTE_PREFIX)).status(),
    ).toBe(401);
    expect(
      (
        await reader.request.delete(
          `${live.ui}${ANSWER_SHARE_ROUTE_PREFIX}/${result.share.id}`,
        )
      ).status(),
    ).toBe(401);
    for (const theme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(() => document.fonts.ready);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        if (width === 390) {
          for (const button of [
            sources.getByRole('button', { expanded: true }),
            sources.getByRole('button', { name: 'Copy', exact: true }),
          ]) {
            expect(
              await button.evaluate(
                (node) => node.getBoundingClientRect().height,
              ),
            ).toBeGreaterThanOrEqual(44);
          }
          const lines = await sources
            .getByText(turnId, { exact: true })
            .evaluate((node) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return range.getClientRects().length;
            });
          expect(lines).toBeLessThanOrEqual(3);
        }
        await page.screenshot({
          path: testInfo.outputPath(`reader-${width}-${theme}.png`),
          fullPage: true,
        });
      }
    }

    const settings = operator.locator('#section-answer-shares');
    const revoke = settings.getByRole('button', {
      name: `Revoke ${label}`,
      exact: true,
    });
    const confirm = settings.getByRole('button', {
      name: `Revoke ${label} now`,
      exact: true,
    });
    for (const theme of ['light', 'dark'] as const) {
      await operator.goto(`${live.ui}/appearance`);
      const mode = operator.getByRole('radiogroup', {
        name: 'Mode',
        exact: true,
      });
      const saved = operator.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/me/preferences' &&
          response.request().method() === 'PATCH' &&
          response.request().postDataJSON()?.theme === theme,
      );
      await mode
        .getByText(theme === 'light' ? 'Light' : 'Dark', { exact: true })
        .click();
      expect(await (await saved).json()).toMatchObject({
        success: true,
        data: { values: { theme } },
      });
      await operator.goto(`${live.ui}/settings`);
      await expect(operator.locator('html')).toHaveAttribute(
        'data-theme',
        theme,
      );
      const picker = operator.getByRole('combobox', {
        name: 'Settings section',
        exact: true,
      });
      const link = operator
        .getByRole('navigation', { name: 'Settings sections', exact: true })
        .getByRole('link', { name: 'Privacy & sharing', exact: true });
      await expect(picker.or(link)).toBeVisible();
      if (await picker.isVisible()) {
        await picker.selectOption({ label: 'Privacy & sharing' });
      } else {
        await link.click();
      }
      await expect(
        settings.getByRole('button', { name: /^Revoke Link / }),
      ).toHaveCount(1);
      await expect(settings.getByText('Live', { exact: true })).toBeVisible();
      for (const width of [1440, 390]) {
        await operator.setViewportSize({ width, height: 844 });
        if (width === 390) {
          // An open conversation can cover Settings when the dock moves below it.
          const handle = chat.getByRole('separator', {
            name: 'Resize chat dock',
          });
          await expect(handle).toHaveAttribute(
            'aria-valuetext',
            /^(collapsed|half|tall|full)$/,
          );
          // New chat and an existing conversation share the resize handle.
          for (const state of ['full', 'tall', 'half']) {
            if ((await handle.getAttribute('aria-valuetext')) === state) {
              await handle.press('ArrowDown');
              await expect(handle).not.toHaveAttribute('aria-valuetext', state);
            }
          }
          await expect(handle).toHaveAttribute('aria-valuetext', 'collapsed');
        }
        const details = settings
          .locator('summary')
          .filter({ hasText: turnId.slice(-8) });
        await details.click();
        await expect(settings.getByText(turnId, { exact: true })).toBeVisible();
        await details.click();
        await revoke.press('Enter');
        const cancel = settings.getByRole('button', {
          name: `Cancel revoking ${label}`,
          exact: true,
        });
        await expect(cancel).toBeFocused();
        const group = settings.getByRole('group', {
          name: label,
        });
        const bounds = await group.evaluate((node) => {
          const [first, last] = node.querySelectorAll('button');
          const a = first.getBoundingClientRect();
          const b = last.getBoundingClientRect();
          const row = node.parentElement!.getBoundingClientRect();
          return {
            height: Math.min(a.height, b.height),
            gap: b.left - a.right,
            edge: Math.abs(row.right - b.right),
            right: row.right,
          };
        });
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(bounds.gap).toBeGreaterThanOrEqual(0);
        expect(bounds.edge).toBeLessThanOrEqual(1);
        expect(bounds.right).toBeLessThanOrEqual(width);
        await expect(confirm).toBeVisible();
        await settings.evaluate((node) =>
          node.scrollIntoView({ block: 'center', behavior: 'instant' }),
        );
        await settings.screenshot({
          animations: 'disabled',
          path: testInfo.outputPath(`settings-${width}-${theme}.png`),
        });
        await operator.keyboard.press('Enter');
        await expect(revoke).toBeFocused();
      }
      await operator.setViewportSize({ width: 1440, height: 844 });
    }
    await revoke.click();
    await confirm.click();
    await expect(settings.getByText('Revoked', { exact: true })).toBeVisible();
    await expect(revoke).toHaveCount(0);

    // The reader already received the first copy. Revocation governs new reads.
    const reopened = page;
    const revoked = await openLink(reopened, permalink, 403);
    expect(revoked).toMatchObject({
      state: 'refused',
      reason: 'share-revoked',
    });
    expect(revoked).not.toHaveProperty('answer');
    await expect(
      reopened.getByRole('heading', { name: 'This share was revoked' }),
    ).toBeVisible();
    await expect(reopened.getByRole('article')).toHaveCount(0);

    // The UI always issues a seven-day link. Exercise expiry through the API's real TTL.
    const short = await post<AnswerShareMintResult>(
      operator,
      ANSWER_SHARE_ROUTE_PREFIX,
      {
        sessionId,
        turnId,
        ttlMs: 8_000,
      },
    );
    await operator.reload();
    const shortRevoke = settings.getByRole('button', {
      name: `Revoke Link ${short.share.id.slice(-8)}`,
    });
    await expect(shortRevoke).toBeVisible();
    const secondLink = answerSharePermalink(live.ui, short.token);
    expect(await openLink(page, secondLink, 200)).toMatchObject({
      state: 'ok',
      share: { id: short.share.id },
    });
    await expect(article).toHaveText(ANSWER);
    await expect(settings.getByText('Expired', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(shortRevoke).toHaveCount(0);
    const expiredPage = page;
    const expired = await openLink(
      expiredPage,
      answerSharePermalink(live.ui, short.token),
      410,
    );
    expect(expired).toMatchObject({
      state: 'refused',
      reason: 'share-expired',
    });
    expect(expired).not.toHaveProperty('answer');
    await expect(
      expiredPage.getByRole('heading', { name: 'This share has expired' }),
    ).toBeVisible();
    await expect(expiredPage.getByRole('article')).toHaveCount(0);
  } finally {
    try {
      await stopStation(live, { environment });
      rmSync(stationRootForLiveHome(live.home), {
        recursive: true,
        force: true,
      });
    } finally {
      await Promise.all([reader.close(), closeFixtureServer(model.server)]);
    }
  }
});
