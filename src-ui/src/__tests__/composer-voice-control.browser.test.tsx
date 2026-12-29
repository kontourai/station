/**
 * The reply composer's voice controls in Chromium, with the production
 * ChatInputArea, VoiceOrb, ChatVoiceCall and stylesheets.
 *
 * A phone row carries one voice control. It opens a menu that names Dictate
 * and Talk apart, a call this device cannot start says what it needs, and a
 * device that can do neither gives one reason. The fixture page is served
 * over plain HTTP from a name that is not this computer, so the `insecure`
 * case runs the real browser speech provider against a real insecure context:
 * what a phone reaching Station over HTTP meets.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const OUT = resolve('.kontourai/composer-voice-control');
mkdirSync(OUT, { recursive: true });
const THEMES = ['dark', 'light'] as const;
const ROOT = resolve(import.meta.dirname, '../../..');

// Providers and pickers that need the app's API are stubbed. The voice
// context hands out the real browser speech provider in the `insecure` case,
// a playback service this browser cannot use in `no-playback`, and a ready
// pair of services otherwise.
const stubs: Plugin = {
  name: 'composer-voice-stubs',
  setup(builder) {
    const modules: Record<string, string> = {
      KeyboardShortcutsContext:
        'export const setShortcutContext = () => {}; export const withShortcutHint = (label) => label; export const activateShortcutScope = () => () => {}; export const useOptionalKeyboardShortcuts = () => null;',
      UnconfirmedDiscardConfirm:
        'export const UnconfirmedDiscardConfirm=()=>null; export const useUnconfirmedDiscardDisclosure=()=>({});',
      ModelSelector: 'export const ModelSelectorAutocomplete=()=>null;',
      useFeatureSettings:
        'const value={settings:{}}; export const useFeatureSettings=()=>value;',
      VoiceProviderContext: `
        import {webSpeechSTTProvider} from './src-ui/src/providers/voice/WebSpeechSTTProvider';
        const subscribe=()=>()=>{};
        const heard=new Set();
        const tell=()=>{for(const listener of heard)listener()};
        // Listens until told to stop, then hands back the fixture's words.
        const ready={id:'input',name:'Browser speech',isSupported:true,state:'idle',transcript:'',
          subscribe(listener){heard.add(listener);return()=>heard.delete(listener)},
          startListening(options){
            ready.transcript='';
            // The first attempt in the \`denied\` case is refused, as a blocked permission is.
            if(window.voiceCase==='denied'&&!ready.asked){ready.asked=true;ready.errorMessage='Microphone permission was denied. Allow microphone access and try again.';ready.state='error';tell();return}
            ready.errorMessage=undefined;ready.state='listening';tell();options?.onActivity?.(true)},
          stopListening(){ready.transcript=window.voiceWords??'';ready.state='idle';tell()},
          cancelListening(){ready.transcript='';ready.errorMessage=undefined;ready.state='idle';tell()}};
        const output={id:'output',name:'Browser voice',isSupported:window.voiceCase!=='no-playback',speaking:false,subscribe,speak(){},cancel(){}};
        const value={activeSTT: window.voiceCase==='insecure' ? webSpeechSTTProvider : ready, activeTTS: output, dictationStatus:'ready', stationName:'Studio'};
        export const useVoiceProviderContext=()=>value;
        export const useOptionalVoiceProviderContext=()=>value;
      `,
    };
    for (const name of [
      'ComposerIconAction',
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
    modules.ComposerIconAction +=
      ' export const PortableDraftsTrigger=()=>null;';
    // The Agent & model picker reads the context window label from here.
    modules.SessionModelPicker +=
      ' export const formatContextWindow=(tokens)=>`${Math.round(tokens/1000)}k`;';
    builder.onResolve({ filter: /./ }, (args) => {
      const name = args.path.split('/').at(-1)!;
      return name in modules && args.namespace !== 'voice-stubs'
        ? { path: name, namespace: 'voice-stubs' }
        : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'voice-stubs' }, (args) => ({
      contents: modules[args.path],
      loader: 'tsx',
      resolveDir: ROOT,
    }));
  },
};

/** An idle chat's composer with Station Voice on, as ConversationBody wires it. */
const composer = (width: number) => `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {ChatInputArea} from './src-ui/src/components/chat/ChatInputArea';
  import ChatVoiceCall from './src-ui/src/components/voice/ChatVoiceCall';
  import {useSTT} from './src-ui/src/hooks/useSTT';
  const agent={name:'Claude Code',slug:'claude'};
  const noop=()=>{};
  function App(){
    const textareaRef=useRef(null);
    const actionsTrigger=useRef(null);
    const stt=useSTT();
    // A started call owns the microphone: the composer hides its own.
    const [calling,setCalling]=useState(false);
    return <div className="chat-dock__body" style={{height:700,width:${width},display:'flex',flexDirection:'column',justifyContent:'flex-end'}}>
      <ChatInputArea agentSlug="claude" sessionId="fixture" input="" textareaRef={textareaRef} attachments={[]} disabled={false} turnInFlight={false} modelSupportsAttachments={true} fontSize={14} dockHeight={700} apiBase="http://station.test" canModelSelect={true}
        availableModels={[{id:'claude-opus-4-5',name:'Claude Opus 4.5'}]} agentDefaultModel="claude-opus-4-5" modelQuery={null} commandQuery={null} slashCommands={[]}
        agentLabel="Claude Code" agentIcon={<svg width="24" height="24"/>}
        voiceCall={<ChatVoiceCall agent={agent} busy={false} blocked={false} messages={[]} send={async()=>undefined} onActive={setCalling}/>}
        voiceState={calling ? undefined : stt.state} voiceSupported={stt.supported} voiceUnsupportedReason={stt.unsupportedReason} voiceError={stt.errorMessage}
        onVoiceStart={()=>{window.dictations=(window.dictations??0)+1;stt.startListening()}} onVoiceStop={()=>stt.stopListening()} onVoiceCancel={()=>stt.cancelListening()}
        secondaryActions={{triggerRef: actionsTrigger, commandLauncherDisabled: false, commandLauncherShortcut: '', onOpenDelegation: noop, onOpenCommandLauncher: noop}}
        onInputChange={noop} onSend={noop} onCancel={noop} onClearInput={noop} selectAttachmentFiles={noop} onRemoveAttachment={noop} onClearAttachments={noop} onModelSelect={noop} onModelReset={noop} onModelClose={noop} onModelOpen={noop} onModelRuntimeOptionChange={noop} onApprovalModeChange={noop} onCommandSelect={noop} onCommandClose={noop} onHistoryUp={noop} onHistoryDown={noop} onShowStats={noop} updateFromInput={noop} closeAll={noop}/>
    </div>;
  }
  createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
    <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><DialogHistoryHostBoundary><App/></DialogHistoryHostBoundary></NavigationProvider></ConnectionsProvider>
  </QueryClientProvider>);
`;

