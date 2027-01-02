import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type CDPSession,
  expect,
  type Page,
  type Route,
  type TestInfo,
} from '@playwright/test';

/**
 * What the eye catches between a launch and a settled screen.
 *
 * Installed before the document's own scripts run, the probe samples every
 * animation frame from navigation start until nothing on screen has changed,
 * and no placeholder has shown, for `settleFrames` frames (or the cap). It records:
 *
 * - `frames`: a per-frame timeline (callback time, gap, DOM mutations,
 *   visible box changes, live skeletons).
 * - `pops`: viewport-visible boxes that appear, move more than 1px, resize
 *   or disappear, each counted once at its outermost changing element (a
 *   container that moves carries its rows; a list that grows is counted at
 *   the rows it gained), keyed by a content-free selector: tag, test id and
 *   up to three classes. A box replaced in one frame by an identical box is
 *   invisible and is kept apart as a `remount`; one that disappears and
 *   returns at the same place within 500ms is a `flicker`.
 * - `layoutShifts`: Layout Instability records with sources, including the
 *   ones a recent input excludes from CLS.
 * - `colors`: every change of `data-theme` or the computed background of
 *   html, body and #root.
 * - `fonts`: face load completions and font resource timing.
 * - `skeletons`: each placeholder selector's first and last visible frame.
 * - `startup`: when the launch screen covered the app, began to leave and
 *   was removed. Pops while it covers the app are counted separately
 *   (`hiddenPops`): nobody sees them.
 *
 * Boxes inside an element running an infinite animation are not tracked,
 * so a spinner does not keep the screen "unsettled"; finite animations are
 * tracked and their events marked `animated`. Frame times are taken when the
 * rAF callback runs, so they approximate paint, not presentation.
 */
export interface BootPopEvent {
  t: number;
  kind: 'appear' | 'disappear' | 'move' | 'resize';
  key: string;
  dx?: number;
  dy?: number;
  dw?: number;
  dh?: number;
  rect: number[];
  animated: boolean;
}

export interface BootStabilityReport {
  url: string;
  viewport: { width: number; height: number };
  settled: boolean;
  settledAtMs: number;
  lastChangeMs: number;
  firstAppFrameMs: number | null;
  revealedAtMs: number | null;
  startup: {
    present: boolean;
    leavingAtMs: number | null;
    removedAtMs: number | null;
  };
  frameCount: number;
  longFrames: number;
  longestFrameGapMs: number;
  pops: { total: number; byKey: Record<string, Record<string, number>> };
  hiddenPops: number;
  animatedPops: number;
  remounts: Record<string, number>;
  flickers: Record<string, number>;
  layoutShift: {
    total: number;
    unexpected: number;
    count: number;
    afterReveal: number;
    topSources: { node: string; value: number }[];
  };
  colors: {
    t: number;
    theme: string | null;
    html: string;
    body: string;
    root: string;
  }[];
  colorChangesAfterFirstPaint: number;
  /**
   * Each status line of a full-screen preparing surface that the app drew
   * itself (not the launch splash), with when it first showed.
   */
  preparing: { t: number; message: string }[];
  fonts: {
    loadingDone: { t: number; families: string[] }[];
    resources: { name: string; start: number; end: number }[];
  };
  /**
   * Each placeholder selector's first and last visible frame, and the
   * ancestors it first showed under (content-free selectors, innermost first).
   */
  skeletons: Record<
    string,
    { first: number; last: number; max: number; under: string }
  >;
  /** Resource timing: path only, never a query string. */
  requests: { name: string; start: number; end: number }[];
  /** Boxes visible in the final frame, including those that never moved. */
  visibleKeys: string[];
  events: BootPopEvent[];
  frames: { t: number; m: number; e: number; s: number }[];
}

declare global {
  interface Window {
    __stationBootProbe?: {
      done: boolean;
      report: () => Omit<BootStabilityReport, 'url' | 'viewport'>;
    };
  }
}

export interface BootProbeOptions {
  /** Consecutive unchanged frames that count as settled. */
  settleFrames?: number;
  /** Stop sampling this long after navigation start. */
  capMs?: number;
}

