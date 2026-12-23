import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The full room's height, in the shell's and the Project page's real CSS. A
// route slides in (route-transition.css) while the room opens inside it, so
// each case holds that slide at a chosen moment, opens the room, then lets the
// slide end. The keyboard is emulated as in room-composer-keyboard.
const fixture = `
import React, {useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {RoomComposer} from './src-ui/src/components/room/RoomComposer';
import {useIsMobile} from './src-ui/src/hooks/useIsMobile';
import {useMobileVisualViewport} from './src-ui/src/hooks/useMobileVisualViewport';
import {useFillPageHeight} from './src-ui/src/views/project-page/useFillPageHeight';
const target = new EventTarget();
let keyboard = 0;
const viewport = new Proxy(target, {
  get(object, property) {
    if (property === 'height') return window.innerHeight - keyboard;
    if (property === 'width') return window.innerWidth;
    if (['offsetTop', 'offsetLeft', 'pageTop', 'pageLeft'].includes(property)) return 0;
    if (property === 'scale') return 1;
    const value = Reflect.get(object, property, object);
    return typeof value === 'function' ? value.bind(object) : value;
  },
});
Object.defineProperty(window, 'visualViewport', {configurable: true, get: () => viewport});
document.documentElement.style.setProperty('--dock-slot-size', '49px');
document.documentElement.style.height = document.body.style.height = '100%';
document.body.style.margin = '0';
document.getElementById('root').style.height = '100%';
function Room() {
  const ref = useRef(null);
  const compact = useIsMobile();
  const keyboardOpen = useMobileVisualViewport().bottomInset > 0;
  useFillPageHeight(ref, true, compact && keyboardOpen);
  const [value, setValue] = useState('');
  return <section ref={ref} className={'project-room project-room--full' + (compact ? ' project-room--compact project-room--screen' : '')}>
    <header className="project-room__header">General</header>
    <div className="room-conversation" />
    <RoomComposer id="c" label="Message" placeholder="Message" value={value}
      onValueChange={(next) => setValue(next)} onSend={() => {}} canSend={!!value} sendLabel="Send" />
  </section>;
}
function Page() {
  const [open, setOpen] = useState(false);
  window.room = {
    open: () => flushSync(() => setOpen(true)),
    keyboard: (height) => { keyboard = height; target.dispatchEvent(new Event('resize')); },
  };
  return <main className="main-content" style={{height: '100%', display: 'flex', flexDirection: 'column'}}>
    <div className="content-view">
      <div className="route-transition">
        <div className="project-frame">
          <div className="project-frame__bar">Kites</div>
          <div className="project-frame__body">
            <div className="project-page project-page--space">
              <div className="project-page__inner project-page__space">
                <section className="project-page__content">{open && <Room />}</section>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </main>;
}
createRoot(document.getElementById('root')).render(<Page />);
`;

type RoomWindow = {
  room: {
    open(): void;
    keyboard(height: number): void;
  };
};
const css = [
  '../index.css',
  '../app-shell/route-transition.css',
  '../views/project-page-frame.css',
  '../views/ProjectPage.css',
  '../views/project-page/ProjectFrame.css',
  '../views/project-page/ProjectRoom.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  // The slide is held by hand, so it must not end on its own.
  .concat(':root { --motion-base: 60s !important; }')
  .join('\n');
const DOCK = 49;
const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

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
const endSlide = (page: Page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations()) animation.finish();
  });
const act = (page: Page, name: keyof RoomWindow['room'], value?: unknown) =>
  page.evaluate(
    ([key, argument]) =>
      (window as unknown as { room: Record<string, (v: unknown) => void> })
        .room[key as string]!(argument),
    [name, value] as const,
  );
/** Frames for the viewport store, React and any observer to answer. */
const frames = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 6; i += 1)
      await new Promise((resolve) => requestAnimationFrame(resolve));
  });
const room = (page: Page) =>
  page.evaluate(() => {
    const box = document
      .querySelector('.project-room')!
      .getBoundingClientRect();
    return {
      height: box.height,
      gapBelow: window.innerHeight - box.bottom,
      pageScrolls: [
        ...document.querySelectorAll('.content-view, .project-page'),
      ].some((element) => element.scrollHeight > element.clientHeight + 1),
    };
  });

async function openAt(
  size: (typeof SIZES)[number],
  progress: number,
  whileSliding?: (page: Page) => Promise<void>,
) {
  const run = await scrollBrowserFixture(fixture, [], {
    viewport: size,
    reducedMotion: 'no-preference',
  });
  await run.page.addStyleTag({ content: css });
  await holdSlide(run.page, progress);
  await act(run.page, 'open');
  await whileSliding?.(run.page);
  await endSlide(run.page);
  await frames(run.page);
  return run;
}

test.each(SIZES)(
  'a room opened during the route slide is as tall as one opened after it ($width px)',
  async (size) => {
    const heights: Record<string, number> = {};
    for (const progress of [1, 0, 0.05, 0.25, 0.6]) {
      const { browser, page, errors } = await openAt(size, progress);
      try {
        const measured = await room(page);
        heights[progress] = measured.height;
        expect(
          measured.gapBelow,
          `only the dock is below a room opened ${progress} into the slide`,
        ).toBe(DOCK);
        expect(measured.pageScrolls).toBe(false);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }
    expect(new Set(Object.values(heights)).size, JSON.stringify(heights)).toBe(
      1,
    );
  },
);

test('the phone keyboard opening and closing during the slide leaves the room full height', async () => {
  const { browser, page, errors } = await openAt(
    SIZES[0]!,
    0,
    async (sliding) => {
      await act(sliding, 'keyboard', 300);
      await frames(sliding);
    },
  );
  try {
    // The keyboard covers the dock's band, so the room reserves nothing for it.
    expect((await room(page)).gapBelow).toBe(0);
    await act(page, 'keyboard', 0);
    await frames(page);
    expect((await room(page)).gapBelow).toBe(DOCK);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('turning the phone during the slide and back again leaves the room full height', async () => {
  const { browser, page, errors } = await openAt(
    SIZES[0]!,
    0,
    async (sliding) => {
      await sliding.setViewportSize({ width: 844, height: 430 });
      await frames(sliding);
    },
  );
  try {
    expect((await room(page)).gapBelow).toBe(DOCK);
    await page.setViewportSize(SIZES[0]!);
    await frames(page);
    expect((await room(page)).gapBelow).toBe(DOCK);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
