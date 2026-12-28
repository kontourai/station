/** @vitest-environment jsdom */

import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, URL as NodeURL } from 'node:url';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { execFileSyncBounded } from '../../../scripts/lib/bounded-capture.mjs';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { MIN_TOUCH_TARGET_PX } from '../../../tests/helpers/touch-target';
import { ConversationInboxMessages } from '../components/chat/ConversationInboxMessages';
import { QueuedMessages } from '../components/chat/QueuedMessages';
import { AttachedNotice } from '../components/state/AttachedNotice';

const authority = vi.hoisted(() => ({
  apiBase: 'http://inbox.fixture',
  authorityKey: 'visual-owner',
  requiresEnrolledCredential: false,
  isCurrent: () => true,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority,
}));
vi.mock('../hooks/useQueuedMessages', () => ({
  useQueuedMessages: () => ({
    editingIndex: null,
    editValue: '',
    setEditValue: vi.fn(),
    startEdit: vi.fn(),
    cancelEdit: vi.fn(),
    saveEdit: vi.fn(),
    remove: vi.fn(),
    moveUp: vi.fn(),
    moveDown: vi.fn(),
  }),
}));

const root = fileURLToPath(new NodeURL('../../../', import.meta.url));
const subject = execFileSyncBounded('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
}).trim();
const artifacts = resolve(root, '.kontourai/inbox-visual', subject);
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let client: QueryClient;

beforeAll(async () => {
  if (!chromiumIsInstalled(root))
    throw new Error('Pinned Chromium is required for inbox layout evidence.');
  browser = await chromium.launch();
  mkdirSync(artifacts, { recursive: true });
});
afterAll(async () => {
  await browser?.close();
});
afterEach(() => {
  cleanup();
  client?.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test.each(
  [390, 1440].flatMap((width) =>
    ['dark', 'light'].map((theme) => ({ width, theme })),
  ),
)(
  'inbox review actions fit and remain hittable at $width px in $theme',
  async ({ width, theme }) => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    setClientCredentialResolver(() => ({
      origin: 'http://inbox.fixture',
      requestAuthority: authority,
    }));
    const common = {
      conversationId: 'conversation',
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: {
                entries: [
                  {
                    ...common,
                    kind: 'steer',
                    state: 'unconfirmed',
                    clientTurnId: 'unknown',
                    message:
                      'Review the migration before changing the database.',
                    ownedByCaller: true,
                  },
                  {
                    ...common,
                    kind: 'display',
                    state: 'sent',
                    clientTurnId: 'note',
                    message:
                      'Display note: the queued input remains visible on another client.',
                  },
                ],
              },
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    render(
      <QueryClientProvider client={client}>
        <ConversationInboxMessages
          conversationId="conversation"
          sessionId="session"
          messages={['Saved input whose originating Station must be reviewed.']}
          metadata={[{ id: 'legacy', mode: 'queue', originUnverified: true }]}
          onResend={() => true}
          onReviewOrigin={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await screen.findByText('Display only');
    fireEvent.click(
      await screen.findByRole('button', { name: /pending messages/ }),
    );
    const markup = document.body.innerHTML;
    const css =
      resolveCssImports(resolve(root, 'src-ui/src/index.css')) +
      resolveCssImports(
        resolve(root, 'src-ui/src/components/chat/QueuedMessages.css'),
      ) +
      [
        'chat/ConversationInboxMessages.css',
        // What a message's own line and menu bring along.
        'chat/chat.css',
        'control-surfaces.css',
        'ActionOverflowMenu.css',
      ]
        .map((file) =>
          resolveCssImports(resolve(root, 'src-ui/src/components', file)),
        )
        .join('\n');
    assertNoImportsSurvive(css);
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      reducedMotion: 'reduce',
    });
    try {
      await page.route('http://inbox.fixture/fonts/**', async (route) => {
        const name = new URL(route.request().url()).pathname.split('/').pop()!;
        if (
          ![
            'dm-sans-latin.woff2',
            'dm-sans-latin-ext.woff2',
            'jetbrains-mono-latin.woff2',
            'jetbrains-mono-latin-ext.woff2',
          ].includes(name)
        )
          return route.abort();
        await route.fulfill({
          contentType: 'font/woff2',
          body: readFileSync(resolve(root, 'src-ui/public/fonts', name)),
        });
      });
      await page.setContent(
        `<!doctype html><html data-theme="${theme}"><head><base href="http://inbox.fixture/"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main style="padding:16px;max-width:800px">${markup}</main></body></html>`,
      );
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(async () => {
        await Promise.allSettled(
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.timeline === document.timeline &&
                animation.effect?.getTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished),
        );
      });
      await page.screenshot({
        path: resolve(artifacts, `inbox-${width}-${theme}.png`),
        fullPage: true,
      });
      const kindBox = await page
        .getByText('Display only', { exact: true })
        .boundingBox();
      expect(kindBox).not.toBeNull();
      expect(kindBox!.x + kindBox!.width).toBeLessThanOrEqual(width);
      const actions = page.getByRole('button', { name: 'Review and resend' });
      await expect.poll(() => actions.count()).toBe(2);
      for (const action of await actions.all()) {
        await action.scrollIntoViewIfNeeded();
        const box = await action.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        if (width === 390)
          expect(box!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(
          await action.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(
              r.x + r.width / 2,
              r.y + r.height / 2,
            );
            return el.contains(hit) ? 'itself' : (hit?.outerHTML ?? 'nothing');
          }),
          'what a press on it meets',
        ).toBe('itself');
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: resolve(artifacts, `inbox-${width}-${theme}.png`),
        fullPage: true,
      });
    } finally {
      await page.close();
    }
  },
);

