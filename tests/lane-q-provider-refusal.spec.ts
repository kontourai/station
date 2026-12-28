import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page } from '@playwright/test';
import { build } from 'esbuild';
import {
  foregroundMessageReceiptEnvelope,
  foregroundProviderAmbiguityRefusal,
} from './helpers/execution-receipt';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  captureProviderEvidence,
  expectProviderSentenceSpacing,
  expectProviderTouchArea,
} from './helpers/lane-q-capture';
import { STATUS_READY } from './helpers/orchestration';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test.describe('foreground delivery with unavailable assets after dispatch', () => {
  let assets: Map<string, string>;

  test.beforeAll(async () => {
    const output = await build({
      stdin: {
        contents:
          "export { ChatHttpError, continueExecutionMessage, sentTurnKey } from '@kontourai/station-sdk/client';",
        resolveDir: root,
      },
      entryNames: 'entry',
      platform: 'browser',
      format: 'esm',
      bundle: true,
      splitting: true,
      write: false,
      outdir: 'delivery-fixture',
      logLevel: 'silent',
    });
    assets = new Map(
      output.outputFiles.map((file) => [
        file.path.split('/').pop()!,
        file.text,
      ]),
    );
  });

  for (const outcome of ['accepted', 'refused'] as const) {
    test(`the SDK keeps ${outcome} delivery evidence when assets fail after dispatch`, async ({
      page,
    }) => {
      const requests: unknown[] = [];
      await page.route('http://station.test/', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
      );
      await page.route('http://station.test/sdk/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        const asset = assets.get(path.slice('/sdk/'.length));
        return !asset || requests.length
          ? route.abort()
          : route.fulfill({ contentType: 'text/javascript', body: asset });
      });
      await page.route(
        'http://station.test/api/**',
        rejectUnexpectedFixtureRequest,
      );
      await page.route(
        'http://station.test/api/orchestration/chat/refusal-fixture/continue',
        (route) => {
          if (route.request().method() !== 'POST')
            return rejectUnexpectedFixtureRequest(route);
          requests.push(route.request().postDataJSON());
          return route.fulfill(
            outcome === 'accepted'
              ? {
                  json: foregroundMessageReceiptEnvelope({
                    conversationId: 'refusal-fixture',
                    providerTurnId: 'exact-provider-turn',
                  }),
                }
              : foregroundProviderAmbiguityRefusal('Fixture refusal'),
          );
        },
      );

      await page.goto('http://station.test/');
      const result = await page.evaluate(async (entry) => {
        const sdk: typeof import('@kontourai/station-sdk/client') =
          await import(entry);
        try {
          const receipt = await sdk.continueExecutionMessage(
            location.origin,
            'refusal-fixture',
            { message: 'Prepare the summary', clientTurnId: 'fixture-key' },
          );
          return {
            outcome: 'accepted',
            providerTurnId: receipt.providerTurnId,
            clientTurnId: receipt.clientTurnId,
          };
        } catch (error) {
          if (!(error instanceof sdk.ChatHttpError)) throw error;
          return {
            outcome: 'refused',
            code: error.code,
            phase: error.failurePhase,
            stationEnvelope: error.stationEnvelope,
            clientTurnId: sdk.sentTurnKey(error),
          };
        }
      }, '/sdk/entry.js');

      expect(requests).toEqual([
        { message: 'Prepare the summary', clientTurnId: 'fixture-key' },
      ]);
      expect(result).toEqual(
        outcome === 'accepted'
          ? {
              outcome,
              providerTurnId: 'exact-provider-turn',
              clientTurnId: 'fixture-key',
            }
          : {
              outcome,
              code: 'model_provider_ambiguous',
              phase: 'refused',
              stationEnvelope: true,
              clientTurnId: 'fixture-key',
            },
      );
    });
  }
});

let javascript = '';
let css = '';

