import { execFile } from 'node:child_process';
import type { CliAuthState } from './cli-auth.js';

export function readKeychainSignIn(
  service: string,
  account: string,
  hasCredential: (value: unknown) => boolean,
): Promise<CliAuthState | undefined> {
  return new Promise((complete) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-a', account, '-w', '-s', service],
      { timeout: 5000, maxBuffer: 65536, encoding: 'utf8', windowsHide: true },
      (error, stdout) => {
        if (error) {
          // security returns errSecItemNotFound (-25300) as exit 44.
          complete(error.code === 44 && !error.killed ? undefined : 'unknown');
          return;
        }
        try {
          complete(
            hasCredential(JSON.parse(stdout)) ? 'authenticated' : 'unknown',
          );
        } catch {
          complete('unknown');
        }
      },
    );
  });
}