test('a stopped engine keeps both actions and More on one line next to the message', async () => {
  const css = [
    'index.css',
    'components/ActionRow.css',
    'components/ActionOverflowMenu.css',
    'components/state/AttachedNotice.css',
    'components/chat/QueuedMessages.css',
  ]
    .map((file) => resolveCssImports(resolve(root, 'src-ui/src', file)))
    .join('\n');
  assertNoImportsSurvive(css);
  const { container } = render(
    <QueuedMessages
      sessionId="chat"
      messages={[]}
      nextFirst
      engine={{ name: 'OpenCode', open: vi.fn() }}
      onContinueInNewChat={vi.fn()}
      held={{
        entries: [
          {
            conversationId: 'c',
            clientTurnId: 'old',
            kind: 'follow-up',
            state: 'refused',
            reasonCode: 'engine_start_failed',
            message: 'Check the ferry schedule',
            ownedByCaller: true,
            canResend: true,
            createdAt: '2026-12-27',
            updatedAt: '2026-12-27',
          },
        ],
        unavailable: false,
        removing: false,
        removalError: false,
        onRetry: vi.fn(),
        onRemove: vi.fn(),
        onSendAgain: vi.fn(async () => {}),
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /pending message/ }));
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.setContent(
        `<!doctype html><html><style>${css}</style><body><main style="padding:12px;max-width:540px">${container.innerHTML}</main></body></html>`,
      );
      const send = page.getByRole('button', { name: 'Send again' });
      const first = (await send.boundingBox())!;
      for (const name of [
        'Send again',
        'Continue in a new chat',
        'More message actions',
      ]) {
        const control = page.getByRole('button', { name });
        await control.click({ trial: true, timeout: 2000 });
        const box = (await control.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(
          Math.abs(box.y + box.height / 2 - first.y - first.height / 2),
        ).toBeLessThan(1);
      }
    }
  } finally {
    await page.close();
  }
});

