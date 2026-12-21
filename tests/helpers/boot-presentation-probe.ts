import { expect, type Page } from '@playwright/test';

/**
 * A per-frame recorder for a cold launch, installed before the document
 * parses: what the eye sees from navigation until the page settles.
 *
 * Each animation frame records the launch splash's state, whether a React
 * preparing surface (`StationPreparingSurface`) can be seen, which Home is on
 * screen and the colour filling the page. Layout shifts keep their sources.
 * Frame times are taken when each requestAnimationFrame callback runs, not at
 * compositor presentation.
 */
interface BootFrame {
  t: number;
  splash: 'none' | 'shown' | 'leaving';
  /** Ordinal of the startup surface on screen (0 none, 1 the splash, 2+ later ones). */
  surface: number;
  /** The app under the splash can be seen: no splash, or one below full opacity. */
  appVisible: boolean;
  /** none, placeholder, composed, welcome or engine-choice. */
  home: string;
  /** The colour filling the page: an opaque surface's, else the first opaque layer. */
  fill: string;
}

interface BootShift {
  t: number;
  value: number;
  sources: string[];
}

export interface BootRecording {
  frames: BootFrame[];
  shifts: BootShift[];
}

export interface BootSummary {
  /** First frame where the app shows anything (splash gone or fading). */
  revealMs: number | null;
  /** Distinct startup surfaces seen (1: the splash alone). */
  startupSurfaces: number;
  /** Times the splash began to fade; more than one is a splash that came back. */
  splashFades: number;
  /** The Home states seen after reveal, in order, with first-frame times. */
  homeSequence: { home: string; t: number }[];
  /** The colours that filled the page, in order, from the first painted frame. */
  colorSequence: string[];
  /** Layout shift after the app first showed. */
  shiftAfterReveal: number;
  shiftSources: { source: string; value: number }[];
}

declare global {
  interface Window {
    __bootProbe?: BootRecording & { lastChange: number };
  }
}

/** Installs the recorder; call before `page.goto`. */
export async function installBootPresentationProbe(page: Page) {
  await page.addInitScript(() => {
    const probe: BootRecording & { lastChange: number } = {
      frames: [],
      shifts: [],
      lastChange: 0,
    };
    window.__bootProbe = probe;
    const transparent = 'rgba(0, 0, 0, 0)';
    const surfaces: Element[] = [];
    const keyOf = (element: Element): string => {
      const parts: string[] = [];
      let node: Element | null = element;
      for (let depth = 0; node && node.id !== 'root' && depth < 3; depth++) {
        const className =
          typeof node.className === 'string'
            ? node.className.split(/\s+/).find(Boolean)
            : undefined;
        parts.unshift(
          `${node.tagName.toLowerCase()}${className ? `.${className}` : ''}`,
        );
        node = node.parentElement;
      }
      return parts.join('>');
    };
    const sample = (now: number) => {
      const root = document.getElementById('root');
      // Before startup-presentation runs, the splash is still in #root.
      const splash =
        document.querySelector('.station-startup-frame .station-startup') ??
        document.querySelector(
          '#root > .station-startup:not(.station-preparing)',
        );
      const splashOpacity = splash
        ? Number(getComputedStyle(splash).opacity)
        : 0;
      const appVisible =
        (!splash || splashOpacity < 0.999) && Boolean(root?.firstElementChild);
      const preparing = appVisible
        ? root?.querySelector('.station-preparing')
        : null;
      const shown = splash ?? preparing;
      if (shown && !surfaces.includes(shown)) surfaces.push(shown);
      const homeView = root?.querySelector('.home-view');
      const home = !homeView
        ? 'none'
        : homeView.querySelector('[data-testid=home-engine-choice]')
          ? 'engine-choice'
          : homeView.querySelector('.home-view__welcome')
            ? 'welcome'
            : homeView.querySelector('.home-view__start--compact')
              ? 'composed'
              : 'placeholder';
      const layers = [
        shown && splashOpacity >= 0.999 ? shown : null,
        preparing,
        root,
        document.body,
        document.documentElement,
      ];
      const fill =
        layers
          .map((layer) =>
            layer ? getComputedStyle(layer).backgroundColor : '',
          )
          .find((value) => value && value !== transparent) ?? '';
      const frame: BootFrame = {
        t: now,
        splash: !splash
          ? 'none'
          : splash.classList.contains('station-startup--leaving')
            ? 'leaving'
            : 'shown',
        surface: shown ? surfaces.indexOf(shown) + 1 : 0,
        appVisible,
        home,
        fill,
      };
      const previous = probe.frames.at(-1);
      if (
        !previous ||
        previous.splash !== frame.splash ||
        previous.surface !== frame.surface ||
        previous.home !== frame.home ||
        previous.fill !== frame.fill
      )
        probe.lastChange = now;
      probe.frames.push(frame);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as Array<
        PerformanceEntry & {
          value: number;
          sources?: Array<{ node?: Node | null }>;
        }
      >) {
        probe.lastChange = Math.max(probe.lastChange, entry.startTime);
        probe.shifts.push({
          t: entry.startTime,
          value: entry.value,
          sources: (entry.sources ?? []).map(({ node }) =>
            node instanceof Element ? keyOf(node) : String(node?.nodeName),
          ),
        });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
}

/** Waits until nothing the recorder sees has changed for `quietMs`. */
export async function waitForBootToSettle(page: Page, quietMs = 1_000) {
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          window.__bootProbe
            ? performance.now() - window.__bootProbe.lastChange
            : 0,
        ),
      { timeout: 15_000, message: 'the first launch never settled' },
    )
    .toBeGreaterThanOrEqual(quietMs);
}

export async function readBootRecording(page: Page): Promise<BootRecording> {
  return page.evaluate(() => {
    const probe = window.__bootProbe;
    if (!probe) throw new Error('boot presentation probe was not installed');
    return { frames: [...probe.frames], shifts: [...probe.shifts] };
  });
}

export function summarizeBootRecording({
  frames,
  shifts,
}: BootRecording): BootSummary {
  const revealMs = frames.find((frame) => frame.appVisible)?.t ?? null;
  const homeSequence: BootSummary['homeSequence'] = [];
  const colorSequence: string[] = [];
  let splashFades = 0;
  let previous: BootFrame | undefined;
  for (const frame of frames) {
    if (frame.splash === 'leaving' && previous?.splash !== 'leaving')
      splashFades++;
    if (frame.appVisible && homeSequence.at(-1)?.home !== frame.home)
      homeSequence.push({ home: frame.home, t: frame.t });
    if (frame.fill && colorSequence.at(-1) !== frame.fill)
      colorSequence.push(frame.fill);
    previous = frame;
  }
  const after =
    revealMs === null ? [] : shifts.filter((shift) => shift.t > revealMs);
  const bySource = new Map<string, number>();
  for (const shift of after)
    for (const source of shift.sources)
      bySource.set(source, (bySource.get(source) ?? 0) + shift.value);
  return {
    revealMs,
    startupSurfaces: Math.max(0, ...frames.map((frame) => frame.surface)),
    splashFades,
    homeSequence,
    colorSequence,
    shiftAfterReveal: after.reduce((sum, shift) => sum + shift.value, 0),
    shiftSources: [...bySource]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([source, value]) => ({ source, value })),
  };
}
