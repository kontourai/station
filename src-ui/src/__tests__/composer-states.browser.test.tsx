/**
 * Every composer, in the states a person meets: empty, one line, five lines,
 * a notice showing, a long model name, and its field focused. The reply
 * composer in the dock and in the chat workspace (`ChatInputArea`), the
 * new-chat draft, Home and first-run Home (`StartComposer`), and the Project
 * Room (`RoomComposer`).
 *
 * The real components and stylesheets in Chromium at 360, 390 and 1440px in
 * both themes. Each state's PNG shows all six, one above the other. Task
 * shaping has no composer of its own (`TaskShapingController` renders
 * nothing; it sends into the chat's reply composer).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const OUT = resolve('.kontourai/composer-followups/states');
mkdirSync(OUT, { recursive: true });

// The app's order: the entry sheet, then the shell's control surfaces, then
// the chat's own. Component sheets arrive after, as their chunks do.
const entryCss = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
  'src-ui/src/components/chat/chat.css',
]
  .map((path) => resolveCssImports(resolve(path)))
  .join('\n');

// What needs an API provider. Attach, voice, Agent & model and Send are real.
const unrelated: Plugin = {
  name: 'composer-unrelated',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
      ModelSelector: 'export const ModelSelectorAutocomplete=()=>null;',
    };
    for (const name of [
      'ApprovalModeChip',
      'ComposerActionsMenu',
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
      return name in modules
        ? { path: name, namespace: 'composer-unrelated' }
        : undefined;
    });
    builder.onLoad(
      { filter: /.*/, namespace: 'composer-unrelated' },
      (args) => ({ contents: modules[args.path], loader: 'tsx' }),
    );
  },
};

const STATES = {
  empty: { text: '' },
  'one-line': { text: 'Tidy the release notes' },
  'five-lines': { text: 'One\nTwo\nThree\nFour\nFive' },
  notice: { text: 'Tidy the release notes', notice: true },
  'long-model': { text: 'Tidy the release notes', longModel: true },
} as const;
type StateName = keyof typeof STATES;

const STARTS = new Set(['draft', 'home', 'first-run']);
const SURFACES = [
  'reply-dock',
  'reply-workspace',
  'draft',
  'home',
  'first-run',
  'room',
] as const;

