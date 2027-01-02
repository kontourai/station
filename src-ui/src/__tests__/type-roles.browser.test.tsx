/**
 * The type each screen draws, measured in Chromium against the real cascade:
 * every visible run of text with its computed family, size, weight and line
 * height, grouped by the role it plays (a page title, a row title, a button
 * label). One role resolves to one type unless `EXPECTED` names why not.
 *
 * Real: the production owners each screen mounts, the entry stylesheet and
 * the component sheets, the web fonts, dark theme, Comfortable density and
 * 100% Text size. A stand-in: the shell around them (each fixture says what
 * it wraps). The inventory is written to `.kontourai/type-audit/`.
 *
 * Needs a cached Chromium (PLAYWRIGHT_BROWSERS_PATH); never downloads.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  collectTypeSamples,
  type RoleRule,
  type RoleSample,
  roleOf,
  TYPE_ROLES,
  type TypeSample,
  typeKey,
  typeMarkdown,
  typeTable,
} from '../../../tests/helpers/type-inventory';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';
import { DESKTOP, PHONE, tailFixture } from './transcript-tail-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';
import { envelope, observed } from './turn-provenance-fixture';

const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = resolve(ROOT, '.kontourai/type-audit');
const WIDTHS = [
  ['390', PHONE],
  ['1440', DESKTOP],
] as const;

const FONT_DIRS = [
  'src-ui/public/fonts',
  'node_modules/@kontourai/ui/tokens/fonts',
];

/** Serve the web fonts the stylesheets name, so a family is the one drawn. */
async function serveFonts(page: Page) {
  // The single fixture module resolves the language picker's sheet beside it.
  await page.route('**/fonts.css', (route) =>
    route.fulfill({
      contentType: 'text/css',
      path: resolve(ROOT, 'src-ui/src/i18n/fonts.css'),
    }),
  );
  await page.route('**/*.woff2', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    const file = FONT_DIRS.map((dir) => resolve(ROOT, dir, name)).find(
      existsSync,
    );
    return file ? route.fulfill({ path: file }) : route.abort();
  });
}

const entryCss = () => resolveCssImports(resolve(ROOT, 'src-ui/src/index.css'));

/** The app's cascade order: the entry sheet first, component sheets after. */
async function withEntryCss(page: Page) {
  await page.addStyleTag({ content: entryCss() });
  await page.evaluate(() => {
    const bundled = document.head.querySelector('style');
    if (bundled) document.head.append(bundled);
  });
}

async function settle(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Settled, not all: a face the fixture refused earlier stays failed
    // beside the copy that loaded.
    await Promise.allSettled(
      ['400 13px "DM Sans"', '400 13px "JetBrains Mono"'].map((font) =>
        document.fonts.load(font),
      ),
    );
    // A looping animation (a skeleton) and a scroll-driven one never finish.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) =>
          Number.isFinite(
            Number(animation.effect?.getComputedTiming().endTime),
          ),
        )
        .map((animation) => animation.finished),
    );
  });
}

const device = (viewport: { width: number; height: number }) =>
  viewport.width < 769
    ? { viewport, hasTouch: true, isMobile: true }
    : { viewport };

// What needs an API provider in a composer. The field, its placeholder, the
// tools and Send are real.
const composerStubs: Plugin = {
  name: 'type-roles-composer',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const withShortcutHint = (label) => label; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscard=()=>({});',
      ModelSelector: 'export const ModelSelectorAutocomplete=()=>null;',
      useFeatureSettings:
        'const value={settings:{}}; export const useFeatureSettings=()=>value;',
    };
    for (const name of [
      'ApprovalModeChip',
      'SessionModelPicker',
      'PortableDraftsMenu',
      'MentionAutocomplete',
      'ComposerAttachmentStrip',
      'SlashCommandSelector',
      'ModelCatalogUnavailableState',
      'ComposerContextUsage',
      'ContextPercentage',
    ])
      modules[name] = `export const ${name}=()=>null;`;
    // The Agent & model picker reads the context window label from here.
    modules.SessionModelPicker +=
      ' export const formatContextWindow=(tokens)=>`${Math.round(tokens/1000)}k`;';
    builder.onResolve({ filter: /./ }, (args) => {
      const name = args.path.split('/').at(-1)!;
      return name in modules && args.namespace !== 'type-roles-composer'
        ? { path: name, namespace: 'type-roles-composer' }
        : undefined;
    });
    builder.onLoad(
      { filter: /.*/, namespace: 'type-roles-composer' },
      (args) => ({
        contents: modules[args.path],
        loader: 'tsx',
        resolveDir: ROOT,
      }),
    );
  },
};

