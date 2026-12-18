/**
 * @vitest-environment jsdom
 *
 * The chat dock's failed-session banner, measured in a real Chromium at a
 * phone viewport. On a 390px phone it ran edge to edge while its siblings
 * above the composer kept the dock's 12px gutter.
 *
 * Its inset was a one-class rule in `index.css` (`.chat-dock__session-failure`)
 * that tied `SessionFailureAlert.css`'s `.session-failure { margin: 0 }` on
 * specificity, so it lost whenever that sheet came later — which it does in
 * production, where the dock is a lazy chunk whose stylesheets are injected
 * after the entry sheet. jsdom resolves no cascade, so this renders the REAL
 * banner's markup into Chromium with the REAL source stylesheets in BOTH
 * injection orders and measures its box.
 *
 * PRECONDITION / RESOURCE CLASSIFICATION: a real Chromium via
 * `@playwright/test` (`npm run install:playwright`), listed in
 * `scripts/vitest-resource-manifest.mjs`'s `PROCESS_HEAVY_VITEST_FILES`.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE } from '@kontourai/station-contracts/managed-model-binding';
import { chromium } from '@playwright/test';
import { render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  isWslHost,
  WSL_QUARANTINE_REASON,
} from '../../../../../scripts/lib/wsl-host-class.mjs';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { minimumMeasuredSize } from '../../../../../tests/helpers/touch-target';
import { QueuedMessages } from '../../chat/QueuedMessages';
import { SessionFailureAlert } from '../../session-failure/SessionFailureAlert';
import { ErrorState } from '../../state';
import { DEFAULT_DOCK_SNAP, dockSnapPixels } from '../dockSnap';

// Geometry uses the real queue markup; its mutation ports are not invoked.
vi.mock('../../../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({
    updateChat: vi.fn(),
    removeQueuedMessage: vi.fn(),
    editQueuedMessage: vi.fn(),
    reorderQueuedMessage: vi.fn(),
  }),
}));

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../../');
const SHEETS = {
  index: resolve(HERE, '../../../index.css'),
  controls: resolve(HERE, '../../control-surfaces.css'),
  chat: resolve(HERE, '../../chat/chat.css'),
  failure: resolve(HERE, '../../session-failure/SessionFailureAlert.css'),
  pending: resolve(HERE, '../../chat/QueuedMessages.css'),
  error: resolve(REPO_ROOT, 'packages/sdk/src/components/ErrorState.css'),
  state: resolve(HERE, '../../state/state-family.css'),
} as const;

/** The two orders a bundler may inject the dock chunk's sheets in. */
const ORDERS = {
  'chunk sheets after the entry sheet': [
    'index',
    'controls',
    'chat',
    'failure',
    'pending',
    'error',
    'state',
  ],
  'chunk sheets before the entry sheet': [
    'failure',
    'pending',
    'error',
    'state',
    'chat',
    'controls',
    'index',
  ],
} as const satisfies Record<string, ReadonlyArray<keyof typeof SHEETS>>;

/** The dock's gutter, the inset the banner's siblings use. */
const DOCK_GUTTER_PX = 12;

function fixtureMarkup(): string {
  const { container, unmount } = render(
    <div className="chat-dock__body">
      <SessionFailureAlert
        failureText="Internal error: Cannot connect to API: Unable to connect. Is the computer able to access the url?"
        className="chat-dock__session-failure"
        testId="chat-dock-session-failure"
        note="You can send a message to try to continue this chat."
      />
    </div>,
  );
  const markup = container.innerHTML;
  unmount();
  return markup;
}

function fixtureHtml(
  order: ReadonlyArray<keyof typeof SHEETS>,
  markup = fixtureMarkup(),
  theme: 'dark' | 'light' = 'dark',
): string {
  const css = order.map((sheet) => resolveCssImports(SHEETS[sheet])).join('\n');
  assertNoImportsSurvive(css);
  return `<!doctype html>
<html data-theme="${theme}">
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>${css}</style>
  </head>
  <body style="margin:0">${markup}</body>
</html>`;
}

function pendingFailureMarkup(): string {
  const { container, unmount } = render(
    <div className="chat-dock__body" style={{ height: 280 }}>
      <ErrorState
        variant="compact"
        title="Could not read this Station's chat records"
        description="Showing the chat this browser still holds."
        action={<button type="button">Retry</button>}
      />
      <div className="chat-messages">Retained conversation</div>
      <QueuedMessages
        sessionId="unconfirmed"
        messages={[]}
        outbox={{
          count: 1,
          needsReview: true,
          notSent: false,
          node: <button type="button">Check</button>,
        }}
      />
      {/* The measured composer footprint from the real short dock. */}
      <div className="chat-input" style={{ height: 160, flexShrink: 0 }}>
        <textarea aria-label="Message" />
        <div className="chat-controls-row">
          <button type="button">Send</button>
        </div>
      </div>
    </div>,
  );
  const markup = container.innerHTML;
  unmount();
  return markup;
}

/** A failed history refresh over the rows the dock still holds. */
function failedRefreshMarkup(): string {
  const { container, unmount } = render(
    <div className="chat-dock__body" style={{ height: 480 }}>
      <ErrorState
        variant="compact"
        title="Couldn't refresh messages"
        description="Could not reach Station. Check the connection, then try again."
        onRetry={() => {}}
      />
      <div className="chat-messages">
        <div data-testid="held-row">Held message</div>
      </div>
    </div>,
  );
  const markup = container.innerHTML;
  unmount();
  return markup;
}

