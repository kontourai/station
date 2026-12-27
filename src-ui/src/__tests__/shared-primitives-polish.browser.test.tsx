/**
 * The shared primitives a phone chat is drawn from, in Chromium with the
 * production components and stylesheets: the dialog header, the sheets of menu
 * rows, the disclosure toggle, toasts, the review selection bar, transcript
 * notices and the Flow run marker. Each is measured at 390px on a touch screen
 * and at 1440px with a mouse, in both themes.
 *
 * Screenshots land in `.kontourai/shared-polish/<POLISH_STAGE>` (gitignored).
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { waitForPickerPaint } from './approval-picker-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const OUT = resolve(
  `.kontourai/shared-polish/${process.env.POLISH_STAGE ?? 'after'}`,
);
mkdirSync(OUT, { recursive: true });

const LONG_TITLE =
  'Can you help me clean up my station chat inbox.. any outstanding work can be resumed';
const RUN_ID = '3f2c9d1e-7a4b-4c6d-9e8f-0a1b2c3d4e5f';

const fixture = `
import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {KeyboardShortcutsProvider} from './src-ui/src/contexts/KeyboardShortcutsContext';
import {ToastProvider, toastStore} from './src-ui/src/contexts/ToastContext';
import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
import {Dialog} from './src-ui/src/components/Dialog';
import {Button} from './src-ui/src/components/Button';
import {DisclosureToggle} from './src-ui/src/components/DisclosureToggle';
import {ActionOverflowMenu} from './src-ui/src/components/ActionOverflowMenu';
import {ComposerActionsMenu} from './src-ui/src/components/chat-dock/ComposerActionsMenu';
import {EphemeralMessage} from './src-ui/src/components/chat/EphemeralMessage';
import {FlowRunAttachedMarker} from './src-ui/src/components/flow/FlowRunAttachedMarker';
import {TranscriptMarker} from './src-ui/src/components/chat/TranscriptMarker';
import {ReviewDocumentView} from './src-ui/src/views/task-workspace/review/ReviewDocumentView';
import {TaskReviewLayout} from './src-ui/src/views/task-workspace/review/TaskReviewLayout';
import {plan, text} from './src-ui/src/views/task-workspace/review/__tests__/review-fixtures';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {AccountPreferencesContext} from './src-ui/src/contexts/AccountPreferencesContext';
import {ComposerModeSheet} from './src-ui/src/components/badges/ComposerModeSheet';
import ChatAutopilot from './src-ui/src/components/conversation/ChatAutopilot';
import './src-ui/src/views/TaskWorkspaceView.css';
import './src-ui/src/components/control-surfaces.css';
import './src-ui/src/components/chat/chat.css';
const noop = () => {};
// One array for every render, as the review tab passes its thread list.
const NO_THREADS = [];

function Toggle({row}) {
  const [open, setOpen] = useState(false);
  return <div style={{padding: 24, width: 240}}>
    <DisclosureToggle expanded={open} onToggle={() => setOpen(!open)} className={row ? 'menu-row' : undefined}>Snoozed · 3</DisclosureToggle>
  </div>;
}
function Composer() {
  const ref = useRef(null);
  return <div style={{position:'fixed', bottom: 12, left: 12}}>
    <ComposerActionsMenu triggerRef={ref} commandLauncherDisabled={false} commandLauncherShortcut=""
      onOpenDelegation={noop} onOpenCommandLauncher={noop} onOpenTerminal={noop} onOpenCodingLayout={noop}
      onOpenHandoff={noop} onOpenContextReset={noop} onStartMention={noop}
      attachAction={{onSelect: noop}} onOpenSavedDrafts={noop} onClearMessage={noop} />
  </div>;
}
function Overflow({title}) {
  return <div style={{position:'fixed', top: 12, right: 12}}>
    <ActionOverflowMenu label="More" presentation="sheet" sheetTitle={title} actions={[
      {key:'details', label:'Details', onSelect:noop},
      {key:'rename', label:'Rename', onSelect:noop},
      {key:'close', label:'Close chat', separatorBefore:true, onSelect:noop},
    ]} />
  </div>;
}
function Toasts({kind}) {
  useEffect(() => {
    const id = kind === 'turn'
      ? toastStore.showTurnActivity({sessionId:'chat-background', message:'Codex finished',
          conversationTitle:'Queued message', detail:'Renamed loginUser to signIn across the module and its tests.',
          failed:false, onNavigate:noop})
      : kind === 'plain'
        ? toastStore.show('Copied to clipboard', undefined, 60000)
        : toastStore.show('Marked done', undefined, 60000, [{label:'Open', onClick:noop}]);
    // Held open, as a reader holding it would.
    toastStore.pause(id, 'focus', true);
    return () => toastStore.dismiss(id);
  }, [kind]);
  return <NotificationContainer/>;
}
function Notices() {
  return <div className="chat-messages" style={{display:'flex', flexDirection:'column', padding: 12}}>
    <EphemeralMessage idx={0} fontSize={14} isRemoving={false} onDismiss={noop}
      msg={{id:'plain', content:'Station could not start a new chat.'}} />
    <EphemeralMessage idx={1} fontSize={14} isRemoving={false} onDismiss={noop} onAction={noop}
      msg={{id:'action', content:'The message was not sent. Retry when the connection returns.', action:{label:'Retry', handler:noop}}} />
    <EphemeralMessage idx={2} fontSize={14} isRemoving={false} onDismiss={noop} onAction={noop}
      msg={{id:'confirm', content:'One queued message is waiting.', action:{label:'Discard…', handler:noop, confirm:'unconfirmed-discard'}}} />
  </div>;
}
function Markers() {
  return <div className="chat-messages" style={{display:'flex', flexDirection:'column', padding: 12}}>
    <TranscriptMarker label="Context compacted" />
    <FlowRunAttachedMarker binding={{runId:${JSON.stringify(RUN_ID)}, definitionId:'release-checks', resumed:true, currentStep:'plan',
      freshness:{lastEvaluatedAt:null, blockedReason:'ungated-step', gateOutcomeCount:0, evidenceCount:0}}} />
    <FlowRunAttachedMarker binding={{runId:'session-thread-1', definitionId:'station-delivery', resumed:false}} />
    <FlowRunAttachedMarker binding={{runId:'run-2', definitionId:'release-checks', resumed:false, currentStep:'verify',
      freshness:{lastEvaluatedAt:null, gateOutcomeCount:2, evidenceCount:3}}} />
  </div>;
}
// The approval picker and the Autopilot menu read the Station through React
// Query. Their answers are in the cache, so neither asks the fixture's server.
const authority = {apiBase: 'http://station.test/api', authorityKey: 'fixture'};
const client = new QueryClient({defaultOptions: {queries: {retry: false, staleTime: Infinity, refetchOnMount: false}}});
client.setQueryData(['feature-previews', 'default'], [{id: 'autopilot-mode', enabled: true}]);
client.setQueryData(['autopilot-posture', authority.apiBase, authority.authorityKey, 'chat-1'], {success: true, data: {active: false}});
const account = {status: 'account', saving: false, retrying: false, waitingForConnection: false, error: false, conflict: false, save() {}, retry() {}};
function Picker() {
  const trigger = useRef(null);
  const [seconds, onPick] = useState();
  return <div style={{position:'fixed', left: 16, bottom: 16}}>
    <button ref={trigger} type="button">Approval</button>
    <ComposerModeSheet triggerRef={trigger} effectiveMode="ask" engineConnectionId="codex"
      onClose={noop} onSelect={noop} sourceNote="From adapter default" isNewSession draftAutopilot={{seconds, onPick}} />
  </div>;
}
function Stationed({children}) {
  return <QueryClientProvider client={client}><DialogHistoryHostBoundary>
    <AccountPreferencesContext.Provider value={account}>{children}</AccountPreferencesContext.Provider>
  </DialogHistoryHostBoundary></QueryClientProvider>;
}
function Case({name, arg}) {
  if (name === 'picker') return <Stationed><Picker/></Stationed>;
  if (name === 'autopilot') return <Stationed><div style={{position:'fixed', right: 16, bottom: 16}}>
    <ChatAutopilot authority={authority} targetId="chat-1" rootId="chat-1" /></div></Stationed>;
  if (name === 'dialog') return <Dialog open title={arg.title} subtitle={arg.subtitle} eyebrow={arg.eyebrow}
    closeLabel="Close" onClose={noop} size="sm">
    <p className="station-dialog__message">Microphone input needs a secure connection. Open Station over HTTPS.</p></Dialog>;
  if (name === 'toggle') return <Toggle row={arg.row}/>;
  if (name === 'composer') return <Composer/>;
  if (name === 'overflow') return <Overflow title={arg.title}/>;
  if (name === 'toast') return <Toasts kind={arg.kind}/>;
  if (name === 'review') return <TaskReviewLayout items={null} comments={null} content={
    <ReviewDocumentView draftScope="station-1:account-1:task-1"
      artifact={plan} text={text} title="Plan" threads={NO_THREADS} onCreateThread={noop} />} />;
  if (name === 'notices') return <Notices/>;
  if (name === 'markers') return <Markers/>;
  return null;
}
const root = createRoot(document.getElementById('root'));
window.show = (name, arg = {}) => flushSync(() => root.render(
  <KeyboardShortcutsProvider><NavigationProvider><ToastProvider>
    <Case key={name + JSON.stringify(arg)} name={name} arg={arg}/>
  </ToastProvider></NavigationProvider></KeyboardShortcutsProvider>));
`;

declare global {
  interface Window {
    show(name: string, arg?: Record<string, unknown>): void;
  }
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  /** Vertical centre of the box. */
  middle: number;
  /** The left edge of the element's content box. */
  contentLeft: number;
  /** Where the element's first run of text starts and its line's centre. */
  textLeft: number;
  textMiddle: number;
  fontSize: number;
  background: string;
  color: string;
}

const THEMES = ['dark', 'light'] as const;
const DEVICES = [
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'desktop', width: 1440, height: 900, touch: false },
] as const;

/** Relative luminance contrast of two `rgb()` colours. */
function contrast(first: string, second: string) {
  const luminance = (value: string) => {
    const [red, green, blue] = (value.match(/[\d.]+/g) ?? [])
      .slice(0, 3)
      .map((channel) => {
        const unit = Number(channel) / 255;
        return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort(
    (a, b) => b - a,
  );
  return (light! + 0.05) / (dark! + 0.05);
}

describe.each(DEVICES)('shared primitives on a $name', (device) => {
  let browser: Browser;
  let page: Page;
  let errors: string[];
  const close = '.responsive-dialog-close';

  beforeAll(async () => {
    ({ browser, page, errors } = await scrollBrowserFixture(fixture, [], {
      viewport: { width: device.width, height: device.height },
      hasTouch: device.touch,
      isMobile: device.touch,
    }));
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
  }, 120_000);

  afterAll(async () => {
    expect(errors).toEqual([]);
    await browser.close();
  });

  const show = async (name: string, arg: Record<string, unknown> = {}) => {
    await page.evaluate(
      ([shown, given]) =>
        window.show(shown as string, given as Record<string, unknown>),
      [name, arg] as const,
    );
    await page.evaluate(() => document.fonts.ready);
    await waitForPickerPaint(page);
  };

  const theme = (value: string) =>
    page.evaluate(
      (name) => document.documentElement.setAttribute('data-theme', name),
      value,
    );

  const box = (selector: string, index = 0): Promise<Box> =>
    page.evaluate(
      ([query, nth]) => {
        const element = document.querySelectorAll(query as string)[
          nth as number
        ];
        if (!element) throw new Error(`nothing matches ${query}`);
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let line: DOMRect | undefined;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          line = range.getClientRects()[0];
          break;
        }
        return {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
          middle: (rect.top + rect.bottom) / 2,
          contentLeft: rect.left + parseFloat(style.paddingLeft),
          textLeft: line?.left ?? Number.NaN,
          textMiddle: line ? (line.top + line.bottom) / 2 : Number.NaN,
          fontSize: parseFloat(style.fontSize),
          background: style.backgroundColor,
          color: style.color,
        };
      },
      [selector, index] as const,
    );

  const shot = (name: string, clip?: Parameters<Page['screenshot']>[0]) =>
    page.screenshot({ path: `${OUT}/${name}.png`, ...clip });

  test('a dialog title and its close button share one centre line', async () => {
    for (const mode of THEMES) {
      await theme(mode);
      const where = `${device.width} ${mode}`;
      for (const [key, title] of [
        ['one', 'Microphone unavailable'],
        ['two', LONG_TITLE],
        ['token', `Revoke token “${'scheduledprojectreporting'.repeat(4)}”?`],
      ] as const) {
        await show('dialog', { title });
        await shot(`dialog-${key}-${device.width}-${mode}`);
        const header = await box('.station-dialog__header');
        const heading = await box('.station-dialog__title');
        const button = await box(`.station-dialog__header ${close}`);
        const overflow = await page
          .getByRole('heading', { name: title, exact: true })
          .evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow, `${key} title ${where}`).toBeLessThanOrEqual(1);
        expect(heading.right, where).toBeLessThan(button.left);
        if (key === 'two')
          expect(heading.height, where).toBeGreaterThan(heading.fontSize * 2);
        expect(
          Math.abs(heading.middle - button.middle),
          `${key}-line title ${where}`,
        ).toBeLessThanOrEqual(0.5);
        // The same room over the title as under it, and beside it as beside
        // the button.
        expect(
          Math.abs(heading.top - header.top - (header.bottom - heading.bottom)),
          `${key}-line title insets ${where}`,
        ).toBeLessThanOrEqual(1.5);
        expect(
          Math.abs(heading.left - header.left - (header.right - button.right)),
          `${key}-line side insets ${where}`,
        ).toBeLessThanOrEqual(0.5);
      }

      // Over a subtitle the button stays at the top of the stack and the
      // title's line comes down to its centre.
      await show('dialog', {
        title: 'Chat settings',
        subtitle: 'For this chat',
      });
      await shot(`dialog-subtitle-${device.width}-${mode}`);
      const stacked = await box('.station-dialog__title');
      const stackedClose = await box(`.station-dialog__header ${close}`);
      const subtitle = await box('.station-dialog__subtitle');
      expect(
        Math.abs(stacked.middle - stackedClose.middle),
        `title over a subtitle ${where}`,
      ).toBeLessThanOrEqual(0.5);
      expect(subtitle.top, where).toBeGreaterThanOrEqual(stacked.bottom);

      await show('dialog', { title: 'New project', eyebrow: 'Project setup' });
      await shot(`dialog-eyebrow-${device.width}-${mode}`);
      const eyebrow = await box('.station-dialog__eyebrow');
      const eyebrowClose = await box(`.station-dialog__header ${close}`);
      expect(
        Math.abs(eyebrow.textMiddle - eyebrowClose.middle),
        `eyebrow ${where}`,
      ).toBeLessThanOrEqual(1);
    }
  });

  test('every phone sheet of menu rows shares one row size, one title size and one left edge', async () => {
    // Each sheet as its owner opens it, and the selectors of its panel and of
    // a row in it.
    const sheets = [
      {
        key: 'composer-menu',
        show: 'composer',
        opener: 'Composer actions',
        name: 'Composer actions',
        panel: '.composer-actions-menu__panel',
        row: '.composer-actions-menu__item',
      },
      {
        key: 'chat-menu',
        show: 'overflow',
        opener: 'More',
        name: 'More',
        panel: '.action-overflow__sheet',
        row: '.action-overflow__sheet-rows .menu-row',
      },
      {
        key: 'approval-picker',
        show: 'picker',
        opener: undefined,
        name: 'Approval mode',
        panel: '.composer-mode-sheet',
        row: '.composer-mode-sheet__option',
      },
      {
        key: 'autopilot-menu',
        show: 'autopilot',
        opener: 'Autopilot off',
        name: 'Autopilot',
        panel: '.autopilot-menu',
        row: '.composer-actions-menu__item',
      },
    ] as const;
    for (const mode of THEMES) {
      await theme(mode);
      const where = `${device.width} ${mode}`;
      const seen: {
        key: string;
        title: number;
        row: number;
        titleInset: number;
        rowInset: number;
        rowHeight: number;
      }[] = [];
      for (const sheet of sheets) {
        // The chat menu is a sheet on a phone only; a mouse gets its menu.
        if (!device.touch && sheet.key === 'chat-menu') continue;
        await show(sheet.show, { title: 'Chat' });
        if (sheet.opener)
          await page.getByRole('button', { name: sheet.opener }).click();
        await page.getByRole('dialog', { name: sheet.name }).waitFor();
        await waitForPickerPaint(page);
        await shot(`${sheet.key}-${device.width}-${mode}`);
        const panel = await box(sheet.panel);
        const title = await box(
          `${sheet.panel} .responsive-dialog-header strong`,
        );
        const row = await box(`${sheet.panel} ${sheet.row}`);
        const button = await box(`${sheet.panel} ${close}`);
        // The title starts where a row's content starts, and the close
        // button ends where a row's content ends, at every width.
        expect(
          Math.abs(title.textLeft - row.contentLeft),
          `${sheet.key}: title over the rows ${where}`,
        ).toBeLessThanOrEqual(0.5);
        if (sheet.key === 'composer-menu') {
          const hint = await box(
            `${sheet.panel} .composer-actions-menu__item-hint`,
          );
          expect(
            Math.abs(button.right - hint.right),
            `close over the hints ${where}`,
          ).toBeLessThanOrEqual(0.5);
        }
        seen.push({
          key: sheet.key,
          title: title.fontSize,
          row: row.fontSize,
          titleInset: title.textLeft - panel.left,
          rowInset: row.contentLeft - panel.left,
          rowHeight: row.height,
        });
        await page.keyboard.press('Escape');
      }
      if (!device.touch) continue;

      // On a phone they are one family: the kit's large text for a row, a
      // finger tall, under a title one step larger, on one left edge.
      const [first] = seen;
      for (const sheet of seen) {
        const at = `${sheet.key} ${where}`;
        expect(sheet.row, `row size ${at}`).toBe(18);
        expect(sheet.row, `row size ${at}`).toBe(first!.row);
        expect(sheet.title, `title size ${at}`).toBe(first!.title);
        expect(sheet.title, `title over rows ${at}`).toBeGreaterThan(sheet.row);
        expect(sheet.rowHeight, `row height ${at}`).toBeGreaterThanOrEqual(44);
        expect(
          Math.abs(sheet.titleInset - first!.titleInset),
          `title inset ${at}`,
        ).toBeLessThanOrEqual(0.5);
        expect(
          Math.abs(sheet.rowInset - first!.rowInset),
          `row inset ${at}`,
        ).toBeLessThanOrEqual(0.5);
      }

      // The shared dialog is a bottom sheet here too, with the same heading.
      await show('dialog', { title: 'Microphone unavailable' });
      const dialogTitle = await box('.station-dialog__title');
      const dialogBody = await box('.station-dialog__message');
      expect(dialogTitle.fontSize, `dialog title ${where}`).toBe(first!.title);
      expect(dialogTitle.fontSize, where).toBeGreaterThan(dialogBody.fontSize);
    }
  });

  test('a disclosure toggle shows no box behind it when pointed at', async () => {
    for (const mode of THEMES) {
      await theme(mode);
      const where = `${device.width} ${mode}`;
      await show('toggle');
      const toggle = page.locator('.disclosure-toggle');
      const resting = await box('.disclosure-toggle__caret');
      await toggle.hover();
      // The entry sheet's `button:hover` fill is what used to show; it is
      // loaded after the toggle's own sheet here.
      await expect
        .poll(async () => (await box('.disclosure-toggle')).background, {
          message: where,
        })
        .toBe('rgba(0, 0, 0, 0)');
      // The caret answers instead: muted at rest, the label's ink when
      // pointed at.
      const pointed = await box('.disclosure-toggle__caret');
      expect(pointed.color, where).toBe(
        (await box('.disclosure-toggle')).color,
      );
      expect(resting.color, where).not.toBe(pointed.color);
      await shot(`toggle-hover-${device.width}-${mode}`, {
        clip: { x: 0, y: 0, width: 240, height: 80 },
      });
      await page.mouse.move(300, 300);

      // Drawn as a menu row, it keeps the row's own hover fill.
      await show('toggle', { row: true });
      await page.locator('.disclosure-toggle').hover();
      await expect
        .poll(async () => (await box('.disclosure-toggle')).background, {
          message: `as a menu row ${where}`,
        })
        .not.toBe('rgba(0, 0, 0, 0)');
      await page.mouse.move(300, 300);
    }
  });

  test('a toast’s × ends on the card’s edge and a finished chat’s link stands beside its text', async () => {
    const adverse = await page.addStyleTag({
      // The shared button's sheet after every other: its own side padding
      // for a small ghost button must not come back.
      content: resolveCssImports(
        resolve(
          import.meta.dirname,
          '../../../packages/sdk/src/components/ActionControl.css',
        ),
      ),
    });
    try {
      for (const mode of THEMES) {
        await theme(mode);
        for (const kind of ['turn', 'plain', 'action']) {
          const where = `${kind} ${device.width} ${mode}`;
          await show('toast', { kind });
          await page.getByTestId('toast-card').waitFor();
          await waitForPickerPaint(page);
          await shot(`toast-${kind}-${device.width}-${mode}`, {
            clip: {
              x: Math.max(0, device.width - 460),
              y: 0,
              width: Math.min(460, device.width),
              height: 240,
            },
          });
          const card = await box('.toast-card');
          const dismiss = await box('.toast-card__dismiss');
          expect(dismiss.right, where).toBeLessThanOrEqual(card.right);
          expect(
            await page
              .locator('.toast-card')
              .evaluate(
                (element) => element.scrollWidth <= element.clientWidth,
              ),
            `no sideways scroll ${where}`,
          ).toBe(true);
          if (device.touch) {
            // The stack stands under the chat bar at its 8px gutter, so the
            // card's edge is where the bar's last 44px control ends. × ends
            // there, inside the card's 1px border.
            expect(card.right, where).toBe(device.width - 8);
            expect(
              Math.abs(card.right - 1 - dismiss.right),
              `× on the edge ${where}`,
            ).toBeLessThanOrEqual(0.5);
            expect(dismiss.width, where).toBeGreaterThanOrEqual(44);
            expect(dismiss.height, where).toBeGreaterThanOrEqual(44);
          } else if (kind === 'turn') {
            const message = await box('.toast-card__message');
            const action = await box('.toast-card__action');
            expect(action.left, where).toBeGreaterThanOrEqual(message.right);
            expect(dismiss.left, where).toBeGreaterThanOrEqual(action.right);
            expect(
              Math.abs(action.middle - card.middle),
              `link on the card’s centre line ${where}`,
            ).toBeLessThanOrEqual(1);
            expect(
              Math.abs(action.textLeft - action.left),
              `no side padding on the link ${where}`,
            ).toBeLessThanOrEqual(0.5);
          }
        }
      }
    } finally {
      await adverse.evaluate((node) => (node as Element).remove());
      await show('none');
    }
  });

  test('the review selection bar keeps its buttons clear of the screen edge', async () => {
    await page.mouse.move(2, 2);
    for (const mode of THEMES) {
      await theme(mode);
      const where = `${device.width} ${mode}`;
      await show('review');
      // A reader selects a word of the plan with the pointer.
      await page.getByText('half-even rounding').dblclick();
      const bar = page.getByRole('toolbar', { name: 'Selection actions' });
      await bar.waitFor();
      const comment = bar.getByRole('button', { name: /^Comment/ });
      const measure = async () => {
        const shown = (await bar.boundingBox())!;
        const button = (await comment.boundingBox())!;
        const padding = await bar.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            left: parseFloat(style.paddingLeft),
            right: parseFloat(style.paddingRight),
          };
        });
        return {
          barBottom: shown.y + shown.height,
          buttonBottom: button.y + button.height,
          buttonHeight: button.height,
          padding,
        };
      };
      if (!device.touch) {
        // A floating card beside the selection, not a bar.
        const shown = (await bar.boundingBox())!;
        expect(shown.width, where).toBeLessThan(device.width / 2);
        continue;
      }
      const plain = await measure();
      await shot(`review-bar-${device.width}-${mode}`, {
        clip: { x: 0, y: device.height - 140, width: 390, height: 140 },
      });
      expect(plain.barBottom, where).toBe(device.height);
      expect(plain.buttonHeight, where).toBeGreaterThanOrEqual(44);
      // No inset reported: a touch screen's corners and gesture bar still
      // take the last 24px and the outer 16px.
      expect(device.height - plain.buttonBottom, where).toBeGreaterThanOrEqual(
        24,
      );
      expect(plain.padding.left, where).toBeGreaterThanOrEqual(16);
      expect(plain.padding.right, where).toBeGreaterThanOrEqual(16);

      const session = await page.context().newCDPSession(page);
      const send = session.send.bind(session) as unknown as (
        method: string,
        params: unknown,
      ) => Promise<unknown>;
      await send('Emulation.setSafeAreaInsetsOverride', {
        insets: { bottom: 34, left: 44, right: 20 },
      });
      try {
        await expect
          .poll(async () => (await measure()).padding.left, { message: where })
          .toBe(44);
        const inset = await measure();
        await shot(`review-bar-inset-${device.width}-${mode}`, {
          clip: { x: 0, y: device.height - 140, width: 390, height: 140 },
        });
        // The bar's own 8px above the reported inset; the sides take the
        // larger of the inset and the minimum.
        expect(device.height - inset.buttonBottom, where).toBe(34 + 8);
        expect(inset.padding.right, where).toBe(20);
      } finally {
        await send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
        await session.detach();
      }
    }
  });

  test('a transcript notice is drawn from tokens with a finger-sized × and the shared button', async () => {
    const adverse = await page.addStyleTag({
      content: resolveCssImports(
        resolve(
          import.meta.dirname,
          '../../../packages/sdk/src/components/ActionControl.css',
        ),
      ),
    });
    try {
      await page.mouse.move(2, 2);
      for (const mode of THEMES) {
        await theme(mode);
        const where = `${device.width} ${mode}`;
        await show('notices');
        await page.getByRole('button', { name: 'Retry' }).waitFor();
        // The entrance fade and the lazy Markdown settle.
        await page.locator('.ephemeral-message p').first().waitFor();
        await waitForPickerPaint(page);
        await shot(`notices-${device.width}-${mode}`, {
          clip: {
            x: 0,
            y: 0,
            width: Math.min(device.width, 760),
            height: 380,
          },
        });
        const floor = device.touch ? 44 : 0;
        for (const index of [0, 1, 2]) {
          const card = await box('.ephemeral-message', index);
          const dismiss = await box('.ephemeral-message__dismiss', index);
          const words = await box('.ephemeral-message p', index);
          const row = `notice ${index} ${where}`;
          expect(dismiss.width, row).toBeGreaterThanOrEqual(
            Math.max(floor, 28),
          );
          expect(dismiss.height, row).toBe(dismiss.width);
          // Inside the card, on the first line, as far from its end as from
          // its top.
          expect(dismiss.top, row).toBeGreaterThanOrEqual(card.top);
          expect(dismiss.right, row).toBeLessThanOrEqual(card.right);
          expect(
            Math.abs(dismiss.middle - words.textMiddle),
            row,
          ).toBeLessThanOrEqual(1);
          expect(
            Math.abs(dismiss.top - card.top - (card.right - dismiss.right)),
            row,
          ).toBeLessThanOrEqual(0.5);
          // No line of the notice runs under ×.
          expect(words.right, row).toBeLessThanOrEqual(dismiss.left);
        }
        for (const index of [0, 1]) {
          const action = await box('.ephemeral-message__action', index);
          const row = `action ${index} ${where}`;
          expect(action.height, row).toBeGreaterThanOrEqual(
            Math.max(floor, 24),
          );
          // The shared button's inks: readable on its own fill in each theme.
          expect(
            contrast(action.color, action.background),
            row,
          ).toBeGreaterThan(4.5);
        }
        const literal = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              '.ephemeral-message, .ephemeral-message *',
            ),
          ]
            .map((element) => element.getAttribute('style') ?? '')
            .filter((style) => /white|#|rgb|\dpx (?!\*)/.test(style)),
        );
        // Only the chat's own text size is set inline.
        expect(
          literal.filter((style) => !/^font-size: [\d.]+px;$/.test(style)),
          where,
        ).toEqual([]);
      }
    } finally {
      await adverse.evaluate((node) => (node as Element).remove());
    }
  });

  test('Flow markers distinguish ungated steps, unreported evaluations and gated runs', async () => {
    for (const mode of THEMES) {
      await theme(mode);
      const where = `${device.width} ${mode}`;
      await show('markers');
      await shot(`markers-${device.width}-${mode}`, {
        clip: { x: 0, y: 0, width: device.width, height: 400 },
      });
      const shown = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.transcript-change')];
        return rows.map((row) => {
          const pill = row.querySelector('.transcript-change__pill')!;
          const note = row.querySelector('.transcript-change__note');
          return {
            kind: row.className,
            mark: Boolean(
              pill.querySelector('.transcript-change__station-mark'),
            ),
            rules: row.querySelectorAll('.transcript-change__rule').length,
            pill: pill.textContent,
            pillHeight: pill.getBoundingClientRect().height,
            pillBorder: getComputedStyle(pill).borderTopColor,
            note: note?.textContent,
            noteRight: note?.getBoundingClientRect().right ?? 0,
            rowRight: row.getBoundingClientRect().right,
            overflows: row.scrollWidth > row.clientWidth,
          };
        });
      });
      const [event, ungated, unknown, gated] = shown;
      expect(shown, where).toHaveLength(4);
      for (const flow of [ungated!, unknown!, gated!]) {
        // Drawn as the compaction marker beside it is.
        expect(flow.kind, where).toContain('transcript-change--event');
        expect(flow.mark, where).toBe(true);
        expect(flow.rules, where).toBe(event!.rules);
        expect(flow.pillHeight, where).toBe(event!.pillHeight);
        expect(flow.pillBorder, where).toBe(event!.pillBorder);
        expect(`${flow.pill} ${flow.note}`, where).not.toContain('—');
        // A run id longer than a phone is wide wraps inside the row.
        expect(flow.overflows, where).toBe(false);
        expect(flow.noteRight, where).toBeLessThanOrEqual(flow.rowRight);
      }
      expect(ungated!.pill, where).toBe('Flow-attached session (resumed)');
      expect(ungated!.note, where).toBe(
        `release-checks · ${RUN_ID}. Never evaluated, no gate on step plan.`,
      );
      expect(unknown!.pill, where).toBe('Flow-attached session');
      expect(unknown!.note, where).toBe(
        'Legacy delivery checks. Evaluation state not reported.',
      );
      expect(gated!.pill, where).toBe('Flow-gated session');
      expect(gated!.note, where).toBe(
        'release-checks · run-2. 2 gate outcomes, time unrecorded.',
      );
    }
  });
});
