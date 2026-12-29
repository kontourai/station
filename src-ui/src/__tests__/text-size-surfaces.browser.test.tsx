import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Text size on the surfaces people actually type and read in, mounted from the
 * production components rather than probed through the helper that formats the
 * size: the composer (`ChatInputArea`), a chat message row (`ReasoningSection`,
 * which sizes itself from the person's chat size) and the shared `Button`,
 * plus every phone field rule the 16px floor protects. A 390px viewport, at the
 * combinations that shrink text the most (90% with Compact) and grow it the
 * most (125% with Compact).
 *
 * iOS zooms the page when a focused field is under 16px, so no field may paint
 * below it at any Text size or density: the E2E specs that check this
 * (`connect-modal.spec.ts`, `mobile-request-sheet.spec.ts`) need a POSIX host.
 */
const cascade = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
  'src-ui/src/components/chat/chat.css',
  'src-ui/src/components/chat-dock/AgentScheduleNotes.css',
  'src-ui/src/components/chat/RequestSheet.css',
  'src-ui/src/components/chat/ConversationTimeline.css',
  'src-ui/src/components/coding-layout/CodingLayout.css',
  // Load route styles last, as when opening an editor after the shell.
  'src-ui/src/views/personal-board/PersonalBoard.css',
  'src-ui/src/views/editor-layout.css',
]
  .map((path) => resolveCssImports(resolve(path)))
  .join('\n');

