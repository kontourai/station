/**
 * True when this device asks for reduced motion, or the person chose Reduced
 * motion in Appearance (`data-motion="reduce"` on the root). Read at call time
 * rather than cached — the OS setting can change while the app is open, and a cached
 * answer would keep animating (or keep refusing to) for the rest of the
 * session. `matchMedia` is absent in some non-browser hosts, which reads as
 * "no preference expressed", never as "reduce".
 *
 * The startup screen (`startup-animation.ts`, `startup-presentation.ts`)
 * subscribes to the query's `change` events instead of reading it once, and
 * `startup-animation.ts` must stay free of imports beyond its mark geometry,
 * so those two keep their own `matchMedia` call.
 */
export function prefersReducedMotion(): boolean {
  // The person's own Reduced choice on this interface (#4692;
  // lib/display-preferences.ts) wins over a device that asks for nothing.
  if (
    typeof document !== 'undefined' &&
    document.documentElement?.getAttribute('data-motion') === 'reduce'
  )
    return true;
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * True when the person chose Expressive motion in Appearance
 * (`data-motion="expressive"`, lib/display-preferences.ts) and the device does
 * not ask for reduced motion: page and component transitions run only then.
 * The device's request always wins, so Expressive never overrides an
 * accessibility setting. Read at call time, like `prefersReducedMotion`.
 */
export function prefersExpressiveMotion(): boolean {
  if (
    typeof document === 'undefined' ||
    document.documentElement?.getAttribute('data-motion') !== 'expressive'
  )
    return false;
  return !prefersReducedMotion();
}

/**
 * A motion token (`--motion-fast`, `--motion-base`, …) read from `style` in
 * milliseconds, for animations driven from script that must last exactly as
 * long as the CSS ones. Tokens are authored in seconds or milliseconds, and
 * the reduced-motion block in `tokens.css` collapses them to 0.01ms, so a
 * caller honours reduced motion without checking it separately. An unset or
 * unparsable token reads as `fallback`.
 */
export function motionTokenMs(
  style: CSSStyleDeclaration,
  token: `--motion-${string}`,
  fallback = 0,
): number {
  const raw = style.getPropertyValue(token).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.endsWith('ms') ? value : value * 1000;
}

/** A motion token's name, as `motionDurationMs` and `useExitTransition` take it. */
export type MotionToken = `--motion-${string}`;

/**
 * A motion token's current duration in milliseconds, read from the document
 * root at call time. Station's steps resolve to the kit's (`--k-dur-*`), so a
 * script that keeps an element mounted for its CSS exit follows a retune
 * there, and the reduced-motion collapse, without restating either. A style
 * read, so call it when the duration is needed (a close, a dismissal), not on
 * every render.
 */
export function motionDurationMs(token: MotionToken, fallback: number): number {
  if (typeof document === 'undefined' || !document.documentElement)
    return fallback;
  return motionTokenMs(
    getComputedStyle(document.documentElement),
    token,
    fallback,
  );
}
