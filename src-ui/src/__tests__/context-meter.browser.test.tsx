import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * The context meter in the composer's controls row, laid out by the real
 * stylesheets and design tokens in Chromium; jsdom cannot see whether the
 * ring renders.
 */

// Composer controls that are not under test, and the stats read the meter
// would otherwise make, are stubbed by module name (the composer-sizing
// fixture's idiom). `ContextPercentage` itself is real.
const controls: Plugin = {
  name: 'composer-controls',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
      StatsContext:
        'export const useStats = () => ({ stats: { contextWindowPercentage: 4 }, refetch: () => {} });',
    };
    const names = [
      'ApprovalModeChip',
      'ComposerActionsMenu',
      'VoiceOrb',
      'ComposerIconAction',
      'ComposerStopButton',
      'SessionModelPicker',
      'PortableDraftsMenu',
      'AcpSessionModeChip',
      'MentionAutocomplete',
      'ComposerAttachmentStrip',
      'FileAttachmentInput',
      'SlashCommandSelector',
      'ModelCatalogUnavailableState',
      'ComposerContextUsage',
    ];
    for (const name of names) modules[name] = `export const ${name}=()=>null;`;
    modules.ComposerIconAction +=
      ' export const PortableDraftsTrigger=()=>null;';
    // The Agent & model picker reads the context window label from here.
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
};

