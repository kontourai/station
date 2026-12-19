/**
 * Established history is shown, not entering (#5369), on every surface that
 * renders a transcript: the real ChatMessageList and app stylesheets in
 * Chromium, mounted in the chat workspace pane rather than the dock. Rows
 * the conversation already had run no `message-slide-in`; a row that
 * arrives does.
 *
 * Like the turn-rail tests, a local run without worktree browsers exports
 * PLAYWRIGHT_BROWSERS_PATH.
 */
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';

test('history rows in the chat workspace pane do not replay their entrance', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {ChatMessageList} from './src-ui/src/components/chat/ChatMessageList';
    const messages=[];
    for(let k=0;k<3;k++){
      messages.push({id:'u-'+k,role:'user',content:'Question '+k,timestamp:1000+k*2,historyEntry:true});
      messages.push({id:'a-'+k,role:'assistant',turnId:'turn-'+k,content:'Answer '+k,timestamp:1001+k*2,historyEntry:true});
    }
    messages.push({id:'s-3',role:'system',content:'Station restarted',timestamp:1007,historyEntry:true});
    messages.push({id:'u-4',role:'user',content:'New question',timestamp:1008});
    const session={id:'history-motion',agentSlug:'dev-agent',agentName:'Dev Agent',title:'History',input:'',attachments:[],queuedMessages:[],inputHistory:[],status:'idle',createdAt:1,updatedAt:1,source:'manual',messages};
    const client=new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <div id="chat-workspace-pane" style={{height:800,display:'flex',flexDirection:'column'}}>
          <ChatMessageList activeSession={session} fontSize={14} showReasoning={false} showToolDetails={false}/>
        </div>
      </QueryClientProvider>
    );
  `,
    [shellStubs],
  );
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForSelector('[data-history-entry] .message-row');
    await page.addStyleTag({ content: appCss() });
    const entering = await page.evaluate(() =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            (animation as CSSAnimation).animationName === 'message-slide-in',
        )
        .map((animation) => {
          const target = (animation.effect as KeyframeEffect | null)?.target;
          const anchor = target?.closest('.chat-message-anchor');
          return anchor?.hasAttribute('data-history-entry')
            ? 'history'
            : 'arrival';
        }),
    );
    expect(entering).toEqual(['arrival']);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