/** Replace one module's named exports, keeping the rest. */
function stub(pattern: RegExp, overrides: string): Plugin {
  const namespace = `type-roles-stub-${pattern.source}`;
  return {
    name: namespace,
    setup(builder) {
      builder.onResolve({ filter: pattern }, async (args) => {
        if (args.pluginData?.real) return undefined;
        const real = await builder.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { real: true },
        });
        return { path: real.path, namespace };
      });
      builder.onLoad({ filter: /.*/, namespace }, (args) => ({
        contents: `export * from ${JSON.stringify(args.path)};\n${overrides}`,
        loader: 'tsx',
        resolveDir: dirname(args.path),
      }));
    },
  };
}

// Home's start and its rows, the new-chat draft and the reply composer, as
// their pages mount them. A stand-in: the page around each.
const startFixture = `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {AgentIcon} from './src-ui/src/components/icons/AgentIcon';
  import './src-ui/src/components/control-surfaces.css';
  import './src-ui/src/components/chat/chat.css';
  import './src-ui/src/components/chat-start/ChatStart.css';
  import './src-ui/src/views/HomeView.css';
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  const noop = () => {};
  const agent = {slug:'opencode', name:'OpenCode'};
  const start = {
    onPromptChange: noop,
    agent: {status:'ready', needsSetup:false, agent, modelLabel:'GLM-5.4'},
    onOpenAgents: noop, onOpenModel: noop, onOpenProject: noop,
    canStart: true, pending: false, onStart: noop,
    files: {list: [], onAdd: noop, onRemove: noop},
    voice: {state:'idle', supported:true, onStart:noop, onStop:noop},
    overflowActions: [{key:'example', label:'More settings', onSelect:noop}],
  };
  function Reply({input}) {
    const textareaRef = useRef(null);
    const actionsTrigger = useRef(null);
    return <div className="chat-dock__body" style={{display:'flex',flexDirection:'column'}}>
      <ChatInputArea agentSlug="opencode" sessionId="reply" input={input} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={false} modelSupportsAttachments fileAttachmentsSupported fontSize={14} dockHeight={600} apiBase="http://station.test" canModelSelect
        availableModels={[{id:'glm',name:'GLM-5.4'}]} currentModel="glm" agentDefaultModel="glm" modelQuery={null} commandQuery={null} slashCommands={[]}
        agentLabel="OpenCode" agentIcon={<AgentIcon agent={agent} size="small"/>}
        voiceState="idle" voiceSupported onVoiceStart={noop} onVoiceStop={noop}
        secondaryActions={{triggerRef: actionsTrigger, commandLauncherDisabled: false, commandLauncherShortcut: '', onOpenDelegation: noop, onOpenCommandLauncher: noop}}
        onInputChange={noop} onSend={noop} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
    </div>;
  }
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={client}>
      <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><DialogHistoryHostBoundary>
        <section className="home-view" data-type-screen="Home" style={{background:'var(--k-bg)',color:'var(--k-text)'}}>
          <div className="home-view__start"><StartComposer {...start} prompt="" headingLevel={1} project={{status:'ready', label:'No project', isGlobal:true}}/></div>
        </section>
        <div className="new-chat-modal new-chat-draft" data-type-screen="New chat" style={{display:'flex',flexDirection:'column',flex:'none',height:320}}>
          <StartComposer {...start} layout="draft" prompt="" project={{status:'ready', label:'Station', isGlobal:false}}/>
        </div>
        <div data-type-screen="New chat" className="new-chat-modal new-chat-draft" style={{display:'flex',flexDirection:'column',flex:'none',height:320}}>
          <StartComposer {...start} layout="draft" prompt="Summarise the open pull requests" project={{status:'ready', label:'Station', isGlobal:false}} hideHeading/>
        </div>
        <div data-type-screen="Reply composer" style={{background:'var(--bg-secondary)'}}><Reply input=""/></div>
        <div data-type-screen="Reply composer" style={{background:'var(--bg-secondary)'}}><Reply input="Ship it"/></div>
      </DialogHistoryHostBoundary></NavigationProvider></ConnectionsProvider>
    </QueryClientProvider>
  );
`;

