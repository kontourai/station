import type { Page } from '@playwright/test';

/**
 * Frame-by-frame observation of one in-app navigation, from the trusted
 * pointer press to the settled destination.
 *
 * A page change can be fast and still look broken: the departing page is
 * swapped for a placeholder, the destination lands in pieces, or chrome
 * around it disappears for a frame. Elapsed time alone cannot see that, so
 * each animation frame between the press and settlement records what the
 * person could see: a route placeholder (`.route-pending` or a busy
 * skeleton inside `main`), a level-one heading, the destination's heading,
 * and the chat dock. Records carry no page text.
 *
 * `pressToArrivalMs` ends at the first frame showing the destination's
 * heading with no placeholder in `main`; settlement then requires ten
 * further frames so a late placeholder or shift is still counted. Frame
 * times are taken when each rAF callback runs, so they approximate paint,
 * not the compositor's presentation time.
 */
export interface NavigationHopObservation {
  name: string;
  pass: number;
  frames: number;
  pressToFirstFrameMs: number | null;
  pressToArrivalMs: number | null;
  placeholderFrames: number;
  placeholderMs: number;
  headinglessFrames: number;
  dockMissingFrames: number;
  longestFrameGapMs: number;
  framesOver50Ms: number;
  layoutShift: number;
  layoutShiftSources: string[];
}

declare global {
  interface Window {
    __stationNavigationHop?: {
      pressAt: number | null;
      frames: {
        t: number;
        placeholder: boolean;
        heading: boolean;
        arrived: boolean;
        dock: boolean;
      }[];
      shift: number;
      sources: string[];
      settled: boolean;
      stop: () => void;
    };
  }
}

