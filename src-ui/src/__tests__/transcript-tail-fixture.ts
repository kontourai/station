/**
 * The real ChatMessageList, the real ChatInputArea (its status row holding
 * the real ChatStatusPill) and the real stylesheets in Chromium, inside a
 * `.chat-dock__body` the size of the viewport (or `dockHeight`). Six (or
 * more) turns, each answer with a completed `ls` tool row.
 *
 * - `window.__setStatus(kind?)` shows or clears a status (`catching-up`,
 *   `working`, `unavailable`).
 * - `window.__setNotice(kind?)` shows or clears what can sit between the
 *   transcript and the composer: the real recovery notice ("Couldn't check
 *   this chat"), the pending list's markup, the stream status line, or the wait
 *   row with Check again.
 * - `window.__setRequest(kind?)` opens an approval or an input request,
 *   which the transcript shows as a card at its end.
 * - `window.__setNextTurn(on)` shows the next-turn notice in the status row.
 * - `window.__appendTurn()` adds a new turn at the tail.
 * - `window.__streamTail(text)` appends text to the newest answer, as a
 *   streaming answer grows.
 * - `window.__sendUser(text)` appends the reader's own message;
 *   `window.__answer(text)` appends a new answer (no message of theirs).
 * - `window.__reload(turns?)` reloads the window as the app's does: the
 *   oldest turns leave the front unless the window keeps what it holds for a
 *   reader away from the end (`reloadKeepsHeld`, from what the list reported).
 * - `window.__switchSession()` shows another chat (one turn fewer) in the
 *   same list; `window.__switchToQueued(text)` shows one with a turn running
 *   and a follow-up queued at its end. `window.__switchBack()` returns to the
 *   chat `__switchSession()` left, as it was.
 * - `window.__setLayoutHeight(px)` reports the dock's height to the list, as
 *   the dock's shell does when a keyboard opens.
 * - `window.__cover(on)` hides the chat body without unmounting it, as a
 *   phone's Inbox covers its reader.
 * - `window.__redrawLast()` draws the newest answer again under a new id, its
 *   rows closed, as the settled copy replaces the streaming one.
 * - `window.__hike()` opens a short reply whose Stop receipt beats the final row.
 * - `window.__beginTurn()`, `__setLive(on)`, `__queueFollowUp(text)`,
 *   `__serverCopy(clientId)` and `__deliver(text)` play a running turn of the
 *   reader's, a follow-up queued during it, the server's copy replacing their
 *   bubble, and the follow-up's delivery, in the shapes the app writes.
 * - `window.__sendBubble(text)` and `__startBubbleTurn()` play a message
 *   typed with no turn running, as the send path shows it, and its turn
 *   starting.
 * - `window.__answersOnly()` drops the reader's messages from the window;
 *   `window.__loadOlder()` loads earlier history in front of it.
 *
 * Needs a cached Chromium (PLAYWRIGHT_BROWSERS_PATH); never downloads.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { installKeyboardEmulation } from '../../../tests/helpers/keyboard-emulation';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';

export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };
export const SMALL_PHONE = { width: 320, height: 640 };

export const VIEWPORTS = [
  ['1440', DESKTOP],
  ['390', PHONE],
  ['320', SMALL_PHONE],
] as const;
export const THEMES = ['light', 'dark'] as const;

// The composer's controls that need an API provider are stubbed; the status
// row, the draft and the controls row are real.
const composerControls: Plugin = {
  name: 'composer-controls',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscard=()=>({});',
      ModelSelector: 'export const ModelSelectorAutocomplete=()=>null;',
    };
    for (const name of [
      'ComposerActionsMenu',
      'VoiceOrb',
      'ComposerIconAction',
      'SessionModelPicker',
      'PortableDraftsMenu',
      'MentionAutocomplete',
      'ComposerAttachmentStrip',
      'FileAttachmentInput',
      'SlashCommandSelector',
      'ModelCatalogUnavailableState',
      'ComposerContextUsage',
      'ContextPercentage',
    ])
      modules[name] = `export const ${name}=()=>null;`;
    modules.ComposerIconAction +=
      ' export const PortableDraftsTrigger=()=>null;';
    // The Agent & model picker reads the context window label from here.
    modules.SessionModelPicker +=
      ' export const formatContextWindow=(tokens)=>`${Math.round(tokens/1000)}k`;';
    builder.onResolve({ filter: /./ }, (args) => {
      const name = args.path.split('/').at(-1)!;
      return name in modules
        ? { path: name, namespace: 'composer-controls' }
        : undefined;
    });
    builder.onLoad(
      { filter: /.*/, namespace: 'composer-controls' },
      (args) => ({ contents: modules[args.path], loader: 'tsx' }),
    );
  },
};

