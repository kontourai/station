import { resolve } from 'node:path';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';

export async function workFixture(width: number, theme: 'dark' | 'light') {
  const fixture = await scrollBrowserFixture(
    `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk';
    import {ChatWorkspacePreviewContext,DEFAULT_CHAT_WORKSPACE_PREVIEW} from './src-ui/src/app-shell/chat-workspace-preview';
    import {ConversationConnectionProvider} from './src-ui/src/components/conversation/ConversationConnectionContext';
    import {AuthorityPersistenceContext} from './src-ui/src/contexts/AuthorityPersistenceContext';
    import {ChatMessageList} from './src-ui/src/components/chat/ChatMessageList';
    import {useSessionEventWindow} from './src-ui/src/hooks/orchestration/useSessionEventWindow';
    import {requestTurnBrowser} from './src-ui/src/components/chat/transcript-turn-browser-events';
    import {conversationCapabilitiesFromAuthority} from './src-ui/src/connections/station-connection';
    const scope={apiBase:'http://station.test',authorityKey:'reader-one',isCurrent:()=>true};
    const station={requestScope:scope,targetApiBase:scope.apiBase,authorityNamespace:'reader',runtimeKey:'lease',binding:{environmentId:'station-one',affinity:{kind:'host'}},isCurrent:scope.isCurrent,capabilities:conversationCapabilitiesFromAuthority({grant:{kind:'operator'}},{remote:false,mutationAllowed:true})};
    const connection={apiBase:scope.apiBase,requestScope:scope,station};
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const prompts=['Map the Settings flow','Rename the search control','Improve the empty state'];
    const answers=['The search field now has a label.','Renamed the control and kept its focus outline.','Added a clear button when no results match.'];
    const files=[{path:'src/Search.tsx',status:'modified'},{path:'src/Filter.tsx',previousPath:'src/Search.tsx',status:'renamed'},{path:'src/Empty.tsx',status:'added'}];
    const data=Array.from({length:83},(_,i)=>({turnId:'turn-'+i,sessionId:i<81?'first':'second',request:prompts[i-80]??'Check project settings '+(i+1),outcome:'completed',startedAt:'2026-01-01T00:00:00Z'}));
    const events=data.flatMap(({turnId,sessionId,request},i)=>['turn.started','content.text-delta'].map((method,j)=>({event:{method,threadId:sessionId,turnId,eventId:i+'-'+j,provider:'claude',createdAt:'2026-01-01T00:00:00Z',prompt:request,delta:answers[i-80]??'A recorded result.'}})));
    const messages=data.flatMap(({turnId,sessionId,request},i)=>['user','assistant'].map((role,j)=>({id:i+'-'+j,role,turnId,sessionId,content:j?answers[i-80]??'A recorded result.':request,timestamp:1000+i*2+j})));
    const session={id:'work',conversationId:'chat',agentSlug:'dev-agent',agentName:'Dev Agent',title:'Settings',input:'',attachments:[],queuedMessages:[],inputHistory:[],status:'idle',createdAt:1,updatedAt:1,source:'manual'};
    const history=events.slice(-10).map((entry,i)=>({...entry,sequence:i+1}));
    window.pageCursors=[];
    window.reads=[];
    setClientCredentialResolver(()=>({origin:scope.apiBase,requestAuthority:scope,transport:async(input)=>{
      const url=new URL(input);window.reads.push(url.pathname+url.search);
      let result;
      if(url.pathname.endsWith('/turn-directory'))result={session:{turnCount:data.length,conversationId:'chat'},turns:[...data].reverse(),nextCursor:null};
      else if(url.pathname.endsWith('/event-window')){
        const older=url.searchParams.has('cursor');
        if(older)window.pageCursors.push(url.searchParams.get('cursor'));
        if(older && window.pageCursors.length===1)return Response.json({success:false,error:'History unavailable'},{status:503});
        result={protocolVersion:1,conversationId:'chat',watermark:history.length,events:older?history.slice(0,4):history.slice(4),nextCursor:older?undefined:'earlier'};
      }
      else if(url.pathname.endsWith('/feature-previews'))result=[{id:'parallel-worktree',enabled:true},{id:'chat-workspace',enabled:true}];
      else if(url.searchParams.has('diff'))result={patch:'',revision:'r1',comments:[]};
      else if(url.pathname.endsWith('/checkpoints'))result=data.flatMap((t,i)=>url.pathname.includes('/'+t.sessionId+'/')?[{turnId:t.turnId,changedFiles:{status:'available',files:files[i-80]?[files[i-80]]:[]}}]:[]);
      else return new Response('{}',{status:404});
      return Response.json({success:true,data:result});
    }}));
    function PagedReader(){
      const reader=useSessionEventWindow(scope.apiBase,'chat',0,undefined,connection,{conversationId:'chat',project:null});
      if(!reader.settled)return null;
      const loaded=new Set(reader.events.map(({event})=>event.eventId));
      return <>
        <span hidden data-read={reader.loading?'loading':reader.error?'failed':'ready'}/>
        <ChatMessageList activeSession={{...session,messages:messages.filter(m=>loaded.has(m.id))}}
          readerHistory={reader.settled&&!reader.loading&&!reader.revalidating&&!reader.catchingUp?'ready':'waiting'}
          readerPositionKey={reader.readerPositionKey} approvalEvents={reader.events} approvalEventsSettled={reader.settled}
          fontSize={14} showReasoning={false} showToolDetails={false}
          hasOlderMessages={reader.hasMore} historyLoading={reader.loading} onLoadOlder={reader.loadOlder}/>
      </>;
    }
    function App(){
      const [mode,setMode]=useState('before');
      const [count,setCount]=useState(161);
      const [tail,setTail]=useState('');
      window.stage=(mode,count)=>{setMode(mode);setCount(count)};
      window.browse=()=>requestTurnBrowser('work');
      window.grow=()=>setTail(' More output.'.repeat(60));
      return <QueryClientProvider client={client}>
       <AuthorityPersistenceContext.Provider value={{namespace:'reader',status:'verified'}}>
       <ConversationConnectionProvider value={connection}>
       <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW,enabled:mode!=='before'}}>
        {mode!=='left'&&<div data-mode={mode} className="chat-dock__body" style={{height:'100dvh',display:'flex',flexDirection:'column'}}>
          {mode==='paged'?<PagedReader/>:<ChatMessageList activeSession={{...session,messages:messages.slice(0,count).map((m,i)=>i===165?{...m,content:m.content+tail}:m)}} readerHistory="ready" readerPositionKey="reader-one" approvalEvents={events.slice(0,count)} approvalEventsSettled={true} fontSize={14} showReasoning={false} showToolDetails={false} hasOlderMessages={true}/>}
        </div>}
       </ChatWorkspacePreviewContext.Provider>
       </ConversationConnectionProvider>
       </AuthorityPersistenceContext.Provider>
      </QueryClientProvider>;
    }
    document.documentElement.dataset.theme='${theme}';
    createRoot(document.getElementById('root')).render(<App/>);
  `,
    [shellStubs],
    {
      viewport: { width, height: 844 },
      hasTouch: width < 500,
      isMobile: width < 500,
    },
  );
  await fixture.page.addStyleTag({
    content:
      appCss() +
      [
        '../components/chat/TranscriptTurnBrowser.css',
        '../components/state/state-family.css',
        '../../../packages/sdk/src/components/ErrorState.css',
      ]
        .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
        .join('\n'),
  });
  return fixture;
}
