/**
 * Every composer is one family: the reply composer (`ChatInputArea`), the
 * dock's new-chat draft and Home's start box (both `StartComposer`) and the
 * Project Room's (`RoomComposer`) share one frame, one tool, one corner for
 * the controls inside the frame and one size for the field's text. The reply
 * and start composers also share one Agent & model control and one order
 * (tools at the leading edge, Agent & model then the primary action at the
 * trailing edge).
 *
 * What differs is deliberate, and stated where it is defined: the frame's
 * fill and padding (a well in the dock's panel around one tight row; a card
 * on the page around a three-line prompt; a card around a field that grows),
 * the primary action's words (Start) or arrow (Send), voice's round ground,
 * and the room's round Send.
 *
 * The real components and stylesheets in Chromium, one above the other
 * (the reply composer, the new-chat draft, Home, then the room), so each PNG
 * shows all four.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const OUT = resolve('.kontourai/composers-consistency');
mkdirSync(OUT, { recursive: true });
const ROOT = resolve(import.meta.dirname, '../../..');

// The app's order: the entry sheet, then the shell's control surfaces, then
// the chat's own. Component sheets arrive after, as their chunks do.
const entryCss = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
  'src-ui/src/components/chat/chat.css',
]
  .map((path) => resolveCssImports(resolve(path)))
  .join('\n');

// What needs an API provider. Attach, voice, the + menu's trigger, Clear,
// Agent & model and Send are real.
const unrelated: Plugin = {
  name: 'composer-unrelated',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const withShortcutHint = (label) => label; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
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
      return name in modules && args.namespace !== 'composer-unrelated'
        ? { path: name, namespace: 'composer-unrelated' }
        : undefined;
    });
    builder.onLoad(
      { filter: /.*/, namespace: 'composer-unrelated' },
      (args) => ({
        contents: modules[args.path],
        loader: 'tsx',
        resolveDir: ROOT,
      }),
    );
  },
};

const fixture = `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {RoomComposer} from './src-ui/src/components/room/RoomComposer';
  import {IconButton} from './src-ui/src/components/IconButton';
  import {AgentIcon} from './src-ui/src/components/icons/AgentIcon';
  import './src-ui/src/components/chat-start/ChatStart.css';
  import './src-ui/src/views/HomeView.css';
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(entryCss)};
  document.head.append(entry);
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
  function Reply() {
    const textareaRef = useRef(null);
    const actionsTrigger = useRef(null);
    const [input, setInput] = useState('Hello');
    return <div className="chat-dock__body" data-composer="reply" style={{display:'flex',flexDirection:'column'}}>
      <ChatInputArea agentSlug="opencode" sessionId="reply" input={input} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={false} modelSupportsAttachments fileAttachmentsSupported fontSize={14} dockHeight={600} apiBase="http://station.test" canModelSelect
        availableModels={[{id:'glm',name:'GLM-5.4'}]} currentModel="glm" agentDefaultModel="glm" modelQuery={null} commandQuery={null} slashCommands={[]}
        agentLabel="OpenCode" agentIcon={<AgentIcon agent={agent} size="small"/>}
        voiceState="idle" voiceSupported onVoiceStart={noop} onVoiceStop={noop}
        secondaryActions={{triggerRef: actionsTrigger, commandLauncherDisabled: false, commandLauncherShortcut: '', onOpenDelegation: noop, onOpenCommandLauncher: noop}}
        onInputChange={setInput} onSend={noop} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
    </div>;
  }
  function Room() {
    const [value, setValue] = useState('Hello');
    const port = {files: [], error: undefined, setError: noop, selectFiles: noop, remove: noop, busy: false};
    return <div data-composer="room">
      <RoomComposer id="room" label="Message the project" placeholder="Message #general" value={value}
        onValueChange={(next) => setValue(next)} onSend={noop} canSend sendLabel="Send message"
        attachments={{port, locked: false, owner: 'room'}}
        tools={<IconButton aria-label="Mention a person or agent" className="room-composer__tool"><span aria-hidden="true">@</span></IconButton>} />
    </div>;
  }
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={client}>
      <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><DialogHistoryHostBoundary>
      <div style={{display:'flex',flexDirection:'column',gap:24,paddingBlock:16,background:'var(--k-bg)'}}>
        <div style={{background:'var(--bg-secondary)'}}><Reply/></div>
        <div className="new-chat-modal new-chat-draft" data-composer="draft" style={{display:'flex',flexDirection:'column',flex:'none',height:300}}>
          <StartComposer {...start} layout="draft" prompt="Hello" project={{status:'ready', label:'Station', isGlobal:false}} hideLocation/>
        </div>
        <div className="home-view__start" data-composer="home" style={{paddingInline:16}}>
          <StartComposer {...start} prompt="Hello" hideHeading project={{status:'ready', label:'No project', isGlobal:true}} hideLocation/>
        </div>
        <Room/>
      </div>
      </DialogHistoryHostBoundary></NavigationProvider></ConnectionsProvider>
    </QueryClientProvider>
  );
`;

