import type { HomeWorkItem } from './home-view-model';

/**
 * The chat lists' own mark on a row while Station has not answered
 * (`useLastKnownStates`): its state is this device's memory of Station's last
 * word, `unavailable` once the answer failed to come, and `unknown` when there
 * is none to show. Not a field of `HomeWorkItem`, which is what a Home app may
 * read by the person's grant.
 */
export type FromMemory = 'waiting' | 'unavailable' | 'unknown';

type Remembered = HomeWorkItem & { fromMemory?: FromMemory };

export function remembered(
  item: HomeWorkItem,
  fromMemory: FromMemory,
): HomeWorkItem {
  const row: Remembered = { ...item, fromMemory };
  return row;
}

export function memoryOf(item: HomeWorkItem): FromMemory | undefined {
  return (item as Remembered).fromMemory;
}
