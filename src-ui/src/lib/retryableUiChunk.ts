const FAILED_IMPORT_URL =
  /^(?:Failed to fetch dynamically imported module|error loading dynamically imported module): (\S+)$/i;

function failedChunkUrl(error: unknown, chunk: string): URL | undefined {
  if (!(error instanceof TypeError)) return undefined;
  const href = FAILED_IMPORT_URL.exec(error.message)?.[1];
  if (!href || !URL.canParse(href)) return undefined;
  const url = new URL(href);
  if (
    url.protocol === window.location.protocol &&
    url.host === window.location.host &&
    url.pathname.startsWith(`/assets/${chunk}-`) &&
    /-[A-Za-z0-9_-]{8}\.js$/.test(url.pathname)
  ) {
    return url;
  }
}

/** Browsers can retain a failed module fetch for the life of the document. */
export function retryableUiChunk<Module extends object>(
  chunk: string,
  load: () => Promise<Module>,
  isOpen: () => boolean,
) {
  let attempt: Promise<Module> | undefined;
  let failedWhileClosed: boolean | undefined;
  let failedUrl: URL | undefined;
  let retries = 0;
  let hasRetried = false;

  const start = async () => {
    try {
      let module: Module;
      if (failedUrl) {
        const retry = new URL(failedUrl);
        retry.searchParams.set('station-retry', String(++retries));
        module = await import(/* @vite-ignore */ retry.href);
      } else module = await load();
      // Loaded: a later reset must not fetch a second copy.
      failedWhileClosed = undefined;
      return module;
    } catch (error) {
      failedWhileClosed = !hasRetried && !isOpen();
      failedUrl ??= failedChunkUrl(error, chunk);
      // The next load asks again, so a reconnect can recover this chunk too.
      attempt = undefined;
      throw error;
    }
  };
  return {
    load: () => (attempt ??= start()),
    failedWhileClosed: () => failedWhileClosed === true,
    resetFailure() {
      if (failedWhileClosed !== undefined) {
        hasRetried = true;
        failedWhileClosed = undefined;
      }
    },
  };
}
