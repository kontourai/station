import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname } from 'node:path';
import { expect } from 'vitest';

// Exercise the same filesystem error on every host. Keep kernel permission
// checks too wherever chmod can actually withhold directory access.
type Denial = 'chmod' | 'EACCES';
export const roomDenials: Denial[] =
  process.platform === 'win32' || process.getuid?.() === 0
    ? ['EACCES']
    : ['chmod', 'EACCES'];

type Operation =
  | 'readFileSync'
  | 'readdirSync'
  | 'openSync'
  | 'unlinkSync'
  | 'lstatSync'
  | 'statSync';

/** Restore both views of node:fs before checking that the caller hit the fault. */
export function denyRoomAccess<K extends Operation>(
  denial: Denial,
  path: string,
  mode: number,
  operation: K,
  matches: (candidate: string) => boolean = (candidate) => candidate === path,
) {
  if (denial === 'chmod') {
    const original = fs.statSync(path).mode & 0o777;
    fs.chmodSync(path, mode);
    return () => fs.chmodSync(path, original);
  }

  const original = fs[operation];
  let denied = false;
  fs[operation] = new Proxy(original, {
    apply(target, receiver, args) {
      const candidate = args[0];
      if (typeof candidate === 'string' && matches(candidate)) {
        denied = true;
        throw Object.assign(new Error('Permission denied'), {
          code: 'EACCES',
          path: candidate,
          syscall: operation,
        });
      }
      return Reflect.apply(target, receiver, args);
    },
  });
  syncBuiltinESMExports();
  return () => {
    fs[operation] = original;
    syncBuiltinESMExports();
    expect(denied, `Expected ${operation} under ${path} to be denied`).toBe(
      true,
    );
  };
}

export function denyMarkerWrite(denial: Denial, staging: string) {
  return denyRoomAccess(
    denial,
    staging,
    0o500,
    'openSync',
    (path) =>
      dirname(path) === staging &&
      basename(path).startsWith('reclamation-blocked.'),
  );
}
