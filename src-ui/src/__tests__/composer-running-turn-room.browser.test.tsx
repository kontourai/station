import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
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
        modules.VoiceOrb = `export const VoiceOrb=()=><button type="button" className="voice-orb" aria-label="Dictate message" />;`;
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

async function applyComposerStyles(page: Page) {
  await page.addStyleTag({
    content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
  });
  // Injecting the cascade changes the draft width. Let its ResizeObserver
  // reserve the new height before measuring the settled controls.
  await page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished),
    );
  });
}

async function runningTurnGeometry(
  input: string,
  width = 390,
  options: { followUpPresentation?: 'split-action' | 'segmented' } = {},
) {
  const isPhone = width <= 768;
  const source = runningTurn(input, width).replace(
    'busyFollowUp="steer"',
    options.followUpPresentation
      ? `busyFollowUp="steer" followUpPresentation=${JSON.stringify(options.followUpPresentation)}`
      : 'busyFollowUp="steer"',
  );
  const { browser, page, errors } = await scrollBrowserFixture(
    source,
    [deviceSettingsStub, controls],
    {
      viewport: { width, height: 844 },
      isMobile: isPhone,
      hasTouch: isPhone,
    },
  );
  try {
    await page.waitForSelector('[data-testid="run-setup-trigger"]');
    expect(errors).toEqual([]);
    // The real cascade: the composer's container and tokens live in index.css.
    await applyComposerStyles(page);
    return await page.evaluate(() => {
      const mode = document.querySelector('.chat-input__send-mode');
      const send = document.querySelector('.chat-input__send-btn');
      const icon = mode?.querySelector('svg');
      const row = document.querySelector('.chat-controls-row')!;
      const capsule = document.querySelector('.chat-input__capsule')!;
      const submit = document.querySelector('.chat-input__submit-controls')!;
      const whisper = document.querySelector('.chat-input__whisper-controls');
      const trigger = document.querySelector(
        '[data-testid="run-setup-trigger"]',
      )!;
      const modeStyle = mode ? getComputedStyle(mode) : null;
      const sendStyle = send ? getComputedStyle(send) : null;
      return {
        modeRight: mode?.getBoundingClientRect().right,
        sendLeft: send?.getBoundingClientRect().left,
        modeWidth: mode?.getBoundingClientRect().width,
        modeHeight: mode?.getBoundingClientRect().height,
        iconWidth: icon?.getBoundingClientRect().width,
        modeInWhisper: Boolean(whisper?.contains(mode)),
        modeTopRightRadius: modeStyle?.borderTopRightRadius,
        modeBottomRightRadius: modeStyle?.borderBottomRightRadius,
        modeTopLeftRadius: modeStyle?.borderTopLeftRadius,
        sendTopLeftRadius: sendStyle?.borderTopLeftRadius,
        sendBottomLeftRadius: sendStyle?.borderBottomLeftRadius,
        sendTopRightRadius: sendStyle?.borderTopRightRadius,
        modeBg: modeStyle?.backgroundColor,
        sendBg: sendStyle?.backgroundColor,
        overflows: row.scrollWidth > row.clientWidth,
        capsuleHeight: capsule.getBoundingClientRect().height,
        submitWidth: submit.getBoundingClientRect().width,
        submitDisplay: getComputedStyle(submit).display,
        triggerWidth: trigger.getBoundingClientRect().width,
      };
    });
  } finally {
    await browser.close();
  }
}

test('an empty phone draft during a turn keeps a single-row bar and moves follow-up mode to the whisper row while typing', async () => {
  const empty = await runningTurnGeometry('');
  const typed = await runningTurnGeometry('a follow-up');
  // Nothing to send or steer yet: the hidden submit group takes no room at all,
  // and the compact phone capsule stays a single resting row.
  expect(empty.submitDisplay).toBe('none');
  expect(empty.submitWidth).toBe(0);
  expect(empty.capsuleHeight).toBeLessThan(80);
  expect(empty.overflows).toBe(false);
  // With a draft, Send appears on the bar and the labelled Queue/Steer pill
  // moves to the whisper strip above the bar.
  expect(typed.submitWidth).toBeGreaterThanOrEqual(44);
  expect(typed.modeInWhisper).toBe(true);
  expect(typed.modeWidth).toBeGreaterThanOrEqual(44);
  expect(typed.overflows).toBe(false);
});

test('the desktop split button puts Send after a wider mode control with a flat inner seam and unified inactive contrast', async () => {
  const desktop = await runningTurnGeometry('a follow-up', 1440);
  expect(desktop.modeRight).toBeCloseTo(desktop.sendLeft!, 0);
  expect(desktop.modeWidth).toBeGreaterThan(44);
  expect(desktop.iconWidth).toBe(18);
  expect(desktop.modeTopRightRadius).toBe('0px');
  expect(desktop.modeBottomRightRadius).toBe('0px');
  expect(desktop.sendTopLeftRadius).toBe('0px');
  expect(desktop.sendBottomLeftRadius).toBe('0px');
  expect(desktop.modeTopLeftRadius).toBe(desktop.sendTopRightRadius);
  expect(desktop.overflows).toBe(false);

  const emptySplit = await runningTurnGeometry('', 1440, {
    followUpPresentation: 'split-action',
  });
  expect(emptySplit.modeTopRightRadius).toBe('0px');
  expect(emptySplit.modeBottomRightRadius).toBe('0px');
  expect(emptySplit.modeBg).toBe(emptySplit.sendBg);
});

test('Autopilot and Agent & model remain reachable in a busy phone composer without wrapping a second row', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    runningTurn('A follow-up', 390, true),
    [deviceSettingsStub, composerControls({ autopilot: true })],
    { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } },
  );
  try {
    await applyComposerStyles(page);
    const capsule = page.locator('.chat-input__capsule');
    expect((await capsule.boundingBox())!.height).toBeLessThan(88);
    const trigger = page.getByTestId('run-setup-trigger');
    const triggerBox = (await trigger.boundingBox())!;
    expect(triggerBox.width).toBeGreaterThanOrEqual(44);
    expect(triggerBox.height).toBeGreaterThanOrEqual(44);
    expect(triggerBox.x).toBeGreaterThanOrEqual(0);
    expect(triggerBox.x + triggerBox.width).toBeLessThanOrEqual(390);
    await trigger.tap();
    const autopilot = page.getByRole('button', { name: 'Autopilot off' });
    await autopilot.waitFor();
    const autopilotBox = (await autopilot.boundingBox())!;
    expect(autopilotBox.height).toBeGreaterThanOrEqual(44);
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
      const capsule = page.locator('.chat-input__capsule');
      const row = page.locator('.chat-controls-row');
      const setup = row.getByRole('button', {
        name: /with extended context/,
      });
      const send = row.locator('.chat-input__send-btn');
      await capsule.getByRole('button', { name: 'Composer actions' }).waitFor();
      await setup.waitFor();
      await send.waitFor();
      const buttons = await capsule
        .getByRole('button')
        .evaluateAll((elements) =>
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
      expect(
        Math.abs(
          (await send.boundingBox())!.y - (await setup.boundingBox())!.y,
        ),
        JSON.stringify(buttons),
      ).toBeLessThanOrEqual(4);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
