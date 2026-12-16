import type { STTProvider } from '@kontourai/station-sdk';

// A closed composer's last transcript must stay hidden from other composers.
export const dictationOwners = new WeakMap<STTProvider, symbol | null>();

export function cancelDictation(provider: STTProvider) {
  dictationOwners.set(provider, null);
  try {
    if (provider.cancelListening) provider.cancelListening();
    else if (provider.state === 'listening') provider.stopListening();
  } catch {
    console.warn('The speech provider could not stop dictation.');
  }
}
