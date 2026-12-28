import { existsSync } from 'node:fs';
import { chromium, webkit } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * A reader part-way up a long transcript, while rows above them change size.
 * `window.samples` holds the kept row's viewport offset as each frame paints
 * it: `delivery` is read after the virtualizer's own ResizeObserver callback
 * in the same delivery (nothing runs between it and the paint), `frame` at
 * every animation frame. Observers are called in the order they were created,
 * so sampling starts once the virtualizer has its own.
 *
 * The list mounts into a scroller that already exists, as it does when a chat
 * grows past the size that turns virtualization on.
 */
const FIXTURE = `
  import React, {useCallback, useLayoutEffect, useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {TranscriptVirtualizer} from './src-ui/src/components/chat/TranscriptVirtualizer';
  const KEPT = 'row-41', OFFSET = -120;
  window.samples = []; window.ranges = 0; window.loops = [];
  addEventListener('error', (event) => window.loops.push(event.message));
  const initialRows = Array.from({length: 80}, (_, i) => ({id: 'row-' + i, kind: i % 2 ? 'message:assistant' : 'message:user'}));
  function App() {
    const ref = useRef(null), lastWrite = useRef(null);
    const [version, setVersion] = useState(0);
    const [grown, setGrown] = useState(0);
    const [rows, setRows] = useState(initialRows);
    const [reveal, setReveal] = useState();
    window.jump = setReveal;
    window.loadEarlier = () => setRows((old) => [...Array.from({length: 40}, (_, i) => ({id: 'earlier-' + (old.length - initialRows.length + i), kind: i % 2 ? 'message:assistant' : 'message:user'})), ...old]);
    const note = useCallback((el) => { lastWrite.current = el.scrollTop; }, []);
    const ranged = useCallback(() => { window.ranges += 1; }, []);
    window.growAbove = () => setGrown((value) => value + 1);
    // An unrelated update that commits at once, like a streaming token.
    const [, setToken] = useState(0);
    window.renderAgain = () => flushSync(() => setToken((value) => value + 1));
    const [ready, setReady] = useState(false);
    useLayoutEffect(() => setReady(true), []);
    window.startSampling = () => {
      const el = ref.current;
      const sample = (at) => {
        const row = el.querySelector('[data-transcript-row="' + KEPT + '"]');
        const box = el.getBoundingClientRect();
        const offset = row ? row.getBoundingClientRect().top - box.top : null;
        window.samples.push({at, offset, scrollTop: el.scrollTop});
      };
      const sizes = new ResizeObserver(() => sample('delivery'));
      // The transcript also watches its spacer, which sits above the rows.
      const watch = () => {
        for (const node of el.querySelectorAll('[data-transcript-row], [data-testid="virtualized-transcript-spacer"]')) sizes.observe(node);
      };
      watch();
      new MutationObserver(watch).observe(el, {childList: true, subtree: true});
      const tick = () => { sample('frame'); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    };
    // 176px each on three mounted rows above the reader: late Markdown.
    const height = (id, kind) => (kind === 'message:user' ? 77 : 363) + (['row-35', 'row-37', 'row-39'].includes(id) ? grown * 176 : 0);
    return <div id="scroll" ref={ref} style={{height: 685, overflow: 'auto', overflowAnchor: 'none'}} onScroll={(event) => {
      if (Math.abs(event.currentTarget.scrollTop - lastWrite.current) <= 1) return;
      setVersion((value) => value + 1);
    }}>{ready && <TranscriptVirtualizer rows={rows} scrollElement={ref} onProgrammaticScroll={note} onRangeChange={ranged} anchorVersion={version}
      initialAnchor={{key: KEPT, offset: OFFSET}}
      revealRowId={reveal} preserveAnchor={!reveal}
      renderRow={(row) => <article style={{height: height(row.id, row.kind)}}>{row.id}</article>}/>}</div>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
`;

interface Sample {
  at: 'delivery' | 'frame';
  offset: number | null;
  scrollTop: number;
}

const frames = (count: number) =>
  `new Promise((resolve) => { let left = ${count}; const tick = () => --left ? requestAnimationFrame(tick) : resolve(); requestAnimationFrame(tick); })`;

