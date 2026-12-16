import { useSyncExternalStore } from 'react';

// One full-duplex surface owns both shared providers. Other composers and
// automatic readback must stay quiet even between utterances.
let owner: symbol | undefined;
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};
export function ownsAudio(token?: symbol) {
  return !owner || token === owner;
}
export function claimAudio(token: symbol) {
  if (!ownsAudio(token)) return false;
  owner = token;
  for (const notify of listeners) notify();
  return true;
}
export function releaseAudio(token: symbol) {
  if (owner !== token) return;
  owner = undefined;
  for (const notify of listeners) notify();
}
export function useAudioAvailable(token?: symbol) {
  return useSyncExternalStore(subscribe, () => ownsAudio(token));
}
