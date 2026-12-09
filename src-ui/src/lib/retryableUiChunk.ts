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
): () => Promise<Module> {
  let recovered: Module | undefined;
  let failedUrl: URL | undefined;
  let retries = 0;

  return async () => {
    if (recovered) return recovered;
    try {
      if (!failedUrl) return await load();
      const retry = new URL(failedUrl);
      retry.searchParams.set('station-retry', String(++retries));
      const module: Module = await import(/* @vite-ignore */ retry.href);
      recovered = module;
      return module;
    } catch (error) {
      failedUrl ??= failedChunkUrl(error, chunk);
      throw error;
    }
  };
}