function shortDockFailureMarkup(viewportHeight: number): string {
  const dockHeight = dockSnapPixels(DEFAULT_DOCK_SNAP, { viewportHeight });
  const { container, unmount } = render(
    <section
      className="chat-dock"
      style={{ height: dockHeight, position: 'relative' }}
    >
      <header className="chat-dock__header">Chat</header>
      <div className="chat-dock__body">
        <SessionFailureAlert
          failureText={`Station agent did not accept the task turn: ${AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE}`}
          className="chat-dock__session-failure"
        />
        <div className="chat-messages">Previous messages</div>
        <div className="chat-input" style={{ height: 160, flexShrink: 0 }}>
          <textarea aria-label="Message" />
        </div>
      </div>
    </section>,
  );
  const markup = container.innerHTML;
  unmount();
  return markup;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
// Same WSL2 host-class quarantine as the sibling Chromium files
// (station#4177): the cases skip there and the sentinel below names why.
const wslQuarantinedHost = isWslHost();

describe.skipIf(!chromiumAvailable || wslQuarantinedHost)(
  'chat dock failed-session banner at 390x844',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;

    beforeAll(async () => {
      browser = await chromium.launch();
    });

    afterAll(async () => {
      await browser?.close();
    });

    for (const [name, order] of Object.entries(ORDERS)) {
      test(`Details is hit-testable at the default 1440×600 dock height, ${name}`, async () => {
        const height = 600;
        const page = await browser.newPage({
          viewport: { width: 1440, height },
        });
        try {
          await page.setContent(
            fixtureHtml(order, shortDockFailureMarkup(height)),
          );
          const hit = await page.locator('summary').evaluate((summary) => {
            const box = summary.getBoundingClientRect();
            return summary.contains(
              document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              ),
            );
          });
          expect(hit).toBe(true);
          await page.locator('summary').click({ timeout: 2000 });
          expect(
            await page
              .locator('details')
              .evaluate((details) => details.hasAttribute('open')),
          ).toBe(true);
        } finally {
          await page.close();
        }
      });
      for (const width of [390, 1280]) {
        test(`keeps Pending messages clickable beside a failed read at ${width}px, ${name}`, async () => {
          const page = await browser.newPage({
            viewport: { width, height: 720 },
          });
          try {
            await page.setContent(fixtureHtml(order, pendingFailureMarkup()));
            const toggle = page.getByRole('button', {
              name: '1 pending message, needs review',
              exact: true,
            });
            await toggle.click({ timeout: 2_000 });
            expect(
              await toggle.evaluate(
                (element) => document.activeElement === element,
              ),
            ).toBe(true);
            expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(
              minimumMeasuredSize(24),
            );
          } finally {
            await page.close();
          }
        });
      }
      for (const width of [390, 1440])
        for (const theme of ['dark', 'light'] as const)
          test(`a failed refresh starts and ends where the messages under it do at ${width}px ${theme}, ${name}`, async () => {
            const page = await browser.newPage({
              viewport: { width, height: 844 },
              hasTouch: width === 390,
              isMobile: width === 390,
            });
            try {
              await page.setContent(
                fixtureHtml(order, failedRefreshMarkup(), theme),
              );
              const box = async (selector: string) => {
                const measured = await page.locator(selector).boundingBox();
                if (!measured) throw new Error(`${selector} has no box`);
                return measured;
              };
              const row = await box('[data-testid="held-row"]');
              const mark = await box('.error-state .empty__icon');
              const action = await box('.error-state .empty__action');
              const retry = await box('.error-state .empty__action .button');
              // The old banner's text began 25px in, over rows that begin
              // at the transcript's gutter (15.6px here on a phone).
              expect(mark.x).toBeCloseTo(row.x, 1);
              expect(action.x + action.width).toBeCloseTo(row.x + row.width, 1);
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth),
              ).toBe(width);
              if (width === 390)
                expect(retry.height).toBeGreaterThanOrEqual(
                  minimumMeasuredSize(44),
                );
            } finally {
              await page.close();
            }
          });
      test(`keeps the dock gutter on both sides, ${name}`, async () => {
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
        });
        try {
          await page.setContent(fixtureHtml(order));
          const banner = await page
            .getByTestId('chat-dock-session-failure')
            .boundingBox();
          expect(banner).not.toBeNull();
          if (!banner) return;
          expect(banner.x).toBe(DOCK_GUTTER_PX);
          expect(390 - (banner.x + banner.width)).toBe(DOCK_GUTTER_PX);
        } finally {
          await page.close();
        }
      });
    }
  },
);

test.skipIf(chromiumAvailable)(
  'chat dock failed-session banner — Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the chat ' +
        'dock failed-session banner geometry could not be checked — this is ' +
        'a missing precondition, not a passing check. Install it with ' +
        '`npm run install:playwright` and re-run.',
    );
  },
);

test.runIf(chromiumAvailable && wslQuarantinedHost)(
  'chat dock failed-session banner — quarantined on the WSL2 host class (station#4177)',
  (ctx) => {
    ctx.skip(WSL_QUARANTINE_REASON);
  },
);
