import { useLayoutEffect, useRef, useState } from 'react';

/** The longest start of `name` that fits `width`, ending in "…". */
export function cutToWidth(
  name: string,
  width: number,
  measure: (text: string) => number,
): string {
  let fits = 0;
  for (let low = 0, high = name.length; low <= high; ) {
    const middle = (low + high) >> 1;
    if (measure(`${name.slice(0, middle).trimEnd()}…`) <= width) {
      fits = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return `${name.slice(0, fits).trimEnd()}…`;
}

/**
 * One line of words around a chat's name. Only the name is cut when there is
 * no room, and the quotation mark follows it at once: CSS cuts at whole letters
 * and leaves what remains of the last one as a gap. The full words stay in the
 * page for a screen reader, and hold the line's place.
 */
export function NamedWords({
  before,
  name,
  after,
}: {
  before: string;
  name: string;
  after: string;
}) {
  const nameRef = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState<string | null>(null);
  useLayoutEffect(() => {
    const element = nameRef.current;
    if (!element) return;
    const measure = () => {
      if (element.scrollWidth <= element.clientWidth) return setCut(null);
      const context = document.createElement('canvas').getContext('2d');
      if (!context) return setCut(null);
      context.font = getComputedStyle(element).font;
      setCut(
        cutToWidth(
          name,
          element.clientWidth,
          (text) => context.measureText(text).width,
        ),
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [name]);
  return (
    <span className="browser-pane__named" data-cut={cut !== null || undefined}>
      <span className="browser-pane__named-full">
        <span>{`${before}“`}</span>
        <span ref={nameRef}>{name}</span>
        <span>{`”${after}`}</span>
      </span>
      {cut !== null && (
        <span className="browser-pane__named-cut" aria-hidden="true">
          {`${before}“${cut}”${after}`}
        </span>
      )}
    </span>
  );
}
