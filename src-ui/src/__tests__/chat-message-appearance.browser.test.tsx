import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';

async function messageFixture(message: object) {
  const fixture = await scrollBrowserFixture(
    `
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { MessageBubble } from './src-ui/src/components/chat/MessageBubble';

    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <MessageBubble msg={${JSON.stringify(message)}} idx={0}
          activeSession={{id: 'thread-1', agentSlug: 'agent'}} agents={[]}
          chatFontSize={14} showReasoning={false} showToolDetails={false}
          onCopy={() => {}} />
      </QueryClientProvider>,
    );
    `,
    [shellStubs],
    { reducedMotion: 'reduce' },
  );
  await fixture.page.addStyleTag({ content: appCss() });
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
