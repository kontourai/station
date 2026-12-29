import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// Controls that need an API provider are stubbed; the four chips on the row
// (Agent, Agent & model, Mode, Approval) are the real components.
const controls = (fullToolbar = false): Plugin => ({
  name: 'composer-controls',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const withShortcutHint = (label) => label; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
    };
    const names = [
      'ComposerIconAction',
      'ComposerStopButton',
      'SessionModelPicker',
      'PortableDraftsMenu',
      'MentionAutocomplete',
      'ComposerAttachmentStrip',
      'SlashCommandSelector',
      'ModelCatalogUnavailableState',
      'ComposerContextUsage',
      'ContextPercentage',
    ];
    if (!fullToolbar) {
      names.push('ComposerActionsMenu', 'VoiceOrb', 'FileAttachmentInput');
    }
    for (const name of names) modules[name] = `export const ${name}=()=>null;`;
    modules.ComposerIconAction +=
      ' export const PortableDraftsTrigger=()=>null;';
    // The shared Agent & model picker formats the context window with it.
    modules.SessionModelPicker +=
      ' export const formatContextWindow=(tokens)=>`${Math.round(tokens/1000)}k`;';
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
});

/** A phone composer whose Agent (no mark) now points at another engine. */
function composer(
  nextTurn: boolean,
  {
    model = 'claude-sonnet-4-5-20250929',
    effort = '',
    to = 'OpenCode Zen gateway (work)',
    reopenFreshContext = false,
    staged = false,
    preview = false,
  } = {},
) {
  return `
    import React, {useEffect, useRef, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    ${preview ? "import './src-ui/src/components/control-surfaces.css';" : ''}
    import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
    import {ChatWorkspacePreviewContext} from './src-ui/src/app-shell/chat-workspace-preview';
    import {chatNextTurnStartsSession} from './src-ui/src/utils/engine';
    import {conversationCanMutate} from './src-ui/src/contexts/conversation-open-policy';
    import {resolveConversationOpen} from './packages/sdk/src/conversation-open';
    const fresh = ${reopenFreshContext};
    function App(){
      const textareaRef=useRef(null);
      const actionsTrigger=useRef(null);
      const [open, setOpen] = useState(undefined);
      const [text, setText] = useState('');
      const [sent, setSent] = useState('');
      const [pending, setPending] = useState(${staged});
      const [modelQuery, setModelQuery] = useState(null);
      useEffect(() => {
        if (fresh) resolveConversationOpen('fixture-conversation', 'http://station.test').then(setOpen);
      }, []);
      const canSend = !fresh || (conversationCanMutate({
        conversationOpenPending: !open,
        conversationOpenState: open,
      }) && open?.callerAccess?.continue !== false);
      const noop=()=>{};
      return <ChatWorkspacePreviewContext.Provider value={{enabled:${preview},foldLeft:false,foldRight:false,foldSidebar:false,spanDock:false,workspaceWidth:window.innerWidth}}>
        <div className="chat-dock__body" style={{height:700,display:'flex',flexDirection:'column',justifyContent:'flex-end'}}>
        {fresh && <output id="sent-continuation">{sent}</output>}
        <ChatInputArea agentSlug="reviewer" sessionId="fixture" input={text} textareaRef={textareaRef} attachments={[]} disabled={!canSend} turnInFlight={false} modelSupportsAttachments={false} fontSize={14} dockHeight={700} apiBase="http://station.test" canModelSelect={true} availableModels={${effort ? `[{id:"${model}", name:'Opus 5.5', capabilities:{ supportsEffort:true, supportedEffortLevels:['high'] }}]` : '[]'}} modelQuery={modelQuery} onModelOpen={()=>setModelQuery('')} onModelClose={()=>setModelQuery(null)} onModelRuntimeOptionChange={noop} commandQuery={null} slashCommands={[]}
          agentLabel="Release reviewer (work)" onOpenAgentHandoff={noop}
          executionEngineLabel="Claude Code (work)"
          agentEngineMove={{to:'${to}', nextTurn:chatNextTurnStartsSession({
            conversationId:'fixture-conversation', currentSessionId:'fixture-session',
            orchestrationStatus: 'exited',
            conversationOpenState: {
              status: 'resolved', conversation: { id: 'fixture-conversation' }, currentSessionId: 'fixture-session',
              canContinue: true, nextTurnStartsSession: ${nextTurn ? 'true' : 'undefined'},
            },
          })}}
          stagedAgentNotice={pending ? {
            label: 'Next message: Agent B · OpenCode · glm-5.3-flash',
            onUndo: () => setPending(false),
          } : undefined}
          {...(${preview} ? {
            modelSupportsAttachments: true,
            voiceState: 'idle', voiceSupported: true, onVoiceStart: noop, onVoiceStop: noop,
            secondaryActions: {
              triggerRef: actionsTrigger, commandLauncherDisabled: false, commandLauncherShortcut: '',
              onOpenDelegation: noop, onOpenCommandLauncher: noop,
            },
          } : {})}
          currentModel="${model}" modelRuntimeOptions={{ effort: "${effort}" }}
          executionMode="external"
          acpSessionModes={[{id:'build',name:'build'},{id:'plan',name:'plan'}]} acpCurrentModeId="build" onAcpSessionModeChange={noop}
          acpApproval={{control:'engine', engineName:'OpenCode Zen gateway (work)', engineId:'opencode'}}
          onInputChange={setText} onSend={async () => setSent(text)} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop}    onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
        </div>
      </ChatWorkspacePreviewContext.Provider>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `;
}