async function mount(
  width: number,
  voiceCase: 'ready' | 'insecure' | 'no-playback' | 'denied',
  /** The addresses the Station reports; unanswered when omitted. */
  routes?: { kind: string; url: string }[],
  /** Device pixels per CSS pixel, for a close look at small marks. */
  deviceScaleFactor = 1,
) {
  const phone = width <= 768;
  const fixture = await scrollBrowserFixture(
    composer(width),
    [deviceSettingsStub, stubs],
    {
      viewport: { width, height: 844 },
      isMobile: phone,
      hasTouch: phone,
      deviceScaleFactor,
    },
    async (page) => {
      await page.addInitScript((value) => {
        (window as unknown as { voiceCase: string }).voiceCase = value;
      }, voiceCase);
      if (routes)
        await page.route('http://station.test/api/system/routes', (route) =>
          route.fulfill({ json: { environmentId: 'env-fixture', routes } }),
        );
    },
  );
  // The app's cascade order: index.css, then the chat styles that own the
  // popover panel and the menu rows.
  await fixture.page.addStyleTag({
    content: ['index.css', 'components/control-surfaces.css']
      .map((file) =>
        resolveCssImports(resolve(import.meta.dirname, '..', file)),
      )
      .join('\n'),
  });
  return fixture;
}

async function settle(page: Page) {
  await page.evaluate(async () => {
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    // Entrances are CSS animations (a sheet's rise), not only transitions: a
    // sheet measured mid-rise reads below the viewport. Only running, finite
    // ones are awaited (a spinner loops, a paused one never ends), and never
    // for longer than the longest entrance.
    const entrances = document
      .getAnimations()
      .filter(
        (animation) =>
          animation instanceof CSSTransition ||
          (animation.playState === 'running' &&
            Number.isFinite(
              animation.effect?.getComputedTiming().endTime ?? Infinity,
            )),
      )
      .map((animation) => animation.finished);
    await Promise.race([
      Promise.allSettled(entrances),
      new Promise((done) => setTimeout(done, 2000)),
    ]);
  });
}

async function eachTheme(
  page: Page,
  shot: (theme: string) => Promise<unknown>,
) {
  for (const theme of THEMES) {
    await page.evaluate(
      (value) => document.documentElement.setAttribute('data-theme', value),
      theme,
    );
    await settle(page);
    await shot(theme);
  }
}