export interface TailFixtureOptions {
  readonly turns?: number;
  readonly question?: 'waiting' | 'later' | 'pair';
  readonly theme?: 'light' | 'dark';
  /** The dock body's height in px; the viewport's when absent. */
  readonly dockHeight?: number;
  /** `no-preference` for smooth keyboard scrolling and the glide. */
  readonly reducedMotion?: 'reduce' | 'no-preference';
  readonly classicScrollbars?: boolean;
  /**
   * A touch device: the page reports a coarse pointer and takes real touch
   * events, so `page.touchscreen.tap` reaches the transcript as a finger does.
   */
  readonly touch?: boolean;
  /**
   * Consecutive tool calls in each answer. More than one folds them under a
   * batch summary ("Ran 4 commands"), the row a reader opens.
   */
  readonly toolCalls?: number;
  /**
   * Paragraphs of narration each answer opens with, before its tool calls: a
   * long answer's row starts screens above the batch a reader opens in it.
   */
  readonly intro?: number;
  /**
   * Gives the list a saved reading position per chat, as the dock does, so
   * `__switchSession()` then `__switchBack()` leaves a chat and returns to it.
   */
  readonly readerPositions?: boolean;
  /**
   * The chat workspace, where a phone's draft rests at one line while the
   * reader is away from the end.
   */
  readonly chatWorkspace?: boolean;
}