/**
 * Whether `selector`'s text is painted in full: it has a box, its text is not
 * cut by its own overflow, and no clipping ancestor or the viewport cuts it.
 */
function unclipped(selector: string) {
  const element = document.querySelector(selector) as HTMLElement | null;
  if (!element) return { found: false };
  const rect = element.getBoundingClientRect();
  let clippedBy: string | null = null;
  for (
    let ancestor = element.parentElement;
    ancestor && !clippedBy;
    ancestor = ancestor.parentElement
  ) {
    const style = getComputedStyle(ancestor);
    if (style.overflowX === 'visible' && style.overflowY === 'visible')
      continue;
    const box = ancestor.getBoundingClientRect();
    if (
      rect.left < box.left - 0.5 ||
      rect.right > box.right + 0.5 ||
      rect.top < box.top - 0.5 ||
      rect.bottom > box.bottom + 0.5
    )
      clippedBy = ancestor.className || ancestor.tagName;
  }
  return {
    found: true,
    text: element.textContent,
    width: rect.width,
    height: rect.height,
    ownOverflow: element.scrollWidth - element.clientWidth,
    inViewport: rect.left >= 0 && rect.right <= window.innerWidth,
    clippedBy,
    display: getComputedStyle(element).display,
  };
}

test('a phone composer shows the next-turn destination in full above its Agent & model trigger', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(composer(true), [
    deviceSettingsStub,
    controls(),
  ]);
  try {
    await page.waitForSelector('textarea');
    expect(errors).toEqual([]);
    // The row carries the shared Agent & model trigger (#6559).
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          '.chat-input__settings > .agent-model-trigger',
        ).length === 1,
    );
    const destination = await page.evaluate(
      unclipped,
      '.chat-input__next-turn-destination',
    );
    expect(destination).toMatchObject({
      found: true,
      text: 'OpenCode Zen gateway (work)',
      inViewport: true,
      clippedBy: null,
    });
    expect(destination.width).toBeGreaterThan(0);
    expect(destination.height).toBeGreaterThan(0);
    expect(destination.ownOverflow).toBeLessThanOrEqual(0);
    expect(
      await page.locator('.chat-input__next-turn-notice').innerText(),
    ).toBe('Next turn starts on OpenCode Zen gateway (work)');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

/** Mount `composer`, with the app's design tokens, until Agent & model is ready. */
async function mounted(source: string, fullToolbar = false) {
  const fixture = await scrollBrowserFixture(source, [
    deviceSettingsStub,
    controls(fullToolbar),
  ]);
  // Design tokens: the row and the Agent & model sheet at their real widths.
  await fixture.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  await fixture.page.waitForSelector('textarea');
  await fixture.page.waitForFunction(
    () =>
      document.querySelectorAll('.chat-input__settings > .agent-model-trigger')
        .length === 1,
  );
  return fixture;
}

