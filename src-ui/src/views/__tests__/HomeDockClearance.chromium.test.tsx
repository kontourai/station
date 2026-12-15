/**
 * @vitest-environment jsdom
 *
 * First-run Home on a phone, in a real engine, where layout is decided: the
 * collapsed chat dock lies over the bottom of the screen, so the route's
 * scroller must end at the dock and Home's last control must be reachable
 * above it. jsdom resolves no layout, so the shell's own outlet (`.app__main`
 * > `.main-content` > `.content-view`), the collapsed dock and Home's
 * first-run blocks are put into Chromium with the cascade-resolved app
 * stylesheet and measured after the scroller is dragged to its end.
 *
 * The reservation under test is the shell's: `--dock-bottom-clearance`,
 * applied as the outlet's bottom margin on a phone with a collapsed dock
 * (index.css). Home reserves nothing of its own.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../../index.css',
  '../../app-shell/route-transition.css',
  '../connections-hub/ConnectStationDialog.css',
  '../HomeView.css',
  '../../components/home/EngineChoice.css',
  '../../components/home/FoundEngines.css',
  '../../components/home/HomeSlotNarrow.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const CARD = (name: string) => `
  <li class="engine-choice__card">
    <div class="engine-choice__head"><h2 class="engine-choice__name">${name}</h2></div>
    <p class="engine-choice__blurb">A coding engine. Sign in with a subscription or use an API key.</p>
    <div class="engine-choice__action"><button type="button" class="button">Install ${name}</button></div>
  </li>`;

/** First-run Home's blocks in the order the page draws them (`first-run-05`). */
const MARKUP = `
<div class="app app--with-sidebar">
  <div class="app__main">
    <div id="toolbar" style="height: 53px; flex: none">Station</div>
    <main class="main-content" id="station-main">
      <div class="content-view fold-avoid-crease">
        <div class="route-transition">
          <section class="home-view">
            <section>
              <section class="engine-choice" data-testid="home-engine-choice">
                <p class="engine-choice__heading">Pick what will do the work</p>
                <p class="engine-choice__lede">Station runs coding engines for you, and none are on this computer yet. Choose one to start, and add others whenever you like.</p>
                <ul class="engine-choice__cards">${CARD('Claude Code')}${CARD('Codex')}${CARD("Station's own engine")}</ul>
              </section>
              <div class="home-view__start home-view__welcome">
                <form class="start-composer start-composer--first-run" aria-label="Start work" style="min-height: 299px">
                  <textarea aria-label="What should it do?"></textarea>
                  <button type="button" disabled>Start</button>
                </form>
              </div>
              <section class="home-found">
                <nav class="home-found__links" aria-label="Next steps" id="next-steps">
                  <button type="button" class="button button--ghost">Already installed one? Check again</button>
                  <span class="home-found__dot" aria-hidden="true">&middot;</span>
                  <button type="button" class="button button--ghost">See every engine Station supports</button>
                </nav>
              </section>
              <section class="home-card" style="min-height: 493px">
                <button type="button" class="button button--ghost">Choose a default</button>
                <div class="home-card__below" style="min-height: 370px">
                  <div class="home-card__footer"><button type="button" class="button" id="last-control">Save choice</button></div>
                </div>
              </section>
            </section>
          </section>
        </div>
      </div>
    </main>
    <div class="chat-dock is-collapsed" id="dock" style="height: var(--chat-dock-header-height)">
      <div class="chat-dock__header">Chats</div>
    </div>
  </div>
</div>`;

// The connection owner renders this notice before the app in #root.
const PEER_NOTICE = `
<aside class="connect-station-status">
  <span>Peer Station: Waiting for approval · 482 913</span>
  <button type="button" class="button">Review Station connection</button>
</aside>`;

interface Measured {
  dockTop: number;
  dockHeight: number;
  scrollerBottom: number;
  scrollerMax: number;
  lastControlBottom: number;
  nextStepsBottom: number;
  clearance: string;
}

async function measure(
  width: number,
  height: number,
  headingMaxWidth: string | null,
  css: string,
  notice = '',
): Promise<Measured> {
  assertNoImportsSurvive(css);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({
        viewport: { width, height },
        hasTouch: true,
        isMobile: true,
      })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>${
        headingMaxWidth
          ? `<style>.engine-choice__heading { max-width: ${headingMaxWidth} !important; }</style>`
          : ''
      }</head><body style="margin:0"><div id="root">${notice}${MARKUP}</div></body></html>`,
    );
    // The shell publishes the collapsed bar's height as this variable at run
    // time (`regions/region-clearance.ts`); the bar is the 53px phone header.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--dock-slot-size', '53px');
    });
    return await page.evaluate(() => {
      const scroller = document.querySelector('.content-view') as HTMLElement;
      // Drag the scroller to its end, as a person does.
      scroller.scrollTop = scroller.scrollHeight;
      const dock = (
        document.querySelector('#dock') as HTMLElement
      ).getBoundingClientRect();
      const bottomOf = (selector: string) =>
        (
          document.querySelector(selector) as HTMLElement
        ).getBoundingClientRect().bottom;
      return {
        dockTop: dock.top,
        dockHeight: dock.height,
        scrollerBottom: scroller.getBoundingClientRect().bottom,
        scrollerMax: scroller.scrollHeight - scroller.clientHeight,
        lastControlBottom: bottomOf('#last-control'),
        nextStepsBottom: bottomOf('#next-steps'),
        clearance: getComputedStyle(document.documentElement)
          .getPropertyValue('--dock-bottom-clearance')
          .trim(),
      };
    });
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)(
  'first-run Home keeps its last control clear of the collapsed dock on a phone',
  () => {
    test('a pending peer approval leaves the Home scrollport above Chats', async () => {
      const result = await measure(390, 844, null, CSS, PEER_NOTICE);
      expect(result.dockTop).toBe(844 - 53);
      expect(result.scrollerBottom).toBeLessThanOrEqual(result.dockTop);
      expect(result.lastControlBottom).toBeLessThanOrEqual(result.dockTop);
    });

    test.each([
      // The gallery's heading width: a two-line heading, so a fractional height.
      [390, 844, '250px'],
      [390, 844, null],
      [360, 640, null],
    ])(
      'at %ix%i (heading max width %s) the scroller ends at the dock and the last control ends above it',
      async (width, height, headingMaxWidth) => {
        const result = await measure(width, height, headingMaxWidth, CSS);
        // The page is taller than the screen, so there is a scroller to drag.
        expect(result.scrollerMax).toBeGreaterThan(200);
        // The dock is the phone's 53px bar over the bottom of the screen.
        expect(result.dockHeight).toBe(53);
        expect(result.dockTop + result.dockHeight).toBeCloseTo(height, 0);
        // The scroller ends at the dock instead of running under it.
        expect(result.scrollerBottom).toBeLessThanOrEqual(result.dockTop);
        // Home's last control, and the row of plain ways above it, are clear.
        expect(result.lastControlBottom).toBeLessThanOrEqual(result.dockTop);
        expect(result.nextStepsBottom).toBeLessThanOrEqual(result.dockTop);
      },
      60_000,
    );
  },
);
