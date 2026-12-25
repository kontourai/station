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
 * is missing, and is asked for once more; `untilStartFilesAreHere` repeats
 * that. `undefined` when all are here: nothing waits then.
 */
export function restoreStartupStyles(): Promise<unknown> | undefined {
  const missing = [
    ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => !link.sheet);
  return missing.length ? Promise.all(missing.map(askAgain)) : undefined;
}