// Controls unrelated to sizing have no API provider in this fixture.
const controls: Plugin = {
  name: 'surface-controls',
  setup(builder) {
    const modules: Record<string, string> = {
      useAgentSchedule: `export const useAgentSchedule=()=>({schedule:{wakeUps:[],jobProposals:[],automationProposals:[]},loaded:true,cancelWakeUp:{mutate(){}},approveWakeUp:{},declineWakeUp:{},declineProposal:{},approveProposal:{},confirmAutomationProposal:{},declineAutomationProposal:{}});`,
      DeviceSettingsContext:
        'export const useDeviceSettings = () => ({chatReturnBehavior:"newline"}); export const useDeviceSettingsActions = () => ({setDeviceSetting(){}});',
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
    };
    for (const name of [
      'ApprovalModeChip',
      'ComposerActionsMenu',
      'VoiceOrb',
      'ComposerIconAction',
      'ComposerStopButton',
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
    modules.ModelSelector = 'export const ModelSelectorAutocomplete=()=>null;';
    builder.onResolve({ filter: /./ }, (args) => {
      const name = args.path.split('/').at(-1)!;
      return name in modules
        ? { path: name, namespace: 'controls' }
        : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'controls' }, (args) => ({
      contents: modules[args.path],
      loader: 'tsx',
    }));
  },
};

const fixture = `
  import React, {useRef,useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
  import {ReasoningSection} from './src-ui/src/components/chat/ReasoningSection';
  import {Button} from './src-ui/src/components/Button';
  import {applyTextSize} from './src-ui/src/lib/font-preferences';

  // The phone field rules, each on its real selector.
  document.body.insertAdjacentHTML('beforeend', [
    '<div id="fields">',
    '<input data-field="global-input" type="text" value="x">',
    '<textarea data-field="global-textarea">x</textarea>',
    '<div class="personal-board-workspace"><label>Description<textarea data-field="board-textarea">x</textarea></label></div>',
    '<div class="editor"><textarea data-field="editor-textarea">x</textarea></div>',
    '<select data-field="global-select"><option>x</option></select>',
    '<div class="request-sheet responsive-surface-panel">',
    '<input data-field="request-input" type="text" value="x">',
    '<textarea data-field="request-textarea">x</textarea>',
    '<select data-field="request-select"><option>x</option></select>',
    '</div>',
    '<div class="coding-layout"><input data-field="terminal-input" class="coding-terminal-command-executor__input" type="text" value="x"></div>',
    '<div class="conversation-timeline__execution"><select data-field="timeline-select"><option>x</option></select></div>',
    '</div>',
  ].join(''));

  window.setDisplay = ({ size, density }) => {
    const root = document.documentElement;
    applyTextSize(root, size);
    root.setAttribute('data-density', density);
  };

  function App(){
    const [input,setInput] = useState('draft');
    const textareaRef = useRef(null);
    const noop = () => {};
    return <>
      <div className="chat-messages" id="message-row">
        <ReasoningSection content="Weighing the options" fontSize={14} show />
      </div>
      <div id="buttons"><Button>Save</Button> <Button size="sm">Cancel</Button></div>
      <div className="chat-dock__body" style={{height:300,display:'flex',flexDirection:'column'}}>
        <div style={{flex:'1 1 0',minHeight:0}} />
        <ChatInputArea agentSlug="station" sessionId="fixture" input={input} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={false} modelSupportsAttachments={false} fontSize={14} dockHeight={300} apiBase="http://station.test" canModelSelect={false} availableModels={[]} acpSessionModes={[]} modelQuery={null} commandQuery={null} slashCommands={[]} onInputChange={setInput} onSend={noop} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
      </div>
    </>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
`;

const COMBINATIONS = [
  { size: 100, density: 'comfortable' },
  { size: 90, density: 'compact' },
  { size: 90, density: 'comfortable' },
  { size: 125, density: 'compact' },
  { size: 130, density: 'comfortable' },
] as const;

test('on a phone every field stays at 16px or more, and the composer and a message row follow the Text size', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [
    deviceSettingsStub,
    controls,
  ]);
  try {
    await page.addStyleTag({ content: cascade });
    await page.locator('.chat-input textarea').first().waitFor();
    // The phone rules apply at this width (the test would pass vacuously on a
    // desktop viewport, where the floor does not apply).
    expect(
      await page.evaluate(() => matchMedia('(max-width: 768px)').matches),
    ).toBe(true);

    const measure = (choice: { size: number; density: string }) =>
      page.evaluate((value) => {
        (
          window as unknown as {
            setDisplay: (choice: { size: number; density: string }) => void;
          }
        ).setDisplay(value);
        const px = (element: Element | null) =>
          element ? Number.parseFloat(getComputedStyle(element).fontSize) : NaN;
        const fields: Record<string, number> = {};
        for (const element of document.querySelectorAll('[data-field]'))
          fields[(element as HTMLElement).dataset.field!] = px(element);
        return {
          fields,
          composer: px(document.querySelector('.chat-input textarea')),
          message: px(document.querySelector('.reasoning-section')),
        };
      }, choice);

    for (const choice of COMBINATIONS) {
      const label = `${choice.size}% ${choice.density}`;
      const scale = choice.size / 100;
      const sizes = await measure(choice);
      for (const [name, size] of Object.entries(sizes.fields))
        expect(size, `${name} at ${label}`).toBeGreaterThanOrEqual(16);
      // Every field rule was measured (a renamed class would drop out silently).
      expect(Object.keys(sizes.fields).sort()).toEqual([
        'board-textarea',
        'editor-textarea',
        'global-input',
        'global-select',
        'global-textarea',
        'request-input',
        'request-select',
        'request-textarea',
        'terminal-input',
        'timeline-select',
      ]);
      // The composer is the person's chat size (14px here) times the Text size,
      // held at the 16px floor on a phone; a larger size is kept.
      expect(sizes.composer, `composer at ${label}`).toBeCloseTo(
        Math.max(16, 14 * scale),
        2,
      );
      // A chat message row is exactly the chat size times the Text size.
      expect(sizes.message, `message at ${label}`).toBeCloseTo(14 * scale, 2);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('fixed-height controls hold their label at Compact and 125%', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [
    deviceSettingsStub,
    controls,
  ]);
  try {
    await page.addStyleTag({ content: cascade });
    await page.locator('#buttons button').first().waitFor();
    await page.setViewportSize({ width: 1280, height: 800 });
    const read = async (choice: { size: number; density: string }) =>
      page.evaluate((value) => {
        (
          window as unknown as {
            setDisplay: (choice: { size: number; density: string }) => void;
          }
        ).setDisplay(value);
        return [...document.querySelectorAll('#buttons button')].map(
          (button) => {
            const box = button.getBoundingClientRect();
            return {
              label: button.textContent,
              height: Math.round(box.height * 100) / 100,
              font: Number.parseFloat(getComputedStyle(button).fontSize),
              // The label fits when nothing is scrolled out of the box.
              clipped: button.scrollHeight > button.clientHeight,
            };
          },
        );
      }, choice);

    const compact = await read({ size: 100, density: 'compact' });
    expect(compact.map((button) => button.height)).toEqual([28, 24]);
    const compactLarge = await read({ size: 125, density: 'compact' });
    for (const button of compactLarge) {
      expect(button.clipped, `${button.label} is clipped`).toBe(false);
      // The label did scale, so this checks a real, larger label in a box.
      expect(button.font).toBeGreaterThan(
        compact.find((c) => c.label === button.label)!.font,
      );
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
