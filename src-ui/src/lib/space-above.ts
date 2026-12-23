/**
 * For an element placed by measuring where it sits: where layout rests it, and
 * when something above it moves it.
 */

/**
 * How far running or fixed transforms on the element and its ancestors shift
 * it down. A route slides into place while its page mounts (`route-enter`), and
 * `getBoundingClientRect` includes that slide; subtracting this gives the
 * settled position on the first measurement.
 */
export function slideOffset(element: HTMLElement): number {
  let offset = 0;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    const { transform } = getComputedStyle(node);
    if (transform && transform !== 'none')
      offset += new DOMMatrixReadOnly(transform).m42;
  }
  return offset;
}

/**
 * Calls `moved` when something above the element appears, leaves or changes
 * size: an offline or update row above the app, a Station notice above the
 * route, a held-Project banner. Each is an earlier sibling of the element or
 * of one of its ancestors. The dock comes after them, so opening, dragging or
 * closing it is not reported.
 */
export function watchSpaceAbove(
  element: HTMLElement,
  moved: () => void,
): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const sizes = new ResizeObserver(moved);
  const observeSizes = () => {
    sizes.disconnect();
    for (
      let node: Element | null = element;
      node && node !== document.body;
      node = node.parentElement
    )
      for (
        let above = node.previousElementSibling;
        above;
        above = above.previousElementSibling
      )
        sizes.observe(above);
  };
  const rows = new MutationObserver(() => {
    observeSizes();
    moved();
  });
  for (
    let node = element.parentElement;
    node && node !== document.body;
    node = node.parentElement
  )
    rows.observe(node, { childList: true });
  observeSizes();
  return () => {
    sizes.disconnect();
    rows.disconnect();
  };
}
