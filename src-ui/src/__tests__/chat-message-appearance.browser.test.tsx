import { resolve } from 'node:path';
import { APPEARANCE_HOOKS } from '@kontourai/station-contracts/custom-appearance';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';
import { envelope, observed } from './turn-provenance-fixture';

async function messageFixture(message: object, width = 390, workspace = false) {
  const fixture = await scrollBrowserFixture(
    `
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from './src-ui/src/app-shell/chat-workspace-preview';
    import { MessageBubble } from './src-ui/src/components/chat/MessageBubble';

    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: ${workspace}}}>
          <div className="chat-messages" style={{fontSize: 14}}>
            <article className="chat-message-anchor">
              <MessageBubble msg={${JSON.stringify(message)}} idx={0}
                activeSession={{id: 'thread-1', agentSlug: 'agent'}} agents={[]}
                chatFontSize={14} showReasoning={false} showToolDetails={false}
                onCopy={() => {}} />
            </article>
          </div>
        </ChatWorkspacePreviewContext.Provider>
      </QueryClientProvider>,
    );
    `,
    [shellStubs],
    { reducedMotion: 'reduce', viewport: { width, height: 900 } },
  );
  await fixture.page.addStyleTag({ content: appCss() });
  for (const sheet of ['chat/MessageActionBar', 'ResponsiveDialogSurface']) {
    await fixture.page.addStyleTag({
      path: resolve(import.meta.dirname, '../components', `${sheet}.css`),
    });
  }
  return fixture;
}

