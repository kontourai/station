/** Pauses before the second, third and fourth try, as for every late part. */
const PAUSES_MS = [250, 1_000, 3_000] as const;

/** A new element in the same place asks again, and keeps the cascade order. */
function askAgain(link: HTMLLinkElement): Promise<HTMLLinkElement> {
  return new Promise((resolve, reject) => {
    const next = link.cloneNode() as HTMLLinkElement;
    next.addEventListener('load', () => resolve(next));
    next.addEventListener('error', () => reject(next));
    link.replaceWith(next);
  });
}

async function restore(link: HTMLLinkElement): Promise<void> {
  let missing = link;
  for (const pause of PAUSES_MS) {
    await new Promise((resolve) => setTimeout(resolve, pause));
    try {
      await askAgain(missing);
      return;
    } catch (next) {
      missing = next as HTMLLinkElement;
    }
  }
  throw Object.assign(new Error(`Couldn't load ${link.href}`), { lost: true });
}

/**
 * The document's own stylesheets are plain links, which a browser asks for
 * once. The entry script runs after they have settled, so one without a sheet
 * is missing. `undefined` when all are here: nothing waits then.
 */
export function restoreStartupStyles(): Promise<unknown> | undefined {
  const missing = [
    ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => !link.sheet);
  return missing.length ? Promise.all(missing.map(restore)) : undefined;
}
