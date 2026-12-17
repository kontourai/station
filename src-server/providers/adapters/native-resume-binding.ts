import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** Engine-observed identity on a correlated terminal, never a current-row guess. */
export const NATIVE_TURN_IDENTITY_METADATA_KEY = 'nativeTurnIdentityKey';

/**
 * The configuration home's canonical path: the nearest existing ancestor
 * resolved, with the missing suffix rejoined. #5047: the walk stops at the
 * filesystem root. An absent root (a Windows drive that does not exist)
 * has no canonical ancestor, so no binding can be derived from it; the
 * error names neither the path nor any credential.
 */
function canonicalHome(path: string): string {
  const missing: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return missing.length > 0 ? join(real, ...missing.reverse()) : real;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      )
        throw error;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(
        'The engine configuration home has no existing ancestor, so its native resume binding cannot be derived.',
      );
    }
    missing.push(basename(current));
    current = parent;
  }
}

/** No path, profile reference, or credential value leaves the adapter. */
export function nativeResumeBindingKey(
  engine: string,
  configurationHome: string,
  profileRef: string | null,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([engine, canonicalHome(configurationHome), profileRef]),
    )
    .digest('hex');
}

export function nativeSessionIdentityKey(
  engine: string,
  bindingKey: string,
  nativeId: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([engine, bindingKey, nativeId]))
    .digest('hex');
}