// Home's rows of what waits and what runs, in the board that sets their size.
const homeRowsFixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {NeedRow} from './src-ui/src/components/needs/NeedRow';
  import {WorkingRow} from './src-ui/src/components/needs/WorkingRow';
  import {collectNeeds} from './src-ui/src/components/needs/needs-model';
  import {HomeHeading} from './src-ui/src/views/home/dashboard/HomeListCard';
  import './src-ui/src/views/home/dashboard/HomeBoard.css';
  import {partitionHomeWorkItems, withStableIds} from './src-ui/src/views/home/home-lane-model';
  import {buildHomeWorkItems} from './src-ui/src/views/home/home-view-model';
  import {buildWorkFacts} from './src-ui/src/views/home/work-facts';
  import './src-ui/src/views/HomeView.css';
  const noop = () => {};
  const NOW = Date.now();
  const chat = (id, title, lifecycleLabel, minutesAgo) => ({
    id, conversationId: id, chatSessionId: id, kind: 'chat', kindLabel: 'Direct chat', title,
    projectSlug: 'station', projectLabel: 'Station', agentSlug: 'opencode', agentLabel: 'OpenCode',
    provider: 'opencode', modelLabel: 'GLM', updatedAt: NOW - minutesAgo * 60_000, lifecycleLabel,
  });
  const chatItems = [
    chat('queued', 'Clear up space that can be cleaned safely', 'Needs attention', 1440),
    chat('working', 'Tidy the chat inbox', 'Running', 8),
    chat('idle', 'Plan the next release', 'Ready', 95),
  ];
  const items = buildHomeWorkItems({chats: {}, sessions: [], tasks: [], agents: [], chatItems, retainTaskChildren: true});
  const workFacts = buildWorkFacts({items, tasks: []});
  workFacts.set('queued', {...workFacts.get('queued'), attention: 'queued'});
  workFacts.set('working', {...workFacts.get('working'), activity: {turnStartedAt: new Date(NOW - 8 * 60_000).toISOString()}});
  const partition = partitionHomeWorkItems({items: withStableIds(items, new Map()), workFacts, now: NOW, snoozedUntil: new Map()});
  const lanes = {...partition, snoozedUntil: new Map(), now: NOW, isWoken: () => false, snooze: noop, wake: noop};
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <ConnectionsProvider defaultUrl={location.origin}>
        <main className="home-view" data-type-screen="Home" style={{background: 'var(--k-bg)', color: 'var(--k-text)'}}>
          <div className="home-view__dash"><div className="home-board">
            <section>
              <HomeHeading id="needs" title="Needs you" count={1} />
              <div className="home-board__card"><ul>
                {collectNeeds({lanes, workFacts, projectNames: new Map()}).map((need) =>
                  <NeedRow key={need.key} need={need} now={NOW} onOpen={noop} />)}
              </ul></div>
            </section>
            <section>
              <HomeHeading id="working" title="Working now" count={1} />
              <div className="home-board__card"><ul>
                {lanes.running.map((item) =>
                  <WorkingRow key={item.id} item={item} now={NOW} facts={workFacts.get(item.id)} onOpen={noop} />)}
              </ul></div>
            </section>
          </div></div>
        </main>
      </ConnectionsProvider>
    </QueryClientProvider>);
`;

const answer = (turnId: string, text: string) => ({
  role: 'assistant',
  content: text,
  turnId,
  sessionId: 'thread-1',
  provenance: envelope({
    observedAt: '2026-12-16T10:10:00.000Z',
    requestedModel: observed('gpt-6.3-astra', 'e2'),
  }),
});
// One of each row a Station marker draws, between ordinary turns.
const MARKER_ROWS = [
  { role: 'user', content: 'Ship it' },
  answer(
    'turn-1',
    'I will start by reading `docs/guides/inbox.md`.\n\n```sh\nnpm run test:focused -- inbox.test.ts\n```',
  ),
  {
    role: 'system',
    content: '',
    contentParts: [{ type: 'transcript-marker', content: 'Context compacted' }],
  },
  answer('turn-2', 'Nothing is exposed, so I will look elsewhere.'),
  // A system message with words of its own, as an imported transcript has.
  { role: 'system', content: 'Keep answers short and cite the file you read.' },
  { notice: 'User switched to dark mode', event: 'note' },
  {
    role: 'user',
    content:
      '[Station] The check-back you scheduled is due. This message is from Station, not the person. Your note:\n\ncheck the deploy',
    turnId: 'turn-5',
    stationCheckBack: true,
  },
  answer('turn-5', 'The deploy is green.'),
  {
    notice:
      '**The engine stopped responding.**\n\nYour message was kept. Send it again when you are ready.',
    event: 'error',
    action: 'Send again',
  },
];
const markersFixture = `
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from './src-ui/src/app-shell/chat-workspace-preview';
  import { MessageBubble } from './src-ui/src/components/chat/MessageBubble';
  import { SystemEventMessage } from './src-ui/src/components/chat/SystemEventMessage';
  import { ModelChangeMarker } from './src-ui/src/components/chat/TranscriptChangeMarker';
  import { EphemeralMessage } from './src-ui/src/components/chat/EphemeralMessage';
  import { PreviewProvider } from './src-ui/src/contexts/PreviewContext';
  const rows = ${JSON.stringify(MARKER_ROWS)};
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true}}>
        <PreviewProvider>
          <div className="chat-messages" data-surface="transcript" data-type-screen="Chat transcript" style={{fontSize: 14, overflow: 'visible'}}>
            <ModelChangeMarker change={{ from: 'gpt-6.3-astra', to: 'gpt-6.3-astra-mini' }} />
            {rows.map((msg, idx) => (
              <article className="chat-message-anchor" key={idx}>
                {msg.notice ? (
                  <SystemEventMessage content={msg.notice} messageKey={String(idx)} event={msg.event}
                    action={msg.action ? { label: msg.action, onClick() {} } : undefined} />
                ) : (
                  <MessageBubble msg={msg} idx={idx}
                    activeSession={{id: 'thread-1', agentSlug: 'agent', messageCount: 99}} agents={[]}
                    chatFontSize={14} showReasoning={false} onCopy={() => {}} />
                )}
              </article>
            ))}
            <EphemeralMessage idx={0} fontSize={14} isRemoving={false} onDismiss={() => {}}
              msg={{id: 'plain', content: 'Station could not start a new chat.'}} />
          </div>
        </PreviewProvider>
      </ChatWorkspacePreviewContext.Provider>
    </QueryClientProvider>,
  );
