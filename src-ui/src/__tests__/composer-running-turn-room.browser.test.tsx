import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// Controls that need an API provider are stubbed; the four chips on the row
// (Agent, Agent & model, Mode, Approval) are the real components.
const composerControls = ({
  autopilot = false,
  workspace = autopilot,
  fullToolbar = false,
}: {
  autopilot?: boolean;
  workspace?: boolean;
  fullToolbar?: boolean;
} = {}): Plugin => ({
  name: 'composer-controls',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const withShortcutHint = (label) => label;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
    };
    const names = [
      'ComposerIconAction',
      'SessionModelPicker',
      'PortableDraftsMenu',
      'FileMentionAutocomplete',
      'SessionReferencePicker',
      'ComposerAttachmentStrip',
      'SlashCommandSelector',
      'ModelCatalogUnavailableState',
      'ComposerContextUsage',
      'ContextPercentage',
    ];
    if (!fullToolbar) {
      names.push(
        'ComposerActionsMenu',
        'VoiceOrb',
        'ComposerStopButton',
        'FileAttachmentInput',
      );
    }
    for (const name of names) modules[name] = `export const ${name}=()=>null;`;
    modules.ModelSelector = 'export const ModelSelectorAutocomplete=()=>null;';
    if (autopilot) {
      modules['chat-workspace-preview'] =
        `export const useChatWorkspacePreview = () => ({enabled:${workspace}});`;
      if (!fullToolbar) {
        modules.FileAttachmentInput = `export const FileAttachmentInput=()=><div className="attachment-wrapper"><button type="button" aria-label="Attach files" /></div>;`;
        modules.VoiceOrb = `export const VoiceOrb=()=><button type="button" className="voice-orb" aria-label="Speak message" />;`;
        modules.ComposerActionsMenu = `export const ComposerActionsMenu=()=><button type="button" className="composer-actions-menu__trigger" aria-label="Composer actions" />;`;
      }
    }
    builder.onResolve({ filter: /./ }, (args) => {
      const name = args.path.split('/').at(-1)!;
      return name in modules
        ? { path: name, namespace: 'controls' }
        : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'controls' }, (args) => ({
      contents: modules[args.path],
      loader: 'tsx',
      resolveDir: resolve(import.meta.dirname, '../../..'),
    }));
  },
});
const controls = composerControls();

/** A phone composer during a running turn, with or without a draft. */
function runningTurn(
  input: string,
  width = 390,
  autopilot = false,
  differentDefault = false,
) {
  return `
    import React, {useRef} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
    import './src-ui/src/views/settings/AutopilotPostureControl.css';
    function App(){
      const textareaRef=useRef(null);
      const actionsTrigger=useRef(null);
      const noop=()=>{};
      return <div className="chat-dock__body" style={{height:700,width:${width},display:'flex',flexDirection:'column',justifyContent:'flex-end'}}>
        <ChatInputArea agentSlug="claude" sessionId="fixture" input=${JSON.stringify(input)} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={true} busyFollowUp="steer" onQueueFollowUp={noop} modelSupportsAttachments={true} fontSize={14} dockHeight={700} apiBase="http://station.test" canModelSelect={true}
          availableModels={[{id:'claude-opus-4-5',name:'Claude Opus 4.5 with extended context'}]} agentDefaultModel="claude-opus-4-5" modelQuery={null} commandQuery={null} slashCommands={[]}
          agentLabel="Claude Code" agentIcon={<svg width="24" height="24"/>}
          ${differentDefault ? 'agentEngineMove={{to:"Alternate engine",nextTurn:false}}' : ''}
          ${
            autopilot
              ? `voiceState="idle" voiceSupported onVoiceStart={noop} onVoiceStop={noop}
                secondaryActions={{
                  triggerRef: actionsTrigger, commandLauncherDisabled: false, commandLauncherShortcut: '',
                  onOpenDelegation: noop, onOpenCommandLauncher: noop,
                }}
                autopilot={<button type="button" aria-label="Autopilot off" className="choice-trigger autopilot-chip"
                  ${differentDefault ? 'style={{minInlineSize:112}}' : ''}>
                  <span className="autopilot-chip__dot" />
                  <span className="autopilot-chip__label">Autopilot</span>
                  <svg className="choice-caret" width="12" height="12" />
                </button>}`
              : ''
          }
          onInputChange={noop} onSend={noop} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
      </div>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `;
}