async function box(page: Page, name: string | RegExp, role = 'button') {
  const found = await page
    .getByRole(role as 'button', { name, exact: typeof name === 'string' })
    .boundingBox();
  expect(found, String(name)).not.toBeNull();
  return found!;
}

const centre = (rect: { y: number; height: number }) =>
  rect.y + rect.height / 2;

const RECORDING = { filled: true, markShows: true };

/** Whether the recording microphone is a filled disc with a mark that shows. */
function recordingMark(page: Page) {
  return page.locator('.voice-orb--listening').evaluate((orb) => {
    const style = getComputedStyle(orb);
    const channels = (color: string) =>
      (color.match(/[\d.]+/g) ?? []).map(Number);
    const [, , , alpha = 1] = channels(style.backgroundColor);
    const fill = channels(style.backgroundColor).slice(0, 3);
    const mark = channels(style.color).slice(0, 3);
    return {
      filled: alpha === 1,
      // Far enough apart to read: the mark is white on the danger fill.
      markShows:
        fill.reduce((sum, v, i) => sum + Math.abs(v - mark[i]), 0) > 150,
    };
  });
}

test('a 390px composer shows one voice control whose menu tells Dictate from Talk', async () => {
  const { browser, page, errors } = await mount(390, 'ready');
  try {
    const voice = page.getByRole('button', { name: 'Voice', exact: true });
    await voice.waitFor();
    await settle(page);
    // One voice control on the row, not a word beside a microphone.
    expect(
      await page.getByRole('button', { name: 'Talk with Claude Code' }).count(),
    ).toBe(0);
    expect(await page.locator('.chat-controls-row .voice-orb').count()).toBe(1);

    const mic = await box(page, 'Voice');
    expect(mic.width).toBe(44);
    expect(mic.height).toBe(44);
    expect(mic.x).toBeGreaterThanOrEqual(0);
    expect(mic.x + mic.width).toBeLessThanOrEqual(390);
    // It sits on the same line as the controls on either side of it.
    const actions = await box(page, 'Composer actions');
    // The reply's Agent & model chip (the shared picker's trigger).
    const setup = (await page.locator('.agent-model-trigger').boundingBox())!;
    expect(Math.abs(centre(mic) - centre(actions))).toBeLessThanOrEqual(1);
    expect(Math.abs(centre(mic) - centre(setup))).toBeLessThanOrEqual(1);
    // No gap or overlap with the control that follows it.
    expect(Math.abs(setup.x - (mic.x + mic.width))).toBeLessThanOrEqual(1);
    const row = page.locator('.chat-controls-row');
    expect(
      await row.evaluate(
        (element) => element.scrollWidth > element.clientWidth,
      ),
    ).toBe(false);
    await eachTheme(page, (theme) =>
      page.locator('.chat-input').screenshot({
        path: `${OUT}/row-390-${theme}.png`,
      }),
    );

    await voice.tap();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await settle(page);
    const rows = await menu.getByRole('menuitem').evaluateAll((items) =>
      items.map((item) => {
        const words = item.querySelector('.voice-orb-menu__words')!;
        const [label, hint] = [...words.children].map((child) =>
          child.getBoundingClientRect(),
        );
        const glyph = item.querySelector('svg')!.getBoundingClientRect();
        const rect = item.getBoundingClientRect();
        return {
          text: [...words.children].map((child) => child.textContent),
          glyph: {
            path: item.querySelector('path')!.getAttribute('d'),
            size: glyph.width,
            left: glyph.left,
            right: glyph.right,
            centre: glyph.top + glyph.height / 2,
          },
          centre: rect.top + rect.height / 2,
          height: rect.height,
          left: rect.left,
          right: rect.right,
          labelLeft: label.left,
          hintLeft: hint.left,
          labelBottom: label.bottom,
          hintTop: hint.top,
          hintBottom: hint.bottom,
          bottom: rect.bottom,
        };
      }),
    );
    expect(rows.map((item) => item.text)).toEqual([
      [
        'Dictate',
        'Your words go into the message. An extension provides this service and decides where audio goes.',
      ],
      ['Talk with Claude Code', 'Speak, then hear the reply.'],
    ]);
    for (const item of rows) {
      expect(item.height).toBeGreaterThanOrEqual(44);
      expect(item.left).toBeGreaterThanOrEqual(0);
      expect(item.right).toBeLessThanOrEqual(390);
      // The description sits under its label, at the same left edge, inside
      // the row.
      expect(Math.abs(item.labelLeft - item.hintLeft)).toBeLessThanOrEqual(1);
      expect(item.hintTop).toBeGreaterThanOrEqual(item.labelBottom - 1);
      expect(item.hintBottom).toBeLessThanOrEqual(item.bottom);
    }
    expect(rows[0].labelLeft).toBe(rows[1].labelLeft);
    // Each row leads with its own glyph: a microphone, and a speaking
    // bubble. Different marks, one size, one column, centred on the row.
    expect(rows[0].glyph.path).not.toBe(rows[1].glyph.path);
    for (const item of rows) {
      expect(item.glyph.size).toBeGreaterThanOrEqual(18);
      expect(item.glyph.size).toBe(rows[0].glyph.size);
      expect(item.glyph.left).toBe(rows[0].glyph.left);
      expect(item.glyph.right).toBeLessThan(item.labelLeft);
      expect(Math.abs(item.glyph.centre - item.centre)).toBeLessThanOrEqual(1);
    }
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/menu-390-${theme}.png` }),
    );

    await menu.getByRole('menuitem', { name: 'Dictate' }).tap();
    await menu.waitFor({ state: 'detached' });
    expect(
      await page.evaluate(
        () => (window as unknown as { dictations?: number }).dictations,
      ),
    ).toBe(1);
    // While it records, the same control is the one-tap stop.
    await page.getByRole('button', { name: 'Dictate message' }).tap();

    await voice.tap();
    await page.getByRole('menuitem', { name: 'Talk with Claude Code' }).tap();
    const call = page.getByRole('dialog', { name: 'Voice with Claude Code' });
    await call.waitFor();
    await settle(page);
    expect(
      await call.getByRole('button', { name: 'Start call' }).isEnabled(),
    ).toBe(true);
    expect(await call.getByRole('alert').count()).toBe(0);
    // The consent line and the settings link start where the sentences do.
    const lefts = await call.evaluate((panel) => {
      const left = (selector: string) =>
        panel.querySelector(selector)!.getBoundingClientRect().left;
      return {
        sentence: left('p'),
        consent: left('label .cb__box'),
        settings: left('a'),
      };
    });
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/call-ready-390-${theme}.png` }),
    );
    expect(Math.abs(lefts.consent - lefts.sentence)).toBeLessThanOrEqual(1);
    expect(Math.abs(lefts.settings - lefts.sentence)).toBeLessThanOrEqual(1);
    // The consent line is the shared checkbox at a phone's target height.
    expect(
      (await call.locator('label').boundingBox())!.height,
    ).toBeGreaterThanOrEqual(44);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