`;

// The production inbox list: three sections, open, with four chats.
const inboxFixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {InboxGroupList} from './src-ui/src/components/chat-dock/InboxGroupList';
  import './src-ui/src/components/chat-dock/ChatDockInboxPanel.css';
  import {buildOrchestrationItems} from './src-ui/src/views/home/home-view-model';
  import {FOLD_FIXTURES, FOLD_SESSION_CREATED_AT} from './tests/helpers/session-summary-fold-fixtures';
  const NOW = Date.parse('2026-09-30T10:01:15.000Z');
  const session = (threadId, displayTitle) => ({
    provider: 'claude', status: 'running', createdAt: FOLD_SESSION_CREATED_AT,
    controlMode: 'station-owned', answerability: {answerable: true}, isLoaded: true,
    isPersisted: true, eventCount: 2, projectSlug: 'station',
    ...FOLD_FIXTURES.runningTool.summary,
    updatedAt: '2026-09-30T10:00:15.000Z',
    lifecycleState: 'idle', hasActiveTurn: false, conversationActivity: undefined,
    threadId, displayTitle, conversationId: threadId,
  });
  const items = buildOrchestrationItems([
    session('T1', 'Is this machine getting overwhelmed?'),
    session('T2', 'Release notes draft'),
    session('T3', 'Inventory event-row readers'),
    session('T4', 'A third-party session'),
  ], []);
  const groups = [
    {id: 'running', label: 'Working', items: [items[2]]},
    {id: 'open', label: 'Open', items: [items[1], items[0]]},
    {id: 'external', label: 'Third-party', items: [items[3]]},
  ];
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient()}>
      <div className="chat-dock-inbox" data-type-screen="Chat list" style={{height: '100vh', background: 'var(--bg-primary)', color: 'var(--text-primary)'}}>
        <div className="chat-dock-inbox__scroll">
          <InboxGroupList groups={groups} idPrefix="fixture" now={NOW}
            activeChatSessionId={items[0].orchestrationThreadId ?? items[0].chatSessionId}
            chrome="hover"
            collapsible={{sections: {running: true, open: true, external: true}, onToggle: () => {}}}
            onActivate={() => {}} onSnoozeWake={() => {}} />
        </div>
      </div>
    </QueryClientProvider>);
`;