/**
 * Registers the probe for every document the page loads. Call before the
 * navigation to measure; each new document starts its own timeline.
 */
export async function installBootStabilityProbe(
  page: Page,
  options: BootProbeOptions = {},
): Promise<void> {
  await page.addInitScript(
    ({ settleFrames, capMs }) => {
      const now = () => performance.now();
      performance.setResourceTimingBufferSize(5000);
      const STARTUP = '.station-startup-frame, #root > .station-startup';
      const SKELETON =
        '.skeleton, .skeleton-list, .route-pending, [aria-busy="true"], [class*="skeleton"], [class*="placeholder"]';
      const describe = (node: Element) => {
        const testId = node.getAttribute('data-testid');
        const id = node.id && !/\d/.test(node.id) ? `#${node.id}` : '';
        return [
          node.tagName.toLowerCase(),
          id,
          testId ? `[data-testid=${testId}]` : '',
          ...[...node.classList]
            .filter((name) => !/\d{3,}/.test(name))
            .slice(0, 3)
            .map((name) => `.${name}`),
        ]
          .join('')
          .slice(0, 140);
      };
      const round = (value: number) => Math.round(value);
      type Box = { x: number; y: number; w: number; h: number };
      const boxes = new Map<Element, Box>();
      const events: BootPopEvent[] = [];
      const remounts: Record<string, number> = {};
      const frames: { t: number; m: number; e: number; s: number }[] = [];
      const colors: BootStabilityReport['colors'] = [];
      const skeletons: BootStabilityReport['skeletons'] = {};
      const loadingDone: { t: number; families: string[] }[] = [];
      const shifts: {
        t: number;
        value: number;
        recent: boolean;
        sources: string[];
      }[] = [];
      let mutations = 0;
      let lastFrame = 0;
      let longFrames = 0;
      let longestGap = 0;
      let quietFrames = 0;
      let lastChange = 0;
      let firstAppFrame: number | null = null;
      let startupPresent = false;
      let leavingAt: number | null = null;
      let removedAt: number | null = null;
      let settled = false;
      let done = false;
      let lastColor = '';
      const preparing: { t: number; message: string }[] = [];
      let lastPreparing = '';

      new MutationObserver((records) => {
        mutations += records.length;
      }).observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as (PerformanceEntry & {
            value: number;
            hadRecentInput: boolean;
            sources?: readonly { node?: Node | null }[];
          })[]) {
            shifts.push({
              t: entry.startTime,
              value: entry.value,
              recent: entry.hadRecentInput,
              sources: (entry.sources ?? [])
                .map((source) =>
                  source.node instanceof Element
                    ? describe(source.node)
                    : (source.node?.nodeName ?? 'unknown'),
                )
                .slice(0, 5),
            });
          }
        }).observe({ type: 'layout-shift', buffered: true });
      } catch {
        // Layout Instability is Chromium-only.
      }
      document.fonts?.addEventListener('loadingdone', (event) => {
        loadingDone.push({
          t: now(),
          families: [
            ...new Set(
              (event as FontFaceSetLoadEvent).fontfaces.map(
                (face) => `${face.family} ${face.weight}`,
              ),
            ),
          ],
        });
      });

      const readColors = (t: number) => {
        const html = document.documentElement;
        const body = document.body;
        const root = document.getElementById('root');
        const sample = {
          t: round(t),
          theme: html.getAttribute('data-theme'),
          html: getComputedStyle(html).backgroundColor,
          body: body ? getComputedStyle(body).backgroundColor : '',
          root: root ? getComputedStyle(root).backgroundColor : '',
        };
        const signature = `${sample.theme}|${sample.html}|${sample.body}|${sample.root}`;
        if (signature !== lastColor) {
          lastColor = signature;
          colors.push(sample);
        }
      };

      const scan = (t: number, covered: boolean) => {
        const vw = innerWidth;
        const vh = innerHeight;
        const perpetual = new Set<Element>();
        const animating = new Set<Element>();
        for (const animation of document.getAnimations()) {
          const target = (animation.effect as KeyframeEffect | null)?.target;
          if (!target || animation.playState !== 'running') continue;
          if (animation.effect?.getComputedTiming().iterations === Infinity)
            perpetual.add(target);
          else animating.add(target);
        }
        const underAny = (node: Element, set: Set<Element>) => {
          if (set.size === 0) return false;
          for (let at: Element | null = node; at; at = at.parentElement)
            if (set.has(at)) return true;
          return false;
        };
        const seen = new Set<Element>();
        const frameEvents = new Map<Element, BootPopEvent>();
        const body = document.body;
        if (!body) return 0;
        const all = body.getElementsByTagName('*');
        for (let index = 0; index < all.length; index++) {
          const node = all[index] as Element;
          if (node.closest(STARTUP)) continue;
          if (node.parentElement?.closest('svg')) continue;
          if (underAny(node, perpetual)) continue;
          const r = node.getBoundingClientRect();
          const inView =
            r.width > 0 &&
            r.height > 0 &&
            r.bottom > 0 &&
            r.right > 0 &&
            r.top < vh &&
            r.left < vw &&
            node.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            });
          const previous = boxes.get(node);
          if (!inView) {
            if (previous) {
              frameEvents.set(node, {
                t,
                kind: 'disappear',
                key: describe(node),
                rect: [previous.x, previous.y, previous.w, previous.h],
                animated: false,
              });
              boxes.delete(node);
            }
            continue;
          }
          seen.add(node);
          const box = {
            x: round(r.x),
            y: round(r.y),
            w: round(r.width),
            h: round(r.height),
          };
          boxes.set(node, box);
          const animated = underAny(node, animating);
          if (!previous) {
            frameEvents.set(node, {
              t,
              kind: 'appear',
              key: describe(node),
              rect: [box.x, box.y, box.w, box.h],
              animated,
            });
            continue;
          }
          const dx = box.x - previous.x;
          const dy = box.y - previous.y;
          const dw = box.w - previous.w;
          const dh = box.h - previous.h;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
            frameEvents.set(node, {
              t,
              kind: 'move',
              key: describe(node),
              dx,
              dy,
              rect: [box.x, box.y, box.w, box.h],
              animated,
            });
          else if (Math.abs(dw) > 1 || Math.abs(dh) > 1)
            frameEvents.set(node, {
              t,
              kind: 'resize',
              key: describe(node),
              dw,
              dh,
              rect: [box.x, box.y, box.w, box.h],
              animated,
            });
        }
        // Removed nodes: tracked last frame, gone from the document now.
        for (const [node, previous] of boxes) {
          if (seen.has(node)) continue;
          boxes.delete(node);
          frameEvents.set(node, {
            t,
            kind: 'disappear',
            key: describe(node),
            rect: [previous.x, previous.y, previous.w, previous.h],
            animated: false,
          });
        }
        // Count each change once, at its outermost element; a resize at its
        // innermost (an ancestor grows because its content did).
        const withChildChange = new Set<Element>();
        for (const node of frameEvents.keys())
          if (node.parentElement) withChildChange.add(node.parentElement);
        const kept: BootPopEvent[] = [];
        for (const [node, event] of frameEvents) {
          const parent = node.parentElement;
          const parentEvent = parent ? frameEvents.get(parent) : undefined;
          if (event.kind === 'appear' || event.kind === 'disappear') {
            if (parentEvent?.kind === event.kind) continue;
          } else if (event.kind === 'move') {
            if (
              parentEvent?.kind === 'move' &&
              parentEvent.dx === event.dx &&
              parentEvent.dy === event.dy
            )
              continue;
          } else if (withChildChange.has(node)) continue;
          kept.push(event);
        }
        // A box that left and an identical one that arrived in the same
        // frame never looked different: a remount, not a pop.
        const appeared = new Map<string, BootPopEvent[]>();
        for (const event of kept)
          if (event.kind === 'appear') {
            const id = `${event.key}|${event.rect.join(',')}`;
            appeared.set(id, [...(appeared.get(id) ?? []), event]);
          }
        const visible: BootPopEvent[] = [];
        const swallowed = new Set<BootPopEvent>();
        for (const event of kept) {
          if (event.kind !== 'disappear') continue;
          const twin = appeared
            .get(`${event.key}|${event.rect.join(',')}`)
            ?.find((candidate) => !swallowed.has(candidate));
          if (!twin) continue;
          swallowed.add(twin);
          swallowed.add(event);
          remounts[event.key] = (remounts[event.key] ?? 0) + 1;
        }
        for (const event of kept)
          if (!swallowed.has(event)) visible.push(event);
        for (const event of visible)
          events.push(
            covered ? { ...event, key: `(covered) ${event.key}` } : event,
          );
        return visible.length;
      };

      const sample = () => {
        const t = now();
        const gap = lastFrame ? t - lastFrame : 0;
        lastFrame = t;
        if (gap > 50) longFrames++;
        longestGap = Math.max(longestGap, gap);
        readColors(t);
        const startup = document.querySelector(STARTUP);
        // While it fades out, the app shows through it.
        const leaving = Boolean(
          document.querySelector('.station-startup--leaving'),
        );
        const covered = Boolean(startup) && !leaving;
        if (startup) {
          startupPresent = true;
          if (leavingAt === null && leaving) leavingAt = t;
        } else if (startupPresent && removedAt === null) removedAt = t;
        const appRoot = document.querySelector(
          '#root > :not(.station-startup)',
        );
        if (firstAppFrame === null && appRoot) firstAppFrame = t;
        const preparingLine = document.querySelector(
          '#root .station-preparing .station-preparing__message',
        );
        const preparingText = preparingLine?.textContent ?? '';
        if (preparingText && preparingText !== lastPreparing)
          preparing.push({ t: round(t), message: preparingText.slice(0, 80) });
        lastPreparing = preparingText;
        const frameMutations = mutations;
        mutations = 0;
        const changed = scan(t, covered);
        let live = 0;
        for (const node of document.querySelectorAll(SKELETON)) {
          if (node.closest(STARTUP)) continue;
          if (
            !node.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            })
          )
            continue;
          const r = node.getBoundingClientRect();
          if (r.width === 0 || r.height === 0 || r.top >= innerHeight) continue;
          live++;
          const parent = node.parentElement;
          const key = `${describe(node)} in ${parent ? describe(parent) : '-'}`;
          const under: string[] = [];
          for (
            let at = parent?.parentElement;
            at && at !== document.body && under.length < 5;
            at = at.parentElement
          )
            under.push(describe(at));
          skeletons[key] ??= {
            first: round(t),
            last: round(t),
            max: 0,
            under: under.join(' < '),
          };
          const entry = skeletons[key];
          entry.last = round(t);
          entry.max = Math.max(entry.max, 1);
        }
        frames.push({ t: round(t), m: frameMutations, e: changed, s: live });
        // A placeholder on screen is a wait, not a settled screen: a late
        // answer that would replace it is still to come.
        if (
          frameMutations > 0 ||
          changed > 0 ||
          covered ||
          !appRoot ||
          live > 0
        ) {
          quietFrames = 0;
          if (changed > 0 || frameMutations > 0) lastChange = t;
        } else quietFrames++;
        if (appRoot && !covered && quietFrames >= settleFrames) {
          settled = true;
          done = true;
          return;
        }
        if (t >= capMs) {
          done = true;
          return;
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);

      window.__stationBootProbe = {
        get done() {
          return done;
        },
        report() {
          const revealedAt =
            leavingAt ?? removedAt ?? (startupPresent ? null : firstAppFrame);
          const visibleEvents = events.filter(
            (event) => !event.key.startsWith('(covered)'),
          );
          const byKey: Record<string, Record<string, number>> = {};
          for (const event of visibleEvents) {
            byKey[event.key] ??= {};
            const entry = byKey[event.key];
            entry[event.kind] = (entry[event.kind] ?? 0) + 1;
          }
          const flickers: Record<string, number> = {};
          for (const [index, gone] of visibleEvents.entries()) {
            if (gone.kind !== 'disappear') continue;
            const back = visibleEvents
              .slice(index + 1)
              .find(
                (event) =>
                  event.kind === 'appear' &&
                  event.key === gone.key &&
                  event.t - gone.t <= 500 &&
                  Math.abs(event.rect[0] - gone.rect[0]) <= 2 &&
                  Math.abs(event.rect[1] - gone.rect[1]) <= 2,
              );
            if (back) flickers[gone.key] = (flickers[gone.key] ?? 0) + 1;
          }
          const bySource = new Map<string, number>();
          for (const shift of shifts)
            for (const source of shift.sources)
              bySource.set(source, (bySource.get(source) ?? 0) + shift.value);
          const firstPaint = colors.find((entry) => entry.t >= 0);
          return {
            settled,
            settledAtMs: round(lastFrame),
            lastChangeMs: round(lastChange),
            firstAppFrameMs:
              firstAppFrame === null ? null : round(firstAppFrame),
            revealedAtMs: revealedAt === null ? null : round(revealedAt),
            startup: {
              present: startupPresent,
              leavingAtMs: leavingAt === null ? null : round(leavingAt),
              removedAtMs: removedAt === null ? null : round(removedAt),
            },
            frameCount: frames.length,
            longFrames,
            longestFrameGapMs: round(longestGap),
            pops: { total: visibleEvents.length, byKey },
            hiddenPops: events.length - visibleEvents.length,
            animatedPops: visibleEvents.filter((event) => event.animated)
              .length,
            remounts,
            flickers,
            layoutShift: {
              total: shifts.reduce((sum, shift) => sum + shift.value, 0),
              unexpected: shifts
                .filter((shift) => !shift.recent)
                .reduce((sum, shift) => sum + shift.value, 0),
              count: shifts.length,
              afterReveal: shifts
                .filter((shift) => revealedAt !== null && shift.t >= revealedAt)
                .reduce((sum, shift) => sum + shift.value, 0),
              topSources: [...bySource.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 12)
                .map(([node, value]) => ({ node, value })),
            },
            colors,
            colorChangesAfterFirstPaint: firstPaint
              ? colors.filter(
                  (entry) =>
                    entry !== firstPaint &&
                    (revealedAt === null || entry.t >= revealedAt),
                ).length
              : 0,
            fonts: {
              loadingDone,
              resources: performance
                .getEntriesByType('resource')
                .filter((entry) => /\.woff2?(\?|$)/.test(entry.name))
                .map((entry) => ({
                  name: new URL(entry.name).pathname.split('/').pop() ?? '',
                  start: round(entry.startTime),
                  end: round((entry as PerformanceResourceTiming).responseEnd),
                })),
            },
            preparing,
            skeletons,
            requests: performance
              .getEntriesByType('resource')
              .filter((entry) => !/\/assets\/[^/]+\.js$/.test(entry.name))
              .map((entry) => ({
                name: new URL(entry.name).pathname.slice(0, 120),
                start: round(entry.startTime),
                end: round((entry as PerformanceResourceTiming).responseEnd),
              }))
              .slice(0, 400),
            visibleKeys: [...new Set(Array.from(boxes.keys(), describe))],
            events: events.slice(0, 600),
            frames: frames.slice(0, 1500),
          };
        },
      };
    },
    {
      settleFrames: options.settleFrames ?? 30,
      capMs: options.capMs ?? 15_000,
    },
  );
}

