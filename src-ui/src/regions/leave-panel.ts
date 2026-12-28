import type { DockRegionId } from './region-model';

/** Whether the keyboard is in this panel now. */
export function panelHasFocus(region: DockRegionId): boolean {
  return (
    document.activeElement?.closest(`.app__main > [data-region="${region}"]`) !=
    null
  );
}

/**
 * Loaded when it is needed: nothing at the start asks for it. Where the cursor
 * is belongs to the press: by the time the code is here, somebody can have
 * opened a menu, and that is where they are then.
 */
export function focusPage(chatHadFocus?: boolean): void {
  const from = document.activeElement;
  void import('./focus-page').then(
    (module) => module.focusPage(from, chatHadFocus),
    () => undefined,
  );
}
