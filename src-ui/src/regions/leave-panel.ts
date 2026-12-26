import type { DockRegionId } from './region-model';

/** Whether the keyboard is in this panel now. */
export function panelHasFocus(region: DockRegionId): boolean {
  return (
    document.activeElement?.closest(`.app__main > [data-region="${region}"]`) !=
    null
  );
}

/** Loaded when it is needed: nothing at the start asks for it. */
export function focusPage(chatHadFocus?: boolean): void {
  void import('./focus-page').then(
    (module) => module.focusPage(chatHadFocus),
    () => undefined,
  );
}