test.beforeAll(async () => {
  const result = await build({
    absWorkingDir: root,
    stdin: {
      contents: [
        "import './src-ui/src/index.css'",
        "import './src-ui/src/views/page-layout.css'",
        "import './src-ui/src/components/notifications/NotificationHistory.css'",
        "import './src-ui/src/components/chat-start/ChatStart.css'",
        "import './src-ui/src/__tests__/fixtures/lane-q-provider-visuals.fixture.tsx'",
      ].join('\n'),
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'browser',
    jsx: 'automatic',
    format: 'iife',
    write: false,
    outdir: 'provider-visuals-bundle',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"production"}',
    },
    loader: {
      '.woff2': 'dataurl',
      '.woff': 'dataurl',
      '.svg': 'dataurl',
      '.png': 'dataurl',
    },
    plugins: [
      {
        name: 'local-provider-visual-fixture',
        setup(builder) {
          builder.onResolve(
            { filter: /^\/(fonts\/|provider-icons\/|favicon)/ },
            (args) => ({
              path: join(root, 'src-ui/public', args.path.slice(1)),
            }),
          );
          builder.onResolve({ filter: /\/ApiBaseContext$/ }, (args) => ({
            path: args.path,
            namespace: 'fixture-api',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture-api' }, () => ({
            contents: `
              export const ApiBaseProvider = ({children}) => children;
              export const useApiBase = () => ({apiBase: window.location.origin});
              export const useHostRequestAuthorityScope = () => undefined;
              export const useNativeRelayAccountSession = () => ({});
            `,
          }));
        },
      },
    ],
  });
  javascript = result.outputFiles.find((file) =>
    file.path.endsWith('.js'),
  )!.text;
  css = result.outputFiles.find((file) => file.path.endsWith('.css'))!.text;
});

async function mount(page: Page, fixture: string, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await page.route(
    'http://station.test/api/**',
    rejectUnexpectedFixtureRequest,
  );
  await page.route('http://station.test/api/system/status', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      contentType: 'application/json',
      body: STATUS_READY,
    });
  });
  await page.route(/^http:\/\/station\.test\/(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto(`http://station.test/?fixture=${fixture}`);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: javascript });
}

async function expectRecovery(target: Locator, width: number) {
  const link = target.getByRole('link', { name: 'Open providers' });
  await expect(link).toHaveAttribute('href', '/customize/providers');
  if (width === 390) await expectProviderTouchArea(link);
}

test('provider refusal evidence for a reader and a queued message at phone width', async ({
  page,
}, info) => {
  await mount(page, 'reader-bubble', 390);
  const bubble = page.locator('.message.user');
  await expect(
    bubble.getByText('Ask the Station owner to turn one off.'),
  ).toBeVisible();
  await expect(
    bubble.getByRole('link', { name: 'Open providers' }),
  ).toHaveCount(0);
  await captureProviderEvidence(bubble, info, 'reader-bubble-390');
  await mount(page, 'outbox', 390);
  const row = page.locator('.queued-message');
  await expect(row.locator('.queued-message__delivery-note')).toContainText(
    'Couldn’t start: more than one provider',
  );
  await expect(row.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await expect(
    row.getByText('Ask the Station owner to turn one off.'),
  ).toBeVisible();
  await captureProviderEvidence(row, info, 'outbox-390');
});

for (const width of [390, 1280]) {
  test(`provider refusal evidence for setup and Inbox at ${width}px`, async ({
    page,
  }, info) => {
    await mount(page, 'setup', width);
    const setup = page.getByRole('region', { name: 'Set up an engine' });
    await expect(setup.getByText('Station', { exact: true })).toBeVisible();
    await expect(
      setup.getByText('Needs: one provider turned on, or a default chosen'),
    ).toBeVisible();
    await expectRecovery(setup, width);
    await captureProviderEvidence(setup, info, `station-agent-setup-${width}`);
    for (const [scene, label, name] of [
      ['inbox', 'Inbox session failure', 'inbox-card'],
      ['inbox-history', 'History session failure', 'inbox-history'],
      ['inbox-notification', 'History turn failure', 'coded-notification'],
    ]) {
      await mount(page, scene, width);
      const row = page.getByRole('region', { name: label });
      await expect(row).toContainText(/more than one provider/i);
      await expectRecovery(row, width);
      await captureProviderEvidence(row, info, `${name}-${width}`);
    }
  });
}

test('historical provider failure on Home and the dock hover card', async ({
  page,
}, info) => {
  await mount(page, 'work', 1280);
  const home = page.getByRole('region', { name: 'Home Continue' });
  const dock = page.getByRole('region', { name: 'Dock Chats' });
  for (const [row, name] of [
    [home, 'home-failed'],
    [dock, 'dock-failed'],
  ] as const) {
    await expect(row).toContainText('Failed');
    await expect(row).toContainText('more than one provider');
    await expect(row).not.toContainText('LLM provider connections');
    await captureProviderEvidence(row, info, `${name}-1280`);
  }
  await dock
    .getByRole('button', { name: /^Prepare the release summary/ })
    .hover();
  const hover = page
    .getByRole('tooltip')
    .filter({ hasText: 'more than one provider' });
  await expectRecovery(hover, 1280);
  await captureProviderEvidence(hover, info, 'dock-hover-1280');
});

test('historical provider failure in the dock long-press sheet', async ({
  page,
}, info) => {
  await mount(page, 'work', 390);
  const row = page
    .getByRole('region', { name: 'Dock Chats' })
    .getByRole('button', { name: /^Prepare the release summary/ });
  const bounds = await row.boundingBox();
  if (!bounds) throw new Error('Expected the fixture row to be laid out');
  const touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
    ],
  });
  try {
    const sheet = page.getByRole('dialog', {
      name: 'Details for Prepare the release summary',
    });
    await expectRecovery(sheet, 390);
    await expectProviderSentenceSpacing(
      sheet.locator('.chat-dock-inbox-hover-card__notice'),
    );
    await captureProviderEvidence(sheet, info, 'dock-long-press-390');
  } finally {
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await touch.detach();
  }
});