// The chat's bar with its menu, the shared Dialog, a confirmation and the
// toast stack. A stand-in: the dock's shell around the bar.
const shellFixture = `
  import React, {createRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import './src-ui/src/components/control-surfaces.css';
  import './src-ui/src/components/chat/chat.css';
  import './src-ui/src/components/chat-dock/DockShell.css';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {KeyboardShortcutsProvider} from './src-ui/src/contexts/KeyboardShortcutsContext';
  import {ToastProvider, toastStore} from './src-ui/src/contexts/ToastContext';
  import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
  import {ChatWorkspaceHeader} from './src-ui/src/components/chat-dock/ChatWorkspaceHeader';
  // The dock's other bars, for the sheets the app has loaded beside this one.
  import './src-ui/src/components/chat-dock/ChatDockHeader';
  import './src-ui/src/components/chat-dock/ChatDockMobileHeader';
  import {Dialog} from './src-ui/src/components/Dialog';
  import {Button} from './src-ui/src/components/Button';
  import {ConfirmModal} from './src-ui/src/components/modals/ConfirmModal';
  const phone = window.matchMedia('(max-width: 768px)').matches;
  const noop = () => {};
  const refs = [createRef(), createRef(), createRef()];
  const chrome = {
    canMaximize: true, isDockMaximized: true, isDockOpen: true,
    availableDockSlotPlacements: ['bottom'], effectiveDockSlotPlacement: 'bottom',
    toggleDockMaximize: noop, setRegionOpen: noop,
    onHeaderDragPointerDown: noop, onHeaderDragClickCapture: noop,
  };
  function Shell() {
    const [show, setShow] = useState('');
    window.show = setShow;
    return <div className="app app--with-sidebar" style={{height: '100dvh'}}>
      <div className={'app__main' + (phone ? ' app__main--mobile-dock-fullscreen' : '')}>
        <section id="chat-dock" data-region="bottom" aria-label="Dock" data-type-screen="Chat header"
          className="chat-dock is-maximized chat-dock--bottom" style={{height: 420}}>
          <ChatWorkspaceHeader chrome={chrome} title="Tidy the chat inbox" meta="Codex · GPT 6.3 Astra"
            isMobile={phone} fullscreen={false} paletteAnchor={refs[0]}
            inbox={{column: false, open: false, needsYou: 0, working: 1, workingHere: false, unread: 2, trigger: refs[1], onToggle: noop}}
            details={{open: false, trigger: refs[2], onOpen: noop}}
            codingLayout={{label: 'Open in Coding', onSelect: noop}}
            changes={{count: 2, open: false, onOpen: noop}}
            showing="chat" onNewChat={noop}
            actions={[{key: 'rename', label: 'Rename', onSelect: noop}, {key: 'close', label: 'Close chat', separatorBefore: true, onSelect: noop}]} />
        </section>
      </div>
      {show === 'dialog' && <Dialog open title="Use the microphone" subtitle="Voice needs a secure connection"
        closeLabel="Close" onClose={noop} size="sm"
        footer={<><Button onClick={noop}>Cancel</Button><Button variant="primary" onClick={noop}>Open settings</Button></>}>
        <p className="station-dialog__message">Microphone input needs a secure connection. Open Station over HTTPS.</p></Dialog>}
      <ConfirmModal isOpen={show === 'confirm'} title="Close this chat?" message="The chat stays in History."
        confirmLabel="Close chat" onConfirm={noop} onCancel={noop} />
      <NotificationContainer />
    </div>;
  }
  window.raise = () => {
    const id = toastStore.show('Marked done', undefined, 60000, [{label: 'Open', onClick: noop}]);
    toastStore.pause(id, 'focus', true);
    const turn = toastStore.showTurnActivity({sessionId: 'chat-background', message: 'Codex finished',
      conversationTitle: 'Queued message', detail: 'Renamed loginUser to signIn across the module.',
      failed: false, onNavigate: noop});
    toastStore.pause(turn, 'focus', true);
  };
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient()}>
      <KeyboardShortcutsProvider><NavigationProvider><ToastProvider>
        <Shell />
      </ToastProvider></NavigationProvider></KeyboardShortcutsProvider>
    </QueryClientProvider>);
`;

// Settings' Appearance page in the shell's page frame: a page title, section
// titles and label/description/control rows. After it, one section as the
// Settings view itself frames it (`SettingsSection`), over one row.
const settingsFixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {PageFrame} from './src-ui/src/components/page-frame';
  import {resolvePageFrame} from './src-ui/src/app-shell/page-frame-registry';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {KeyboardShortcutsProvider} from './src-ui/src/contexts/KeyboardShortcutsContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {AppearancePage} from './src-ui/src/pages/AppearancePage';
  import {SettingsSection} from './src-ui/src/views/settings/SettingsSection';
  import {PageRow} from './src-ui/src/components/PageRow';
  import {Button} from './src-ui/src/components/Button';
  import './src-ui/src/views/SettingsView.css';
  const view = {type: 'appearance'};
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, enabled: false}}})}>
      <NavigationProvider><KeyboardShortcutsProvider><ToastProvider>
        <main className="main-content" data-type-screen="Settings"><div className="content-view">
          <PageFrame spec={resolvePageFrame(view)} routeIdentity="appearance"><AppearancePage /></PageFrame>
        </div></main>
        <div className="settings" data-type-screen="Settings">
          <SettingsSection icon={null} title="Chat">
            <PageRow label="Default model" description="Used when a chat names no model."
              control={<Button onClick={() => {}}>Change</Button>} />
          </SettingsSection>
        </div>
      </ToastProvider></KeyboardShortcutsProvider></NavigationProvider>
    </QueryClientProvider>);