/** Waits for the current document's probe to settle (or reach its cap). */
export async function readBootStability(
  page: Page,
  timeoutMs = 30_000,
): Promise<BootStabilityReport> {
  await page.waitForFunction(
    () => window.__stationBootProbe?.done === true,
    null,
    {
      timeout: timeoutMs,
      polling: 100,
    },
  );
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  const report = await page.evaluate(() => window.__stationBootProbe!.report());
  return {
    url: new URL(page.url()).pathname + new URL(page.url()).search,
    viewport,
    ...report,
  };
}

/** Per-read latency for staging the order boot data arrives in. */
export type BootReadDelays = Array<[RegExp, number]>;

/**
 * A realistic established-user arrival order: access first, then the
 * project list, account preferences and appearance, then sessions and Tasks.
 */
export const REALISTIC_BOOT_DELAYS: BootReadDelays = [
  [/^\/api\/auth\/authority$/, 40],
  [/^\/\.well-known\/station\/v1$/, 30],
  [/^\/api\/me\/preferences$/, 160],
  [/^\/api\/me\/appearance$/, 180],
  [/^\/api\/projects$/, 120],
  [/^\/api\/projects\/[^/]+\/layouts$/, 180],
  [/^\/api\/orchestration\/sessions\/read-model$/, 260],
  [/^\/api\/tasks$/, 300],
  [/^\/api\/conversations$/, 280],
  [/^\/api\/feature-previews$/, 140],
  [/^\/api\/plugins$/, 200],
  [/^\/api\/(agents|models|connections\/agents)$/, 150],
  [/^\/api\//, 90],
];

/** Multiplies every delay; a slow network keeps the same order. */
export function scaleBootDelays(
  delays: BootReadDelays,
  factor: number,
): BootReadDelays {
  return delays.map(([pattern, ms]) => [pattern, ms * factor]);
}

/**
 * Delays matching fixture reads, then hands them to the fixtures already
 * registered (Playwright runs the last-registered route first), so every
 * read is still answered by its declared model or rejected.
 */
export async function stageBootReads(
  page: Page,
  delays: BootReadDelays,
): Promise<void> {
  await page.route(
    (url) =>
      url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/.well-known/'),
    async (route: Route) => {
      const path = new URL(route.request().url()).pathname;
      const delay = delays.find(([pattern]) => pattern.test(path))?.[1] ?? 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      await route.fallback();
    },
  );
}

/**
 * Holds back the app's own chunks whose file name matches `name` (a
 * production build's `Name-hash.js`, or a development module's `Name.tsx`),
 * as a slow disk or network delivers them.
 *
 * Station's service worker answers chunk requests itself, out of a route's
 * reach, so a caller blocks service workers (`serviceWorkers: 'block'`).
 */
export async function delayAppChunks(
  page: Page,
  { name, delayMs }: { name: RegExp; delayMs: number },
): Promise<string[]> {
  const delayed: string[] = [];
  await page.route(
    (url) => {
      const file = url.pathname.split('/').pop() ?? '';
      return /\.(js|tsx?)$/.test(file) && name.test(file);
    },
    async (route: Route) => {
      delayed.push(route.request().url());
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await route.fallback();
    },
  );
  return delayed;
}

/**
 * Resolves once the query cache has been written to IndexedDB under its
 * authority's key (`AUTHORITY_CACHE_KEY_PREFIX` in
 * src-ui/src/lib/authorityNamespace.ts), so a reload restores it.
 */
export async function waitForPersistedQueryCache(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        JSON.stringify(
          await page.context().storageState({ indexedDB: true }),
        ).includes('station-query-cache-v1::'),
      { timeout: 10_000 },
    )
    .toBe(true);
}