export async function tailFixture(
  viewport: { width: number; height: number },
  options: TailFixtureOptions | number = {},
) {
  const {
    turns = 6,
    question,
    theme = 'dark',
    dockHeight,
    reducedMotion = 'reduce',
    classicScrollbars = false,
    touch = false,
    toolCalls = 1,
    intro = 0,
    readerPositions = false,
    chatWorkspace = false,
  } = typeof options === 'number' ? { turns: options } : options;
  const fixture = await scrollBrowserFixture(
    `
    import React, {useState, useEffect, useRef} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {ChatMessageList} from './src-ui/src/components/chat/ChatMessageList';
    import {reloadKeepsHeld} from './src-ui/src/hooks/orchestration/readerPlace';
    import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
    import {ConversationOpenRecoveryNotice} from './src-ui/src/components/chat-dock/ConversationOpenRecoveryNotice';
    import {useChatStatusPill} from './src-ui/src/components/chat-dock/useChatStatusPill';
    import {ConversationStopControl} from './src-ui/src/components/conversation/ConversationStopControl';
    import {useComposerStop} from './src-ui/src/components/conversation/useComposerStop';
    import {serverTurnLive} from './src-ui/src/utils/conversation-activity';
    import {useIsMobile} from './src-ui/src/hooks/useIsMobile';
    import {ChatStatusPill} from './src-ui/src/components/status/ChatStatusPill';
    import {ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW} from './src-ui/src/app-shell/chat-workspace-preview';
    import {ConversationConnectionProvider} from './src-ui/src/components/conversation/ConversationConnectionContext';
    import {conversationCapabilitiesFromAuthority} from './src-ui/src/connections/station-connection';
    const workspace = {...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: ${chatWorkspace}};
    // A verified Station scope: what a saved reading position belongs to.
    const scope={apiBase:'http://station.test',authorityKey:'tail-reader',isCurrent:()=>true};
    const connection={apiBase:scope.apiBase,requestScope:scope,station:{requestScope:scope,targetApiBase:scope.apiBase,authorityNamespace:'tail',runtimeKey:'lease',binding:{environmentId:'station-one',affinity:{kind:'host'}},isCurrent:scope.isCurrent,capabilities:conversationCapabilitiesFromAuthority({grant:{kind:'operator'}},{remote:false,mutationAllowed:true})}};
    const Reader=${readerPositions}?({children})=><ConversationConnectionProvider value={connection}>{children}</ConversationConnectionProvider>:React.Fragment;
    const output =Array.from({length: 40}, (_, i) => 'file-' + i + '.ts').join('\\n');
    function makeMessages(){
      const messages=[];
      for(let k=0;k<${turns};k++){
        messages.push({id:'u-'+k,role:'user',content:'Turn '+(k+1)+': what changed in the deploy script since the last pass?',timestamp:1000+k*2});
        messages.push({id:'a-'+k,role:'assistant',turnId:'turn-'+k,timestamp:1001+k*2,
          content:'Reply '+(k+1)+': the change narrows the retry window and keeps the existing owner. Nothing else in this area moved.',
          contentParts:[
            ...(${intro}?[{type:'text',content:Array.from({length:${intro}},(_,i)=>'Step '+(i+1)+': reading the deploy script and its callers before running anything.').join('\\n\\n')}]:[]),
            ...Array.from({length:${toolCalls}},(_,c)=>({type:'tool-invocation',toolCallId:'call-'+k+(c?'-'+c:''),toolName:'shell_exec',args:{command:c?'ls src-'+c:'ls'},result:output,state:'completed'})),
            {type:'text',content:'Reply '+(k+1)+': the change narrows the retry window and keeps the existing owner. Nothing else in this area moved.'},
          ]});
      }
      return messages;
    }
    const STATUS={
      'catching-up':{kind:'catching-up',tone:'neutral',glyph:'reconnecting',label:'Catching up',details:[{text:'Live updates are catching up.'}],action:'details'},
      working:{kind:'working',tone:'active',glyph:'working',label:'Working',details:[],action:undefined},
      unavailable:{kind:'blocked',tone:'broken',glyph:'attention',label:'Status unavailable',details:[{text:'Station could not verify this conversation.'}],action:'resync'},
    };
    let sequence=0;
    function requestEvents(kind){
      const event=(fields)=>{sequence+=1;return {event:{eventId:'evt-'+sequence,provider:'claude',threadId:'tail-child',createdAt:'2026-11-01T00:00:'+String(sequence).padStart(2,'0')+'.000Z',...fields}};};
      return [
        event({method:'turn.started',turnId:'turn-req',prompt:'go'}),
        kind==='input'
          ? event({method:'request.opened',requestId:'req-input',requestType:'input',title:'Which branch should I use?',payload:{}})
          : event({method:'request.opened',requestId:'req-approval',requestType:'approval',title:'Allow Bash',payload:{toolName:'Bash',toolCallId:'sub-call',agentId:'a1'}}),
      ];
    }
    const questionMode=${JSON.stringify(question)};
    if(questionMode) setClientCredentialResolver(()=>({origin:scope.apiBase,requestAuthority:scope}));
    function ask(requestId,title,options) {
      return {event:{
        eventId:'ask-'+requestId,threadId:'tail-session',provider:'opencode',method:'request.opened',
        requestType:'input',requestId,createdAt:'2026-11-01T00:00:00.000Z',
        title,payload:{inputRequest:{
          schema:'station.input-request/v1',source:'harness:opencode',requester:'OpenCode',
          message:title,body:{kind:'form',fields:[{
            name:requestId,title,kind:'choice',required:true,allowCustom:true,
            options:options.map(label=>({value:label,label}))
          }]}
        }}
      }};
    }
    const meeting=ask('meeting','Where should we meet?',['South gate','Old bridge']);
    const day=ask('day','Which day works best?',['Saturday','Sunday']);
    const base={id:'tail-session',agentSlug:'dev-agent',agentName:'Dev Agent',title:'Tail',input:'',attachments:[],queuedMessages:[],inputHistory:[],status:'idle',createdAt:1,updatedAt:1,source:'manual'};
    const client=new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
    const noop=()=>{};
    function Notice({kind}){
      if(kind==='recovery') return <ConversationOpenRecoveryNotice title="Tail" state="unverified" onRetry={noop} onStartNew={noop}/>;
      // The pending list's dock markup (QueuedMessages hangs this harness
      // without the app's stores): its presence wrapper, a row and its control.
      if(kind==='queued') return <div className="queued-messages-presence"><div className="queued-presence__clip"><section className="queued-messages" aria-label="Pending messages"><div className="queued-messages__toggle">1 pending</div><ol className="queued-messages__list"><li>Also check the release notes. <button type="button" className="button button--secondary">Send now</button></li></ol></section></div></div>;
      if(kind==='reconnect-fallback') return <div className="chat-stream-status" role="status" data-chat-stream-status="tail-session"><span>Reconnecting live updates…</span></div>;
      if(kind==='stream-status') return <div className="chat-stream-status" role="status"><span>Your decision is recorded, but the engine has not acknowledged it yet.</span></div>;
      if(kind==='wait') return <div className="session-history-controls" role="status"><span>Waiting for the active turn to finish.</span><button type="button" className="button button--secondary">Check again</button></div>;
      return null;
    }
    function App(){
      const [session,setSession]=useState(()=>({...base,messages:makeMessages()}));
      const [draft,setDraft]=useState('');
      const [questions,setQuestions]=useState(questionMode==='pair'?[meeting,day]:questionMode==='waiting'?[meeting]:[]);
      function cancel() {
        window.__stops++;
        setSession(current=>({...current,stopPending:true,stoppingTurnId:'hike'}));
        // The receipt and closed activity reach the dock before its transcript reload.
        setTimeout(()=>setSession(current=>({...current,stopPending:false,stopSettledTurnId:'hike',
          conversationActivity:{conversationId:'trail',asOfSequence:5}})),500);
        setTimeout(()=>setSession(current=>({...current,messages:current.messages.map(m=>
          m.id==='west'?{...m,turnEnded:'aborted',contentParts:[...m.contentParts,{type:'text',content:'_Canceled_'}]}:m)})),1100);
      }
      const live=serverTurnLive(session)??!!questionMode;
      const {stoppingTurnId,stopPending,stopping}=useComposerStop(session,session.messages,live);
      const hasActivity=!!questionMode||!!session.conversationActivity;
      const onCancel=session.conversationActivity?cancel:noop;
      const dockStatus=useChatStatusPill({
        activeSession:session,apiBase:scope.apiBase,enabled:hasActivity,turnLive:live,stopping,
        windowRequests:questions.map(({event})=>({requestId:event.requestId,threadId:event.threadId,requestKind:'input'})),
        stopControl:!useIsMobile() && (live || stopPending) && <ConversationStopControl onCancel={onCancel} stopPending={stopPending}/>
      });
      const [status,setStatus]=useState(undefined);
      const [notice,setNotice]=useState(undefined);
      const [request,setRequest]=useState(undefined);
      const [nextTurn,setNextTurn]=useState(false);
      const [layoutHeight,setLayoutHeight]=useState(undefined);
      const [covered,setCovered]=useState(!!questionMode);
      const textareaRef=useRef(null);
      // The composer's reservation, which the list asks for as ConversationBody wires it.
      const reservation=useRef(null);
      const left=useRef(null);
      useEffect(()=>{
        // The dock's height as its shell reports it (a keyboard opening).
        window.__setLayoutHeight=height=>setLayoutHeight(height);
        window.__cover=on=>setCovered(on);
        window.__openQuestion=()=>setQuestions([meeting]);
        window.__showQuestion=(event,record)=>{
          setQuestions(event?[{event}]:[]);
          setSession(current=>({...current,messages:[...makeMessages(),{
            id:'question',role:'assistant',turnId:'meeting',timestamp:5010,
            content:'The east path is closed.',contentParts:[
              {type:'text',content:'The east path is closed.'},
              {type:'input-request',inputRequestRecord:record},
            ],
          }]}));
        };
        window.__resolveMeeting=()=>setQuestions([day]);
        // Back to the chat \`__switchSession()\` left, as it was.
        window.__switchBack=()=>setSession(current=>left.current??current);
        window.__setStatus=kind=>setStatus(kind?STATUS[kind]:undefined);
        window.__setNotice=kind=>setNotice(kind);
        window.__setRequest=kind=>setRequest(kind);
        window.__setNextTurn=on=>setNextTurn(on);
        window.__appendTurn=()=>setSession(current=>({...current,messages:[...current.messages,
          {id:'u-new',role:'user',content:'One more question about the release notes.',timestamp:5000},
          {id:'a-new',role:'assistant',turnId:'turn-new',content:'A new answer arrives at the tail.',timestamp:5001}]}));
        window.__sendUser=text=>setSession(current=>({...current,messages:[...current.messages,
          {id:'u-sent-'+current.messages.length,role:'user',content:text,timestamp:9000+current.messages.length}]}));
        window.__answer=text=>setSession(current=>({...current,messages:[...current.messages,
          {id:'a-sent-'+current.messages.length,role:'assistant',turnId:'turn-sent-'+current.messages.length,content:text,timestamp:9000+current.messages.length}]}));
        window.__switchSession=()=>setSession(current=>{left.current=current;return {...base,id:'tail-session-2',messages:makeMessages().slice(2)};});
        // A window reload, as the app's bounded window makes one: the newest
        // page replaces what is held, dropping the oldest \`turns\` from the
        // front, unless the window keeps what it holds (the reader away from
        // the end, as the list last reported).
        window.__reload=(turns=2)=>setSession(current=>reloadKeepsHeld({olderLoaded:false,readerAway:Boolean(window.__readerPlace?.away),holding:true})
          ?{...current,messages:[...current.messages]}
          :{...current,messages:current.messages.slice(turns*2)});
        // Another chat with a turn running and, last, a follow-up the reader
        // queued there, as the send path shows it (its id is its client id).
        window.__switchToQueued=text=>setSession(()=>({...base,id:'tail-session-3',orchestrationSessionStarted:true,orchestrationTurnOpen:true,messages:[...makeMessages().slice(2),
          {id:'client-q',clientId:'client-q',role:'user',content:text,contentParts:[{type:'text',content:text}],timestamp:8500,optimistic:true}]}));
        // The newest answer drawn again under a new id, as the settled copy
        // replaces the streaming one: its rows come back closed.
        window.__redrawLast=()=>setSession(current=>{
          const messages=[...current.messages];
          const index=messages.map(m=>m.role).lastIndexOf('assistant');
          messages[index]={...messages[index],id:messages[index].id+'-settled'};
          return {...current,messages};
        });
        // The shapes the app's own writers produce for the reader's messages.
        // A turn of theirs that is running: their message as the composer's
        // bubble after its \`turn.started\` (client id, turn, event), and the
        // answer so far with its tool row.
        window.__beginTurn=()=>setSession(current=>({...current,orchestrationSessionStarted:true,orchestrationTurnOpen:true,messages:[...current.messages,
          {role:'user',clientId:'client-a',turnId:'turn-a',sourceEventId:'event-a',content:'Check the deploy script once more.',timestamp:7000},
          {id:'a-live',role:'assistant',turnId:'turn-a',timestamp:7001,content:'Looking at the deploy script now.',
            contentParts:[{type:'tool-invocation',toolCallId:'call-live',toolName:'shell_exec',args:{command:'ls'},result:output,state:'completed'},
              {type:'text',content:'Looking at the deploy script now.'}]}]}));
        window.__hike=()=>{
          window.__stops=0;
          const text='The west trail is open. Start at the lake and follow the blue markers.';
          setSession(current=>({...current,
            conversationActivity:{conversationId:'trail',asOfSequence:4,openTurn:{threadId:base.id,turnId:'hike',startedAt:new Date().toISOString()}},
            messages:[...current.messages,
              {id:'trail',role:'user',turnId:'hike',content:'Long hike four — can you describe the route?',timestamp:7000},
              {id:'west',role:'assistant',turnId:'hike',timestamp:7001,content:text,contentParts:[{type:'text',content:text}]}]}));
        };
        window.__setLive=on=>setSession(current=>({...current,orchestrationSessionStarted:true,orchestrationTurnOpen:on}));
        // A follow-up sent while a turn runs: the send path shows its bubble
        // (as the app builds it: its id is its client id), Station answers
        // that it is queued, and the bubble goes again.
        window.__queueFollowUp=text=>{
          setSession(current=>({...current,messages:[...current.messages,
            {id:'client-b',clientId:'client-b',role:'user',content:text,contentParts:[{type:'text',content:text}],timestamp:Date.now(),optimistic:true}]}));
          setTimeout(()=>setSession(current=>({...current,
            messages:current.messages.filter(m=>m.clientId!=='client-b')})),160);
        };
        // A message the reader types with no turn running, as the send path
        // shows it (its id is its client id), and its turn starting: the
        // bubble gains the turn and its \`turn.started\` event, and the answer
        // so far follows with its tool row.
        window.__sendBubble=text=>setSession(current=>({...current,messages:[...current.messages,
          {id:'client-c',clientId:'client-c',role:'user',content:text,contentParts:[{type:'text',content:text}],timestamp:6000,optimistic:true}]}));
        window.__startBubbleTurn=()=>setSession(current=>({...current,orchestrationSessionStarted:true,orchestrationTurnOpen:true,messages:[
          ...current.messages.map(m=>m.clientId==='client-c'?{...m,turnId:'turn-c',sourceEventId:'event-c'}:m),
          {id:'a-live-c',role:'assistant',turnId:'turn-c',timestamp:6001,content:'Working on it.',
            contentParts:[{type:'tool-invocation',toolCallId:'call-live-c',toolName:'shell_exec',args:{command:'ls'},result:output,state:'completed'},
              {type:'text',content:'Working on it.'}]}]}));
        // The server's copy replaces the composer's bubble: same message, its
        // id now the server's (\`<turn.started event>:user\`).
        window.__serverCopy=clientId=>setSession(current=>({...current,messages:current.messages.map(m=>{
          if(m.clientId!==clientId) return m;
          const {clientId:_c,...rest}=m;
          return {...rest,id:m.sourceEventId+':user'};
        })}));
        // Station delivers the queued follow-up: its turn starts, and the
        // transcript shows it as \`turn.started\` restores it.
        window.__deliver=text=>setSession(current=>({...current,orchestrationSessionStarted:true,orchestrationTurnOpen:true,messages:[...current.messages,
          {id:'event-input:event-b',clientId:'event-input:event-b',sourceEventId:'event-b',role:'user',content:text,turnId:'turn-b',timestamp:8000}]}));
        // A window of one long answer with no message of the reader's in it,
        // and earlier history loaded in front of it.
        window.__answersOnly=()=>setSession(current=>({...current,messages:current.messages.filter(m=>m.role!=='user')}));
        window.__loadOlder=()=>setSession(current=>({...current,messages:[
          {id:'u-older',role:'user',content:'An earlier question.',timestamp:10},
          {id:'a-older',role:'assistant',turnId:'turn-older',content:'An earlier answer.',timestamp:11},
          ...current.messages]}));
        window.__streamTail=text=>setSession(current=>{
          const messages=[...current.messages];
          const last={...messages[messages.length-1]};
          last.content=(last.content||'')+text;
          if(last.contentParts){
            const parts=[...last.contentParts];
            const end=parts.length-1;
            parts[end]={...parts[end],content:parts[end].content+text};
            last.contentParts=parts;
          }
          messages[messages.length-1]=last;
          return {...current,messages};
        });
      },[]);
      return <QueryClientProvider client={client}><ChatWorkspacePreviewContext.Provider value={workspace}>
        <div className="chat-dock__body" style={{height:${dockHeight ? `${dockHeight}` : "'100vh'"},flex:'none',display:covered?'none':'flex',flexDirection:'column'}}>
          <Reader><ChatMessageList activeSession={session} stoppingTurnId={stoppingTurnId} suppressStreamingRow={!!session.conversationActivity} suppressActivity={!!session.conversationActivity} fontSize={14} showReasoning={false} composerLayoutReservationRef={reservation} onReaderPlaceChange={place=>{window.__readerPlace=place;}}
            layoutHeight={layoutHeight} readerPositionKey={${readerPositions}?'reader:'+session.id:undefined} readerHistory={${readerPositions}?'ready':undefined}
            approvalEvents={questionMode?questions:request?requestEvents(request):[]} approvalEventsSettled/></Reader>
          <Notice kind={notice}/>
          <ChatInputArea agentSlug="dev-agent" sessionId="tail-session" input={draft} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={live} stopPending={stopPending} stopInActivity={dockStatus.stopInPill} modelSupportsAttachments={true} fontSize={14} dockHeight={${dockHeight ?? viewport.height}} apiBase="http://station.test" canModelSelect={true}
            availableModels={[{id:'mini',name:'Mini'}]} agentDefaultModel="mini" modelQuery={null} commandQuery={null} slashCommands={[]}
            agentLabel="Dev Agent" agentIcon={<svg width="24" height="24"/>}
            agentEngineMove={nextTurn?{to:'Codex',nextTurn:true}:undefined}
            layoutReservationRef={reservation}
            activity={hasActivity?dockStatus.pill:<ChatStatusPill status={status} onResync={noop}/>}
            onInputChange={questionMode?setDraft:noop} onSend={noop} onCancel={onCancel} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
        </div>
      </ChatWorkspacePreviewContext.Provider></QueryClientProvider>;
    }
    document.documentElement.dataset.theme=${JSON.stringify(theme)};
    createRoot(document.getElementById('root')).render(<App/>);
  `,
    [shellStubs, composerControls],
    {
      viewport,
      reducedMotion,
      ...(touch ? { hasTouch: true, isMobile: true } : {}),
    },
    touch && question ? installKeyboardEmulation : undefined,
    classicScrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {},
  );
  await fixture.page.addStyleTag({ content: appCss() });
  // Stylesheets the app's components import beside the chat's own.
  for (const sheet of [
    ...(question
      ? [
          '../components/ActionRow.css',
          '../components/DecisionChoices.css',
          '../components/ResponsiveDialogSurface.css',
          '../components/chat/InputRequestCard.css',
          '../components/chat/RequestSheet.css',
        ]
      : []),
    // The composer's control families moved here from chat.css.
    '../components/control-surfaces.css',
    '../components/status/live-status.css',
    // The empty notice above the box floats; without this it would take room.
    '../components/state/AttachedNotice.css',
    '../components/chat/QueuedMessages.css',
    '../components/chat-dock/ConversationOpenRecoveryNotice.css',
  ])
    await fixture.page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, sheet)),
    });
  if (classicScrollbars) {
    await fixture.page.addStyleTag({
      content: `
        .chat-dock__body .chat-messages {
          scrollbar-width: auto;
          scrollbar-color: auto;
        }
        .chat-dock__body .chat-messages::-webkit-scrollbar { width: 12px; }
      `,
    });
  }
  if (question) {
    await fixture.page.addStyleTag({
      content: '.chat-dock__body {max-width: 644px; margin-inline:auto;}',
    });
    await fixture.page.waitForFunction('typeof window.__cover === "function"');
    await callWindow(fixture.page, '__cover', false);
  }
  await fixture.page.locator('.chat-input').waitFor();
  return fixture;
}

