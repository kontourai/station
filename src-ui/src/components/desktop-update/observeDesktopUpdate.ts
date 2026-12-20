import type { DesktopUpdateState } from '@kontourai/station-contracts/desktop-update';
import {
  readDesktopUpdateState,
  subscribeToDesktopUpdateState,
} from '../../platform/native/desktopUpdate';
import {
  type DesktopUpdateControlView,
  desktopUpdateControlView,
} from './desktopUpdatePresentation';

export interface DesktopUpdateSnapshot {
  state: DesktopUpdateState;
  control: DesktopUpdateControlView;
}

/** Subscribe first so a slow snapshot cannot replace a newer event. */
export async function observeDesktopUpdate(
  signal: AbortSignal,
  accept: (snapshot: DesktopUpdateSnapshot) => void,
) {
  if (signal.aborted) return;
  let applied = -1;
  const apply = (state: DesktopUpdateState) => {
    if (signal.aborted || state.sequence <= applied) return;
    applied = state.sequence;
    accept({ state, control: desktopUpdateControlView(state) });
  };
  const stop = await subscribeToDesktopUpdateState(apply);
  if (signal.aborted) {
    stop();
    return;
  }
  signal.addEventListener('abort', stop, { once: true });
  apply(await readDesktopUpdateState());
}