const NEEDS_HTTPS =
  'Microphone input needs a secure connection. Open Station over HTTPS.';

test('over plain HTTP at 390px, one dimmed microphone says Station needs HTTPS', async () => {
  const { browser, page, errors } = await mount(390, 'insecure');
  try {
    // The premise: this page is what a phone gets from http://<station>.
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    const mic = page.getByRole('button', { name: 'Microphone unavailable' });
    await mic.waitFor();
    await settle(page);
    // Neither a Talk that cannot start nor a menu of two dead rows.
    expect(
      await page.getByRole('button', { name: 'Talk with Claude Code' }).count(),
    ).toBe(0);
    expect(
      await page.getByRole('button', { name: 'Voice', exact: true }).count(),
    ).toBe(0);
    expect(await mic.getAttribute('aria-disabled')).toBe('true');
    expect(await mic.getAttribute('title')).toBe(NEEDS_HTTPS);
    const rect = (await mic.boundingBox())!;
    expect(rect.width).toBe(44);
    expect(rect.height).toBe(44);
    await eachTheme(page, (theme) =>
      page.locator('.chat-input').screenshot({
        path: `${OUT}/row-needs-390-${theme}.png`,
      }),
    );
    // It stays focusable, and activating it gives the one sentence.
    await mic.press('Enter');
    const reason = page.getByRole('dialog', { name: 'Microphone unavailable' });
    await reason.waitFor();
    await settle(page);
    expect(await reason.getByText(NEEDS_HTTPS).count()).toBe(1);
    // This Station's routes could not be read: no link that leads nowhere.
    expect(await reason.getByRole('link').count()).toBe(0);
    expect(await page.getByRole('menu').count()).toBe(0);
    // Once the sheet has finished rising it sits inside the screen.
    await expect
      .poll(async () => {
        const rect = (await reason.boundingBox())!;
        return rect.y + rect.height;
      })
      .toBeLessThanOrEqual(844);
    const sheet = (await reason.boundingBox())!;
    expect(sheet.x).toBeGreaterThanOrEqual(0);
    expect(sheet.x + sheet.width).toBeLessThanOrEqual(390);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/reason-390-${theme}.png` }),
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

const REPORTED = [
  { kind: 'lan', url: 'http://192.168.50.16:3774' },
  { kind: 'tailscale-https', url: 'https://kontour.example.ts.net' },
];

test('over plain HTTP at 390px with an HTTPS address reported, the microphone offers the way there', async () => {
  const { browser, page, errors } = await mount(390, 'insecure', REPORTED);
  try {
    const mic = page.getByRole('button', { name: 'Microphone unavailable' });
    await mic.waitFor();
    // Somewhere in the app, so the link has a place to keep.
    await page.evaluate(() =>
      window.history.pushState({}, '', '/projects/demo?chat=conv-1'),
    );
    await mic.press('Enter');
    const reason = page.getByRole('dialog', { name: 'Microphone unavailable' });
    const open = reason.getByRole('link', { name: 'Open over HTTPS' });
    await open.waitFor();
    await settle(page);
    expect(await open.getAttribute('href')).toBe(
      'https://kontour.example.ts.net/projects/demo?chat=conv-1',
    );
    expect(
      await reason
        .getByText(
          'The microphone needs HTTPS. This Station has an HTTPS address, where you sign in again.',
        )
        .count(),
    ).toBe(1);
    await expect
      .poll(async () => {
        const rect = (await reason.boundingBox())!;
        return rect.y + rect.height;
      })
      .toBeLessThanOrEqual(844);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/recovery-open-390-${theme}.png` }),
    );
    // One action, a whole target, inside the sheet.
    expect(await reason.getByRole('link').count()).toBe(1);
    const action = (await open.boundingBox())!;
    expect(action.height).toBeGreaterThanOrEqual(44);
    expect(action.x).toBeGreaterThanOrEqual(0);
    expect(action.x + action.width).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('over plain HTTP at 1440px with an HTTPS address reported, Talk offers the same way there', async () => {
  const { browser, page, errors } = await mount(1440, 'insecure', REPORTED);
  try {
    await page.getByRole('button', { name: 'Talk with Claude Code' }).click();
    const call = page.getByRole('dialog', { name: 'Voice with Claude Code' });
    const open = call.getByRole('link', { name: 'Open over HTTPS' });
    await open.waitFor();
    await settle(page);
    expect(await open.getAttribute('href')).toBe(
      'https://kontour.example.ts.net/',
    );
    expect(await call.getByRole('link').count()).toBe(1);
    await eachTheme(page, async (theme) => {
      const sheet = (await call.boundingBox())!;
      await page.screenshot({
        path: `${OUT}/call-recovery-1440-${theme}.png`,
        clip: {
          x: sheet.x - 16,
          y: sheet.y - 16,
          width: sheet.width + 32,
          height: sheet.height + 32,
        },
      });
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('at 390px a call that cannot play replies says so on its row and in its sheet', async () => {
  const { browser, page, errors } = await mount(390, 'no-playback');
  try {
    const needs = 'Browser voice cannot play replies in this browser.';
    const voice = page.getByRole('button', { name: 'Voice', exact: true });
    await voice.waitFor();
    await voice.tap();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await settle(page);
    // Dictation needs no playback, so only the call's row carries the need.
    const dictate = menu.getByRole('menuitem', { name: 'Dictate' });
    expect(await dictate.isEnabled()).toBe(true);
    const talk = menu.getByRole('menuitem', { name: 'Talk with Claude Code' });
    expect(await talk.textContent()).toContain(needs);
    const row = (await talk.boundingBox())!;
    expect(row.height).toBeGreaterThanOrEqual(44);
    expect(row.x + row.width).toBeLessThanOrEqual(390);
    // The reason wraps inside its row instead of running off it.
    expect(
      await talk.evaluate((item) => item.scrollWidth > item.clientWidth),
    ).toBe(false);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/menu-needs-390-${theme}.png` }),
    );

    await talk.tap();
    const call = page.getByRole('dialog', { name: 'Voice with Claude Code' });
    await call.waitFor();
    await settle(page);
    const failure = call.getByRole('alert');
    expect(await failure.textContent()).toContain("Talk can't start");
    expect(await failure.textContent()).toContain(needs);
    expect(
      await call.getByRole('button', { name: 'Start call' }).isDisabled(),
    ).toBe(true);
    // One recovery action, at a phone's target size, and no consent step for
    // a call that cannot start.
    const settings = call.getByRole('link', { name: 'Voice settings' });
    expect(await settings.count()).toBe(1);
    expect((await settings.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await call.getByRole('checkbox').count()).toBe(0);
    const sheet = (await call.boundingBox())!;
    const alert = (await failure.boundingBox())!;
    expect(alert.x).toBeGreaterThanOrEqual(sheet.x);
    expect(alert.x + alert.width).toBeLessThanOrEqual(sheet.x + sheet.width);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(844);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/call-needs-390-${theme}.png` }),
    );
    // The failure row shares the sheet's edges: its mark under the agent's,
    // its link ending where Cancel does.
    const edges = await call.evaluate((panel) => {
      const rect = (selector: string) =>
        panel.querySelector(selector)!.getBoundingClientRect();
      return {
        agent: rect('.chat-voice-call__identity').left,
        mark: rect('.empty__icon').left,
        cancel: rect('.chat-voice-call__row > button').right,
        link: rect('.empty__action a').right,
      };
    });
    expect(Math.abs(edges.mark - edges.agent)).toBeLessThanOrEqual(1);
    expect(Math.abs(edges.link - edges.cancel)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('over plain HTTP at 1440px, Talk opens to the HTTPS sentence instead of a dead Start call', async () => {
  const { browser, page, errors } = await mount(1440, 'insecure');
  try {
    await page.getByRole('button', { name: 'Talk with Claude Code' }).click();
    const call = page.getByRole('dialog', { name: 'Voice with Claude Code' });
    await call.waitFor();
    const failure = call.getByRole('alert');
    expect(await failure.textContent()).toContain("Talk can't start");
    expect(await failure.textContent()).toContain(NEEDS_HTTPS);
    expect(
      await call.getByRole('button', { name: 'Start call' }).isDisabled(),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a 1440px composer keeps Talk beside a microphone that dictates in one click', async () => {
  const { browser, page, errors } = await mount(1440, 'ready', undefined, 3);
  try {
    const talk = page.getByRole('button', { name: 'Talk with Claude Code' });
    await talk.waitFor();
    await settle(page);
    expect(
      await page.getByRole('button', { name: 'Voice', exact: true }).count(),
    ).toBe(0);
    expect(await talk.getAttribute('title')).toBe(
      'Speak with Claude Code and hear replies',
    );
    const mic = page.getByRole('button', { name: 'Dictate message' });
    await eachTheme(page, async (theme) => {
      await page.locator('.chat-input').screenshot({
        path: `${OUT}/row-1440-${theme}.png`,
      });
      // The two voice tools up close, as a pointer meets them.
      const first = (await talk.boundingBox())!;
      const second = (await mic.boundingBox())!;
      await page.screenshot({
        path: `${OUT}/talk-beside-mic-1440-${theme}.png`,
        clip: {
          x: first.x - 52,
          y: first.y - 8,
          width: second.x + second.width - first.x + 104,
          height: first.height + 16,
        },
      });
      // At rest both glyphs draw in the same muted ink, in each theme.
      const inks = await page.evaluate(() =>
        ['Talk with Claude Code', 'Dictate message'].map(
          (name) =>
            getComputedStyle(
              document.querySelector(
                `.chat-controls-row [aria-label="${name}"] svg`,
              )!,
            ).color,
        ),
      );
      expect(inks[0], theme).toBe(inks[1]);
    });
    expect(
      Math.abs(
        centre((await talk.boundingBox())!) -
          centre((await mic.boundingBox())!),
      ),
    ).toBeLessThanOrEqual(1);
    // Talk is an icon like the tools beside it: a square target, its own
    // glyph at the microphone's size and ink, and no words to read past.
    const tools = await page.evaluate(() => {
      const tool = (name: string) => {
        const button = document.querySelector<HTMLElement>(
          `.chat-controls-row [aria-label="${name}"]`,
        )!;
        const glyph = button.querySelector('svg')!.getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        return {
          text: button.textContent,
          width: rect.width,
          height: rect.height,
          glyph: glyph.width,
          path: button.querySelector('path')!.getAttribute('d'),
          fill: getComputedStyle(button).backgroundColor,
        };
      };
      return {
        talk: tool('Talk with Claude Code'),
        mic: tool('Dictate message'),
      };
    });
    expect(tools.talk.text).toBe('');
    expect(tools.talk.width).toBe(44);
    expect(tools.talk.height).toBe(44);
    expect(tools.talk.glyph).toBeGreaterThanOrEqual(16);
    expect(tools.talk.glyph).toBeLessThanOrEqual(20);
    expect(tools.talk.glyph).toBe(tools.mic.glyph);
    expect(tools.talk.path).not.toBe(tools.mic.path);
    expect(tools.talk.fill).toBe(tools.mic.fill);
    const capsule = page.locator('.chat-input__capsule');
    const resting = (await capsule.boundingBox())!;
    await mic.click();
    expect(
      await page.evaluate(
        () => (window as unknown as { dictations?: number }).dictations,
      ),
    ).toBe(1);
    expect(await page.getByRole('menu').count()).toBe(0);
    await settle(page);
    await eachTheme(page, (theme) =>
      page.locator('.chat-input').screenshot({
        path: `${OUT}/row-dictating-1440-${theme}.png`,
      }),
    );
    // Recording changes the microphone, not the composer around it.
    expect(await capsule.boundingBox()).toEqual(resting);
    expect(await recordingMark(page)).toEqual(RECORDING);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('dictating at 390px fills the microphone and keeps the composer where it was', async () => {
  const { browser, page, errors } = await mount(390, 'ready');
  try {
    const capsule = page.locator('.chat-input__capsule');
    const voice = page.getByRole('button', { name: 'Voice', exact: true });
    await voice.waitFor();
    await settle(page);
    const resting = (await capsule.boundingBox())!;
    const pressed = await box(page, 'Voice');
    await voice.tap();
    await page.getByRole('menuitem', { name: 'Dictate' }).tap();
    const mic = page.getByRole('button', { name: 'Dictate message' });
    await mic.waitFor();
    await settle(page);
    await eachTheme(page, async (theme) => {
      await page.locator('.chat-input').screenshot({
        path: `${OUT}/row-dictating-390-${theme}.png`,
      });
      // A filled disc under a mark that shows on it, in each theme.
      expect(await recordingMark(page), theme).toEqual(RECORDING);
    });
    // The draft does not move, and neither does the microphone: a second
    // press where the first one landed stops the recording. Discard comes
    // before it, whole and apart, and the row still fits.
    expect(await capsule.boundingBox()).toEqual(resting);
    const orb = (await mic.boundingBox())!;
    expect(orb).toEqual(pressed);
    const discard = await box(page, 'Discard recording');
    expect(discard.x + discard.width).toBeLessThanOrEqual(orb.x);
    expect(discard.width).toBe(44);
    expect(discard.height).toBe(44);
    expect(
      await page
        .locator('.chat-controls-row')
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(false);
    expect(orb.width).toBe(44);
    expect(orb.height).toBe(44);
    expect(await mic.getAttribute('title')).toBe('Stop dictating');
    await page.getByRole('button', { name: 'Discard recording' }).tap();
    await voice.waitFor();
    expect(await capsule.boundingBox()).toEqual(resting);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a call at 390px keeps its controls whole when minimized over the composer', async () => {
  const { browser, page, errors } = await mount(390, 'ready');
  try {
    await page.evaluate(() => {
      (window as unknown as { voiceWords: string }).voiceWords =
        'Summarize what changed in the release notes and list anything that needs my review before Friday.';
    });
    const row = page.locator('.chat-controls-row');
    const voice = page.getByRole('button', { name: 'Voice', exact: true });
    await voice.waitFor();
    await voice.tap();
    await page.getByRole('menuitem', { name: 'Talk with Claude Code' }).tap();
    const call = page.getByRole('dialog', { name: 'Voice with Claude Code' });
    await call.getByRole('button', { name: 'Start call' }).tap();
    await call.getByText('Listening').waitFor();
    await settle(page);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/call-listening-390-${theme}.png` }),
    );
    for (const name of ['Done speaking', 'Mute', 'End call']) {
      const control = (await call.getByRole('button', { name }).boundingBox())!;
      expect(control.height, name).toBeGreaterThanOrEqual(44);
      expect(control.width, name).toBeGreaterThanOrEqual(44);
    }

    await call.getByRole('button', { name: 'Minimize' }).tap();
    const strip = page.getByRole('region', { name: 'Voice with Claude Code' });
    await strip.waitFor();
    await settle(page);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/call-minimized-390-${theme}.png` }),
    );
    await strip.getByRole('button', { name: 'Mute' }).tap();
    await strip.getByText('Muted').waitFor();
    await settle(page);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/call-muted-390-${theme}.png` }),
    );
    // The strip floats over the page, not inside the composer: the
    // composer's button reset must not reach its controls, and it holds no
    // place in the composer row.
    expect(
      await strip.evaluate((element) => element.closest('.chat-input')),
    ).toBeNull();
    expect(
      await row.evaluate(
        (element) =>
          [...element.children].filter(
            (child) =>
              child.getBoundingClientRect().width > 0 &&
              !child.querySelector('button, textarea') &&
              !child.matches('button'),
          ).length,
      ),
    ).toBe(0);
    const resume = strip.getByRole('button', { name: 'Resume' });
    const words = await resume.evaluate((button) => {
      const style = getComputedStyle(button);
      return {
        padding: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
        clipped: button.scrollWidth > button.clientWidth,
      };
    });
    expect(words.padding).toBeGreaterThanOrEqual(16);
    expect(words.clipped).toBe(false);
    for (const name of ['Resume', 'Expand', 'End call']) {
      const control = (await strip
        .getByRole('button', { name })
        .boundingBox())!;
      expect(control.height, name).toBeGreaterThanOrEqual(44);
      expect(control.width, name).toBeGreaterThanOrEqual(44);
      expect(control.x + control.width, name).toBeLessThanOrEqual(390);
    }

    await strip.getByRole('button', { name: 'Resume' }).tap();
    await strip.getByRole('button', { name: 'Expand' }).tap();
    await call.getByRole('button', { name: 'Done speaking' }).tap();
    await call.getByRole('button', { name: 'Send message' }).waitFor();
    await settle(page);
    await eachTheme(page, (theme) =>
      page.screenshot({ path: `${OUT}/call-review-390-${theme}.png` }),
    );
    const sheet = (await call.boundingBox())!;
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(844);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

/** The composer's controls a call's card or strip lies over, by name. */
function coveredControls(page: Page, selector: string) {
  return page.evaluate((cardSelector) => {
    const card = document.querySelector(cardSelector)!.getBoundingClientRect();
    const composer = document.querySelector('[data-surface="composer"]')!;
    return [...composer.querySelectorAll('button, textarea')].flatMap(
      (control) => {
        const box = control.getBoundingClientRect();
        return box.width > 0 &&
          box.left < card.right &&
          box.right > card.left &&
          box.top < card.bottom &&
          box.bottom > card.top
          ? [control.getAttribute('aria-label') ?? control.tagName]
          : [];
      },
    );
  }, selector);
}

test.each([1440, 1024])(
  'a call at %ipx stands clear of the composer’s controls, before it starts, once started and minimized',
  async (width) => {
    const { browser, page, errors } = await mount(width, 'ready');
    try {
      const talk = page.getByRole('button', { name: 'Talk with Claude Code' });
      await talk.waitFor();
      await talk.click();
      const call = page.getByRole('dialog', { name: 'Voice with Claude Code' });
      await call.getByRole('button', { name: 'Start call' }).waitFor();
      await settle(page);
      // The fixture's composer holds the controls a card could cover.
      const field = (await page
        .locator('[data-surface="composer"] textarea')
        .boundingBox())!;
      expect(field.width).toBeGreaterThan(0);
      const card = '.chat-voice-call:not(.chat-voice-call--compact)';
      expect(await coveredControls(page, card), 'before the call').toEqual([]);
      await page.screenshot({ path: `${OUT}/call-card-${width}.png` });

      await call.getByRole('button', { name: 'Start call' }).click();
      await call.getByText('Listening').waitFor();
      await settle(page);
      expect(await coveredControls(page, card), 'started').toEqual([]);
      await page.screenshot({ path: `${OUT}/call-started-${width}.png` });

      await call.getByRole('button', { name: 'Minimize' }).click();
      const strip = page.getByRole('region', {
        name: 'Voice with Claude Code',
      });
      await strip.waitFor();
      await settle(page);
      expect(
        await coveredControls(page, '.chat-voice-call--compact'),
        'minimized',
      ).toEqual([]);
      await page.screenshot({ path: `${OUT}/call-minimized-${width}.png` });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('a refused microphone at 390px says why beside the draft until the next attempt', async () => {
  const { browser, page, errors } = await mount(390, 'denied');
  try {
    const voice = page.getByRole('button', { name: 'Voice', exact: true });
    await voice.waitFor();
    await voice.tap();
    await page.getByRole('menuitem', { name: 'Dictate' }).tap();
    const refusal = page.getByRole('alert');
    await refusal.waitFor();
    await settle(page);
    await eachTheme(page, (theme) =>
      page.screenshot({
        path: `${OUT}/dictation-refused-390-${theme}.png`,
        clip: { x: 0, y: 644, width: 390, height: 200 },
      }),
    );
    expect(await refusal.textContent()).toBe(
      'Microphone permission was denied. Allow microphone access and try again.',
    );
    const rect = (await refusal.boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(390);
    expect(rect.y + rect.height).toBeLessThanOrEqual(844);
    expect(
      await refusal.evaluate(
        (element) =>
          element.scrollWidth > element.clientWidth ||
          element.scrollHeight > element.clientHeight,
      ),
    ).toBe(false);
    // The microphone is still a whole target, and trying again clears it.
    const mic = (await voice.boundingBox())!;
    expect(mic.width).toBe(44);
    expect(mic.height).toBe(44);
    expect(mic.x + mic.width).toBeLessThanOrEqual(390);
    await voice.tap();
    await page.getByRole('menuitem', { name: 'Dictate' }).tap();
    await page.getByRole('button', { name: 'Dictate message' }).waitFor();
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
