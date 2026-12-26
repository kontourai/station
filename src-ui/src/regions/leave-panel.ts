import type { DockRegionId } from './region-model';

/** Whether the keyboard is in this panel now. */
export function panelHasFocus(region: DockRegionId): boolean {
  return (
    document.activeElement?.closest(`.app__main > [data-region="${region}"]`) !=
    null
  );
}

/** Loaded when it is needed: nothing at the start asks for it. */
const focus = (where: 'focusPage' | 'focusChat') => () =>
  void import('./focus-page').then(
    (module) => module[where](),
    () => undefined,
  );
export const focusPage = focus('focusPage');
export const focusChat = focus('focusChat');
