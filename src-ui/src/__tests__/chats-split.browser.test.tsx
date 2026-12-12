import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConnectionsProvider } from '@kontourai/station-connect';
import { ChatsSplit } from './src-ui/src/components/chat-dock/ChatsSplit';
import { KeyboardShortcutsProvider } from './src-ui/src/contexts/KeyboardShortcutsContext';
const noop = () => {};
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}>
    <ConnectionsProvider defaultUrl={location.origin}><KeyboardShortcutsProvider>
      <main className="chat-dock__workspace">
        <ChatsSplit
          items={[{ id: 'review', kind: 'chat', title: 'Review the change',
            kindLabel: 'Direct chat', updatedAt: Date.now(), lifecycleLabel: 'Ready',
            chatSessionId: 'review', agentLabel: 'Coder', projectLabel: 'Station' }]}
          activeChatSessionId="review" openChatSessionIds={['review']}
          onFocusChat={noop} onOpenConversation={noop} onOpenSession={noop}
          onCloseChat={noop} onOpenHistory={noop}
        />
        <article className="chat-dock__conversation-surface">Current reader</article>
      </main>
    </KeyboardShortcutsProvider></ConnectionsProvider>
  </QueryClientProvider>,
);
`;

test('the Chats column occupies 340 pixels beside the reader and releases its space when hidden', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 1224, height: 900 },
  });
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const chat = page
      .getByRole('article')
      .filter({ hasText: 'Current reader' });
    const list = page.getByRole('complementary', { name: 'Chats' });
    await list.getByRole('button', { name: /^Review the change/ }).waitFor();
    const listBox = await list.boundingBox();
    const chatBox = await chat.boundingBox();
    expect(listBox!.width).toBeCloseTo(339, 0);
    expect(chatBox!.x - listBox!.x).toBeCloseTo(340, 0);
    await page.getByRole('button', { name: /Hide chats/ }).click();
    await list.waitFor({ state: 'hidden' });
    expect((await chat.boundingBox())!.width).toBeGreaterThan(chatBox!.width);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