/**
 * A CDP screencast of one navigation, saved as numbered JPEGs with their
 * offset from the document's time origin, for inspecting frames by eye.
 */
export async function startBootFilmstrip(
  page: Page,
  info: TestInfo,
  name: string,
) {
  const directory = join(info.outputDir, `filmstrip-${name}`);
  mkdirSync(directory, { recursive: true });
  const session: CDPSession = await page.context().newCDPSession(page);
  const frames: { file: string; epochMs: number }[] = [];
  session.on('Page.screencastFrame', (frame) => {
    const file = `${String(frames.length).padStart(4, '0')}.jpg`;
    writeFileSync(join(directory, file), Buffer.from(frame.data, 'base64'));
    frames.push({ file, epochMs: (frame.metadata.timestamp ?? 0) * 1000 });
    void session
      .send('Page.screencastFrameAck', { sessionId: frame.sessionId })
      .catch(() => {});
  });
  await session.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 70,
    everyNthFrame: 1,
  });
  return async () => {
    await session.send('Page.stopScreencast').catch(() => {});
    const origin = await page.evaluate(() => performance.timeOrigin);
    writeFileSync(
      join(directory, 'frames.json'),
      JSON.stringify(
        frames.map((frame) => ({
          ...frame,
          t: Math.round(frame.epochMs - origin),
        })),
        null,
        1,
      ),
    );
    await session.detach().catch(() => {});
    return directory;
  };
}
