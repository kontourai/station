import { resolve } from 'node:path';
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
