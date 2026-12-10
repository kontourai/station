/**
 * The shell's tab-stop helpers are the shared ones, so the shell's traps and
 * the SDK's dialogs reach the same controls and wrap the same way.
 */
export {
  FOCUSABLE_SELECTOR,
  tabStops,
  wrapTabFocus,
} from '@kontourai/station-shared/return-focus';
