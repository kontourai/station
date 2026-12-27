import type { forgetRefusingStation } from './forgetStation';

/**
 * Starts the clean-up after a refusal (`forgetStation.ts`), which is loaded
 * only now. What it returns ends it: the browser was accepted, or looks
 * elsewhere.
 */
export function clearAfterRefusal(
  refusal: Omit<Parameters<typeof forgetRefusingStation>[0], 'signal'>,
): () => void {
  const accepted = new AbortController();
  void import('./forgetStation')
    .then((clean) =>
      clean.forgetRefusingStation({ ...refusal, signal: accepted.signal }),
    )
    .catch(() => {});
  return () => accepted.abort();
}
