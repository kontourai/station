/**
 * A chat somebody left while reading further up, and opened again. Station
 * brings them back to their message and keeps it in place while the messages
 * around it get their height. Two things move the scroll position meanwhile:
 * the browser, when the list is too short for a moment and it ends up at the
 * end, and the reader. Only the reader ends the search for their message.
 *
 * Real: ChatMessageList with its input handlers, the virtualizer, the message
 * rows and the app's styles. Like the turn-rail tests, a local run without
 * worktree browsers exports PLAYWRIGHT_BROWSERS_PATH.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';

interface Place {
  /** The first whole message in view, and where it stands. */
  row: string | null;
  offset: number | null;
  top: number;
  end: number;
}

const frames = (count: number) =>
  `new Promise((resolve) => { let left = ${count}; const tick = () => --left ? requestAnimationFrame(tick) : resolve(); requestAnimationFrame(tick); })`;

type Engine = 'chromium' | 'webkit';

async function reopenedChat(
  engine: Engine,
  context: { skip: (note: string) => void },
) {
  if (engine === 'webkit' && !existsSync(webkit.executablePath()))
    context.skip('Playwright WebKit is not installed');
  const fixture = await scrollBrowserFixture(
    `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {ChatMessageList} from './src-ui/src/components/chat/ChatMessageList';
    import {ConversationConnectionProvider} from './src-ui/src/components/conversation/ConversationConnectionContext';
    import {conversationCapabilitiesFromAuthority} from './src-ui/src/connections/station-connection';
    const messages=[];
    for(let k=0;k<60;k++){
      messages.push({id:'u-'+k,role:'user',turnId:'turn-'+k,content:'Question '+k,timestamp:1000+k*2,historyEntry:true});
      messages.push({id:'a-'+k,role:'assistant',turnId:'turn-'+k,content:('Answer '+k+'. ').repeat(60),timestamp:1001+k*2,historyEntry:true});
    }
    const session={id:'reader',agentSlug:'dev-agent',agentName:'Dev Agent',title:'Reader',input:'',attachments:[],queuedMessages:[],inputHistory:[],status:'idle',messages,error:null,createdAt:0,updatedAt:0,source:'manual'};
    // A chat keeps a reader's place only under a Station that is still the
    // one it was read from.
    const scope={apiBase:'http://station.test',authorityKey:'reader',isCurrent:()=>true};
    const connection={apiBase:scope.apiBase,requestScope:scope,station:{requestScope:scope,targetApiBase:scope.apiBase,authorityNamespace:'reader',runtimeKey:'lease',binding:{environmentId:'station-one',affinity:{kind:'host'}},isCurrent:scope.isCurrent,capabilities:conversationCapabilitiesFromAuthority({grant:{kind:'operator'}},{remote:false,mutationAllowed:true})}};
    const client=new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
    window.place=()=>{
      const el=document.querySelector('.chat-messages'), top=el.getBoundingClientRect().top;
      const row=[...el.querySelectorAll('[data-transcript-row]')].find((node)=>node.getBoundingClientRect().top>=top);
      return {row:row?row.dataset.transcriptRow:null,offset:row?row.getBoundingClientRect().top-top:null,top:el.scrollTop,end:el.scrollHeight-el.clientHeight};
    };
    function App(){
      const [open,setOpen]=useState(true),[covered,setCovered]=useState(false);
      window.setOpen=setOpen;window.setCovered=setCovered;
      return <div id="chat" style={{height:800,display:covered?'none':'flex',flexDirection:'column'}}>
        {open&&<ChatMessageList activeSession={session} readerPositionKey="reader" readerHistory="ready" fontSize={14} showReasoning={false}/>}
      </div>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><ConversationConnectionProvider value={connection}><App/></ConversationConnectionProvider></QueryClientProvider>);
  `,
    [shellStubs],
    {},
    undefined,
    { browserType: engine === 'webkit' ? webkit : chromium },
  );
  const { page } = fixture;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addStyleTag({
    content: `${appCss()}
      .short [data-transcript-row]>*{height:20px!important;min-height:0!important;overflow:hidden!important}
      .fits [data-transcript-row]>*{height:4px!important;min-height:0!important;overflow:hidden!important}`,
  });
  const place = () => page.evaluate('window.place()') as Promise<Place>;
  await page.locator('[data-transcript-row]').first().waitFor();
  await page.evaluate(frames(30));
  // Read further up with the wheel, leave the chat, and open it again.
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(400);
  const left = await place();
  expect(left.end - left.top, 'left away from the end').toBeGreaterThan(1000);
  await page.evaluate(`window.setOpen(false); ${frames(3)}`);
  await page.evaluate(`window.setOpen(true); ${frames(30)}`);
  const read = await place();
  expect(read.row, 'opened again at the message').toBe(left.row);
  expect(read.offset).toBeCloseTo(left.offset!, 0);
  const setHeights = (how: 'short' | 'fits' | '') =>
    page.evaluate(
      `document.querySelector('#chat').className = '${how}'; ${frames(how ? 6 : 40)}`,
    );
  /**
   * The list is too short for the place now, and the browser is at its end,
   * give or take a row that got its height after that (Chromium).
   */
  const shorten = async (how: 'short' | 'fits') => {
    await setHeights(how);
    await expect
      .poll(async () => {
        const now = await place();
        return now.end < read.top && now.end - now.top <= 30;
      })
      .toBe(true);
  };
  const lengthen = () => setHeights('');
  return { ...fixture, place, read, shorten, lengthen };
}

const ENGINES = ['chromium', 'webkit'] as const;

test.for(
  ENGINES.flatMap((engine) =>
    (['short', 'fits', 'short behind the list of chats'] as const).map(
      (how) => [engine, how] as const,
    ),
  ),
)(
  'the browser moving to the end of a list that is too short is not the reader leaving (%s, %s)',
  async ([engine, how], context) => {
    const { browser, page, errors, place, read, shorten, lengthen } =
      await reopenedChat(engine, context);
    try {
      await shorten(how === 'fits' ? 'fits' : 'short');
      if (how === 'fits') expect((await place()).end).toBe(0);
      if (how === 'short behind the list of chats') {
        await page.evaluate(`window.setCovered(true); ${frames(6)}`);
        await page.evaluate(`window.setCovered(false); ${frames(6)}`);
      }
      await lengthen();
      const after = await place();
      expect(after.row).toBe(read.row);
      expect(after.offset).toBeCloseTo(read.offset!, 0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for(ENGINES)(
  'a reader who scrolls on at the very end of the shortened list is not brought back (%s)',
  async (engine, context) => {
    const { browser, page, errors, place, read, shorten, lengthen } =
      await reopenedChat(engine, context);
    try {
      await shorten('short');
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(400);
      await lengthen();
      // The list grows above them, so the same message may well be in view.
      // Brought back would mean: at the very place they had left.
      const after = await place();
      expect(
        after.row === read.row && Math.abs(after.offset! - read.offset!) <= 1,
        'at the place they had left',
      ).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for(ENGINES)(
  'a reader who scrolls up in the shortened list is not brought back (%s)',
  async (engine, context) => {
    const { browser, page, errors, place, read, shorten, lengthen } =
      await reopenedChat(engine, context);
    try {
      await shorten('short');
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(400);
      const gone = await place();
      const number = (at: Place) => Number(at.row?.split('-').at(-1));
      expect(number(gone), 'scrolled further up').toBeLessThan(
        number(read) - 5,
      );
      await lengthen();
      // Every message grew at once, which may shift the list by a few.
      expect(number(await place()), 'still further up').toBeLessThan(
        number(read) - 5,
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
