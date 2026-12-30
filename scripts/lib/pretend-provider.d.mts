export const PRETEND_MODEL: string;
export function pretendProvider(options: {
  credential: string;
  /** The one command the worker is told to run. */
  shell: string;
  /** What it says at the end. */
  say: string;
  onRequest?(number: number, signal: AbortSignal): void | Promise<void>;
}): typeof fetch;