// Every tool a composer's row can hold: attach, voice, the reply's + (a
// phone's leading +) and Clear, the start composer's More, the room's mention.
const TOOLS =
  '.attachment-btn, .voice-orb, .composer-actions-menu__trigger, .chat-input__phone-leading > button, .chat-input__clear, .action-overflow__trigger, .start-composer__tool, .start-composer__more, .room-composer__tool';
const PRIMARY =
  '.chat-input__send-btn, .start-composer__start, .room-composer__send';

type Read = {
  name: string;
  frame: Record<string, string>;
  ring: Record<string, string>;
  fieldRing: string;
  fieldSize: number;
  tools: Array<{
    name: string;
    voice: boolean;
    width: number;
    height: number;
    radius: string;
    border: string;
    ink: string;
    ground: string;
  }>;
  setup: { height: number; fontSize: string; middle: number; x: number } | null;
  primary: {
    height: number;
    middle: number;
    x: number;
    right: number;
    radius: string;
  };
  frameInnerRight: number;
  toolsRight: number;
  toolMiddles: number[];
};

for (const theme of ['dark', 'light'] as const)
  for (const width of [390, 1440] as const)
    test(`(${width}, ${theme}) the reply, new-chat, Home and room composers share one frame, one tool, one control corner and one order`, async () => {
      const { browser, page, errors } = await scrollBrowserFixture(
        fixture,
        [deviceSettingsStub, unrelated],
        { viewport: { width, height: 1100 } },
      );
      try {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        // A hover is read as it settles, not part-way through its fade.
        await page.addStyleTag({
          content: '* { transition: none !important; }',
        });
        await page.getByRole('button', { name: 'Start' }).first().waitFor();
        await page.locator('.chat-input textarea').waitFor();
        await page
          .locator('[data-composer="draft"] [aria-label="Dictate message"]')
          .waitFor();
        await page.locator('[data-composer="room"] textarea').waitFor();

        const read = async (name: string): Promise<Read> => {
          const root = page.locator(`[data-composer="${name}"]`);
          await root.locator('textarea').focus();
          return root.evaluate(
            (host, { name, TOOLS, PRIMARY }) => {
              const frame = host.querySelector(
                '.chat-input__capsule, .start-composer__box, .room-composer__frame',
              )!;
              const field = host.querySelector('textarea')!;
              const style = getComputedStyle(frame);
              const box = (element: Element) => element.getBoundingClientRect();
              const middle = (element: Element) =>
                box(element).top + box(element).height / 2;
              const tools = [...host.querySelectorAll(TOOLS)].filter(
                (tool) => tool.getClientRects().length > 0,
              );
              // The start composers' run control, or the reply's Agent &
              // model chip (the shared picker's trigger).
              const setup = host.querySelector(
                '[data-testid="run-setup-trigger"], .agent-model-trigger',
              );
              const primary = host.querySelector(PRIMARY)!;
              return {
                name,
                frame: {
                  borderWidth: style.borderTopWidth,
                  borderStyle: style.borderTopStyle,
                  borderColor: style.borderTopColor,
                  radius: style.borderTopLeftRadius,
                },
                ring: {
                  style: style.outlineStyle,
                  width: style.outlineWidth,
                  color: style.outlineColor,
                  offset: style.outlineOffset,
                },
                fieldRing: getComputedStyle(field).outlineStyle,
                fieldSize: Number.parseFloat(getComputedStyle(field).fontSize),
                tools: tools.map((tool) => ({
                  name: tool.getAttribute('aria-label') ?? tool.className,
                  voice: tool.matches('.voice-orb'),
                  width: box(tool).width,
                  height: box(tool).height,
                  radius: getComputedStyle(tool).borderTopLeftRadius,
                  border: getComputedStyle(tool).borderTopWidth,
                  ink: getComputedStyle(tool).color,
                  ground: getComputedStyle(tool).backgroundColor,
                })),
                setup: setup && {
                  height: box(setup).height,
                  fontSize: getComputedStyle(setup).fontSize,
                  middle: middle(setup),
                  x: box(setup).left,
                },
                primary: {
                  height: box(primary).height,
                  middle: middle(primary),
                  x: box(primary).left,
                  right: box(primary).right,
                  radius: getComputedStyle(primary).borderTopLeftRadius,
                },
                frameInnerRight:
                  box(frame).right -
                  Number.parseFloat(style.borderRightWidth) -
                  Number.parseFloat(style.paddingRight),
                toolsRight: Math.max(...tools.map((tool) => box(tool).right)),
                toolMiddles: tools.map(middle),
              };
            },
            { name, TOOLS, PRIMARY },
          );
        };
        const readAll = async () => [
          await read('reply'),
          await read('draft'),
          await read('home'),
          await read('room'),
        ];
        const composers = await readAll();
        await page.locator('[data-composer="draft"] textarea').focus();
        await page.screenshot({
          path: `${OUT}/${width}-${theme}.png`,
          fullPage: true,
        });

        if (width === 390) {
          // An appearance can paint the composer. Its frame must end above
          // the gesture area, even when the keyboard leaves a tall viewport.
          await page.addStyleTag({
            content: `:root { --safe-bottom: 32px; }
              [data-surface="composer"] { border: 1px solid currentColor; }
              [data-surface="composer"]:has(textarea:focus) { outline: 2px solid currentColor; }`,
          });
          const field = page.locator('.chat-input textarea');
          await field.focus();
          const readFrame = () =>
            field.evaluate((textarea) => {
              const wrapper = textarea.closest('.chat-input')!;
              const surface = textarea.closest('[data-surface="composer"]')!;
              const frame = textarea.closest('.chat-input__capsule')!;
              return {
                rings: [wrapper, frame, textarea].filter(
                  (el) => getComputedStyle(el).outlineStyle !== 'none',
                ).length,
                clearance:
                  wrapper.getBoundingClientRect().bottom -
                  surface.getBoundingClientRect().bottom,
              };
            });
          await expect.poll(readFrame).toEqual({ rings: 1, clearance: 32 });
          const keyboard = await page.addStyleTag({
            content: ':root { --chat-visual-viewport-bottom: 280px; }',
          });
          await expect.poll(readFrame).toEqual({ rings: 1, clearance: 0 });
          await keyboard.evaluate((style) => {
            style.parentNode!.removeChild(style);
          });
          await expect.poll(readFrame).toEqual({ rings: 1, clearance: 32 });
        }
        const [reply, draft, home, room] = composers;
        for (const composer of [draft, home, room]) {
          const at = `${composer.name} vs reply, ${width}px ${theme}`;
          // One frame, and one ring for its field.
          expect(composer.frame, at).toEqual(reply.frame);
          expect(composer.ring, at).toEqual(reply.ring);
          // One size for the field's text: the prose size, or a phone's
          // field floor.
          expect(composer.fieldSize, at).toBe(reply.fieldSize);
        }
        expect(reply.fieldSize, `${width}px`).toBe(width === 390 ? 16 : 14);
        for (const composer of [draft, home]) {
          const at = `${composer.name} vs reply, ${width}px ${theme}`;
          // One Agent & model control.
          expect(composer.setup!.fontSize, at).toBe(reply.setup!.fontSize);
          // One corner for the primary action: the frame's, less its step.
          expect(composer.primary.radius, at).toBe(reply.primary.radius);
        }
        const controlCorner = `${Number.parseFloat(reply.frame.radius) - 4}px`;
        expect(reply.primary.radius, `${width}px ${theme}`).toBe(controlCorner);
        // The room's Send is its one round control (the user guide names it).
        expect(room.primary.radius, `${width}px ${theme}`).toBe('50%');

        const resting = reply.tools[0];
        for (const composer of composers) {
          const at = `${composer.name}, ${width}px ${theme}`;
          expect(composer.frame.borderWidth, at).toBe('1px');
          expect(composer.ring.style, at).toBe('solid');
          expect(composer.ring.width, at).toBe('2px');
          // The frame draws the ring; the field inside draws none.
          expect(composer.fieldRing, at).toBe('none');
          expect(composer.tools.length, at).toBeGreaterThan(0);
          // Tools lead, and the primary action ends the row.
          expect(composer.toolsRight, at).toBeLessThanOrEqual(
            composer.primary.x,
          );
          if (composer.setup) {
            // Then Agent & model, against the primary action, which meets
            // the frame's inner edge; the two share a centre line.
            expect(composer.setup.x, at).toBeLessThan(composer.primary.x);
            expect(composer.primary.right, at).toBeCloseTo(
              composer.frameInnerRight,
              0,
            );
            expect(composer.setup.middle, at).toBeCloseTo(
              composer.primary.middle,
              0,
            );
            // A start composer's tools are on that line too: one control
            // row, as the reply's is.
            if (composer.name !== 'reply')
              for (const toolMiddle of composer.toolMiddles)
                expect(toolMiddle, at).toBeCloseTo(composer.setup.middle, 0);
          }
          // One tool at every width: a bare 44px square in one ink, with
          // the corner a control takes inside the frame. Voice is the same
          // target and ink on a round ground.
          for (const tool of composer.tools) {
            const which = `${tool.name} in ${at}`;
            expect(tool.width, which).toBe(44);
            expect(tool.height, which).toBe(44);
            expect(tool.border, which).toBe('0px');
            expect(tool.ink, which).toBe(resting.ink);
            expect(tool.ground, which).toBe('rgba(0, 0, 0, 0)');
            expect(tool.radius, which).toBe(tool.voice ? '50%' : controlCorner);
          }
          if (width === 390) {
            // A phone's field keeps the size that does not zoom the page,
            // and every control is a 44px target.
            expect(composer.fieldSize, at).toBeGreaterThanOrEqual(16);
            expect(composer.primary.height, at).toBeGreaterThanOrEqual(44);
            if (composer.setup)
              expect(composer.setup.height, at).toBeGreaterThanOrEqual(44);
          }
        }

        // Under the pointer every tool takes one ink on one wash.
        const hovered: Array<{ name: string; ink: string; ground: string }> =
          [];
        for (const composer of composers) {
          const tools = page
            .locator(`[data-composer="${composer.name}"]`)
            .locator(TOOLS);
          for (let index = 0; index < (await tools.count()); index += 1) {
            const tool = tools.nth(index);
            if (!(await tool.isVisible())) continue;
            await tool.hover();
            hovered.push(
              await tool.evaluate((element, name) => {
                const style = getComputedStyle(element);
                return {
                  name: `${element.getAttribute('aria-label')} in ${name}`,
                  ink: style.color,
                  ground: style.backgroundColor,
                  opacity: style.opacity,
                };
              }, composer.name),
            );
          }
        }
        // A phone's reply bar folds its tools behind the leading +.
        expect(hovered.length).toBeGreaterThanOrEqual(width === 390 ? 6 : 9);
        for (const tool of hovered) {
          const which = `${tool.name}, ${width}px ${theme}`;
          expect(tool, which).toMatchObject({
            ink: hovered[0].ink,
            ground: hovered[0].ground,
            opacity: '1',
          });
        }
        expect(hovered[0].ink).not.toBe(resting.ink);
        expect(hovered[0].ground).not.toBe('rgba(0, 0, 0, 0)');
        await page.mouse.move(0, 0);

        // The corners follow the frame's: a custom appearance's corner size
        // moves the frame and every control inside it together.
        await page.evaluate(() =>
          document.documentElement.style.setProperty('--radius-xl', '16px'),
        );
        for (const composer of await readAll()) {
          const at = `${composer.name} at a 16px corner, ${width}px ${theme}`;
          expect(composer.frame.radius, at).toBe('16px');
          for (const tool of composer.tools)
            expect(tool.radius, `${tool.name} in ${at}`).toBe(
              tool.voice ? '50%' : '12px',
            );
          if (composer.name !== 'room')
            expect(composer.primary.radius, at).toBe('12px');
        }
        if (width === 390) {
          // A pending start makes its field read-only: it keeps the floor,
          // so the draft does not shrink under the reader.
          const pending = await page
            .locator('[data-composer="draft"] textarea')
            .evaluate((field: HTMLTextAreaElement) => {
              field.readOnly = true;
              return Number.parseFloat(getComputedStyle(field).fontSize);
            });
          expect(pending, `${theme}`).toBeGreaterThanOrEqual(16);
        }
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });
