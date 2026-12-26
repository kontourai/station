import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// A full room on its Project page, inside the shell's real CSS and between the
// rows that can appear above it and a Chat dock below it. The dock is a fixed
// box of the published height, painted over the page as the phone's is. The
// keyboard is emulated two ways: `keyboard` covers the page's bottom, as in
// room-composer-keyboard; `iosKeyboard` is what Safari on an iPhone reports.
const fixture = `
import React, {useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {RoomComposer} from './src-ui/src/components/room/RoomComposer';
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
import {useIsMobile} from './src-ui/src/hooks/useIsMobile';
import {useMobileVisualViewport} from './src-ui/src/hooks/useMobileVisualViewport';
import {trackProjectBar} from './src-ui/src/views/project-page/trackProjectBar';
import {useFillPageHeight} from './src-ui/src/views/project-page/useFillPageHeight';
const target = new EventTarget();
let keyboard = 0;
// Safari leaves the layout viewport alone, scrolls the page up by the
// keyboard's height, and shrinks \`innerHeight\` to what is left above it.
let iosKeyboard = 0;
const layoutHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight').get;
Object.defineProperty(window, 'innerHeight', {configurable: true, get: () => layoutHeight.call(window) - iosKeyboard});
const viewport = new Proxy(target, {
  get(object, property) {
    if (property === 'height') return window.innerHeight - keyboard;
    if (property === 'width') return window.innerWidth;
    if (['offsetTop', 'pageTop'].includes(property)) return iosKeyboard;
    if (['offsetLeft', 'pageLeft'].includes(property)) return 0;
    if (property === 'scale') return 1;
    const value = Reflect.get(object, property, object);
    return typeof value === 'function' ? value.bind(object) : value;
  },
});
Object.defineProperty(window, 'visualViewport', {configurable: true, get: () => viewport});
const root = document.documentElement;
root.style.setProperty('--dock-slot-size', '49px');
root.style.height = document.body.style.height = '100%';
document.body.style.margin = '0';
document.getElementById('root').style.height = '100%';
const messages = Array.from({length: 40}, (_, index) => ({
  id: 'm' + index,
  kind: 'message',
  author: {id: index % 3 ? 'ana' : 'scout', label: index % 3 ? 'Ana Ruiz' : 'Scout', agent: !(index % 3)},
  at: new Date(Date.UTC(2026, 10, 3, 9, 0) + index * 7 * 60000).toISOString(),
  text: 'Message ' + index + (index % 4 ? '' : ' with a longer body that wraps onto a second line in a phone-width column.'),
}));
function Room({onSend}) {
  const ref = useRef(null);
  const compact = useIsMobile();
  const keyboardOpen = useMobileVisualViewport().bottomInset > 0;
  useFillPageHeight(ref, true, compact && keyboardOpen);
  const [value, setValue] = useState('');
  return <section ref={ref} className={'project-room project-room--full' + (compact ? ' project-room--compact project-room--screen' : '')}>
    <header className="project-room__header">General</header>
    <RoomConversation label="Conversation" rows={messages} />
    <RoomComposer id="c" label="Message" placeholder="Message" value={value}
      onValueChange={(next) => setValue(next)} onSend={onSend} canSend={!!value} sendLabel="Send" />
  </section>;
}
function Page() {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState({});
  const [sent, setSent] = useState(0);
  const [dockTaps, setDockTaps] = useState(0);
  const phone = useIsMobile();
  window.room = {
    open: () => flushSync(() => setOpen(true)),
    rows: (next) => flushSync(() => setRows((current) => ({...current, ...next}))),
    dock: (height) => {
      root.style.setProperty('--dock-slot-size', height + 'px');
      document.querySelector('[data-dock]').classList.toggle('is-collapsed', height <= 49);
    },
    text: (scale) => root.style.setProperty('--st-font-scale', String(scale)),
    keyboard: (height) => {
      keyboard = height;
      // As main.tsx publishes it, and as DockShell hides a collapsed dock.
      root.style.setProperty('--visual-viewport-bottom-inset', height + 'px');
      document.querySelector('[data-dock]').toggleAttribute('data-keyboard-hidden', height > 0);
      target.dispatchEvent(new Event('resize'));
    },
    iosKeyboard: (height) => { iosKeyboard = height; target.dispatchEvent(new Event('resize')); },
  };
  window.taps = {sent, dock: dockTaps};
  return <div className="app__main" style={{height: '100%', display: 'flex', flexDirection: 'column'}}>
    {rows.update && <aside className="offline-reading-launcher" role="status"><button className="button">Reload to update</button></aside>}
    {rows.offline && <aside className="offline-reading-launcher offline-reading-launcher--strip"><span>Offline</span><button className="button">Read saved copies</button></aside>}
    <main className="main-content" style={{flex: '1 1 0', minHeight: 0}}>
      <div className="content-view">
        {rows.station && <div className="workspace-station-state" role="status"><span>{rows.station}</span><button className="button">Review Station</button></div>}
        <div className="route-transition">
          <div className="project-frame">
            <div className="project-frame__bar" ref={trackProjectBar}>Kites</div>
            <div className="project-frame__body">
              <div className={'project-page project-page--space' + (phone ? ' project-page--room-screen' : '')}>
                <div className="project-page__inner project-page__space">
                  {rows.paused && <div className="project-paused-banner" role="status"><p className="project-paused-banner__text">Paused. Chats here take no messages and schedules wait.</p><button className="button">Resume</button></div>}
                  <section className="project-page__content">{open && <Room onSend={() => setSent((count) => count + 1)} />}</section>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
    <div data-dock className="chat-dock is-collapsed" onClick={() => setDockTaps((count) => count + 1)}
      style={{position: 'fixed', insetInline: 0, bottom: 0, height: 'var(--dock-slot-size)', zIndex: 9200, background: '#223'}}>Chats</div>
  </div>;
}
createRoot(document.getElementById('root')).render(<Page />);
`;
const css = [
  '../index.css',
  '../app-shell/route-transition.css',
  '../components/OfflineReadingBoundary.css',
  '../components/notifications/StationConditions.css',
  '../views/project-page-frame.css',
  '../views/ProjectPage.css',
  '../views/project-settings/ProjectLifecycleSection.css',
  '../views/project-page/ProjectFrame.css',
  '../views/project-page/ProjectRoom.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  // The slide is held by hand, so it must not end on its own.
  .concat(':root { --motion-base: 60s !important; }')
  .join('\n');

/** The dock's height while it is closed. */
export const DOCK = 49;
export const PHONE = { width: 390, height: 844 };
export const SIZES = [PHONE, { width: 1440, height: 900 }];

export interface RoomRows {
  update?: boolean;
  offline?: boolean;
  /** The Station notice's sentence; empty removes it. */
  station?: string;
  paused?: boolean;
}
interface RoomControls {
  open: undefined;
  rows: RoomRows;
  /** The dock's published height, open or closed. */
  dock: number;
  /** The text-size setting, as a multiplier. */
  text: number;
  keyboard: number;
  iosKeyboard: number;
}
export const act = <Name extends keyof RoomControls>(
  page: Page,
  name: Name,
  value?: RoomControls[Name],
) =>
  page.evaluate(
    ([key, argument]) =>
      (window as unknown as { room: Record<string, (v: unknown) => void> })
        .room[key as string]!(argument),
    [name, value] as const,
  );

/** End every running animation, and any that starts because one ended. */
export const endAnimations = (page: Page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (animation.effect?.getComputedTiming().iterations !== Infinity)
        animation.finish();
  });

/** Frames for the viewport store, React and any observer to answer. */
export async function settle(page: Page) {
  for (let pass = 0; pass < 2; pass += 1) {
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i += 1)
        await new Promise((next) => requestAnimationFrame(next));
    });
    await endAnimations(page);
  }
}

export const measureRoom = (page: Page) =>
  page.evaluate(() => {
    const rect = (selector: string) =>
      document.querySelector(selector)!.getBoundingClientRect();
    const box = rect('.project-room');
    return {
      height: box.height,
      gapBelow: document.documentElement.clientHeight - box.bottom,
      pageScrolls: [
        ...document.querySelectorAll('.content-view, .project-page'),
      ].some((element) => element.scrollHeight > element.clientHeight + 1),
      /** Notifications start under this edge; it is the bar's own. */
      barEdgeOff:
        Number.parseFloat(
          document.documentElement.style.getPropertyValue(
            '--notification-project-bar-edge',
          ),
        ) - rect('.project-frame__bar').bottom,
    };
  });

/** Hold the route's slide `at` (0 = its first frame, 1 = finished). */
const holdSlide = (page: Page, at: number) =>
  page.evaluate((progress) => {
    const slide = document.querySelector('.route-transition')!;
    const [animation] = slide.getAnimations();
    if (!animation) throw new Error('the route has no slide to hold');
    if (progress === 1) return animation.finish();
    animation.pause();
    animation.currentTime =
      Number(animation.effect!.getComputedTiming().duration) * progress;
  }, at);

/** Open the room `progress` into the route slide, then let the slide end. */
export async function openRoomAt(
  size: (typeof SIZES)[number],
  progress = 1,
  whileSliding?: (page: Page) => Promise<void>,
) {
  const run = await scrollBrowserFixture(fixture, [], {
    viewport: size,
    reducedMotion: 'no-preference',
    hasTouch: size === PHONE,
  });
  await run.page.addStyleTag({ content: css });
  await holdSlide(run.page, progress);
  await act(run.page, 'open');
  await whileSliding?.(run.page);
  await settle(run.page);
  return run;
}