export async function measureNavigationHop(
  page: Page,
  hop: { name: string; pass: number; heading: string },
  navigate: () => Promise<void>,
): Promise<NavigationHopObservation> {
  await page.evaluate((heading) => {
    const previous = window.__stationNavigationHop;
    previous?.stop();
    const dockAtStart = Boolean(document.getElementById('chat-dock'));
    const probe: NonNullable<Window['__stationNavigationHop']> = {
      pressAt: null,
      frames: [],
      shift: 0,
      sources: [],
      settled: false,
      stop: () => {},
    };
    window.__stationNavigationHop = probe;
    const onPress = (event: Event) => {
      if (probe.pressAt === null) probe.pressAt = event.timeStamp;
    };
    addEventListener('pointerdown', onPress, { capture: true });
    addEventListener('keydown', onPress, { capture: true });
    const shifts = new PerformanceObserver((list) => {
      if (probe.pressAt === null) return;
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        sources?: readonly { node?: Node | null }[];
      })[]) {
        probe.shift += entry.value;
        for (const source of entry.sources ?? []) {
          const node = source.node;
          if (!(node instanceof Element)) continue;
          const name = [
            node.tagName.toLowerCase(),
            ...[...node.classList].slice(0, 3).map((c) => `.${c}`),
          ].join('');
          if (!probe.sources.includes(name) && probe.sources.length < 12)
            probe.sources.push(name);
        }
      }
    });
    shifts.observe({ type: 'layout-shift' });
    let framesSinceArrival = -1;
    let handle = 0;
    const sample = () => {
      // The callback's own time, not the rAF frame-start argument: a frame
      // that began before the press but runs after it would otherwise
      // record arrival before the press.
      const t = performance.now();
      if (probe.pressAt !== null) {
        const main = document.getElementById('station-main');
        const placeholder = Boolean(
          main?.querySelector(
            '.route-pending, [aria-busy="true"] .skeleton, .skeleton-list[aria-busy="true"]',
          ),
        );
        const headings = [...(main?.querySelectorAll('h1') ?? [])].filter(
          (element) => (element as HTMLElement).offsetParent !== null,
        );
        const arrived =
          !placeholder &&
          headings.some((element) => element.textContent?.trim() === heading);
        probe.frames.push({
          t,
          placeholder,
          heading: headings.length > 0,
          arrived,
          dock: !dockAtStart || Boolean(document.getElementById('chat-dock')),
        });
        if (arrived && framesSinceArrival < 0) framesSinceArrival = 0;
        else if (framesSinceArrival >= 0) framesSinceArrival++;
        if (framesSinceArrival >= 10) {
          probe.settled = true;
          probe.stop();
          return;
        }
      }
      handle = requestAnimationFrame(sample);
    };
    handle = requestAnimationFrame(sample);
    probe.stop = () => {
      cancelAnimationFrame(handle);
      shifts.disconnect();
      removeEventListener('pointerdown', onPress, { capture: true });
      removeEventListener('keydown', onPress, { capture: true });
    };
  }, hop.heading);
  await navigate();
  try {
    await page.waitForFunction(() => window.__stationNavigationHop?.settled, {
      timeout: 15_000,
    });
  } catch (error) {
    const last = await page.evaluate(() => {
      const main = document.getElementById('station-main');
      return {
        path: location.pathname,
        pressed: window.__stationNavigationHop?.pressAt !== null,
        last: window.__stationNavigationHop?.frames.at(-1),
        headings: [...(main?.querySelectorAll('h1') ?? [])].map((h) =>
          h.textContent?.trim(),
        ),
        placeholders: [
          ...(main?.querySelectorAll(
            '.route-pending, [aria-busy="true"] .skeleton, .skeleton-list[aria-busy="true"]',
          ) ?? []),
        ].map((element) => element.className),
      };
    });
    throw new Error(
      `${hop.name} (pass ${hop.pass}) did not settle: ${JSON.stringify(last)}`,
      { cause: error },
    );
  }
  const probe = await page.evaluate(() => {
    const value = window.__stationNavigationHop!;
    return {
      pressAt: value.pressAt,
      frames: value.frames,
      shift: value.shift,
      sources: value.sources,
    };
  });
  const { pressAt, frames } = probe;
  const arrivalIndex = frames.findIndex((frame) => frame.arrived);
  const untilArrival = frames.slice(0, arrivalIndex + 1);
  const gaps = untilArrival
    .slice(1)
    .map((frame, index) => frame.t - untilArrival[index].t);
  const placeholderFrames = frames.filter((frame) => frame.placeholder);
  return {
    name: hop.name,
    pass: hop.pass,
    frames: frames.length,
    pressToFirstFrameMs:
      pressAt === null || frames.length === 0 ? null : frames[0].t - pressAt,
    pressToArrivalMs:
      pressAt === null || arrivalIndex < 0
        ? null
        : frames[arrivalIndex].t - pressAt,
    placeholderFrames: placeholderFrames.length,
    placeholderMs:
      placeholderFrames.length === 0
        ? 0
        : placeholderFrames.at(-1)!.t - placeholderFrames[0].t,
    headinglessFrames: untilArrival.filter((frame) => !frame.heading).length,
    dockMissingFrames: frames.filter((frame) => !frame.dock).length,
    longestFrameGapMs: Math.max(0, ...gaps),
    framesOver50Ms: gaps.filter((gap) => gap > 50).length,
    layoutShift: probe.shift,
    layoutShiftSources: probe.sources,
  };
}

/** Per-hop medians across passes, keyed `<name>@<pass>`. */
export function summarizeNavigationHops(hops: NavigationHopObservation[]) {
  const total = (key: keyof NavigationHopObservation) =>
    hops.reduce((sum, hop) => sum + Number(hop[key] ?? 0), 0);
  return {
    hopCount: hops.length,
    placeholderFrames: total('placeholderFrames'),
    headinglessFrames: total('headinglessFrames'),
    dockMissingFrames: total('dockMissingFrames'),
    framesOver50Ms: total('framesOver50Ms'),
    layoutShift: total('layoutShift'),
    pressToArrivalMs: total('pressToArrivalMs'),
    hops,
  };
}
