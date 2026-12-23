import { Component, type ReactNode } from 'react';

interface Anchor {
  node: Element;
  top: number;
  scroller: Element;
}

const inView = (node: Element | null | undefined): node is Element => {
  if (!node || node === document.body) return false;
  const { top, bottom } = node.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight;
};
const last = (selector: string) =>
  [...document.querySelectorAll(selector)].at(-1);

function scrollerOf(node: Element | null): Element | null {
  let at = node;
  while (at && at.scrollHeight <= at.clientHeight + 1) at = at.parentElement;
  return at;
}

/**
 * What the person is pressing, else has focused, points at or, once they have
 * scrolled, is reading. A page nobody has touched stays at its top.
 */
function findAnchor(within: string): Anchor | null {
  const scroller = scrollerOf(
    document.querySelector(within)?.parentElement ?? null,
  );
  if (!scroller) return null;
  const node = [
    last(`${within} :active`),
    document.activeElement?.closest(within) ? document.activeElement : null,
    last(`${within} :hover`),
    scroller.scrollTop > 0
      ? document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 3)
      : null,
  ].find(inView);
  return node
    ? { node, scroller, top: node.getBoundingClientRect().top }
    : null;
}

/**
 * Keeps what the person is on where it is when `sizes` changes the height of
 * something here: the page scrolls by as much as that moved. Browsers do part
 * of this themselves, but not all of them, and never for a pressed control.
 */
export class KeepPlace extends Component<{
  /** The selector of the page this is part of. */
  within: string;
  sizes: string;
  children: ReactNode;
}> {
  getSnapshotBeforeUpdate(before: { sizes: string }): Anchor | null {
    if (before.sizes === this.props.sizes) return null;
    const anchor = findAnchor(this.props.within);
    // One correction, not the browser's as well.
    if (anchor)
      (anchor.scroller as HTMLElement).style.setProperty(
        'overflow-anchor',
        'none',
      );
    return anchor;
  }

  componentDidUpdate(_: unknown, __: unknown, anchor: Anchor | null) {
    if (!anchor) return;
    const { node, scroller, top } = anchor;
    if (node.isConnected)
      scroller.scrollTop += node.getBoundingClientRect().top - top;
    requestAnimationFrame(() =>
      (scroller as HTMLElement).style.removeProperty('overflow-anchor'),
    );
  }

  render() {
    return this.props.children;
  }
}