async function runningTurnGeometry(input: string, width = 390) {
  const { browser, page, errors } = await scrollBrowserFixture(
    runningTurn(input, width),
    [deviceSettingsStub, controls],
    { viewport: { width, height: 844 } },
  );
  try {
    await page.waitForSelector('[data-testid="run-setup-trigger"]');
    expect(errors).toEqual([]);
    // The real cascade: the composer's container and tokens live in index.css.
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    return await page.evaluate(() => {
      const mode = document.querySelector('.chat-input__send-mode');
      const send = document.querySelector('.chat-input__send-btn');
      const icon = mode?.querySelector('svg');
      const row = document.querySelector('.chat-controls-row')!;
      const submit = document.querySelector('.chat-input__submit-controls')!;
      const trigger = document.querySelector(
        '[data-testid="run-setup-trigger"]',
      )!;
      return {
        modeRight: mode?.getBoundingClientRect().right,
        sendLeft: send?.getBoundingClientRect().left,
        modeWidth: mode?.getBoundingClientRect().width,
        iconWidth: icon?.getBoundingClientRect().width,
        overflows: row.scrollWidth > row.clientWidth,
        submitWidth: submit.getBoundingClientRect().width,
        submitDisplay: getComputedStyle(submit).display,
        triggerWidth: trigger.getBoundingClientRect().width,
      };
    });
  } finally {
    await browser.close();
  }
}

test('an empty phone draft during a turn gives Send/Steer room to Agent & model', async () => {
  const empty = await runningTurnGeometry('');
  const typed = await runningTurnGeometry('a follow-up');
  // Nothing to send or steer yet: the hidden group takes no room at all.
  expect(empty.submitDisplay).toBe('none');
  expect(empty.submitWidth).toBe(0);
  // With a draft, Send and Steer appear and take their room back.
  expect(typed.submitWidth).toBeGreaterThanOrEqual(44);
  expect(empty.triggerWidth).toBeGreaterThan(typed.triggerWidth);
  expect(typed.modeRight).toBeCloseTo(typed.sendLeft!, 0);
  expect(typed.modeWidth).toBeGreaterThanOrEqual(44);
  expect(typed.iconWidth).toBe(18);
  expect(typed.overflows).toBe(false);
});

test('the desktop split button puts Send after a wider mode control', async () => {
  const desktop = await runningTurnGeometry('a follow-up', 1440);
  expect(desktop.modeRight).toBeCloseTo(desktop.sendLeft!, 0);
  expect(desktop.modeWidth).toBeGreaterThan(44);
  expect(desktop.iconWidth).toBe(18);
  expect(desktop.overflows).toBe(false);
});

test('Autopilot, Agent & model and Chat settings remain reachable in a busy phone composer', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    runningTurn('A follow-up', 390, true),
    [deviceSettingsStub, composerControls({ autopilot: true })],
    { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const row = page.locator('.chat-controls-row');
    const buttons = [
      row.getByRole('button', { name: 'Autopilot off' }),
      row.getByRole('button', { name: /^Agent & model/ }),
      row.getByRole('button', { name: 'Chat settings' }),
    ];
    for (const button of buttons) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(
        await button.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          );
        }),
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each([
  { width: 360, workspace: true },
  { width: 390, workspace: true },
  { width: 360, workspace: false },
  { width: 390, workspace: false },
])(
  'a busy composer keeps Send beside setup at $width px with Chat workspace $workspace',
  async ({ width, workspace }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      runningTurn('A follow-up', width, true, workspace),
      [
        deviceSettingsStub,
        composerControls({ autopilot: true, workspace, fullToolbar: true }),
      ],
      { isMobile: true, hasTouch: true, viewport: { width, height: 844 } },
    );
    try {
      await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      const row = page.locator('.chat-controls-row');
      const setup = row.getByRole('button', {
        name: workspace
          ? /^Chat settings.*Default differs/
          : /with extended context/,
      });
      const send = row.locator('.chat-input__send-btn');
      await row.getByRole('button', { name: 'Attach files' }).waitFor();
      await row.getByRole('button', { name: 'Autopilot off' }).waitFor();
      await setup.waitFor();
      await send.waitFor();
      const buttons = await row.getByRole('button').evaluateAll((elements) =>
        elements.map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return {
            label: element.getAttribute('aria-label'),
            x,
            y,
            width,
            height,
            hit: element.contains(
              document.elementFromPoint(x + width / 2, y + height / 2),
            ),
          };
        }),
      );
      for (const button of buttons) {
        expect(button.width, button.label ?? '').toBeGreaterThanOrEqual(44);
        expect(button.height, button.label ?? '').toBeGreaterThanOrEqual(44);
        expect(button.x, button.label ?? '').toBeGreaterThanOrEqual(0);
        expect(button.x + button.width, button.label ?? '').toBeLessThanOrEqual(
          width,
        );
        expect(button.hit, button.label ?? '').toBe(true);
      }
      expect((await send.boundingBox())?.y, JSON.stringify(buttons)).toBe(
        (await setup.boundingBox())?.y,
      );
      if (workspace) {
        const model = row.getByRole('button', {
          name: /with extended context/,
        });
        const stop = row.getByRole('button', { name: /^Stop/ });
        expect((await model.boundingBox())?.y).toBe(
          (await setup.boundingBox())?.y,
        );
        expect((await stop.boundingBox())?.y).toBe(
          (await setup.boundingBox())?.y,
        );
        expect(
          await model
            .locator('.composer-choice__value')
            .evaluate(
              (label) =>
                label.scrollWidth > label.clientWidth &&
                getComputedStyle(label).textOverflow === 'ellipsis',
            ),
        ).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
