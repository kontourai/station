import { createHash } from 'node:crypto';

/**
 * Names the version of a record that a reader was shown. A save that carries it
 * back is refused when someone else's save came first, so neither replaces the
 * other unseen. Pass only what the editor writes, in a fixed order: a counter
 * or a health check in here would make every open draft out of date. The
 * revision is sent to clients, so never pass a secret; hash it with a key first.
 */
export function recordRevision(editable: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(editable)).digest('hex');
}