test('the narrow Chat workspace composer keeps Agent & model and Send in separate touch targets', async () => {
  const { browser, page, errors } = await mounted(
    composer(false, {
      preview: true,
      model: 'claude-opus-5-5',
      effort: 'high',
    }),
    true,
  );
  try {
    const row = page.locator('.chat-controls-row');
    const message = page.getByRole('textbox', { name: 'Message' });
    const setup = row.getByRole('button', {
      name: /Default differs/,
    });
    const send = row.getByRole('button', { name: 'Send', exact: true });
    // The one-row phone bar (#6559): `+` leads the bar and holds Attach and
    // the draft actions, so the controls row keeps Mic, Agent & model and Send.
    await row.getByRole('button', { name: 'Dictate message' }).waitFor();
    await page
      .locator('.chat-input__phone-leading')
      .getByRole('button', { name: 'Composer actions' })
      .waitFor();
    expect(
      await page.getByRole('button', { name: 'More draft options' }).count(),
    ).toBe(0);
    expect(await row.locator('.chat-input__settings > button').count()).toBe(1);

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate(
          (value) => (document.documentElement.dataset.theme = value),
          theme,
        );
        for (const draft of ['', 'Keep the Send target reachable']) {
          await message.fill(draft);
          expect(await send.isVisible()).toBe(Boolean(draft));
          expect(await setup.isVisible()).toBe(true);
          const { left, right, overflow, buttons } = await row.evaluate(
            (row) => {
              const box = row.getBoundingClientRect();
              const buttons = [...row.querySelectorAll('button')]
                .map((button) => button.getBoundingClientRect())
                .filter((box) => box.width && box.height)
                .map(({ left, right, top, bottom, width, height }) => ({
                  left,
                  right,
                  top,
                  bottom,
                  width,
                  height,
                }));
              return {
                left: box.left,
                right: box.right,
                overflow: row.scrollWidth - row.clientWidth,
                buttons,
              };
            },
          );
          const scenario = [width, theme, draft ? 'draft' : 'empty'].join(
            ' / ',
          );
          expect(overflow, scenario).toBeLessThanOrEqual(1);
          expect(await setup.getAttribute('aria-label'), scenario).toMatch(
            /Opus 5\.5.*high effort/i,
          );
          for (const [index, button] of buttons.entries()) {
            expect(button.left, scenario).toBeGreaterThanOrEqual(left - 1);
            expect(button.right, scenario).toBeLessThanOrEqual(right + 1);
            expect(button.width, scenario).toBeGreaterThanOrEqual(44);
            expect(button.height, scenario).toBeGreaterThanOrEqual(44);
            for (const previous of buttons.slice(0, index)) {
              const overlaps =
                previous.right > button.left + 1 &&
                previous.left < button.right - 1 &&
                previous.bottom > button.top + 1 &&
                previous.top < button.bottom - 1;
              expect(overlaps, scenario).toBe(false);
            }
          }
        }
      }
    }

    await setup.click();
    const dialog = page.getByRole('dialog', {
      name: 'Agent & model',
      exact: true,
    });
    await dialog.getByRole('searchbox', { name: 'Search models' }).waitFor();
    expect(
      await dialog.locator('.agent-model-picker__engine-move').innerText(),
    ).toBe('Agent default: OpenCode Zen gateway (work)');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a phone composer\'s Agent & model trigger keeps "Default differs" whole while its label gives way', async () => {
  const { browser, page, errors } = await mounted(
    // A model id too long for the row, so the label has to give way.
    composer(false, {
      model: 'opencode-zen-gateway-reasoning-model-preview-2026-11',
    }),
  );
  try {
    expect(errors).toEqual([]);
    const captureDir = process.env.STATION_CHAT_CONTINUATION_CAPTURE_DIR;
    if (captureDir) {
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        for (const theme of ['light', 'dark']) {
          await page.evaluate(
            (value) =>
              document.documentElement.setAttribute('data-theme', value),
            theme,
          );
          await page.screenshot({
            path: resolve(captureDir, `engine-${width}-${theme}.png`),
          });
        }
      }
    }
    expect(await page.locator('.chat-input__next-turn-notice').count()).toBe(0);
    // With Agent & model closed, its trigger says the Default differs. The
    // one-row phone bar (#6559) shows only the marks, so there it is a dot.
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForSelector('.chat-input[data-phone-compact]');
      const phone = await page.evaluate(() => {
        const trigger = document.querySelector(
          '.chat-input__settings > .agent-model-trigger',
        )!;
        const text = trigger.querySelector('.agent-model-trigger__notice');
        const dot = trigger.querySelector('.agent-model-trigger__notice-dot');
        const box = trigger.getBoundingClientRect();
        return {
          text: !!text && getComputedStyle(text).display !== 'none',
          dot:
            !!dot &&
            getComputedStyle(dot).display !== 'none' &&
            dot.getBoundingClientRect().width > 0,
          inViewport: box.left >= 0 && box.right <= innerWidth,
        };
      });
      expect(phone, `${width}px`).toEqual({
        text: false,
        dot: true,
        inViewport: true,
      });
    }
    // A wide composer states it in words, whole, after the model.
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.waitForSelector('.chat-input:not([data-phone-compact])');
    const hint = await page.evaluate(unclipped, '.agent-model-trigger__notice');
    expect(hint).toMatchObject({
      found: true,
      text: '· Default differs',
      inViewport: true,
      clippedBy: null,
    });
    expect(hint.ownOverflow).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 390, height: 844 });

    // Not by position alone: the trigger's name and description say it too.
    const trigger = page.getByRole('button', { name: /; Default differs$/ });
    expect(await trigger.count()).toBe(1);
    expect(await trigger.getAttribute('aria-description')).toContain(
      'Session engine: Claude Code (work). Agent default: OpenCode Zen gateway (work).',
    );

    // Opened, Agent & model names where the Default differs, on its own line
    // and unclipped at phone widths.
    await trigger.click();
    // The first open waits on a loading surface until the picker loads.
    await page
      .getByRole('dialog', { name: 'Agent & model', exact: true })
      .getByRole('searchbox', { name: 'Search models' })
      .waitFor();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [selector, text] of [
        ['.agent-model-picker__engine', 'Current engine: Claude Code (work)'],
        [
          '.agent-model-picker__engine-move',
          'Agent default: OpenCode Zen gateway (work)',
        ],
      ] as const) {
        const line = await page.evaluate(unclipped, selector);
        expect(line, `${width}px ${selector}`).toMatchObject({
          found: true,
          text,
          inViewport: true,
          clippedBy: null,
        });
        expect(line.ownOverflow, `${width}px`).toBeLessThanOrEqual(0);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('the Agent & model sheet puts even a short move on its own line', async () => {
  // "Agent default: Codex" would fit beside the engine name.
  const { browser, page, errors } = await mounted(
    composer(false, { to: 'Codex' }),
  );
  try {
    await page.getByRole('button', { name: /; Default differs$/ }).click();
    const picker = page.getByRole('dialog', {
      name: 'Agent & model',
      exact: true,
    });
    await picker.getByRole('searchbox', { name: 'Search models' }).waitFor();
    const engine = picker.locator('.agent-model-picker__engine');
    const move = picker.locator('.agent-model-picker__engine-move');
    expect(await engine.innerText()).toBe('Current engine: Claude Code (work)');
    expect(await move.innerText()).toBe('Agent default: Codex');
    // Its own line: the move takes the note's whole width, so it never sits
    // beside the engine name however short both are; it starts below the
    // engine name and ends above the search field. All are read in one frame:
    // the sheet may still be sliding in, and separate reads would compare
    // positions from different moments.
    const lines = await picker.evaluate((sheet) => {
      const box = (selector: string) => {
        const rect = sheet.querySelector(selector)!.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, width: rect.width };
      };
      const note = sheet.querySelector('.agent-model-picker__engine-note')!;
      const style = getComputedStyle(note);
      return {
        noteContent:
          note.getBoundingClientRect().width -
          Number.parseFloat(style.paddingInlineStart) -
          Number.parseFloat(style.paddingInlineEnd),
        engine: box('.agent-model-picker__engine'),
        move: box('.agent-model-picker__engine-move'),
        search: box('input[type="search"]'),
      };
    });
    expect(lines.move.width).toBeGreaterThanOrEqual(lines.noteContent - 0.5);
    expect(lines.move.top).toBeGreaterThanOrEqual(lines.engine.bottom - 0.5);
    expect(lines.search.top).toBeGreaterThanOrEqual(lines.move.bottom - 0.5);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a freshly reopened context reservation enables a real composer submission', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    composer(false, { reopenFreshContext: true }),
    [deviceSettingsStub, controls()],
    { viewport: { width: 390, height: 844 } },
    async (page) => {
      await page.route(
        'http://station.test/api/conversations/fixture-conversation/open',
        (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                status: 'fresh-context-ready',
                conversation: {
                  id: 'fixture-conversation',
                  title: 'Context reset',
                  agentSlug: 'reviewer',
                },
                predecessorSessionId: 'fixture-session',
                reservedSessionId: 'fresh-session',
                transcript: {
                  available: true,
                  owner: 'runtime',
                  messageCount: 2,
                },
                canContinue: true,
                answerability: { answerable: true },
                recoveryActions: [],
              },
            },
          }),
      );
    },
  );
  try {
    const reopened = page.waitForResponse(
      (response) =>
        response.url().endsWith('/fixture-conversation/open') && response.ok(),
    );
    await page.reload();
    await reopened;
    const input = page.locator('textarea');
    await input.fill('Continue with a fresh context');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    expect(await page.locator('#sent-continuation').textContent()).toBe(
      'Continue with a fresh context',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a staged Agent notice can be undone without clearing the composer', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    composer(false, { staged: true }),
    [deviceSettingsStub, controls()],
    { viewport: { width: 390, height: 844 } },
  );
  try {
    const draft = page.locator('textarea');
    await draft.fill('Keep this draft');
    const notice = page.getByText(
      'Next message: Agent B · OpenCode · glm-5.3-flash',
    );
    expect(await notice.count()).toBe(1);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await notice.count()).toBe(0);
    expect(await draft.inputValue()).toBe('Keep this draft');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
