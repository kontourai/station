import type {
  SeveralModelStart,
  StartAnother,
} from '../components/chat-start/startChatSelection';

const BACKGROUND_START_EVENT = 'station:start-chat-in-background';

/** A finished start that opens nothing: the person stays where they are. */
export interface BackgroundStart {
  start: SeveralModelStart;
  /** The message as typed, given back if it was not sent. */
  draftText: string;
  sender: StartAnother;
}

/** Hand it to a dock. `false`: no dock is there to take it. */
export function dispatchBackgroundStart(detail: BackgroundStart): boolean {
  return !window.dispatchEvent(
    new CustomEvent<BackgroundStart>(BACKGROUND_START_EVENT, {
      detail,
      cancelable: true,
    }),
  );
}

/** One dock takes each start, however many are mounted. */
export function onBackgroundStart(take: (detail: BackgroundStart) => void) {
  const listener = (event: Event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    take((event as CustomEvent<BackgroundStart>).detail);
  };
  window.addEventListener(BACKGROUND_START_EVENT, listener);
  return () => window.removeEventListener(BACKGROUND_START_EVENT, listener);
}
