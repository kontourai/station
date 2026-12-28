import { type RefObject, useEffect } from 'react';

/** How long an allow stays shut after it moved or appeared. */
export const STILL_MS = 500;

const ALLOWS = 'button[data-allows]';

/** Where it stands on the screen; scrolling past it is not a move. */
function placeOf(button: HTMLElement): number | undefined {
  // Out of sight while the Station is away (`WhileAway`).
  if (button.closest('[data-away]')) return undefined;
  const { top, height } = button.getBoundingClientRect();
  if (height === 0) return undefined;
  let place = top;
  for (let node = button.parentElement; node; node = node.parentElement)
    place += node.scrollTop;
  return place;
}

/**
 * In a list where requests arrive one after another, a button can move under
 * a finger that was meant for the one above it. An allow (`data-allows`) that
 * has just moved or appeared therefore takes no press for a moment. It looks
 * as always; only assistive technology is told. Everything else, such as
 * Deny, stays open.
 *
 * For lists that come to rest. Around a running answer, which grows all the
 * time, an allow below it would stay shut.
 */
export function useStillBeforeAllow(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const places = new WeakMap<Element, number>();
    const movedAt = new Map<HTMLElement, number>();
    let opening: ReturnType<typeof setTimeout> | undefined;
    let begun: Element | null = null;
    let frame = 0;

    /** How long it still stays shut. */
    const rest = (button: HTMLElement) =>
      (movedAt.get(button) ?? Number.NEGATIVE_INFINITY) +
      STILL_MS -
      performance.now();
    const shut = (button: HTMLElement) => rest(button) > 0;
    const open = () => {
      opening = undefined;
      for (const button of movedAt.keys()) {
        if (shut(button)) continue;
        button.removeAttribute('aria-disabled');
        movedAt.delete(button);
      }
      if (movedAt.size > 0)
        opening = setTimeout(open, Math.min(...[...movedAt.keys()].map(rest)));
    };
    // A list that scrolls keeps its size while what is in it grows.
    const watched = new WeakSet<Element>();
    const watch = () => {
      for (const part of [
        list,
        ...list.querySelectorAll(':scope > *, :scope > * > *'),
      ]) {
        if (watched.has(part)) continue;
        watched.add(part);
        sizes?.observe(part);
      }
    };
    const look = () => {
      watch();
      for (const button of list.querySelectorAll<HTMLElement>(ALLOWS)) {
        const place = placeOf(button);
        if (place === undefined) {
          places.delete(button);
          continue;
        }
        const before = places.get(button);
        places.set(button, place);
        if (before !== undefined && Math.abs(place - before) < 1) continue;
        movedAt.set(button, performance.now());
        button.setAttribute('aria-disabled', 'true');
        opening ??= setTimeout(open, STILL_MS);
      }
      // Followed to its end: a sheet that slides in changes nothing on the way.
      if (movedAt.size > 0 && !frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          look();
        });
    };
    const allowOf = (event: Event) =>
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(ALLOWS)
        : null;
    // Neither looks for a move itself: it would find an old one, and take this
    // press for an early one.
    const onDown = (event: Event) => {
      const button = allowOf(event);
      begun = button && shut(button) ? button : null;
    };
    const onClick = (event: Event) => {
      const button = allowOf(event);
      // A press that began too early counts for nothing, however long it is.
      const early = button !== null && (begun === button || shut(button));
      begun = null;
      if (!early) return;
      event.preventDefault();
      event.stopPropagation();
    };

    const sizes =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => look());
    look();
    const mutations = new MutationObserver(look);
    mutations.observe(list, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open', 'data-away'],
    });
    list.addEventListener('pointerdown', onDown, true);
    list.addEventListener('click', onClick, true);
    return () => {
      mutations.disconnect();
      sizes?.disconnect();
      clearTimeout(opening);
      cancelAnimationFrame(frame);
      for (const button of movedAt.keys())
        button.removeAttribute('aria-disabled');
      list.removeEventListener('pointerdown', onDown, true);
      list.removeEventListener('click', onClick, true);
    };
  }, [ref]);
}
