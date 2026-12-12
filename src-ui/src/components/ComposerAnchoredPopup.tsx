import { type CSSProperties, type RefObject, useEffect, useState } from 'react';
import { AnchoredMenu, type AnchoredMenuProps } from './AnchoredMenu';

interface ComposerAnchoredPopupProps extends AnchoredMenuProps {
  composerAnchorRef?: RefObject<HTMLElement | null>;
  centeredOn?: RefObject<HTMLElement | null>;
  maxWidth?: number;
}

export function ComposerAnchoredPopup({
  composerAnchorRef,
  centeredOn,
  maxWidth,
  style,
  ...props
}: ComposerAnchoredPopupProps) {
  const position = useComposerPopupPosition(
    composerAnchorRef,
    centeredOn,
    maxWidth,
  );
  if (composerAnchorRef && !position) return null;

  return (
    <AnchoredMenu
      {...props}
      inline={!composerAnchorRef}
      externalPosition
      style={{ ...style, ...position }}
    />
  );
}

function useComposerPopupPosition(
  anchorRef: RefObject<HTMLElement | null> | undefined,
  centeredOn?: RefObject<HTMLElement | null>,
  maxWidth = Infinity,
) {
  const [popupStyle, setPopupStyle] = useState<CSSProperties>();
  // A passive effect, not a layout one: the popups render before their anchor
  // textarea, so in the commit that mounts both, a layout effect here runs
  // before the anchor's ref is attached and would never place the popup.
  useEffect(() => {
    const anchor = anchorRef?.current;
    if (!anchor) return;
    const surface = anchor.closest('.chat-input__capsule') ?? anchor;
    const viewport = window.visualViewport;
    const place = () => {
      // A hidden composer must not leave its popup pinned to the top of the
      // page.
      if (surface.checkVisibility?.() === false) {
        setPopupStyle(undefined);
        return;
      }
      const rect = surface.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const left = viewport?.offsetLeft ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const above = Math.max(0, rect.top - top - 16);
      const below = Math.max(0, top + height - rect.bottom - 16);
      const placeAbove = above >= 160 || above >= below;
      const popupWidth = Math.min(
        rect.width,
        Math.max(0, width - 16),
        maxWidth,
      );
      const center = centeredOn?.current?.getBoundingClientRect();
      const preferredLeft = center
        ? center.left + (center.width - popupWidth) / 2
        : rect.left;
      setPopupStyle({
        position: 'fixed',
        zIndex: 'calc(var(--layer-dock, 9200) + 1)',
        top: placeAbove ? rect.top - 8 : rect.bottom + 8,
        left: Math.max(
          left + 8,
          Math.min(preferredLeft, left + width - popupWidth - 8),
        ),
        width: popupWidth,
        right: 'auto',
        bottom: 'auto',
        marginBottom: 0,
        transform: placeAbove ? 'translateY(-100%)' : undefined,
        maxHeight: Math.min(300, placeAbove ? above : below),
      });
    };
    place();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(surface);
    if (centeredOn?.current) observer?.observe(centeredOn.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [anchorRef, centeredOn, maxWidth]);
  return popupStyle;
}
