/** A new element in the same place asks again, and keeps the cascade order. */
const askAgain = (link: HTMLLinkElement) =>
  new Promise<void>((resolve, reject) => {
    const next = link.cloneNode() as HTMLLinkElement;
    next.onload = () => resolve();
    next.onerror = () =>
      reject(
        Object.assign(new Error(`Couldn't load ${next.href}`), { lost: true }),
      );
    link.replaceWith(next);
  });

/**
 * The document's own stylesheets are plain links, which a browser asks for
 * once. The entry script runs after they have settled, so one without a sheet
 * is missing, and is asked for once more; `untilHere` repeats
 * that.
 */
export function restoreStartupStyles(): Promise<unknown> {
  const missing = [
    ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => !link.sheet);
  return Promise.all(missing.map(askAgain));
}
