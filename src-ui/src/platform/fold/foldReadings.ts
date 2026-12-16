import type {
  FoldAxis,
  FoldGeometry,
  FoldPosture,
  FoldRect,
  NativeFoldSnapshot,
} from './foldGeometry';

const HINGE_STATUSES = new Set([
  'unknown',
  'closed',
  'partially-open',
  'fully-open',
]);

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseRect(value: unknown): FoldRect | null {
  if (value === null || typeof value !== 'object') return null;
  const rect = value as Record<string, unknown>;
  if (
    !finiteNumber(rect.x) ||
    !finiteNumber(rect.y) ||
    !finiteNonNegative(rect.width) ||
    !finiteNonNegative(rect.height)
  )
    return null;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/**
 * Validates a plugin reply. Anything malformed is refused as a whole rather
 * than partly trusted: a wrong crease is worse than none.
 */
export function parseNativeFoldSnapshot(
  value: unknown,
): NativeFoldSnapshot | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (
    !Number.isSafeInteger(raw.revision) ||
    (raw.revision as number) < 1 ||
    typeof raw.supported !== 'boolean' ||
    !Array.isArray(raw.regions) ||
    raw.regions.length > 4
  )
    return null;
  let hinge: NativeFoldSnapshot['hinge'] = null;
  if (raw.hinge !== null && raw.hinge !== undefined) {
    const candidate = raw.hinge as Record<string, unknown>;
    if (
      typeof candidate !== 'object' ||
      typeof candidate.status !== 'string' ||
      !HINGE_STATUSES.has(candidate.status) ||
      !finiteNumber(candidate.angle)
    )
      return null;
    hinge = { status: candidate.status, angle: candidate.angle };
  }
  const regions: FoldRect[] = [];
  for (const entry of raw.regions) {
    const rect = parseRect(entry);
    if (!rect) return null;
    regions.push(rect);
  }
  const viewport = raw.viewport as Record<string, unknown> | null | undefined;
  if (
    !viewport ||
    typeof viewport !== 'object' ||
    !finiteNonNegative(viewport.width) ||
    !finiteNonNegative(viewport.height)
  )
    return null;
  return {
    revision: raw.revision as number,
    supported: raw.supported,
    hinge,
    regions,
    viewport: { width: viewport.width, height: viewport.height },
  };
}

/**
 * The axis of a crease that runs edge to edge across a viewport, or null when
 * the rect does not divide it (a camera cut-out, a stale region).
 */
function creaseAxis(
  rect: FoldRect,
  viewportWidth: number,
  viewportHeight: number,
): FoldAxis | null {
  const spansHeight = rect.y <= 1 && rect.y + rect.height >= viewportHeight - 1;
  const spansWidth = rect.x <= 1 && rect.x + rect.width >= viewportWidth - 1;
  const insideX = rect.x > 0 && rect.x + rect.width < viewportWidth;
  const insideY = rect.y > 0 && rect.y + rect.height < viewportHeight;
  if (spansHeight && insideX && !spansWidth) return 'vertical';
  if (spansWidth && insideY && !spansHeight) return 'horizontal';
  return null;
}

/**
 * The geometry a native snapshot describes, in this page's CSS pixels.
 *
 * Exactly one division region must cross the WebView edge to edge; zero or
 * several is "no usable crease". That test is made in the plugin's own
 * coordinates, against the WebView bounds it reported with the region, never
 * against `innerWidth`/`innerHeight`: during a cold launch the page can read
 * a viewport that has not settled yet, and a correct crease must not be
 * thrown away because of it. Only the conversion to CSS pixels uses the page
 * width (a page zoom makes them differ).
 *
 * The hinge status decides the posture: partially open is folded. A division
 * the system reports with no hinge reading is also treated as folded, because
 * the system only divides a display it considers creased.
 */
export function geometryFromNativeSnapshot(
  snapshot: NativeFoldSnapshot,
  innerWidth: number,
): FoldGeometry | null {
  if (!snapshot.supported || snapshot.regions.length !== 1) return null;
  if (snapshot.hinge?.status === 'closed') return null;
  const { width: nativeWidth, height: nativeHeight } = snapshot.viewport;
  if (nativeWidth <= 0 || nativeHeight <= 0) return null;
  const region = snapshot.regions[0];
  const axis = creaseAxis(region, nativeWidth, nativeHeight);
  if (!axis) return null;
  const scale = innerWidth > 0 ? innerWidth / nativeWidth : 1;
  const hinge: FoldRect = {
    x: region.x * scale,
    y: region.y * scale,
    width: region.width * scale,
    height: region.height * scale,
  };
  const posture: FoldPosture =
    snapshot.hinge === null || snapshot.hinge.status === 'partially-open'
      ? 'folded'
      : 'flat';
  return { source: 'native', posture, axis, hinge };
}

/**
 * Whether a reply settles what the display is. The plugin's first reading can
 * precede UIKit's first hinge update and the scene's division regions (the
 * launch reply carries no `hinge` at all), so a reader keeps asking until a
 * reply carries a hinge reading or the shell says it has no fold support.
 */
export function isDefinitiveNativeSnapshot(
  snapshot: NativeFoldSnapshot,
): boolean {
  return !snapshot.supported || snapshot.hinge !== null;
}

/**
 * The geometry two CSS viewport segments describe. The crease is the gap
 * between them (often 0px wide on a seamless fold).
 */
export function geometryFromViewportSegments(
  segments: readonly FoldRect[] | null | undefined,
  postureType: string | null | undefined,
): FoldGeometry | null {
  if (segments?.length !== 2) return null;
  const [first, second] = segments.map((segment) => parseRect(segment));
  if (!first || !second) return null;
  const posture: FoldPosture = postureType === 'continuous' ? 'flat' : 'folded';
  if (second.x >= first.x + first.width - 1) {
    const x = first.x + first.width;
    return {
      source: 'viewport-segments',
      posture,
      axis: 'vertical',
      hinge: {
        x,
        y: Math.min(first.y, second.y),
        width: Math.max(0, second.x - x),
        height: Math.max(first.height, second.height),
      },
    };
  }
  if (second.y >= first.y + first.height - 1) {
    const y = first.y + first.height;
    return {
      source: 'viewport-segments',
      posture,
      axis: 'horizontal',
      hinge: {
        x: Math.min(first.x, second.x),
        y,
        width: Math.max(first.width, second.width),
        height: Math.max(0, second.y - y),
      },
    };
  }
  return null;
}
