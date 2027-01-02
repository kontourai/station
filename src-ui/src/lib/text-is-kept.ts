/** Each kept text's own entry (`kept-text`). */
export const KEPT_TEXT_PREFIX = 'station-start-text:v1:';

/**
 * Known without the part that reads them: it need not be waited for. With a
 * `text`: whether exactly that one is kept.
 */
export function textIsKept(text?: string): boolean {
  try {
    return Object.keys(localStorage).some(
      (key) =>
        key.startsWith(KEPT_TEXT_PREFIX) &&
        (text === undefined ||
          JSON.parse(localStorage.getItem(key) ?? 'null')?.text === text),
    );
  } catch {
    return false;
  }
}