test('editing a refused follow-up keeps one visible primary action in the actual composer cascade', async () => {
  const toolbar = document.createElement('div');
  const editSlot = document.createElement('div');
  const composer = document.createElement('div');
  composer.className = 'chat-input';
  composer.append(editSlot, toolbar);
  document.body.append(composer);
  const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
  try {
    const view = (text?: string, available = false) => (
      <QueuedMessages
        sessionId="chat"
        messages={[]}
        queueToolbar={toolbar}
        nextFirst
        engine={{ name: 'OpenCode', open: vi.fn(), available }}
        onContinueInNewChat={vi.fn()}
        composerEdit={{
          target: editSlot,
          text,
          start: vi.fn(),
          finish: vi.fn(),
          setSaving: vi.fn(),
        }}
        held={{
          entries: [
            {
              conversationId: 'c',
              clientTurnId: 'queue',
              kind: 'follow-up',
              state: 'refused',
              reasonCode: 'engine_disabled',
              message: 'Check the route',
              ownedByCaller: true,
              canResend: true,
              createdAt: '2026-12-27',
              updatedAt: '2026-12-27',
            },
          ],
          unavailable: false,
          removing: false,
          removalError: false,
          onRetry: vi.fn(),
          onRemove: vi.fn(),
          onSendAgain: vi.fn(async () => {}),
        }}
      />
    );
    const { rerender } = render(view());
    fireEvent.click(screen.getByRole('button', { name: 'Not sent · 1' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'More message actions' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    rerender(view('Check the ferry route'));
    expect(screen.getByText('OpenCode is off.')).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Send again' })
        .disabled,
    ).toBe(true);
    rerender(view('Check the ferry route', true));
    const css =
      resolveCssImports(resolve(root, 'src-ui/src/index.css')) +
      resolveCssImports(
        resolve(root, 'src-ui/src/components/chat/QueuedMessages.css'),
      );
    assertNoImportsSurvive(css);
    await page.setContent(
      '<!doctype html><html data-theme="light"><style>' +
        css +
        '</style><body>' +
        composer.outerHTML +
        '</body></html>',
    );
    const submit = page.getByRole('button', { name: 'Send again' });
    expect(
      await page.getByText('OpenCode is ready. You can send this now.').count(),
    ).toBe(1);
    expect(await page.locator('.button--primary').count()).toBe(1);
    expect(
      await submit.evaluate((el) => getComputedStyle(el).backgroundColor),
    ).not.toBe('rgba(0, 0, 0, 0)');
    await submit.click({ trial: true, timeout: 2000 });
  } finally {
    composer.remove();
    await page.close();
  }
});

test('the phone composer leaves the recovery action above the field hittable without shifting it', async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
  try {
    const { container } = render(
      <div className="chat-dock__body" data-status-floats="">
        <div className="chat-messages" style={{ minHeight: 300 }} />
        <div className="chat-input">
          <AttachedNotice
            place="over"
            side="top"
            className="chat-input__continuation-recovery"
            notice={{
              tone: 'warning',
              text: "Station can't tell if this chat is still starting. Your new message wasn't sent.",
              action: {
                variant: 'primary',
                label: 'Continue in a new chat',
                onClick: vi.fn(),
              },
            }}
          />
          <textarea defaultValue="Check the route" />
        </div>
      </div>,
    );
    const css = [
      'index.css',
      'components/control-surfaces.css',
      'components/state/AttachedNotice.css',
    ]
      .map((file) => resolveCssImports(resolve(root, 'src-ui/src', file)))
      .join('\n');
    assertNoImportsSurvive(css);
    await page.setContent(
      '<!doctype html><html data-theme="light"><style>' +
        css +
        '</style><body>' +
        container.innerHTML +
        '</body></html>',
    );
    const field = page.locator('textarea');
    const y = (await field.boundingBox())!.y;
    const action = page.getByRole('button', { name: 'Continue in a new chat' });
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    await action.click({ trial: true, timeout: 2000 });
    await page
      .locator('.attached-notice__strip')
      .evaluate((el) => el.removeAttribute('data-tone'));
    expect((await field.boundingBox())!.y).toBe(y);
  } finally {
    await page.close();
  }
});