test('the composer’s context meter has a visible track and fill in the controls row', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import React, {useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
    import {ContextPercentage} from './src-ui/src/components/conversation-stats/ContextPercentage';
    function App(){
      const [input,setInput] = useState('');
      const textareaRef=useRef(null);
      const noop=()=>{};
      const meter = <ContextPercentage agentSlug="station" conversationId="c-1" apiBase="http://station.test" onClick={noop}/>;
      return <div className="chat-dock__body" style={{height:600,display:'flex',flexDirection:'column'}}>
        <div style={{flex:'1 1 0'}}/>
        <ChatInputArea contextMeter={meter} agentSlug="station" sessionId="fixture" input={input} textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={false} modelSupportsAttachments={false} fontSize={14} dockHeight={600} apiBase="http://station.test" canModelSelect={false} availableModels={[]} modelQuery={null} commandQuery={null} slashCommands={[]} onInputChange={setInput} onSend={noop} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
      </div>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `,
    [deviceSettingsStub, controls],
  );
  try {
    // Design tokens: the ring's track stroke is a token, unset without them.
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const meter = page.getByRole('button', { name: 'Context 4.0% used' });
    await meter.waitFor();
    expect(errors).toEqual([]);
    const geometry = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`missing ${selector}`);
        const rect = element.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width };
      };
      const stroke = (selector: string) => {
        const style = getComputedStyle(document.querySelector(selector)!);
        return {
          color: style.stroke,
          width: style.strokeWidth,
          dash: style.strokeDasharray,
        };
      };
      return {
        track: box('.context-meter__track'),
        ring: box('.context-meter__ring'),
        trackStroke: stroke('.context-meter__track'),
        fillStroke: stroke('.context-meter__fill'),
        model: box('.chat-input__settings > .agent-model-trigger'),
        meterInControls: Boolean(
          document
            .querySelector('.context-meter')
            ?.closest('.chat-controls-row'),
        ),
      };
    });
    // The meter sits in the controls row beside the Agent & model chip it
    // measures (chat-composer.md): it ends where the chip begins, with only
    // the row's gap between them.
    expect(geometry.meterInControls).toBe(true);
    const ringRight = geometry.ring.left + geometry.ring.width;
    expect(ringRight).toBeLessThanOrEqual(geometry.model.left + 0.5);
    expect(geometry.model.left - ringRight).toBeLessThanOrEqual(16);
    // #4377: a ring. The track is a stroked circle with real size; the
    // fill's dash covers 4 of the circle's 100 path units.
    expect(geometry.ring.width).toBeGreaterThanOrEqual(20);
    expect(geometry.trackStroke.color).not.toBe('none');
    expect(parseFloat(geometry.trackStroke.width)).toBeGreaterThan(0);
    expect(parseFloat(geometry.fillStroke.width)).toBeGreaterThan(0);
    expect(geometry.fillStroke.dash.replace(/px/g, '')).toMatch(/^4,? 100$/);
    expect(await meter.textContent()).toBe('4%');
  } finally {
    await browser.close();
  }
});

const usageFixture = `
  import {createRoot} from 'react-dom/client';
  import {ChatContextMeter} from './src-ui/src/components/conversation-stats/ChatUsageContext';
  import {AllowanceMeter} from './src-ui/src/components/AllowanceMeter';
  import './src-ui/src/components/conversation-stats/ContextPercentage.css';
  import './src-ui/src/components/conversation-stats/ConversationUsage.css';
  createRoot(document.getElementById('root')).render(
    <div className="content-stack">
      <ChatContextMeter percentage={32} contextTokens={64000} contextWindow={200000} />
      <AllowanceMeter label="Weekly limit" left={62} />
      <AllowanceMeter label="Daily limit" left={10} />
    </div>
  );
`;

test('context and allowance bars share a track height and keep the low allowance warning', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(usageFixture);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const meters = page.getByRole('meter');
    await meters.last().waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      const bars = await meters.evaluateAll((nodes) =>
        nodes.map((node) => ({
          height: node.getBoundingClientRect().height,
          fill: getComputedStyle(node).accentColor,
        })),
      );
      expect(bars).toHaveLength(3);
      const [context, weekly, daily] = bars;
      expect(context.height).toBeGreaterThan(0);
      expect(context.height).toBe(weekly.height);
      expect(daily.height).toBe(weekly.height);
      expect(daily.fill).not.toBe(weekly.fill);
      // Chromium can paint a half-height fill inside a full-height meter.
      // All three fixtures fill at least 10% and leave the far end empty.
      for (const meter of await meters.all()) {
        const { width, height, data } = PNG.sync.read(
          await meter.screenshot({ scale: 'css', animations: 'disabled' }),
        );
        expect(height).toBeGreaterThan(2);
        const filled = Math.floor(width * 0.05);
        const track = width - filled - 1;
        for (let y = 1; y < height - 1; y++) {
          const start = (y * width + filled) * 4;
          const end = (y * width + track) * 4;
          const contrast = [0, 1, 2].map((channel) =>
            Math.abs(data[start + channel] - data[end + channel]),
          );
          expect(
            Math.max(...contrast),
            `${theme} meter row ${y}`,
          ).toBeGreaterThan(20);
        }
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('large text keeps a full ring and long model usage readable in a narrow panel', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import {createRoot} from 'react-dom/client';
    import {ContextPercentage} from './src-ui/src/components/conversation-stats/ContextPercentage';
    import {ConversationUsage} from './src-ui/src/components/conversation-stats/ConversationUsage';
    const modelId = 'local-model-' + 'abcdef1234567890'.repeat(8);
    const usage = {inputTokens:10240000,outputTokens:450000,totalTokens:10690000};
    const stats = {...usage,modelId,modelStats:{[modelId]:usage},turns:2,toolCalls:0,
      measurement:{source:'engine-events',provider:'codex'},estimatedCost:0};
    createRoot(document.getElementById('root')).render(
      <main style={{width:320,overflow:'hidden'}}>
        <ContextPercentage agentSlug="station" conversationId="c-1" apiBase="http://station.test" liveUsage={{contextPercent:100}}/>
        <ConversationUsage stats={stats} retryTree={()=>{}}/>
      </main>
    );`,
    [controls],
    { hasTouch: true },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.evaluate(() => {
      document.documentElement.dataset.density = 'compact';
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    const meter = page.getByRole('button', { name: 'Context 100.0% used' });
    const track = await meter.locator('circle').first().boundingBox();
    const label = await meter.getByText('100%').boundingBox();
    expect.soft(label!.width).toBeLessThan(track!.width - 2);
    const panel = page.getByRole('main');
    const fits = () => panel.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect.soft(await fits()).toBe(true);
    const model = page.locator('summary').filter({ hasText: 'Model' });
    const id = 'local-model-' + 'abcdef1234567890'.repeat(8);
    // Its readable name; the exact ID is in the field below it.
    const name = model.getByText(
      `Local Model Abcdef1234567890${'abcdef1234567890'.repeat(7)}`,
      { exact: true },
    );
    expect(
      await name.evaluate((el) => {
        const style = getComputedStyle(el);
        return (
          el.scrollWidth > el.clientWidth &&
          style.textOverflow === 'ellipsis' &&
          style.whiteSpace === 'nowrap'
        );
      }),
    ).toBe(true);
    // Both the label and the truncated ID must fit in one touch row.
    expect((await model.boundingBox())!.height).toBe(44);
    await model.tap();
    const fullId = page.getByRole('textbox', { name: 'Model ID' });
    expect(await fullId.inputValue()).toBe(id);
    await model.press('Tab');
    expect(
      await fullId.evaluate((el: HTMLTextAreaElement) => [
        el === document.activeElement,
        el.readOnly,
        el.selectionStart,
        el.selectionEnd,
      ]),
    ).toEqual([true, true, 0, id.length]);
    expect(await fits()).toBe(true);
    await model.press('Space');
    expect(await fullId.isVisible()).toBe(false);
    await page.getByRole('button', { name: 'Table' }).tap();
    const split = page.getByRole('table', { name: 'Token split' });
    const tokens = split.getByRole('cell', { name: '10,240,000' });
    expect
      .soft(
        await tokens.evaluate((cell) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          return range.getClientRects().length;
        }),
      )
      .toBe(1);
    const more = page.locator('summary').filter({ hasText: 'More' });
    expect.soft((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await fits()).toBe(true);
    await more.tap();
    await page.getByText('Cost per turn').waitFor();
    expect(await panel.getByText('$0.0000', { exact: true }).count()).toBe(2);
    expect(await fits()).toBe(true);
    await more.press('Space');
    expect(await page.getByText('Cost per turn').isVisible()).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
