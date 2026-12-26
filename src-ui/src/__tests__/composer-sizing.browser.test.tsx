import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { contrastRatio } from '../../../tests/helpers/color-contrast';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const cascade = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
  'src-ui/src/components/chat/chat.css',
  'src-ui/src/components/chat-dock/AgentScheduleNotes.css',
]
  .map((path) => resolveCssImports(resolve(path)))
  .join('\n');

// Controls unrelated to draft sizing have no API provider in this fixture.
const controls: Plugin = {
  name: 'composer-controls',
  setup(builder) {
    const modules: Record<string, string> = {
      useAgentSchedule: `export const useAgentSchedule=()=>({schedule:{wakeUps:[{id:'wake',dueAt:'2026-11-15T23:00:00Z',state:window.checkBackNeedsApproval?'needs_approval':'pending',note:'Check results'}],jobProposals:[],automationProposals:[]},loaded:true,cancelWakeUp:{mutate(){}},approveWakeUp:{},declineWakeUp:{},declineProposal:{},approveProposal:{},confirmAutomationProposal:{},declineAutomationProposal:{}});`,

      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
    };
    const names = [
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
    ];
    for (const name of names) modules[name] = `export const ${name}=()=>null;`;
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

const composerFixture = `
    import React, {useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
    import {SessionFailureAlert} from './src-ui/src/components/session-failure/SessionFailureAlert';
    import {AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE} from '@kontourai/station-contracts/managed-model-binding';
    import {deviceSettingsStore} from './src-ui/src/lib/device-settings-store';
    import {modelChoiceKey} from './src-ui/src/settings/modelPickerSelection';
    import {ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW} from './src-ui/src/app-shell/chat-workspace-preview';
    import {AgentScheduleNotes} from './src-ui/src/components/chat-dock/AgentScheduleNotes';
    import {ScrollToBottomButton} from './src-ui/src/components/chat/ScrollToBottomButton';
    const phoneBoard = window.phoneModelBoard;
    const opus = {id:'opus-5.5', name:'Opus 5.5', capabilities:{supportsEffort:true, supportedEffortLevels:['low','high']}};
    const agents = [
      ...Array.from({length: 12}, (_, index) => ({slug:'coder-' + index, name:'Coder ' + (index + 1), engineDisplayName:'Claude Code'})),
      {slug:'codex',name:'Codex',engineDisplayName:'Codex'}, {slug:'muse',name:'Muse',engineDisplayName:'Muse'},
    ];
    const otherModels = [
      {id:'codex-high', name:'Codex High', executionAgentId:'codex'},
      {id:'muse-fast', name:'Muse Fast', executionAgentId:'muse'},
    ];
    if (phoneBoard) {
      deviceSettingsStore.set('modelPickerPreferences', {
        ...deviceSettingsStore.get('modelPickerPreferences'),
        favorites: [opus, ...otherModels.slice(0, phoneBoard)].map((model) => modelChoiceKey(model)),
      });
    }
    function App(){
      const [input,setInput] = useState('one\\ntwo\\nthree\\nfour\\nfive');
      const [composerShown,setComposerShown] = useState(!window.startComposerHidden);
      const textareaRef=useRef(null);
      const [pickerOpen,setPickerOpen]=useState(false);
      const [model,setModel]=useState(phoneBoard ? opus.id : 'gpt-5.5');
      const [sessionMode,setSessionMode]=useState('build');
      const [sent,setSent]=useState('');
      const [selection,setSelection]=useState('');
      const busy=window.composerFixtureBusy;
      const modes=window.composerFixtureModels ? [{id:'build',name:'Build'},{id:'plan',name:'Plan'}] : [];
      const models=window.composerFixtureModels ? [
        {id:'gpt-5.5',name:'GPT-5.5'},
        {id:'gpt-5.6',name:'GPT-5.6'},
      ] : [];
      const noop=()=>{};
      return <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled:!!phoneBoard}}>
        <style>{'.chat-dock__body[data-composer-hidden] > .chat-input { display: none; }'}</style>
        {!composerShown && <button onClick={()=>setComposerShown(true)}>Show composer</button>}
        <div className="chat-dock__body" data-composer-hidden={composerShown ? undefined : ''} style={{height:600,display:'flex',flexDirection:'column'}}>
        {window.composerFixtureFailure && <SessionFailureAlert
          failureText={'Station agent did not accept the task turn: ' + AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE}
          className="chat-dock__session-failure"
        />}
        <div id="transcript" className="chat-messages" style={{flex:'1 1 0',minHeight:0,overflow:'auto',overflowAnchor:'none'}}><div style={{height:3000}}>Transcript</div></div>
        <ScrollToBottomButton shown onClick={noop} corner/>
        <output aria-label="Sent message" hidden={!sent}>{sent}</output>
        <output aria-label="Model selection focus" hidden={!selection}>{selection}</output>
        <ChatInputArea sendFailureNotice={window.sendFailureNotice} activity={<AgentScheduleNotes conversationId="fixture" refreshKey="settled"/>} agentSlug="station" sessionId="fixture" input={input} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={!!busy} busyFollowUp={busy} busySteeringKind="native" busySteeringUnavailableReason={busy==='queue' ? 'The engine is finishing this turn.' : undefined} onQueueFollowUp={busy ? async()=>{setSent('queue');setInput('')} : undefined} modelSupportsAttachments={false} fontSize={14} dockHeight={600} apiBase="http://station.test" canModelSelect={models.length>0} availableModels={phoneBoard ? [opus] : models} modelFavoriteCatalog={phoneBoard ? [opus, ...otherModels] : undefined} agentLabel={phoneBoard ? 'Coder' : undefined} executionEngineLabel={phoneBoard ? 'Claude Code' : undefined} modelAgentChoices={phoneBoard ? {agents,onSelect:noop} : undefined} modelAgentSlug={phoneBoard ? 'coder-0' : undefined} currentModel={models.length ? model : undefined} currentModelSource={window.composerFixtureReset ? 'session override' : undefined} acpSessionModes={modes} acpCurrentModeId={sessionMode} onAcpSessionModeChange={setSessionMode} modelQuery={pickerOpen ? '' : null} commandQuery={null} slashCommands={[]} onInputChange={setInput} onSend={async(intent)=>{setSent(intent??input);setInput('')}} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={(choice)=>{setSelection(document.activeElement===textareaRef.current ? 'draft focused' : 'draft blurred');setModel(choice.id);setPickerOpen(false)}} onModelReset={noop} onModelClose={()=>setPickerOpen(false)} onModelOpen={()=>setPickerOpen(true)} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={()=>setPickerOpen(false)}/>
        </div>
      </ChatWorkspacePreviewContext.Provider>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `;

test('keeps the hovered Stop glyph legible in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import {createRoot} from 'react-dom/client';
    import {ComposerStopButton} from './src-ui/src/components/chat/ComposerStopButton';
    createRoot(document.getElementById('root')).render(
      <div className="chat-input"><ComposerStopButton onCancel={() => {}} /></div>
    );
  `);
  try {
    await page.addStyleTag({ content: cascade });
    await page.addStyleTag({
      content: '.chat-input__stop-btn { transition: none !important; }',
    });
    const stop = page.getByRole('button', { name: 'Stop the current turn' });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await stop.hover();
      expect(await contrastRatio(stop), theme).toBeGreaterThanOrEqual(4.5);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each([
  { initiallyHidden: false, state: 'visible' },
  { initiallyHidden: true, state: 'initially hidden' },
])(
  'sizes $state draft content without transiently clamping the pinned transcript',
  async ({ initiallyHidden }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      composerFixture,
      [deviceSettingsStub, controls],
      {},
      async (page) => {
        if (initiallyHidden)
          await page.addInitScript('window.startComposerHidden = true;');
      },
    );
    try {
      await page.addStyleTag({ content: cascade });
      if (initiallyHidden) {
        expect(await page.locator('textarea').isVisible()).toBe(false);
        const hiddenMeasurements = await page
          .locator('.chat-input')
          .evaluate(async (element) => {
            let measurements = 0;
            const observer = new MutationObserver((records) => {
              for (const record of records)
                for (const node of record.addedNodes)
                  if (
                    node instanceof HTMLTextAreaElement &&
                    node.getAttribute('aria-hidden') === 'true'
                  )
                    measurements += 1;
            });
            observer.observe(element, { childList: true, subtree: true });
            const frames = async (count: number) => {
              for (let frame = 0; frame < count; frame += 1)
                await new Promise<void>((resolve) =>
                  requestAnimationFrame(() => resolve()),
                );
            };
            await frames(8);
            measurements = 0;
            await frames(12);
            observer.disconnect();
            return measurements;
          });
        expect(
          hiddenMeasurements,
          'settled hidden draft does not keep measuring itself',
        ).toBe(0);
        await page.getByRole('button', { name: 'Show composer' }).click();
      }
      await page.waitForSelector('textarea');
      await expect
        .poll(() =>
          page
            .locator('textarea')
            .evaluate(
              (element) => Number.parseFloat(element.style.height) || 0,
            ),
        )
        .toBeGreaterThan(0);
      expect(await page.locator('textarea').inputValue()).toBe(
        'one\ntwo\nthree\nfour\nfive',
      );
      expect(errors).toEqual([]);
      await page.locator('textarea').focus();
      await page.locator('textarea').press('ControlOrMeta+End');
      await page.locator('#transcript').evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const gap = () =>
        page
          .locator('#transcript')
          .evaluate(
            (element) =>
              element.scrollHeight - element.clientHeight - element.scrollTop,
          );
      expect(await gap()).toBe(0);
      await page.locator('textarea').press('x');
      expect(await gap()).toBeLessThanOrEqual(1);
      await page.locator('textarea').press('Backspace');
      expect(await gap()).toBeLessThanOrEqual(1);
      await page
        .locator('textarea')
        .fill(Array.from({ length: 30 }, () => 'line').join('\n'));
      const capped = await page.locator('textarea').evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        overflow: element.style.overflowY,
        content: element.scrollHeight,
        viewport: element.clientHeight,
      }));
      expect(capped.height).toBeCloseTo(160, 0);
      expect(capped.overflow).toBe('auto');
      expect(capped.content).toBeGreaterThan(capped.viewport);
      await page.locator('textarea').fill('short');
      const short = await page.locator('textarea').evaluate((element) => ({
        height: element.clientHeight,
        content: element.scrollHeight,
        overflow: element.style.overflowY,
      }));
      expect(short.height).toBeLessThan(80);
      expect(short.content).toBeLessThanOrEqual(short.height + 1);
      expect(short.overflow).toBe('hidden');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([
  {
    needsApproval: false,
    name: 'scheduled check-back keeps its row under Scroll to bottom',
  },
  {
    needsApproval: true,
    name: 'check-back approval keeps its button styles inside the composer',
  },
])('$name in both themes and widths', async ({ needsApproval }) => {
  const artifacts = resolve('.surface/inbox-chat-polish');
  await mkdir(artifacts, { recursive: true });
  for (const width of [390, 1440])
    for (const theme of ['dark', 'light']) {
      const { browser, page, errors } = await scrollBrowserFixture(
        composerFixture,
        [deviceSettingsStub, controls],
        { viewport: { width, height: 900 } },
        async (page) => {
          if (needsApproval)
            await page.addInitScript('window.checkBackNeedsApproval = true;');
        },
      );
      try {
        await page.addStyleTag({ content: cascade });
        await page.evaluate(
          (value) => (document.documentElement.dataset.theme = value),
          theme,
        );
        if (needsApproval) {
          const approve = page.getByRole('button', {
            name: 'Approve',
            exact: true,
          });
          const decline = page.getByRole('button', {
            name: 'Decline',
            exact: true,
          });
          await approve.waitFor();
          expect(
            await approve.evaluate(
              (button) => getComputedStyle(button).backgroundColor,
            ),
          ).not.toBe('rgba(0, 0, 0, 0)');
          expect(
            await decline.evaluate(
              (button) => getComputedStyle(button).borderTopStyle,
            ),
          ).toBe('solid');
          await page.keyboard.press('Tab');
          await approve.focus();
          expect(
            await approve.evaluate((button) =>
              button.matches(':focus-visible'),
            ),
          ).toBe(true);
          if (width === 390) {
            expect(
              (await approve.boundingBox())!.height,
            ).toBeGreaterThanOrEqual(44);
            expect(
              (await decline.boundingBox())!.height,
            ).toBeGreaterThanOrEqual(44);
          }
        } else {
          const note = page.getByText(/Checking back at/);
          await note.waitFor();
          const noteBox = (await note.boundingBox())!;
          const scroll = (await page
            .getByRole('button', { name: 'Scroll to bottom' })
            .boundingBox())!;
          // The note has the composer's row; the control floats in the
          // transcript's corner above it and takes none of that row.
          const log = (await page.locator('#transcript').boundingBox())!;
          expect(scroll.y + scroll.height).toBeLessThanOrEqual(noteBox.y);
          expect(scroll.y + scroll.height).toBeLessThanOrEqual(
            log.y + log.height,
          );
          expect(scroll.y).toBeGreaterThanOrEqual(log.y);
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
        ).toBe(false);
        expect(errors).toEqual([]);
        await page.screenshot({
          path: resolve(
            artifacts,
            `${needsApproval ? 'approval' : 'scheduled'}-${width}-${theme}.png`,
          ),
          animations: 'disabled',
        });
      } finally {
        await browser.close();
      }
    }
});

test('typing and viewport ticks resize a long draft without replacing the dock reservation observers', async () => {
  const { browser, page } = await scrollBrowserFixture(
    composerFixture,
    [deviceSettingsStub, controls],
    {},
    async (page) => {
      await page.addInitScript(`
      window.dockObserverDisconnects = 0;
      const watched = new WeakSet();
      for (const Observer of [ResizeObserver, MutationObserver]) {
        const observe = Observer.prototype.observe;
        const disconnect = Observer.prototype.disconnect;
        Observer.prototype.observe = function (target, ...options) {
          if (target.matches?.('.chat-dock__body, .chat-input')) watched.add(this);
          return observe.call(this, target, ...options);
        };
        Observer.prototype.disconnect = function () {
          if (watched.has(this)) window.dockObserverDisconnects++;
          disconnect.call(this);
        };
      }
    `);
    },
  );
  try {
    await page.addStyleTag({ content: cascade });
    const draft = page.locator('textarea');
    const composer = page.locator('.chat-input');
    await draft.fill(Array(30).fill('line').join('\n'));
    const draftHeight = () =>
      draft.evaluate((node) => Number.parseFloat(node.style.height));
    const reservation = () =>
      composer.evaluate((node) => Number.parseFloat(node.style.minHeight));
    await expect.poll(draftHeight).toBe(160);
    await expect.poll(reservation).toBeGreaterThan(0);
    const disconnects = () =>
      page.evaluate(() => Reflect.get(window, 'dockObserverDisconnects'));
    const initial = await disconnects();
    await draft.press('End');
    await draft.press('x');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(await disconnects()).toBe(initial);
    for (const height of [480, 420, 360]) {
      // Simulate only the visible viewport changing, as during an IME slide.
      await page.evaluate((height) => {
        Object.defineProperty(window.visualViewport, 'height', {
          configurable: true,
          value: height,
        });
        window.visualViewport?.dispatchEvent(new Event('resize'));
      }, height);
      await expect.poll(draftHeight).toBe(height * 0.3);
      expect(await reservation()).toBeGreaterThan(0);
    }
    expect(await disconnects()).toBe(initial);
    const minimum = () =>
      draft.evaluate((node) => Number.parseFloat(node.style.minHeight));
    const naturalMinimum = await minimum();
    const body = page.locator('.chat-dock__body');
    await body.evaluate((node) => {
      node.style.flex = 'none';
      node.style.height = '80px';
    });
    expect(await body.evaluate((node) => node.clientHeight)).toBe(80);
    await expect.poll(minimum).toBeLessThan(naturalMinimum);
    const grantedMinimum = await minimum();
    await draft.press('End');
    await draft.pressSequentially('typing');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(await minimum()).toBe(grantedMinimum);
    const draftBox = (await draft.boundingBox())!;
    const controlsBox = (await page
      .locator('.chat-controls-row')
      .boundingBox())!;
    // At phone width the draft shares a row with the controls.
    expect(draftBox.x + draftBox.width).toBeLessThanOrEqual(
      controlsBox.x + 0.5,
    );
    expect(draftBox.y + draftBox.height).toBeLessThanOrEqual(
      controlsBox.y + controlsBox.height + 0.5,
    );
    await body.evaluate((node) => {
      node.style.flex = '';
      node.style.height = '600px';
    });
    await expect.poll(minimum).toBe(naturalMinimum);
  } finally {
    await browser.close();
  }
});

test.each([320, 390])(
  'model reset and Send retain 44px touch targets at %ipx when conversation styles load last',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      composerFixture,
      [deviceSettingsStub, controls],
      { viewport: { width, height: 844 }, hasTouch: true, isMobile: true },
      async (page) => {
        await page.addInitScript(() => {
          Reflect.set(window, 'composerFixtureModels', true);
          Reflect.set(window, 'composerFixtureReset', true);
        });
      },
    );
    try {
      await page.addStyleTag({ content: cascade });
      const reset = page.getByRole('button', {
        name: 'Use default model',
        exact: true,
      });
      const send = page.getByRole('button', { name: 'Send', exact: true });
      const deferred = resolveCssImports(
        resolve('src-ui/src/components/chat/chat.css'),
      );
      for (const theme of ['light', 'dark']) {
        await page.evaluate(
          (theme) => (document.documentElement.dataset.theme = theme),
          theme,
        );
        await page.addStyleTag({ content: deferred });
        await page.locator('.agent-model-trigger').tap();
        await page.getByRole('button', { name: 'Run options' }).tap();
        await reset.waitFor();
        await page
          .getByRole('dialog', { name: 'Agent & model', exact: true })
          .evaluate(async (panel) => {
            await Promise.all(
              panel
                .getAnimations({ subtree: true })
                .filter(
                  (animation) =>
                    animation.effect?.getComputedTiming().iterations !==
                    Number.POSITIVE_INFINITY,
                )
                .map((animation) => animation.finished),
            );
          });
        const resetBox = await reset.boundingBox();
        expect(resetBox).not.toBeNull();
        expect(resetBox!.width).toBeGreaterThanOrEqual(44);
        expect(resetBox!.height).toBeGreaterThanOrEqual(44);
        await page.getByRole('button', { name: 'Done' }).tap();
        const sendBox = await send.boundingBox();
        expect(sendBox).not.toBeNull();
        expect(sendBox!.width).toBeGreaterThanOrEqual(44);
        expect(sendBox!.height).toBeGreaterThanOrEqual(44);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('touch Send keeps focus through mobile submit concealment and keyboard Send still submits', async () => {
  const { browser, page } = await scrollBrowserFixture(
    composerFixture,
    [deviceSettingsStub, controls],
    { hasTouch: true, isMobile: true },
  );
  try {
    await page.addStyleTag({ content: cascade });
    const draft = page.locator('textarea');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const sent = page.getByLabel('Sent message');
    await draft.fill('Touch draft');
    await send.tap();
    await expect.poll(() => draft.inputValue()).toBe('');
    expect(await send.count()).toBe(0);
    expect(
      await draft.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(await sent.textContent()).toBe('Touch draft');

    for (const key of ['Enter', 'Space']) {
      await draft.fill(key);
      // Send is disabled until the previous submission has settled and this
      // draft has rendered; a disabled button takes neither focus nor the key.
      await expect.poll(() => send.isEnabled()).toBe(true);
      await send.focus();
      await page.keyboard.press(key);
      await expect.poll(() => sent.textContent()).toBe(key);
    }
  } finally {
    await browser.close();
  }
});

test.each(['steer', 'queue'])(
  'touching send mode with %s capability keeps the draft focused',
  async (busy) => {
    const { browser, page } = await scrollBrowserFixture(
      composerFixture,
      [deviceSettingsStub, controls],
      { hasTouch: true, isMobile: true },
      async (page) => {
        await page.addInitScript(
          (busy) => Reflect.set(window, 'composerFixtureBusy', busy),
          busy,
        );
      },
    );
    try {
      await page.addStyleTag({ content: cascade });
      const draft = page.locator('textarea');
      const mode = page.getByRole('button', { name: /^Send mode:/ });
      const dialog = page.getByRole('dialog', { name: 'Send mode' });
      await draft.tap();
      await mode.tap();
      expect(
        await draft.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      if (busy === 'steer') {
        expect(await mode.getAttribute('aria-pressed')).toBe('true');
        expect(await dialog.count()).toBe(0);
        await mode.tap();
        expect(await mode.getAttribute('aria-pressed')).toBe('false');
        expect(
          await draft.evaluate((node) => node === document.activeElement),
        ).toBe(true);
      } else {
        await dialog.getByText('The engine is finishing this turn.').waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        expect(
          await draft.evaluate((node) => node === document.activeElement),
        ).toBe(true);
      }
    } finally {
      await browser.close();
    }
  },
);

test('Agent & model keeps touch focus, restores focus during model selection, and traps keyboard focus', async () => {
  const { browser, page } = await scrollBrowserFixture(
    composerFixture,
    [deviceSettingsStub, controls],
    { hasTouch: true, isMobile: true },
    async (page) => {
      await page.addInitScript(() =>
        Reflect.set(window, 'composerFixtureModels', true),
      );
    },
  );
  try {
    await page.addStyleTag({ content: cascade });
    const draft = page.locator('textarea');
    const trigger = page.locator('.agent-model-trigger');
    const setup = page.getByRole('dialog', {
      name: 'Agent & model',
      exact: true,
    });
    await draft.tap();
    await trigger.tap();
    await setup.waitFor();
    expect(await setup.getAttribute('aria-modal')).toBeNull();
    expect(
      await draft.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await setup.getByRole('button', { name: 'Run options' }).tap();
    const plan = setup.getByRole('radio', { name: 'Plan', exact: true });
    await plan.tap();
    await expect.poll(() => plan.getAttribute('aria-checked')).toBe('true');
    const picker = setup;
    await picker.getByRole('button', { name: 'GPT-5.6', exact: true }).tap();
    await picker.waitFor({ state: 'hidden' });
    expect(await page.getByLabel('Model selection focus').textContent()).toBe(
      'draft focused',
    );

    await trigger.focus();
    await page.keyboard.press('Enter');
    await setup.waitFor();
    expect(await setup.getAttribute('aria-modal')).toBe('true');
    expect(
      await setup.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    const close = setup.getByRole('button', { name: 'Done' });
    await close.focus();
    await page.keyboard.press('Shift+Tab');
    expect(
      await setup.evaluate(
        (node) =>
          node.contains(document.activeElement) &&
          node !== document.activeElement,
      ),
    ).toBe(true);
    expect(
      await close.evaluate((node) => node === document.activeElement),
    ).toBe(false);
    await page.keyboard.press('Tab');
    expect(
      await close.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await setup.waitFor({ state: 'hidden' });
    await expect
      .poll(() => trigger.evaluate((node) => node === document.activeElement))
      .toBe(true);
  } finally {
    await browser.close();
  }
});

test.each([
  [390, false],
  [1440, false],
  [390, true],
  [1440, true],
] as const)(
  'keeps the draft and failure Details reachable at %ipx with send notice %s',
  async (width, withNotice) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      composerFixture,
      [deviceSettingsStub, controls],
      {
        viewport: { width, height: 700 },
        hasTouch: width === 390,
        isMobile: width === 390,
      },
      async (page) => {
        await page.addInitScript((notice) => {
          Reflect.set(window, 'composerFixtureFailure', true);
          if (notice) Reflect.set(window, 'sendFailureNotice', 'Send failed');
        }, withNotice);
      },
    );
    try {
      await page.addStyleTag({ content: cascade });
      const dock = page.locator('.chat-dock__body');
      const draft = dock.locator('textarea');
      const banner = dock.locator('.chat-dock__session-failure');
      const summary = banner.locator('summary');
      const send = dock.getByRole('button', { name: 'Send', exact: true });
      await summary.waitFor();
      await draft.fill('Ready to retry');
      await draft.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const fit = await dock.evaluate((body) => {
        const composer = body.querySelector('.chat-input') as HTMLElement;
        const failure = body.querySelector(
          '.chat-dock__session-failure',
        ) as HTMLElement;
        const style = getComputedStyle(failure);
        return Math.ceil(
          parseFloat(composer.style.minHeight) +
            failure.getBoundingClientRect().height +
            parseFloat(style.marginBottom),
        );
      });
      // What the composer's own copy of the notice needs once it shows. Hidden,
      // it takes no room, so the fit above does not count it.
      const noticeRoom = await dock.evaluate((body) => {
        const composer = body.querySelector('.chat-input') as HTMLElement;
        const saved = composer.style.cssText;
        composer.style.minHeight = '';
        composer.style.flexShrink = '0';
        composer.style.transition = 'none';
        const without = composer.getBoundingClientRect().height;
        body.setAttribute('data-composer-priority', 'keep-failure');
        const shown = composer.getBoundingClientRect().height;
        body.removeAttribute('data-composer-priority');
        composer.style.cssText = saved;
        return Math.ceil(shown - without);
      });
      if (withNotice) expect(noticeRoom).toBeGreaterThan(0);
      else expect(noticeRoom).toBe(0);
      const resize = (height: number) =>
        dock.evaluate((body, height) => {
          body.style.flex = 'none';
          body.style.height = `${height}px`;
          body.style.overflow = 'hidden';
        }, height);
      // At the tighter height the transcript's padding has to give way so
      // the whole closed failure banner and the draft floor fit together.
      const floor = await draft.evaluate((field) => field.style.minHeight);
      expect(parseFloat(floor)).toBeGreaterThan(0);
      for (const height of [fit + noticeRoom + 26, fit + 2]) {
        await resize(height);
        if (withNotice && height === fit + 2) {
          await dock
            .locator('.chat-input__send-failure')
            .waitFor({ timeout: 2000 });
          await summary.waitFor({ state: 'hidden', timeout: 2000 });
          expect(await draft.evaluate((field) => field.style.minHeight)).toBe(
            floor,
          );
        } else {
          await summary.click({ trial: true, timeout: 2000 });
        }
        await draft.click({ trial: true, timeout: 2000 });
        await send.click({ trial: true, timeout: 2000 });
        expect(
          await send.evaluate((button) => {
            const body = button.closest('.chat-dock__body');
            if (!body) throw new Error('Send is outside the dock');
            return (
              button.getBoundingClientRect().bottom -
              body.getBoundingClientRect().bottom
            );
          }),
        ).toBeLessThanOrEqual(0.5);
        expect(await dock.evaluate((body) => body.scrollTop)).toBe(0);
      }
      const captures = process.env.STATION_PHONE_CLOSEOUT_CAPTURES;
      if (captures) {
        await mkdir(captures, { recursive: true });
        for (const theme of ['light', 'dark']) {
          await page.evaluate((theme) => {
            document.documentElement.dataset.theme = theme;
          }, theme);
          await dock.screenshot({
            path: resolve(
              captures,
              `failure-dock-${width}-${withNotice ? 'notice-' : ''}${theme}.png`,
            ),
            animations: 'disabled',
          });
        }
      }
      await resize(fit - 48);
      await summary.waitFor({ state: 'hidden', timeout: 2000 });
      await send.click({ trial: true, timeout: 2000 });
      await resize(fit + (withNotice ? 40 : 2));
      await summary.click();
      await expect.poll(() => banner.locator('details[open]').count()).toBe(1);
      await draft.fill('Retry after reading Details');
      await send.click({ timeout: 2000 });
      expect(await page.getByLabel('Sent message').innerText()).toBe(
        'Retry after reading Details',
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([1, 2] as const)(
  'keeps %i favorites from other engines out of the selected agent list',
  async (count) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      composerFixture,
      [deviceSettingsStub, controls],
      { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
      async (page) => {
        await page.addInitScript((count) => {
          Reflect.set(window, 'composerFixtureModels', true);
          Reflect.set(window, 'phoneModelBoard', count);
        }, count);
      },
    );
    try {
      await page.addStyleTag({ content: cascade });
      await page.locator('.agent-model-trigger').tap();

      const picker = page.getByRole('dialog', {
        name: 'Agent & model',
        exact: true,
      });
      await picker
        .getByRole('button', { name: 'Opus 5.5', exact: true })
        .waitFor();
      await picker.getByRole('button', { name: /^Effort ·/ }).tap();
      await picker.getByRole('group', { name: 'Effort' }).waitFor();
      expect(
        await picker
          .getByRole('button', { name: /Codex High|Muse Fast/ })
          .count(),
      ).toBe(0);
      await picker.getByRole('button', { name: 'Done', exact: true }).tap();
      await picker.waitFor({ state: 'hidden' });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