test('Load full content uses the visible foreground of a user bubble in both themes', async () => {
  const preview = 'The beginning of a long prompt';
  const { browser, page, errors } = await messageFixture({
    role: 'user',
    content: preview,
    contentParts: [
      {
        type: 'text',
        content: preview,
        spilledText: {
          threadId: 'thread-1',
          ref: {
            $stationContent: 1,
            ref: `sha256-${'f'.repeat(64)}`,
            kind: 'string',
            bytes: 60_000,
            length: 60_000,
            preview,
          },
        },
      },
    ],
  });
  try {
    const button = page.getByRole('button', { name: 'Load full content' });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        await button.waitFor({ state: 'visible', timeout: 3_000 });
        const colors = await button.evaluate((element) => {
          const buttonStyle = getComputedStyle(element);
          const messageStyle = getComputedStyle(element.closest('.message')!);
          return {
            fill: buttonStyle.backgroundColor,
            foreground: buttonStyle.color,
            bubbleFill: messageStyle.backgroundColor,
            bubbleForeground: messageStyle.color,
          };
        });
        const mode = `${width}px, ${theme}`;
        expect(colors.fill, mode).toBe('rgba(0, 0, 0, 0)');
        expect(colors.foreground, mode).toBe(colors.bubbleForeground);
        expect(colors.foreground, mode).not.toBe(colors.bubbleFill);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

const longName = 'atlas'.repeat(24);
test.each([
  { source: 'legacy', message: { model: longName }, labels: [/^atlas/i] },
  {
    source: 'turn record',
    message: {
      turnId: 'turn-7',
      provenance: envelope({
        requestedModel: observed('sonnet-latest', 'e2'),
        reportedModel: observed(longName, 'e3'),
      }),
    },
    labels: [/^Requested Sonnet Latest$/, /^Reported atlas/i],
  },
])(
  'model names from $source stay readable and wrap in the transcript and phone details',
  async ({ message, labels }) => {
    const { browser, page, errors } = await messageFixture(
      { role: 'assistant', content: 'Here is the answer.', ...message },
      1440,
    );
    try {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 390) {
          await page
            .getByRole('button', { name: 'Answer details and actions' })
            .click({ timeout: 3000 });
        }
        const surface = width === 390 ? page.getByRole('dialog') : page;
        for (const density of ['comfortable', 'compact']) {
          for (const scale of [1, 0.85, 1.25]) {
            await page.evaluate(
              ({ density, scale }) => {
                document.documentElement.dataset.density = density;
                document.documentElement.style.setProperty(
                  '--st-font-scale',
                  String(scale),
                );
              },
              { density, scale },
            );
            for (const label of labels) {
              const model = surface.getByText(label);
              await model.waitFor({ state: 'visible', timeout: 3_000 });
              const metrics = await model.evaluate((element) => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                return {
                  size: Number.parseFloat(style.fontSize),
                  opacity: style.opacity,
                  fits:
                    rect.left >= 0 &&
                    rect.right <= innerWidth &&
                    element.scrollWidth <= element.clientWidth,
                };
              });
              const mode = [width, density, scale, label].join(' ');
              expect(metrics.size, mode).toBeGreaterThanOrEqual(
                Math.max(11, 12 * scale),
              );
              expect(metrics.opacity, mode).toBe('1');
              expect(metrics.fits, mode).toBe(true);
            }
          }
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([false, true])(
  'a long reply signature leaves Copy clear (Chat workspace %s)',
  async (workspace) => {
    const { browser, page, errors } = await messageFixture(
      {
        role: 'assistant',
        content: 'Here is the answer.',
        turnId: 'turn-7',
        provenance: envelope({ reportedModel: observed(longName) }),
      },
      390,
      workspace,
    );
    try {
      const signature = page.getByRole('group', { name: 'Reply signature' });
      const copy = page.getByRole('button', {
        name: 'Copy answer',
        exact: true,
      });
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate((compact) => {
          const root = document.documentElement;
          root.dataset.density = compact ? 'compact' : 'comfortable';
          root.style.setProperty('--st-font-scale', compact ? '1.25' : '1');
        }, width === 320);
        await signature
          .getByText(/^atlas/i)
          .waitFor({ state: 'visible', timeout: 3000 });
        const box = await signature.evaluate((el) => {
          const { left, right, bottom } = el.getBoundingClientRect();
          return {
            left,
            right,
            bottom,
            overflow: el.scrollWidth - el.clientWidth,
          };
        });
        const action = await copy.evaluate((el) => {
          const { left, right, top } = el.getBoundingClientRect();
          return { left, right, top };
        });
        expect(box.overflow, String(width)).toBeLessThanOrEqual(1);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(Math.max(action.right, box.right)).toBeLessThanOrEqual(width);
        expect(box.bottom <= action.top || box.right <= action.left).toBe(true);
        await copy.click({ trial: true, timeout: 3000 });
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

const startedAt = '2026-12-18T08:26:00.000Z';
const command = (id: string) => ({
  type: 'tool-invocation',
  toolCallId: id,
  toolName: 'Bash',
  args: { command: `echo ${id}` },
  state: 'result',
  result: 'ok',
  startedAt,
  completedAt: '2026-12-18T08:26:07.000Z',
});
const answer = {
  role: 'assistant',
  content: 'I will start by reading the inbox guide.',
  turnId: 'turn-7',
  sessionId: 'thread-1',
  contentParts: [
    { type: 'text', content: 'I will start by reading the inbox guide.' },
    ...['a', 'b', 'c', 'd'].map(command),
    { type: 'text', content: 'Nothing is exposed, so I will look elsewhere.' },
  ],
  provenance: envelope({
    observedAt: '2026-12-16T10:10:00.000Z',
    requestedModel: observed('gpt-6.3-astra', 'e2'),
    replyMetrics: { durationMs: 3_460_000 },
  }),
};

/** Mount transcript rows as the dock lists them, at one viewport width. */
async function transcriptFixture(
  messages: readonly object[],
  width: number,
  workspace = true,
) {
  const fixture = await scrollBrowserFixture(
    `
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from './src-ui/src/app-shell/chat-workspace-preview';
    import { MessageBubble } from './src-ui/src/components/chat/MessageBubble';
    import { PreviewProvider } from './src-ui/src/contexts/PreviewContext';
    import { deviceSettingsStore } from './src-ui/src/lib/device-settings-store';

    deviceSettingsStore.set('replySignature', { model: true, cost: true, duration: true, tokens: false, time: true });
    const messages = ${JSON.stringify(messages)};
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: ${workspace}}}>
          <PreviewProvider>
            <div className="chat-messages" data-surface="transcript" style={{fontSize: 14}}>
              {messages.map((msg, idx) => (
                <article className="chat-message-anchor" key={idx}>
                  <MessageBubble msg={msg} idx={idx}
                    activeSession={{id: 'thread-1', agentSlug: 'agent', messageCount: 99}} agents={[]}
                    chatFontSize={14} showReasoning={false} showToolDetails={false}
                    onCopy={() => {}} />
                </article>
              ))}
            </div>
          </PreviewProvider>
        </ChatWorkspacePreviewContext.Provider>
      </QueryClientProvider>,
    );
    `,
    [shellStubs],
    {
      reducedMotion: 'reduce',
      viewport: { width, height: 900 },
      ...(width < 769 ? { hasTouch: true, isMobile: true } : {}),
    },
  );
  await fixture.page.addStyleTag({ content: appCss() });
  for (const sheet of [
    'chat/MessageActionBar',
    'chat/ToolCallBatch',
    'ResponsiveDialogSurface',
  ]) {
    await fixture.page.addStyleTag({
      path: resolve(import.meta.dirname, '../components', `${sheet}.css`),
    });
  }
  return fixture;
}

async function evidence(page: Page, name: string) {
  const dir = process.env.STATION_UI_EVIDENCE_DIR;
  if (dir)
    await page.screenshot({
      path: resolve(dir, `${name}.png`),
      animations: 'disabled',
    });
}

const userMessageHook = APPEARANCE_HOOKS.find(
  (hook) => hook.id === 'user-message',
)!.selector;
const multiLine =
  'Can you help me clean up my chat inbox? Any outstanding work can be resumed, everything else gets settled or marked done.';

test.each([390, 1440])(
  'a person’s message paints only its bubble at %ipx, also when a theme paints its hook',
  async (width) => {
    const { browser, page, errors } = await transcriptFixture(
      [
        { role: 'user', content: 'Ship it' },
        { role: 'user', content: multiLine },
        {
          role: 'user',
          content: 'Here are my notes.',
          contentParts: [
            { type: 'text', content: 'Here are my notes.' },
            { type: 'file', name: 'notes.txt', mediaType: 'text/plain' },
          ],
        },
        answer,
      ],
      width,
    );
    try {
      await page
        .locator('.message.assistant p')
        .first()
        .waitFor({ timeout: 8_000 });
      const read = () =>
        page.evaluate((hook) => {
          const box = (element: Element) => {
            const { left, right, top, bottom } =
              element.getBoundingClientRect();
            return { left, right, top, bottom };
          };
          const paint = (element: Element) => {
            const style = getComputedStyle(element);
            return {
              background: style.backgroundColor,
              image: style.backgroundImage,
              // Not the top: a phone opens each later exchange with a thin
              // rule there (`.message-row--exchange-start`).
              border: ['right', 'bottom', 'left']
                .map((side) =>
                  Number.parseFloat(
                    style.getPropertyValue(`border-${side}-width`),
                  ),
                )
                .reduce((sum, value) => sum + value, 0),
              outline: style.outlineStyle,
              shadow: style.boxShadow,
            };
          };
          const rows = [...document.querySelectorAll('.message-row--user')];
          return {
            rows: rows.map((row) => ({
              paint: paint(row),
              box: box(row),
              bubble: box(row.querySelector('.message.user')!),
              bubblePaint: paint(row.querySelector('.message.user')!),
              hooks: [...row.parentElement!.querySelectorAll(hook)].map(box),
            })),
            answerText: box(document.querySelector('.message.assistant p')!),
          };
        }, userMessageHook);
      for (const theme of ['dark', 'light']) {
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        const mode = `${width}px, ${theme}`;
        const plain = await read();
        expect(plain.rows, mode).toHaveLength(3);
        for (const row of plain.rows) {
          // The wrapper lays the bubble and its controls out; it draws nothing.
          expect(row.paint, mode).toEqual({
            background: 'rgba(0, 0, 0, 0)',
            image: 'none',
            border: 0,
            outline: 'none',
            shadow: 'none',
          });
          expect(row.bubblePaint.background, mode).not.toBe('rgba(0, 0, 0, 0)');
          // The themable surface is the bubble itself, not the row around it.
          expect(row.hooks, mode).toEqual([row.bubble]);
          expect(row.bubble.left, mode).toBeGreaterThanOrEqual(row.box.left);
          expect(row.bubble.right, mode).toBeLessThanOrEqual(row.box.right);
        }
        // On a phone the bubble ends where the answer's text column ends.
        if (width === 390)
          for (const row of plain.rows)
            expect(
              Math.abs(row.bubble.right - plain.answerText.right),
              mode,
            ).toBeLessThanOrEqual(0.5);
        await evidence(page, `user-bubble-${width}-${theme}`);

        // A theme that fills and rails "a message the person sent".
        const themed = await page.addStyleTag({
          content: `${userMessageHook} { background: rgb(26, 33, 44); color: rgb(240, 240, 240); border-left: 3px solid rgb(217, 138, 78); }`,
        });
        const painted = await read();
        for (const row of painted.rows) {
          expect(row.paint.background, mode).toBe('rgba(0, 0, 0, 0)');
          expect(row.paint.border, mode).toBe(0);
          expect(row.bubblePaint.background, mode).toBe('rgb(26, 33, 44)');
          expect(row.bubblePaint.border, mode).toBe(3);
        }
        await evidence(page, `user-bubble-themed-${width}-${theme}`);
        await themed.evaluate((style) => style.parentNode?.removeChild(style));
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('a run of tool calls and the answer footer keep the phone column’s edges and one line', async () => {
  const { browser, page, errors } = await transcriptFixture(
    [{ role: 'user', content: multiLine }, answer],
    390,
  );
  try {
    const summary = page.locator('.tool-call-batch__summary');
    await summary.locator('time').waitFor();
    await page.locator('.message.assistant p').first().waitFor();
    for (const theme of ['dark', 'light']) {
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
      }, theme);
      const row = await summary.evaluate((button) => {
        const box = (element: Element) => {
          const { left, right, top, bottom } = element.getBoundingClientRect();
          return { left, right, middle: (top + bottom) / 2, bottom };
        };
        const part = (selector: string) => box(button.querySelector(selector)!);
        return {
          row: box(button),
          column: box(button.closest('.message')!.querySelector('p')!),
          glyph: part(':scope > .tool-call__glyph'),
          label: part('.tool-call-batch__label'),
          time: part('.tool-call-batch__time'),
          chevron: part('.tool-call-batch__chevron'),
          signature: box(document.querySelector('.message-action-bar__meta')!),
          actions: box(
            document.querySelector(
              '.message-row--workspace-answer > .message-action-bar',
            )!,
          ),
        };
      });
      // The row is the answer's text column, edge to edge.
      expect(row.row.left, theme).toBeCloseTo(row.column.left, 0);
      expect(row.row.right, theme).toBeCloseTo(row.column.right, 0);
      // Glyph, label, time and chevron share the label's line.
      for (const part of [row.glyph, row.time, row.chevron])
        expect(Math.abs(part.middle - row.label.middle), theme).toBeLessThan(
          1.5,
        );
      expect(row.glyph.right, theme).toBeLessThanOrEqual(row.label.left);
      expect(row.label.right, theme).toBeLessThanOrEqual(row.time.left);
      expect(row.time.right, theme).toBeLessThanOrEqual(row.chevron.left);
      // The chevron keeps the same small inset from the column edge as the glyph.
      expect(row.column.right - row.chevron.right, theme).toBeCloseTo(
        row.glyph.left - row.column.left,
        0,
      );
      // The footer under it: signature chips start at the column's left
      // edge, the actions end at its right, and a wrapped signature stays
      // centred on them.
      expect(row.signature.left, theme).toBeCloseTo(row.column.left, 0);
      expect(row.actions.right, theme).toBeCloseTo(row.column.right, 0);
      expect(
        Math.abs(row.signature.middle - row.actions.middle),
        theme,
      ).toBeLessThan(1);
      await evidence(page, `tool-row-390-${theme}`);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
