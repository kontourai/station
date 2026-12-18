/**
 * Opt-in component transitions (Appearance > "Page and component
 * transitions", `data-motion-transitions="on"`). The styles live in one sheet
 * that is fetched only once someone turns the opt-in on, so the default
 * entry stylesheet carries none of it, and a person who never opts in
 * downloads none of it. Every rule in that sheet is gated on the opt-in and on
 * motion not being reduced (device or the person's Reduced choice), so
 * loading it changes nothing by itself.
 */
import { prefersMotionTransitions } from './reduced-motion';

let stylesRequested = false;

/** Fetches the opt-in sheet once. A failed fetch is retried on the next call. */
export function loadComponentMotionStyles(): void {
  if (stylesRequested) return;
  stylesRequested = true;
  import('../styles/component-motion.css').catch(() => {
    stylesRequested = false;
  });
}

/**
 * How long past its own animation a ghost may outlive it when `animationend`
 * never fires (a hidden page pauses the animation, not the timer).
 */
const GHOST_FALLBACK_SLACK_MS = 100;

/** Content a clone cannot reproduce: a frame would reload, a canvas is blank. */
const UNCLONEABLE = 'iframe, video, audio, canvas, object, embed';

/**
 * Attributes other code finds a live surface by. A ghost must never be
 * mistaken for the surface it replaces: an `aria-modal` copy would hold the
 * section navigator and telemetry notice back, a `data-escape-owner` copy
 * would take Escape, and a duplicate `id` or radio `name` would be found
 * before (or grouped with) a reopened surface's own.
 */
const LIVE_IDENTITY = [
  'id',
  'name',
  'for',
  'autofocus',
  'aria-modal',
  'data-escape-owner',
  'data-preserved-draft-focus',
  'data-testid',
];

export type ExitGhostKind = 'surface' | 'menu';

/**
 * Plays a closing surface's exit on a copy of it, so the surface itself can
 * leave the tree at once (archive#3309's reason `ResponsiveDialogSurface`
 * never delayed its unmount still holds): focus returns, the trap and
 * history release, and assistive technology loses the content in the same
 * commit as without the opt-in. The copy is inert, hidden from assistive
 * technology, takes no pointer input, and sits below every other surface of
 * its layer, so whatever opens next (including the same surface, reopened
 * mid-exit) is on top and interactive at once.
 *
 * Call it from a layout-effect cleanup, while the closing surface is still in
 * the document with its scroll positions. It does nothing unless the person
 * opted in and motion is not reduced, the surface is fixed-position (a copy
 * of anything in flow would shift layout), and the opt-in sheet actually
 * animates the copy — without the sheet the copy is dropped before paint.
 * A surface that is still showing a microtask later (StrictMode replaying
 * the effect, or a cleanup that was not a close) keeps no copy.
 */
export function playExitGhost(
  source: HTMLElement | null,
  kind: ExitGhostKind,
): void {
  if (!source?.isConnected || !prefersMotionTransitions()) return;
  if (source.querySelector(UNCLONEABLE)) return;
  if (getComputedStyle(source).position !== 'fixed') return;
  const ghost = source.cloneNode(true) as HTMLElement;
  // A clone starts unscrolled; pair descendants by document order.
  const scrolled: Array<[index: number, top: number, left: number]> = [];
  const originals = source.querySelectorAll('*');
  for (let index = 0; index < originals.length; index += 1) {
    const { scrollTop, scrollLeft } = originals[index];
    if (scrollTop || scrollLeft) scrolled.push([index, scrollTop, scrollLeft]);
  }
  queueMicrotask(() => {
    if (source.isConnected && source.getClientRects().length > 0) return;
    for (const node of [ghost, ...ghost.querySelectorAll('*')]) {
      for (const attribute of LIVE_IDENTITY) node.removeAttribute(attribute);
    }
    // A surface kept mounted while closed is already hidden by now.
    ghost.style.removeProperty('display');
    ghost.removeAttribute('hidden');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.pointerEvents = 'none';
    ghost.dataset.exitGhost = kind;
    document.body.prepend(ghost);
    if (scrolled.length > 0) {
      const copies = ghost.querySelectorAll('*');
      for (const [index, top, left] of scrolled) {
        const copy = copies[index];
        if (copy) {
          copy.scrollTop = top;
          copy.scrollLeft = left;
        }
      }
    }
    const [exit] = ghost.getAnimations();
    if (!exit) {
      ghost.remove();
      return;
    }
    const finish = () => {
      window.clearTimeout(fallback);
      ghost.remove();
    };
    const endTime = Number(exit.effect?.getComputedTiming().endTime) || 0;
    const fallback = window.setTimeout(
      finish,
      endTime + GHOST_FALLBACK_SLACK_MS,
    );
    ghost.addEventListener('animationend', (event) => {
      if (event.target === ghost) finish();
    });
  });
}