const fixture = `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {RoomComposer} from './src-ui/src/components/room/RoomComposer';
  import {IconButton} from './src-ui/src/components/IconButton';
  import {AgentIcon} from './src-ui/src/components/icons/AgentIcon';
  import {ArrowDownGlyph, MonitorGlyph} from './src-ui/src/components/icons/Glyph';
  import './src-ui/src/components/chat-start/ChatStart.css';
  import './src-ui/src/components/conversation/ConversationBody.css';
  import './src-ui/src/views/HomeView.css';
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(entryCss)};
  document.head.append(entry);
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  const noop = () => {};
  const agent = {slug:'opencode', name:'OpenCode'};
  const LONG = 'zai-coding-plan/GLM-5.4-preview-extended-thinking-2026-11';
  const SAID = 'Microphone access is off for this site.';
  function Reply({state, name, host}) {
    const textareaRef = useRef(null);
    const [input, setInput] = useState(state.text);
    const [dismissed, setDismissed] = useState(false);
    const model = state.longModel ? LONG : 'GLM-5.4';
    return <div className={host} data-composer={name} style={{display:'flex',flexDirection:'column',flex:'none'}}>
      <ChatInputArea agentSlug="opencode" sessionId={name} input={input} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={false} modelSupportsAttachments fileAttachmentsSupported fontSize={14} dockHeight={600} apiBase="http://station.test" canModelSelect
        availableModels={[{id:'glm',name:model}]} currentModel="glm" agentDefaultModel="glm" modelQuery={null} commandQuery={null} slashCommands={[]}
        agentLabel="OpenCode" agentIcon={<AgentIcon agent={agent} size="small"/>}
        voiceState={state.notice ? 'error' : 'idle'} voiceError={state.notice ? SAID : undefined} voiceSupported onVoiceStart={noop} onVoiceStop={noop}
        promptSuggestion={!dismissed && state.suggestion ? {text:state.suggestion, dismiss:()=>setDismissed(true)} : undefined}
        composerNotice={state.notice ? 'Next turn starts on Codex' : undefined}
        onInputChange={setInput} onSend={noop} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
    </div>;
  }
  function Start({state, ...props}) {
    const [prompt, setPrompt] = useState(state.text);
    const [mode, setMode] = useState('shared');
    return <StartComposer
      prompt={prompt} onPromptChange={setPrompt}
      agent={{status:'ready', needsSetup:false, agent, modelLabel: state.longModel ? LONG : 'GLM-5.4'}}
      onOpenAgents={noop} onOpenModel={noop} onOpenProject={noop}
      canStart pending={false} onStart={noop}
      files={{list: [], onAdd: noop, onRemove: noop}}
      voice={state.notice ? {state:'error', error: SAID, supported:true, onStart:noop, onStop:noop} : {state:'idle', supported:true, onStart:noop, onStop:noop}}
      note={state.notice ? 'Start signs in to OpenCode first.' : undefined}
      overflowActions={[{key:'example', label:'More settings', onSelect:noop}]}
      workspace={{mode, onChange: setMode}}
      {...props}
    />;
  }
  const station = <button type="button" className="choice-trigger start-composer__station" aria-haspopup="dialog" aria-label="Runs on studio-mac. Choose where this work runs">
    <MonitorGlyph className="start-composer__station-mark" /><span>Runs on studio-mac</span><ArrowDownGlyph className="choice-caret" />
  </button>;
  const fixedStation = <span className="choice-trigger start-composer__station start-composer__station--fixed">
    <MonitorGlyph className="start-composer__station-mark" /><span>Runs on studio-mac</span>
  </span>;
  function Room({state}) {
    const [value, setValue] = useState(state.text);
    const port = {files: [], error: state.notice ? 'That file is too large to attach.' : undefined, setError: noop, selectFiles: noop, remove: noop, busy: false};
    return <RoomComposer id="room" label="Message the project" placeholder="Message #general" value={value}
      onValueChange={(next) => setValue(next)} onSend={noop} canSend={!!value} sendLabel="Send message"
      attachments={{port, locked: false, owner: 'room'}}
      tools={<IconButton aria-label="Mention a person or agent" title="Mention a person or agent" className="room-composer__tool"><span aria-hidden="true">@</span></IconButton>}
      below={state.notice ? <p className="room-composer__status" role="status">Waiting for OpenCode…</p> : undefined} />;
  }
  function App({state}) {
    return <QueryClientProvider client={client}>
      <div style={{display:'flex',flexDirection:'column',gap:24,paddingBlock:16,background:'var(--k-bg)'}}>
        <div style={{background:'var(--bg-secondary)'}}><Reply state={state} name="reply-dock" host="chat-dock__body"/></div>
        <Reply state={state} name="reply-workspace" host="conversation-body conversation-body--record"/>
        <div className="new-chat-modal new-chat-draft" data-composer="draft" style={{display:'flex',flexDirection:'column',flex:'none',height:440}}>
          <Start state={state} layout="draft" project={{status:'ready', label:'Station', isGlobal:false, folder:'Runs in kontourai/station'}} stationControl={station}/>
        </div>
        <div className="home-view__start" data-composer="home" style={{paddingInline:16}}>
          <Start state={state} hideHeading project={{status:'ready', label:'No project', isGlobal:true, folder:'Runs in your home folder'}} stationControl={fixedStation}/>
        </div>
        <div className="home-view__start" data-composer="first-run" style={{paddingInline:16}}>
          <Start state={state} firstRun heading="Start your first conversation" headingLevel={1} lede="Station found OpenCode on this Mac." project={{status:'ready', label:'Station', isGlobal:false}} hideLocation workspace={undefined}/>
        </div>
        <div data-composer="room" style={{background:'var(--k-bg)'}}><Room state={state}/></div>
      </div>
    </QueryClientProvider>;
  }
  createRoot(document.getElementById('root')).render(<App state={window.composerState}/>);
`;

