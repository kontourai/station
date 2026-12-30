/**
 * The errors that mean no connection was made, by their code. A key that was
 * turned away, a missing address or an odd answer is none of them.
 */
export const DNS_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
  'EAI_NODATA',
]);
export const REFUSED_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);
export const LOST_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
]);
export const TIMEOUT_CODES: ReadonlySet<string> = new Set([
  'ETIMEDOUT',
  'ECONNABORTED',
  'ABORT_ERR',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);
/** How far down an error's `cause` chain a status or code is looked for. */
const CAUSE_DEPTH = 5;

/** The error and what caused it, nearest first, bounded. */
export function causeChain(error: unknown): object[] {
  const chain: object[] = [];
  let current: unknown = error;
  while (current && typeof current === 'object' && chain.length < CAUSE_DEPTH) {
    chain.push(current);
    // ai-sdk wraps a failed retry; the failure that mattered is `lastError`.
    const next =
      (current as { cause?: unknown }).cause ??
      (current as { lastError?: unknown }).lastError;
    current = next;
  }
  return chain;
}

const NO_CONNECTION: readonly ReadonlySet<string>[] = [
  DNS_CODES,
  REFUSED_CODES,
  LOST_CODES,
  TIMEOUT_CODES,
];

/** Whether nobody could be reached, read from the error and its causes only. */
export function isNoConnection(error: unknown): boolean {
  return causeChain(error).some((cause) => {
    const { code } = cause as { code?: unknown };
    return (
      typeof code === 'string' && NO_CONNECTION.some((set) => set.has(code))
    );
  });
}