test.for(['chromium', 'webkit'] as const)(
  'rows growing above a reader never move the row they are reading, in any painted frame (%s)',
  async (engine, context) => {
    const browserType = engine === 'webkit' ? webkit : chromium;
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      FIXTURE,
      [],
      {},
      undefined,
      { browserType },
    );
    try {
      await page.locator('[data-transcript-row="row-41"]').waitFor();
      await page.evaluate(frames(30));
      await page.evaluate(`window.startSampling(); ${frames(3)}`);
      const settled = (await page.evaluate('window.samples.at(-1)')) as Sample;
      expect(settled.offset).toBeCloseTo(-120, 0);

      for (let growth = 1; growth <= 3; growth += 1) {
        await page.evaluate('window.samples.length = 0');
        await page.evaluate(`window.growAbove(); ${frames(20)}`);
        const samples = (await page.evaluate('window.samples')) as Sample[];
        const kept = samples.map((sample) => sample.offset);
        // The growth was measured and scrolled for, with the row on screen.
        expect(samples.some((sample) => sample.at === 'delivery')).toBe(true);
        expect(
          samples.at(-1)!.scrollTop - settled.scrollTop,
          'the scroll position followed the growth',
        ).toBeCloseTo(growth * 528, 0);
        expect(kept).not.toContain(null);
        expect(
          Math.max(
            ...kept.map((offset) => Math.abs(offset! - settled.offset!)),
          ),
          `the kept row moved: ${JSON.stringify(samples)}`,
        ).toBeLessThanOrEqual(1);
      }

      // The reader's own scroll still moves the row and refreshes the range.
      const before = (await page.evaluate('window.ranges')) as number;
      await page.mouse.move(200, 300);
      await page.mouse.wheel(0, 600);
      await expect
        .poll(() => page.evaluate('window.samples.at(-1).scrollTop'))
        .toBeGreaterThan(settled.scrollTop + 3 * 528 + 500);
      await expect
        .poll(() => page.evaluate('window.ranges'))
        .toBeGreaterThan(before);
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for(['chromium', 'webkit'] as const)(
  'a reader who scrolls away while their row is being restored is not pulled back (%s)',
  async (engine, context) => {
    const browserType = engine === 'webkit' ? webkit : chromium;
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      FIXTURE,
      [],
      {},
      undefined,
      { browserType },
    );
    try {
      await page.locator('[data-transcript-row="row-41"]').waitFor();
      await page.evaluate(frames(30));
      await page.evaluate(`window.startSampling(); ${frames(3)}`);
      // An earlier page lands and the kept row is held for a run of frames.
      // The reader goes to the top inside that run.
      await page.evaluate(`window.loadEarlier(); ${frames(4)}`);
      const held = (await page.evaluate('window.samples.at(-1)')) as Sample;
      expect(held.offset).toBeCloseTo(-120, 0);
      expect(held.scrollTop).toBeGreaterThan(5000);
      await page.evaluate("document.querySelector('#scroll').scrollTop = 0");
      await page.evaluate('window.samples.length = 0');
      await page.evaluate(frames(40));
      const after = (await page.evaluate('window.samples')) as Sample[];
      expect(
        Math.max(...after.map((sample) => sample.scrollTop)),
        'every frame after the scroll stays near the top',
      ).toBeLessThan(1000);
      expect(
        await page.locator('[data-transcript-row="earlier-0"]').count(),
      ).toBe(1);
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for([
  ['chromium', 390],
  ['chromium', 1440],
  ['webkit', 390],
  ['webkit', 1440],
] as const)(
  'a late measurement after prepending respects a scroll before its event (%s, %i)',
  async ([engine, width], context) => {
    const browserType = engine === 'webkit' ? webkit : chromium;
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      FIXTURE,
      [],
      {
        viewport: { width, height: width === 390 ? 844 : 900 },
        hasTouch: width === 390,
        isMobile: width === 390,
      },
      undefined,
      { browserType },
    );
    try {
      await page.locator('[data-transcript-row="row-41"]').waitFor();
      await page.evaluate(frames(30));
      await page.evaluate(`window.startSampling(); ${frames(3)}`);
      await page.evaluate(
        `window.samples.length = 0; window.loadEarlier(); ${frames(6)}`,
      );
      const held = (await page.evaluate('window.samples')) as Sample[];
      expect(held.at(-1)!.scrollTop).toBeGreaterThan(5000);
      for (const sample of held) expect(sample.offset).toBeCloseTo(-120, 0);

      // The frame's scroll events have run, but ResizeObserver has not.
      // Let a row above the old anchor grow as the reader moves to the top.
      await page.evaluate(`new Promise(resolve => requestAnimationFrame(() => {
        const row = document.querySelector('[data-transcript-row="row-39"] article');
        row.style.height = row.offsetHeight + 176 + 'px';
        document.querySelector('#scroll').scrollTop = 0;
        window.samples.length = 0;
        resolve();
      }))`);
      await page.evaluate(frames(30));
      const after = (await page.evaluate('window.samples')) as Sample[];
      expect(after[0]?.at).toBe('delivery');
      expect(Math.max(...after.map((sample) => sample.scrollTop))).toBe(0);
      expect(
        await page.locator('[data-transcript-row="earlier-0"]').count(),
      ).toBe(1);
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for(['chromium', 'webkit'] as const)(
  'successive pages respect a change of direction and a message jump (%s)',
  async (engine, context) => {
    const browserType = engine === 'webkit' ? webkit : chromium;
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      FIXTURE,
      [],
      {},
      undefined,
      { browserType },
    );
    try {
      await page.locator('[data-transcript-row="row-41"]').waitFor();
      await page.evaluate(frames(30));
      await page.evaluate(`window.startSampling(); ${frames(3)}`);
      const row = page.locator('[data-transcript-row="row-41"]');
      const offset = async () => (await row.boundingBox())!.y;
      const start = await offset();
      for (const delta of [-90, 60]) {
        await page.evaluate(`window.loadEarlier(); ${frames(4)}`);
        const before = await offset();
        await page.evaluate((distance) => {
          document.querySelector('#scroll')!.scrollTop += distance;
        }, delta);
        await page.evaluate(frames(6));
        expect(await offset()).toBeCloseTo(before - delta, 0);
      }
      await page.evaluate(`window.loadEarlier(); ${frames(6)}`);
      expect(await offset()).toBeCloseTo(start + 30, 0);
      await page.evaluate(
        `window.loadEarlier(); window.jump('row-10'); ${frames(30)}`,
      );
      const target = page.locator('[data-transcript-row="row-10"]');
      const box = (await page.locator('#scroll').boundingBox())!;
      const message = (await target.boundingBox())!;
      expect(message.y).toBeGreaterThanOrEqual(box.y);
      expect(message.y + message.height).toBeLessThanOrEqual(
        box.y + box.height,
      );
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for([
  ['chromium', 'one short scroll', [-200]],
  ['webkit', 'one short scroll', [-200]],
  ['chromium', 'a touch drag with momentum', Array(12).fill(-30)],
  ['webkit', 'a touch drag with momentum', Array(12).fill(-30)],
] as const)(
  'an unrelated render during %2$s does not undo it while a row is held (%1$s)',
  async ([engine, , steps], context) => {
    const browserType = engine === 'webkit' ? webkit : chromium;
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      FIXTURE,
      [],
      {},
      undefined,
      { browserType },
    );
    try {
      await page.locator('[data-transcript-row="row-41"]').waitFor();
      await page.evaluate(frames(30));
      await page.evaluate(`window.startSampling(); ${frames(3)}`);
      await page.evaluate(`window.loadEarlier(); ${frames(4)}`);
      // The held row stays mounted through a scroll this short. Each step
      // renders before the browser has reported the scroll, then after it.
      const undone = await page.evaluate(`(async () => {
        const el = document.querySelector('#scroll');
        const undone = [];
        for (const step of ${JSON.stringify(steps)}) {
          const target = el.scrollTop + step;
          el.scrollTop = target;
          window.renderAgain();
          if (Math.abs(el.scrollTop - target) > 1) undone.push(['before', target, el.scrollTop]);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          window.renderAgain();
          if (Math.abs(el.scrollTop - target) > 1) undone.push(['after', target, el.scrollTop]);
        }
        return undone;
      })()`);
      expect(undone).toEqual([]);
      await page.evaluate(frames(30));
      const moved = steps.reduce((total, step) => total - step, 0);
      expect(await page.evaluate('window.samples.at(-1).offset')).toBeCloseTo(
        -120 + moved,
        0,
      );
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

/**
 * A short chat, scrolled part-way up, is drawn as a plain list. An earlier
 * page then takes it over the size that turns virtualization on, so the list
 * is replaced under the reader.
 */
const SWITCH_FIXTURE = `
  import React, {useCallback, useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {TranscriptVirtualizer} from './src-ui/src/components/chat/TranscriptVirtualizer';
  const KEPT = 'row-41';
  window.loops = []; window.samples = [];
  addEventListener('error', (event) => window.loops.push(event.message));
  const make = (from, to) => Array.from({length: to - from}, (_, i) => ({id: 'row-' + (from + i), kind: (from + i) % 2 ? 'message:assistant' : 'message:user'}));
  const Row = ({row}) => <article data-row={row.id} style={{height: row.kind === 'message:user' ? 61 : 347, paddingBottom: 16}}>{row.id}</article>;
  window.offset = () => {
    const el = document.querySelector('#scroll'), row = el.querySelector('[data-row="' + KEPT + '"]');
    return row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top : null;
  };
  function App() {
    const ref = useRef(null), lastWrite = useRef(null), anchor = useRef(null);
    const [version, setVersion] = useState(0);
    const [rows, setRows] = useState(() => make(40, 60));
    const note = useCallback((el) => { lastWrite.current = el.scrollTop; }, []);
    window.loadEarlier = () => {
      anchor.current = {key: KEPT, offset: window.offset()};
      setVersion((value) => value + 1);
      setRows(make(0, 60));
    };
    return <div id="scroll" ref={ref} style={{height: 685, overflow: 'auto', overflowAnchor: 'none'}} onScroll={(event) => {
      if (Math.abs(event.currentTarget.scrollTop - lastWrite.current) > 1) setVersion((value) => value + 1);
    }}>
      <div style={{height: 68}}>Earlier messages</div>
      {rows.length > 40
        ? <TranscriptVirtualizer rows={rows} scrollElement={ref} onProgrammaticScroll={note} anchorVersion={version} initialAnchor={anchor.current} renderRow={(row) => <Row row={row}/>}/>
        : rows.map((row) => <div key={row.id} data-chat-message-key={row.id}><Row row={row}/></div>)}
      <div style={{height: 130}}/>
    </div>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
`;

test.for(['chromium', 'webkit'] as const)(
  'a scrolled chat keeps its row in every frame as an earlier page turns virtualization on (%s)',
  async (engine, context) => {
    const browserType = engine === 'webkit' ? webkit : chromium;
    if (engine === 'webkit' && !existsSync(webkit.executablePath()))
      context.skip('Playwright WebKit is not installed');
    const { browser, page, errors } = await scrollBrowserFixture(
      SWITCH_FIXTURE,
      [],
      {},
      undefined,
      { browserType },
    );
    try {
      await page.locator('[data-row="row-59"]').waitFor();
      await page.evaluate(
        `document.querySelector('#scroll').scrollTop = 456; ${frames(3)}`,
      );
      const before = (await page.evaluate('window.offset()')) as number;
      expect(before).toBeLessThan(-100);
      await page.evaluate(`(() => {
        window.loadEarlier();
        const tick = () => { window.samples.push(window.offset()); requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      })()`);
      await page.evaluate(frames(60));
      const samples = (await page.evaluate('window.samples')) as (
        | number
        | null
      )[];
      expect(
        await page
          .getByTestId('virtualized-transcript-spacer')
          .getAttribute('data-transcript-row-count'),
      ).toBe('60');
      expect(samples.length).toBeGreaterThan(30);
      expect(samples).not.toContain(null);
      expect(
        Math.max(...samples.map((offset) => Math.abs(offset! - before))),
        `the kept row moved: ${JSON.stringify(samples)}`,
      ).toBeLessThanOrEqual(1);
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

/**
 * A chat reopened at the message somebody was reading, near its end, while the
 * messages below that one still change size. `window.short` draws them as
 * small as their placeholders, which leaves the list too short for the place
 * (`'all'`: so short that it fits the screen and has nothing to scroll).
 */
const REOPEN_FIXTURE = `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {TranscriptVirtualizer} from './src-ui/src/components/chat/TranscriptVirtualizer';
  const READ = {key: 'row-70', offset: -40};
  window.loops = [];
  addEventListener('error', (event) => window.loops.push(event.message));
  const rows = Array.from({length: 80}, (_, i) => ({id: 'row-' + i, index: i, kind: i % 2 ? 'message:assistant' : 'message:user'}));
  window.state = () => {
    const el = document.querySelector('#scroll'), row = el.querySelector('[data-transcript-row="row-70"]');
    const below = (node) => node.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll('[data-transcript-row]')].find((node) => below(node) >= 0);
    return {
      offset: row ? below(row) : null,
      first: first ? {row: first.dataset.transcriptRow, offset: below(first)} : null,
      top: el.scrollTop,
      end: el.scrollHeight - el.clientHeight,
    };
  };
  function App() {
    const ref = useRef(null), byHand = useRef(false);
    const [version, setVersion] = useState(0);
    const [read, setRead] = useState(READ);
    const [short, setShort] = useState(false);
    const [ready, setReady] = useState(false);
    React.useLayoutEffect(() => setReady(true), []);
    window.short = setShort;
    const height = (row) => (short === 'all' ? 8 : short && row.index > 70 ? 20 : row.kind === 'message:user' ? 77 : 363);
    return <div>
      <div id="scroll" ref={ref} style={{height: 685, overflow: 'auto', overflowAnchor: 'none'}}
        // The chat forgets the place once somebody has scrolled by hand.
        onWheel={() => { byHand.current = true; }}
        onScroll={() => {
          if (!byHand.current) return;
          setRead(undefined);
          setVersion((value) => value + 1);
        }}>
        {ready && <TranscriptVirtualizer rows={rows} scrollElement={ref} anchorVersion={version}
          restoreAnchor={read} restoreAnchorVersion={0}
          renderRow={(row) => <article style={{height: height(row)}}>{row.id}</article>}/>}
      </div>
    </div>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
`;

interface Place {
  /** Where the message somebody was reading stands. */
  offset: number | null;
  /** The first whole message in view. */
  first: { row: string; offset: number } | null;
  top: number;
  end: number;
}

const reopenAt = async (
  engine: 'chromium' | 'webkit',
  context: { skip: (note: string) => void },
) => {
  if (engine === 'webkit' && !existsSync(webkit.executablePath()))
    context.skip('Playwright WebKit is not installed');
  const fixture = await scrollBrowserFixture(
    REOPEN_FIXTURE,
    [],
    {},
    undefined,
    {
      browserType: engine === 'webkit' ? webkit : chromium,
    },
  );
  const { page } = fixture;
  const place = () => page.evaluate('window.state()') as Promise<Place>;
  await page.locator('[data-transcript-row="row-70"]').waitFor();
  await page.evaluate(frames(30));
  const read = await place();
  expect(read.offset).toBeCloseTo(-40, 0);
  return { ...fixture, place, read };
};

/** The list is now too short for the place, and the browser sits at its end. */
const expectAtTheEnd = (now: Place, read: Place) => {
  expect(now.end, 'the shorter list ends above the place').toBeLessThan(
    read.top - 100,
  );
  expect(now.top).toBeCloseTo(now.end, 0);
};

test.for([
  ['chromium', 'in view'],
  ['chromium', 'fitting the screen'],
  ['webkit', 'in view'],
  ['webkit', 'fitting the screen'],
] as const)(
  'a list that was too short for a while brings the reader back to their message (%s, %s)',
  async ([engine, where], context) => {
    const { browser, page, errors, place, read } = await reopenAt(
      engine,
      context,
    );
    try {
      const short = where === 'fitting the screen' ? "'all'" : 'true';
      await page.evaluate(`window.short(${short}); ${frames(6)}`);
      expectAtTheEnd(await place(), read);
      if (where === 'fitting the screen')
        expect((await place()).end, 'nothing to scroll').toBe(0);
      await page.evaluate(`window.short(false); ${frames(30)}`);
      expect((await place()).offset).toBeCloseTo(-40, 0);
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.for(['chromium', 'webkit'] as const)(
  'somebody who scrolls by hand while the list is too short stays where they went (%s)',
  async (engine, context) => {
    const { browser, page, errors, place, read } = await reopenAt(
      engine,
      context,
    );
    try {
      await page.evaluate(`window.short(true); ${frames(6)}`);
      expectAtTheEnd(await place(), read);
      await page.mouse.move(200, 300);
      await page.mouse.wheel(0, -900);
      // Messages above get their real height as they come into view, so the
      // scroll position may change; what stands in front of the reader may not.
      await expect
        .poll(async () => Number((await place()).first?.row.slice(4)))
        .toBeLessThan(68);
      await page.evaluate(frames(20));
      const gone = await place();
      await page.evaluate(`window.short(false); ${frames(30)}`);
      const after = await place();
      expect(after.first?.row).toBe(gone.first?.row);
      expect(after.first?.offset).toBeCloseTo(gone.first!.offset, 0);
      expect(await page.evaluate('window.loops')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
