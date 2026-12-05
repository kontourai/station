/**
 * One key per submission of a write the Station can answer twice: a create
 * that repeats its key is answered with the first one it stored, so a retry
 * after a timeout cannot make a second.
 */
export function newRequestKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID();
  const bytes = new Uint32Array(3);
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  )
    crypto.getRandomValues(bytes);
  else
    for (let i = 0; i < bytes.length; i += 1)
      bytes[i] = Math.random() * 2 ** 32;
  return `req-${Date.now().toString(36)}-${Array.from(bytes, (n) => n.toString(36)).join('')}`;
}