test('the paired session failure banners put the touch action on the line under the sentence and keep Details closed', async ({
  page,
}, info) => {
  await mount(page, 'session', 390);
  for (const [id, name] of [
    ['chat-dock-session-failure', 'dock-session-banner'],
    ['session-failure', 'session-detail-banner'],
  ]) {
    const banner = page.getByTestId(id);
    // #6208: the banner is the shared ErrorState; the provider sentence is its
    // title and the recovery link sits on the line under it.
    await expectRecovery(banner.locator('.empty__description'), 390);
    await expectProviderSentenceSpacing(banner.locator('.empty__label'));
    // The link line follows the sentence by at most one of its lines: the
    // link's touch padding must not open a gap above it. Measured on the
    // link's text itself, since the padded link box rightly reaches up over
    // the sentence's last line on a touch screen.
    const gap = await banner.evaluate((node) => {
      const label = node.querySelector('.empty__label')!;
      const line = node.querySelector('.empty__description')!;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT, {
        acceptNode: (candidate) =>
          candidate.textContent?.trim()
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP,
      });
      const words = walker.nextNode()!;
      const text = document.createRange();
      text.selectNodeContents(words);
      const first = text.getClientRects()[0]!;
      const probe = document.createElement('span');
      probe.style.cssText =
        'position:absolute;visibility:hidden;block-size:1lh';
      line.append(probe);
      const lineHeight = probe.getBoundingClientRect().height;
      probe.remove();
      return {
        gap: first.top - label.getBoundingClientRect().bottom,
        lineHeight,
      };
    });
    expect(gap.gap).toBeGreaterThanOrEqual(-1);
    expect(gap.gap).toBeLessThanOrEqual(gap.lineHeight);
    await expect(banner.locator('details')).toHaveJSProperty('open', false);
    await captureProviderEvidence(banner, info, `${name}-390`);
  }
});

test('the named in-app toast and primary automation recovery action', async ({
  page,
}, info) => {
  await mount(page, 'toast', 390);
  const toast = page
    .getByTestId('toast-card')
    .filter({ hasText: 'Release Helper' });
  const reason = toast.getByText(
    'Release Helper (Station) couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
    { exact: true },
  );
  await expect(reason).toBeVisible();
  expect(
    await reason.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await expectRecovery(toast, 390);
  await captureProviderEvidence(toast, info, 'toast-390');
  await mount(page, 'automation', 1280);
  const pause = page.getByRole('region', { name: 'Why it paused' });
  await expect(
    pause.getByRole('button', { name: 'Open providers' }),
  ).toBeVisible();
  await captureProviderEvidence(pause, info, 'automation-paused-1280');
});