export function frames(page: Page, count = 12) {
  return page.evaluate(
    `new Promise((resolve) => { let left = ${count}; const tick = () => (--left ? requestAnimationFrame(tick) : resolve()); requestAnimationFrame(tick); })`,
  );
}

async function callWindow(page: Page, name: string, value: unknown) {
  await page.evaluate(
    ([fn, arg]) =>
      (window as unknown as Record<string, (v: unknown) => void>)[
        fn as string
      ]!(arg),
    [name, value] as const,
  );
}

export type StatusKind = 'catching-up' | 'working' | 'unavailable';
const PILL_KIND: Record<StatusKind, string> = {
  'catching-up': 'catching-up',
  working: 'working',
  unavailable: 'blocked',
};

export const pill = (page: Page, kind: StatusKind) =>
  page.locator(`[data-chat-status-pill="${PILL_KIND[kind]}"]`);

export async function setStatus(page: Page, kind?: StatusKind) {
  await callWindow(page, '__setStatus', kind);
  if (kind) await pill(page, kind).waitFor();
  else
    await page
      .locator('[data-chat-status-pill]')
      .waitFor({ state: 'detached' });
  await frames(page);
}

export type NoticeKind = 'recovery' | 'queued' | 'stream-status' | 'wait';
type TailNoticeKind = NoticeKind | 'reconnect-fallback';
export async function setNotice(page: Page, kind?: TailNoticeKind) {
  await callWindow(page, '__setNotice', kind);
  await frames(page);
}