type Rect = { left: number; right: number; top: number; bottom: number };
type Read = {
  frame: Rect;
  frameRadius: string;
  frameBorder: string;
  ring: string;
  field: {
    fontSize: string;
    clipped: boolean;
    left: number;
  };
  controls: Array<Rect & { name: string }>;
  notices: Array<{ name: string; left: number; fontSize: string; ink: string }>;
  tools: Array<{
    name: string;
    width: number;
    height: number;
    radius: string;
    ink: string;
  }>;
  primary: { height: number; width: number; radius: string; fontSize: string };
  primaryRight: number | null;
  frameInnerRight: number;
  model: { clipped: boolean; right: number } | null;
  /** The start composer's control row, where it is one row (not first-run). */
  barHeight: number | null;
};

for (const theme of ['dark', 'light'] as const)
  for (const width of [360, 390, 1440] as const)
    for (const stateName of Object.keys(STATES) as StateName[])
      test(`(${width}, ${theme}, ${stateName}) every composer keeps its frame, its primary action and its notices in line`, async () => {
        const { browser, page, errors } = await scrollBrowserFixture(
          fixture,
          [deviceSettingsStub, unrelated],
          { viewport: { width, height: 1400 } },
          async (page) => {
            await page.addInitScript((state) => {
              (window as unknown as { composerState: unknown }).composerState =
                state;
            }, STATES[stateName]);
          },
        );
        try {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          await page.locator('[data-composer="room"] textarea').waitFor();
          await page
            .locator('[data-composer="draft"] [aria-label="Dictate message"]')
            .waitFor();
          await page
            .locator('[data-composer="reply-dock"] .chat-input textarea')
            .waitFor();
          await page.evaluate(() => document.fonts.ready);
          // The theme switch transitions the reply frame's line, and a start
          // composer's location line follows its control a frame after
          // layout: read once both have settled.
          await page.evaluate(async () => {
            await Promise.all(
              document
                .getAnimations()
                .filter((animation) => animation instanceof CSSTransition)
                .map((transition) => transition.finished.catch(() => {})),
            );
            await new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            );
          });

          const read = (name: string): Promise<Read> =>
            page.locator(`[data-composer="${name}"]`).evaluate((host) => {
              const frame = host.querySelector(
                '.chat-input__capsule, .start-composer__box, .room-composer__frame',
              )!;
              const field = host.querySelector('textarea')!;
              const style = getComputedStyle(frame);
              const fieldStyle = getComputedStyle(field);
              const rect = (element: Element): Rect => {
                const box = element.getBoundingClientRect();
                return {
                  left: box.left,
                  right: box.right,
                  top: box.top,
                  bottom: box.bottom,
                };
              };
              const shown = (element: Element) =>
                element.getClientRects().length > 0;
              const primary = host.querySelector(
                '.chat-input__send-btn, .start-composer__start, .room-composer__send',
              )!;
              const model = host.querySelector(
                '[data-testid="run-setup-trigger"] .composer-choice__value',
              );
              const run = host.querySelector(
                '[data-testid="run-setup-trigger"]',
              );
              return {
                frame: rect(frame),
                frameRadius: style.borderTopLeftRadius,
                frameBorder: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
                ring: `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor} ${style.outlineOffset}`,
                field: {
                  fontSize: fieldStyle.fontSize,
                  clipped: field.scrollHeight > field.clientHeight + 1,
                  left:
                    rect(field).left +
                    Number.parseFloat(fieldStyle.paddingLeft) +
                    Number.parseFloat(fieldStyle.borderLeftWidth),
                },
                controls: [...host.querySelectorAll('button, select')]
                  .filter(shown)
                  .map((control) => ({
                    name:
                      control.getAttribute('aria-label') ??
                      control.textContent ??
                      '',
                    ...rect(control),
                  })),
                notices: [
                  ...host.querySelectorAll(
                    '.chat-input__attachment-error, .chat-input__composer-notice, .start-composer__alert, .start-composer__note, .room-composer__status',
                  ),
                ]
                  .filter(shown)
                  .map((notice) => ({
                    name: `${notice.className}-${notice.getAttribute('role')}`,
                    left:
                      rect(notice).left +
                      Number.parseFloat(getComputedStyle(notice).paddingLeft),
                    fontSize: getComputedStyle(notice).fontSize,
                    ink: getComputedStyle(notice).color,
                  })),
                tools: [
                  ...host.querySelectorAll(
                    '.attachment-btn, .voice-orb, .start-composer__tool, .start-composer__more, .room-composer__tool, .chat-input__clear, .composer-actions-menu__trigger',
                  ),
                ]
                  .filter(shown)
                  .map((tool) => ({
                    name: tool.getAttribute('aria-label') ?? tool.className,
                    width: rect(tool).right - rect(tool).left,
                    height: rect(tool).bottom - rect(tool).top,
                    radius: getComputedStyle(tool).borderTopLeftRadius,
                    ink: getComputedStyle(tool).color,
                  })),
                primary: {
                  height: rect(primary).bottom - rect(primary).top,
                  width: rect(primary).right - rect(primary).left,
                  radius: getComputedStyle(primary).borderTopLeftRadius,
                  fontSize: getComputedStyle(primary).fontSize,
                },
                // A phone's empty reply shows voice where Send will be.
                primaryRight: shown(primary) ? rect(primary).right : null,
                frameInnerRight:
                  rect(frame).right -
                  Number.parseFloat(style.borderRightWidth) -
                  Number.parseFloat(style.paddingRight),
                model:
                  model && run && shown(model)
                    ? {
                        clipped: model.scrollWidth > model.clientWidth,
                        right: rect(run).right,
                      }
                    : null,
                barHeight: (() => {
                  const bar = host.querySelector(
                    '.start-composer:not(.start-composer--first-run) .start-composer__actions',
                  );
                  return bar ? rect(bar).bottom - rect(bar).top : null;
                })(),
              };
            });

          const reads = new Map<string, Read>();
          for (const name of SURFACES) reads.set(name, await read(name));
          await page.screenshot({
            path: `${OUT}/${width}-${theme}-${stateName}.png`,
            fullPage: true,
          });

          const dock = reads.get('reply-dock')!;
          for (const [name, found] of reads) {
            const at = `${name}, ${stateName}, ${width}px ${theme}`;
            // The frame sits inside the page, and every control inside the
            // surface: nothing is cut by an edge.
            expect(found.frame.left, at).toBeGreaterThanOrEqual(0);
            expect(found.frame.right, at).toBeLessThanOrEqual(width);
            for (const control of found.controls) {
              expect(
                control.left,
                `${control.name} in ${at}`,
              ).toBeGreaterThanOrEqual(0);
              expect(
                control.right,
                `${control.name} in ${at}`,
              ).toBeLessThanOrEqual(width);
            }
            // A reply and a room message grow with their text: five lines
            // are read whole. A start box is a three-line prompt (one sized
            // by the dock in the draft) that scrolls its text inside.
            if (stateName === 'five-lines' && !STARTS.has(name))
              expect(found.field.clipped, at).toBe(false);
            // The primary action keeps the frame's trailing edge (the
            // room's sits in from it by the bar's own padding).
            if (found.primaryRight !== null) {
              expect(
                found.frameInnerRight - found.primaryRight,
                at,
              ).toBeCloseTo(name === 'room' ? 8 : 0, 0);
              // A long model name gives way before it reaches the action.
              if (found.model)
                expect(found.model.right, at).toBeLessThanOrEqual(
                  found.primaryRight,
                );
            } else
              expect(`${name} ${stateName} ${width}`, at).toMatch(
                /^reply-(dock|workspace) empty (360|390)$/,
              );
            // The new-chat draft and Home keep their tools, Agent & model
            // and Start on one row in every state, a long model name
            // included. First-run Home stacks them on a phone.
            if (name === 'draft' || name === 'home')
              expect(found.barHeight, at).toBe(44);
            // Every composer is the one frame.
            expect([found.frameRadius, found.frameBorder].join(' '), at).toBe(
              [dock.frameRadius, dock.frameBorder].join(' '),
            );
            // A notice above, in or under the frame starts on the field's
            // own text edge, in one size. That includes the reply's line
            // above its frame ("Next turn starts on …").
            for (const notice of found.notices) {
              const which = `${notice.name} in ${at}`;
              expect(notice.fontSize, which).toBe('13px');
              expect(notice.left, which).toBeCloseTo(found.field.left, 0);
            }
          }
          if (stateName === 'notice') {
            // One error tone and one muted ink across the composers.
            const inks = (pattern: RegExp) =>
              new Set(
                [...reads.values()].flatMap((found) =>
                  found.notices
                    .filter((notice) => pattern.test(notice.name))
                    .map((notice) => notice.ink),
                ),
              );
            const errors = inks(/attachment-error|__alert|status-alert/);
            const quiet = inks(/composer-notice|__note|status-status/);
            expect([...errors], `error tone, ${width}px ${theme}`).toHaveLength(
              1,
            );
            expect([...quiet], `muted ink, ${width}px ${theme}`).toHaveLength(
              1,
            );
            expect([...errors][0]).not.toBe([...quiet][0]);
            expect(
              [...reads.values()].flatMap((found) => found.notices),
            ).toHaveLength(12);
          }
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);

          if (stateName === 'one-line') {
            // Each field in turn: its frame draws the one ring.
            const rings = new Set<string>();
            for (const name of SURFACES) {
              const host = page.locator(`[data-composer="${name}"]`);
              await host.locator('textarea').focus();
              const focused = await read(name);
              // The frame draws the field's ring, the same one in each.
              expect(focused.ring, `${name}, ${width}px ${theme}`).toMatch(
                /^2px solid .* -2px$/,
              );
              rings.add(focused.ring);
              const { frame } = focused;
              await page.screenshot({
                path: `${OUT}/${width}-${theme}-focus-${name}.png`,
                fullPage: true,
                clip: {
                  x: Math.max(0, frame.left - 16),
                  y: Math.max(0, frame.top - 16),
                  width: Math.min(width, frame.right - frame.left + 32),
                  height: frame.bottom - frame.top + 32,
                },
              });
            }
            expect([...rings], `${width}px ${theme}`).toHaveLength(1);
          }
          writeFileSync(
            `${OUT}/${width}-${theme}-${stateName}.json`,
            JSON.stringify(Object.fromEntries(reads), null, 1),
          );
          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      });

