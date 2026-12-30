import { setTimeout as delay } from 'node:timers/promises';

const transient = new Set([
  'EAI_AGAIN',
  'ECONNRESET',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

async function readBody(body, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of body) {
    length += chunk.byteLength;
    if (length > limit) throw new Error('Size limit exceeded');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Retry only an idempotent read. Callers validate and stage the returned bytes once.
 * @param {string} url
 * @param {{fetchImpl?: typeof fetch, wait?: (ms: number) => Promise<void>, limit?: number, timeoutMs?: number}} options
 */
export async function downloadBuildInput(
  url,
  {
    fetchImpl = fetch,
    wait = delay,
    limit = Infinity,
    timeoutMs = 60_000,
  } = {},
) {
  for (let attempt = 1; ; attempt++) {
    const signal = AbortSignal.timeout(timeoutMs);
    let response;
    try {
      response = await fetchImpl(url, { signal });
      if (response.ok && response.body) {
        return await readBody(response.body, limit);
      }
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      const code = error.cause?.code ?? error.code;
      const retry =
        response && !response.ok
          ? [408, 500, 502, 503, 504].includes(response.status)
          : signal.aborted || transient.has(code);
      const reason = code ?? error.message;
      if (!retry || attempt === 3) {
        throw new Error(
          `Downloading ${url} failed with ${reason} (attempt ${attempt})`,
          { cause: error },
        );
      }
      console.warn(`Retrying ${url} after ${reason} (attempt ${attempt})`);
      await wait(attempt * 1000);
    }
  }
}