`;

type Screened = TypeSample & { screen: string };

/** Samples under each `[data-type-screen]`, or under `fallback`. */
async function read(page: Page, fallback: string): Promise<Screened[]> {
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({
    path: resolve(
      OUT,
      `${fallback.toLowerCase().replaceAll(' ', '-')}-${page.viewportSize()!.width}.png`,
    ),
    fullPage: true,
  });
  const screens = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll('[data-type-screen]')].map(
        (element) => element.getAttribute('data-type-screen')!,
      ),
    ),
  ]);
  if (screens.length === 0)
    return (await page.evaluate(collectTypeSamples, null)).map((sample) => ({
      ...sample,
      screen: fallback,
    }));
  const out: Screened[] = [];
  for (const screen of screens) {
    const count = await page.locator(`[data-type-screen="${screen}"]`).count();
    for (let index = 0; index < count; index++) {
      await page.evaluate(
        ([name, nth]) => {
          for (const element of document.querySelectorAll('[data-type-root]'))
            element.removeAttribute('data-type-root');
          document
            .querySelectorAll(`[data-type-screen="${name}"]`)
            [nth as number]!.setAttribute('data-type-root', '');
        },
        [screen, index] as const,
      );
      const samples = await page.evaluate(
        collectTypeSamples,
        '[data-type-root]',
      );
      out.push(...samples.map((sample) => ({ ...sample, screen })));
    }
  }
  return out;
}

const inventory = new Map<string, Screened[]>();
const add = (width: string, samples: Screened[]) =>
  inventory.set(width, [...(inventory.get(width) ?? []), ...samples]);

for (const [width, viewport] of WIDTHS) {
  test(`(${width}) measures Home, the new chat and the reply composer`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      startFixture,
      [deviceSettingsStub, composerStubs],
      device({ ...viewport, height: 2400 }),
      serveFonts,
    );
    try {
      await withEntryCss(page);
      await page.locator('.chat-input textarea').first().waitFor();
      await settle(page);
      add(width, await read(page, 'Start'));
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`(${width}) measures Home's recent work`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      homeRowsFixture,
      [],
      device(viewport),
      serveFonts,
    );
    try {
      await withEntryCss(page);
      await page.getByText('Tidy the chat inbox').waitFor();
      await settle(page);
      add(width, await read(page, 'Home'));
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`(${width}) measures the chat transcript and its composer`, async () => {
    const { browser, page, errors } = await tailFixture(viewport, {
      theme: 'dark',
      turns: 2,
      touch: viewport.width < 769,
      chatWorkspace: true,
    });
    try {
      // The shared fixture aborts font requests: serve them, then name the
      // faces again so the page loads them.
      await serveFonts(page);
      await page.addStyleTag({
        content: [
          'src-ui/src/fonts.css',
          'node_modules/@kontourai/ui/tokens/fonts.css',
        ]
          .map((file) => resolveCssImports(resolve(ROOT, file)))
          .join('\n'),
      });
      // One tool row open, for its command and output.
      await page.locator('.tool-call__line').first().click();
      await settle(page);
      await page.evaluate(() => {
        for (const [selector, screen] of [
          ['.chat-messages', 'Chat transcript'],
          ['.chat-input', 'Reply composer'],
        ])
          document
            .querySelector(selector!)!
            .setAttribute('data-type-screen', screen!);
      });
      add(width, await read(page, 'Chat transcript'));
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`(${width}) measures the transcript's Station markers`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      markersFixture,
      [shellStubs],
      { reducedMotion: 'reduce', ...device({ ...viewport, height: 2000 }) },
      serveFonts,
    );
    try {
      await page.addStyleTag({ content: appCss() });
      for (const sheet of [
        'chat/MessageActionBar',
        'chat/TranscriptChangeMarker',
        'DisclosureToggle',
      ])
        await page.addStyleTag({
          path: resolve(import.meta.dirname, '../components', `${sheet}.css`),
        });
      await page.locator('.message.assistant p').last().waitFor();
      await settle(page);
      add(width, await read(page, 'Transcript markers'));
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`(${width}) measures the chat list`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      inboxFixture,
      [],
      device(viewport),
      serveFonts,
    );
    try {
      await withEntryCss(page);
      await page.getByText('Release notes draft').waitFor();
      await settle(page);
      add(width, await read(page, 'Chat list'));
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`(${width}) measures the chat header, its menu, a dialog and a toast`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      shellFixture,
      [fixtureRequestScope],
      device(viewport),
      serveFonts,
    );
    try {
      await withEntryCss(page);
      await page.getByRole('button', { name: 'More', exact: true }).waitFor();
      await settle(page);
      add(width, await read(page, 'Chat header'));

      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.locator('[role^="menuitem"]').first().waitFor();
      await settle(page);
      const menu = await page.evaluate(collectTypeSamples, null);
      add(
        width,
        menu
          .filter((sample) =>
            sample.path.some((part) => /\[role=(menu|dialog)\]/.test(part)),
          )
          .map((sample) => ({ ...sample, screen: 'Chat menu' })),
      );
      await page.keyboard.press('Escape');

      for (const name of ['dialog', 'confirm']) {
        await page.evaluate((value) => window.show(value), name);
        await page.getByRole('dialog').waitFor();
        await settle(page);
        const samples = await page.evaluate(collectTypeSamples, null);
        add(
          width,
          samples
            .filter((sample) =>
              sample.path.some((part) => /\[role=(alert)?dialog\]/.test(part)),
            )
            .map((sample) => ({ ...sample, screen: 'Dialog' })),
        );
        await page.evaluate(() => window.show(''));
      }

      await page.evaluate(() => window.raise());
      await page.getByTestId('toast-card').first().waitFor();
      await settle(page);
      const toasts = await page.evaluate(collectTypeSamples, null);
      add(
        width,
        toasts
          .filter((sample) => sample.path.some((part) => /toast/.test(part)))
          .map((sample) => ({ ...sample, screen: 'Toast' })),
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`(${width}) measures a Settings page`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      settingsFixture,
      [
        fixtureRequestScope,
        stub(
          /CustomAppearanceSection$/,
          'export const CustomAppearanceSection = () => null;',
        ),
      ],
      device({ ...viewport, height: 3000 }),
      serveFonts,
    );
    try {
      await withEntryCss(page);
      await page.getByRole('heading', { name: 'Appearance' }).first().waitFor();
      await settle(page);
      add(width, await read(page, 'Settings'));
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}

// Which role a run plays, read from its own element and its owners, nearest
// first. The first rule that matches wins, so an owner's own part (a chip in
// a heading, a glyph in a button) is named before the thing it sits in.
const RULES: RoleRule[] = [
  { role: 'placeholder', kind: 'placeholder' },
  { role: 'field text', kind: 'value' },
  // A form picker shows its value at the field size, like a native select.
  {
    role: 'field text',
    self: /choice-menu__value/,
    within: /choice-trigger--field/,
  },
  { role: 'glyph', text: /^[⋯+×›⌄→✓←‹…]$/ },
  { role: 'glyph', within: /brand-icon|room-avatar/ },
  { role: 'monospace/code', within: /(^| < )(code|pre|kbd|samp)\b/ },
  { role: 'menu row', within: /action-overflow__hint/, self: /hint/ },
  { role: 'menu row', within: /\[role=menuitem/ },
  { role: 'hero', within: /h[12] < div\.start-composer__destination/ },
  {
    role: 'chip/badge',
    within: /count-pill|status-chip|(^|\.)tag\b|transcript-change__pill/,
  },
  {
    role: 'choice label',
    within:
      /choice-trigger|composer-run-control|segmented__option|appearance-theme__name/,
  },
  { role: 'toast', within: /toast-card__(message|conversation|diagnostics)/ },
  {
    role: 'button label',
    within:
      /(^| < )button\.(button|send-button|system-event__action|chat-workspace-header__changes)\b/,
  },
  {
    role: 'dialog title',
    within: /station-dialog__title|responsive-dialog-header/,
  },
  { role: 'page title', within: /^h1\b|page__title/ },
  { role: 'bar title', within: /^span < div\.chat-workspace-header__title/ },
  // Home's parts: the title step, above their lists.
  {
    role: 'home section title',
    within: /^h2 < div\.home-board__heading/,
  },
  {
    role: 'section title',
    within:
      /^(h2|h3)\b|page-section__title|work-group-label|action-overflow__heading/,
  },
  {
    role: 'row title',
    within: /inbox-row__title|need-row__title|page-row__label/,
  },
  {
    role: 'row meta',
    within:
      /inbox-row__(project|agent|time|elapsed|word|state|context)|need-row__(detail|time)|page-row__description|appearance-theme__detail|toast-card__(time|eyebrow)|^small < div\.chat-workspace-header__title/,
  },
  { role: 'tool row', within: /tool-call__/ },
  {
    role: 'caption/hint',
    within:
      /appearance__hint|transcript-change__note|message-action-bar|page-section__description|station-dialog__subtitle|disclosure-toggle__label/,
  },
  { role: 'other', self: /^(strong|b|em)\b/, within: /\.message\b/ },
  { role: 'body/prose', within: /\.message\b|station-dialog__message/ },
];

// The sizes each role draws at today, phone then desktop, at 100% Text size.
// More than one size is a variant with a reason or a difference still to
// settle (docs/guides/theming.md, "One role, one type"); a size that is not
// listed is a new one, and fails.
const ROLE_SIZES: Record<string, [phone: number[], desktop: number[]]> = {
  // Home's question, and the draft's (a pane heading, with its project chip).
  hero: [
    [26, 19.2],
    [38, 19.2],
  ],
  'page title': [[20], [28]],
  // Chat's bar: the phone bar is a size up.
  'bar title': [[15], [14]],
  // `--st-title`: a size down on a phone.
  'home section title': [[20], [22]],
  // A phone dialog is a sheet (responsive-ui.md, "Mobile sheet typography").
  'dialog title': [[22], [15]],
  // A page's section; a menu's group name; a list's group label.
  'section title': [
    [15, 12],
    [15, 13, 12],
  ],
  // Page rows and Home's rows; the chat list's rows are a step smaller.
  'row title': [
    [14, 13],
    [14, 13],
  ],
  // A toast's time and kind are the meta role; a row's second line is body.
  'row meta': [[13], [13, 12]],
  // Answers and dialogs; a transcript notice reads at the body size.
  'body/prose': [
    [14, 13],
    [14, 13],
  ],
  // A phone field is never under 16px (the browser would zoom the page).
  'field text': [[16], [14]],
  placeholder: [[16], [14]],
  // A sheet's or Settings' buttons are a size up; the chat bar's bare button
  // on desktop has no size of its own.
  'button label': [
    [14, 13],
    [16, 14, 13],
  ],
  'choice label': [[13], [13]],
  // A transcript marker is body size; a count is the label size.
  'chip/badge': [[13, 11], [13]],
  'caption/hint': [
    [14, 13, 12],
    [14, 13, 12],
  ],
  // Inline and fenced code follow the chat size; a tool row's are the code
  // role and, for its ids, the label role. The shared Keycap (#5899) draws a
  // shortcut at the label size, 13 (only where a keyboard is: desktop).
  'monospace/code': [
    [12.6, 12, 11],
    [12.6, 12, 11, 13],
  ],
  // A sheet's rows are the kit's large text; a row's hint is not raised.
  'menu row': [[18, 13], [13]],
  // The row, its detail's labels and its status, each an em of the chat size
  // with a floor at the label role.
  'tool row': [
    [11.9, 11.48, 11],
    [11.9, 11.48, 11],
  ],
  toast: [[13], [13]],
};

// Weights outside regular, medium and strong, each with its owner's reason.
const OFF_SYSTEM_WEIGHTS: Array<[weight: number, element: RegExp]> = [
  // The status word of a chat row (the chat list's own rule).
  [650, /^span\.inbox-row__word$/],
  // Two initials in a 16px project mark.
  [700, /^span\.brand-icon__initials$/],
];

// The kit's own controls draw the kit's face until an Interface font is
// chosen (theming.md, "Text size and fonts"); everything else is Station's.
const KIT_FACE = /^(button\.button\b|select\.control\b)/;

test('every role draws at a known size, weight and face, and no text is under the floor', () => {
  expect([...inventory.keys()]).toEqual(WIDTHS.map(([width]) => width));
  const roled = new Map<string, RoleSample[]>();
  for (const [width, samples] of inventory)
    roled.set(
      width,
      samples.map((sample) => ({ ...sample, role: roleOf(sample, RULES) })),
    );
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    resolve(OUT, 'inventory.json'),
    JSON.stringify(Object.fromEntries(roled), null, 1),
  );
  const summary = [
    '# Type inventory',
    '',
    "Measured in Chromium by `src-ui/src/__tests__/type-roles.browser.test.tsx`: dark theme, Comfortable density, 100% Text size. Each cell is `size/line-height weight family` in px; `normal` is the font's own line height.",
  ];
  const findings: string[] = [];
  for (const [width, samples] of roled) {
    summary.push('', `## ${width}px: role to type, every screen`, '');
    summary.push(
      typeMarkdown(
        typeTable(samples, (s) => s.role),
        'role',
        TYPE_ROLES,
      ),
    );
    for (const screen of new Set(samples.map((sample) => sample.screen))) {
      summary.push('', `### ${width}px: ${screen}`, '');
      summary.push(
        typeMarkdown(
          typeTable(
            samples.filter((sample) => sample.screen === screen),
            (s) => s.role,
          ),
          'role',
          TYPE_ROLES,
        ),
      );
    }
    for (const sample of samples) {
      const at = `${width}px ${sample.screen}: "${sample.text}" (${sample.path[0]}) is ${typeKey(sample)}`;
      const element = sample.path[0] ?? '';
      const glyph = sample.role === 'glyph';
      const sizes = ROLE_SIZES[sample.role]?.[width === '390' ? 0 : 1];
      if (sizes && !sizes.includes(sample.size))
        findings.push(`${at}: a new size for a ${sample.role}`);
      if (sample.size < (glyph ? 9 : 11))
        findings.push(`${at}: under the ${glyph ? 9 : 11}px floor`);
      if (
        ![400, 500, 600].includes(sample.weight) &&
        !OFF_SYSTEM_WEIGHTS.some(
          ([weight, owner]) => weight === sample.weight && owner.test(element),
        )
      )
        findings.push(`${at}: a weight outside regular, medium and strong`);
      // A face the stylesheets load, never the browser's own default.
      if (sample.drawn === null)
        findings.push(`${at}: not a Station or kit face`);
      const mono = /mono/i.test(sample.drawn ?? sample.family);
      if (mono !== (sample.role === 'monospace/code'))
        findings.push(
          `${at}: ${mono ? 'the code face on text that is not code' : 'code in the interface face'}`,
        );
      // The field picker puts its selected value in a span inside the kit button.
      const kitControl =
        KIT_FACE.test(element) ||
        (element === 'span.choice-menu__value' &&
          /^button(?:\.[\w-]+)*\.button\b/.test(sample.path[1] ?? ''));
      if ((sample.drawn === 'Hanken Grotesk') !== kitControl)
        findings.push(
          `${at}: the kit's face outside a kit control, or a kit control without it`,
        );
    }
  }
  writeFileSync(resolve(OUT, 'summary.md'), `${summary.join('\n')}\n`);
  expect(findings).toEqual([]);
});

declare global {
  interface Window {
    show(name: string): void;
    raise(): void;
  }
}