for (const theme of ['dark', 'light']) {
  for (const width of [390, 1440]) {
    test(`suggested prompt wraps and inserts into the focused draft at ${width}px in ${theme} mode`, async () => {
      const suggestion = 'Add a regression test for the empty search state.';
      const { browser, page, errors } = await scrollBrowserFixture(
        fixture,
        [deviceSettingsStub, unrelated],
        { viewport: { width, height: 900 }, hasTouch: width === 390 },
        async (page) => {
          await page.addInitScript(
            ({ suggestion }) => {
              Object.assign(window, {
                composerState: { text: '', suggestion },
              });
            },
            { theme, suggestion },
          );
        },
      );
      try {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        const dock = page.locator('[data-composer="reply-dock"]');
        const insert = dock.getByRole('button', {
          name: 'Insert suggestion',
          exact: false,
        });
        await insert.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const group = dock.getByRole('group', {
          name: 'Suggested next prompt',
        });
        for (const button of [
          ...(await group.getByRole('button').all()),
          dock.getByRole('button', { name: 'Send suggestion' }),
        ]) {
          const size = await button.evaluate((el) => ({
            fits:
              el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight,
            height: el.getBoundingClientRect().height,
          }));
          expect(size.fits).toBe(true);
          if (width === 390) expect(size.height).toBeGreaterThanOrEqual(44);
          await button.click({ trial: true });
        }
        await page.mouse.move(0, 0);
        await dock.screenshot({
          path: resolve(OUT, `suggestion-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await insert.click();
        const field = dock.locator('textarea');
        expect(await field.inputValue()).toBe(suggestion);
        expect(
          await field.evaluate((el) => el === document.activeElement),
        ).toBe(true);
        expect(await group.count()).toBe(0);
        await dock.screenshot({
          path: resolve(OUT, `inserted-${width}-${theme}.png`),
          animations: 'disabled',
        });
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });
  }
}