export async function setRequest(page: Page, kind?: 'approval' | 'input') {
  await callWindow(page, '__setRequest', kind);
  await frames(page);
}

export async function setNextTurn(page: Page, on: boolean) {
  await callWindow(page, '__setNextTurn', on);
  await frames(page);
}

export const transcript = (page: Page) =>
  page.getByRole('log', { name: 'Conversation transcript' });
export const lastToolRow = (page: Page) =>
  transcript(page)
    .getByRole('button', { name: /Ran ls/ })
    .last();

/** Distance from the transcript's end, in px (0 when pinned). */
export function distanceFromEnd(page: Page) {
  return transcript(page).evaluate(
    (element) =>
      element.scrollHeight - element.scrollTop - element.clientHeight,
  );
}

export async function settledAtTail(page: Page) {
  await lastToolRow(page).waitFor();
  await frames(page);
  // Opened inside the pinned tolerance can leave the end a few px away (the
  // composer reserving its room after the first pin, on main too); the reader
  // wheels to the very end, as they would.
  const log = (await transcript(page).boundingBox())!;
  await page.mouse.move(log.x + log.width / 2, log.y + log.height / 2);
  await page.mouse.wheel(0, 4000);
  await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
  // Past the wheel's input grace, so later growth is not the reader's.
  await page.waitForTimeout(400);
  await frames(page);
}

export async function rowTop(page: Page) {
  return (await lastToolRow(page).boundingBox())!.y;
}
