import { type ComponentProps, useEffect, useEffectEvent } from 'react';
import { LazyBoundary } from '../LazyBoundary';
import type { StartPickerMenus } from './StartPickerMenus';

const loadStartPickerMenus = () =>
  import('./StartPickerMenus').then((module) => ({
    default: module.StartPickerMenus,
  }));

function Unavailable({ onUnavailable }: { onUnavailable: () => void }) {
  const tell = useEffectEvent(onUnavailable);
  useEffect(() => tell(), []);
  return null;
}

/**
 * The start box's menus, loaded on first use. A menu that cannot load (the
 * Station is away) closes and says so through `onUnavailable`; without this
 * its failure replaced the page, with the message someone had typed.
 */
export function StartPickerMenusOnDemand({
  onUnavailable,
  ...menus
}: ComponentProps<typeof StartPickerMenus> & { onUnavailable: () => void }) {
  return (
    <LazyBoundary
      load={loadStartPickerMenus}
      componentProps={menus}
      pending={null}
      unavailable={() => <Unavailable onUnavailable={onUnavailable} />}
      shareAcrossMounts
    />
  );
}

/** What the box says when a menu could not load. */
export const MENU_UNAVAILABLE =
  'This list couldn’t open. Your message is kept; try again once Station answers.';
