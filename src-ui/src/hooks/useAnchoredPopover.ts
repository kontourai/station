import { useLayoutEffect, useState } from 'react';

interface PopoverBounds {
  top: number;
  left: number;
  width: number;
  height: number;
}

const VIEWPORT_GUTTER = 12;

export function useAnchoredPopover({
  anchor,
  width,
  height,
}: {
  anchor: () => HTMLElement | null;
  width: number;
  height: number;
}) {
  const [bounds, setBounds] = useState<PopoverBounds>();
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const measure = () => {
      const target = anchor()?.getBoundingClientRect();
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const gutter = VIEWPORT_GUTTER;
      const panelWidth = Math.max(
        0,
        Math.min(width, viewportWidth - gutter * 2),
      );
      const panelHeight = Math.max(
        0,
        Math.min(height, viewportHeight - gutter * 2),
      );
      const center = target?.width
        ? target.left + target.width / 2
        : viewportLeft + viewportWidth / 2;
      const left = Math.max(
        viewportLeft + gutter,
        Math.min(
          center - panelWidth / 2,
          viewportLeft + viewportWidth - panelWidth - gutter,
        ),
      );
      const top = Math.max(
        viewportTop + gutter,
        Math.min(
          (target?.top ?? viewportTop) + gutter,
          viewportTop + viewportHeight - panelHeight - gutter,
        ),
      );
      setBounds((previous) =>
        previous?.top === top &&
        previous.left === left &&
        previous.width === panelWidth &&
        previous.height === panelHeight
          ? previous
          : { top, left, width: panelWidth, height: panelHeight },
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(measure);
    const target = anchor();
    if (target) observer?.observe(target);
    window.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
    };
  }, [anchor, width, height]);
  return bounds;
}
