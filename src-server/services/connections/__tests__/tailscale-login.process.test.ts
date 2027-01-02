import type {
  ExecFileException,
  ExecFileOptionsWithStringEncoding,
} from 'node:child_process';
import {
  createTailscaleCli,
  TAILSCALE_MACOS_APP_CLI,
} from '@kontourai/station-shared/tailscale';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readHostTailnetLogin } from '../../../runtime/bootstrap/device-owner-migration.js';
import { createTailscaleRunner } from '../tailscale-serve-exposure.js';

const launches: { executable: string; env: NodeJS.ProcessEnv }[] = [];
const bare = { PATH: '/custom/bin', HOME: '/home/operator' };
const original = process.env;

beforeEach(() => {
  process.env = { ...bare };
});
afterEach(() => {
  process.env = original;
  launches.length = 0;
});

// Replace every candidate, including PATH fallback. Use Node directly because
// a shell wrapper could set SHLVL and mask a missing CLI switch.
vi.mock('node:child_process', async (importOriginal) => {
  const child = await importOriginal<typeof import('node:child_process')>();
  return {
    ...child,
    execFile(
      executable: string,
      args: string[],
      options: ExecFileOptionsWithStringEncoding,
      done: (
        error: ExecFileException | null,
        stdout: string,
        stderr: string,
      ) => void,
    ) {
      const env = options.env ?? process.env;
      launches.push({ executable, env });
      const app = `
        const { TAILSCALE_BE_CLI, TERM, SHLVL, PS1 } = process.env;
        if (!(TAILSCALE_BE_CLI || TERM || SHLVL || PS1)) {
          process.stderr.write('The Tailscale GUI failed to start');
          process.exit(1);
        }
        if (process.argv.slice(1).join(' ') !== 'status --json') process.exit(2);
        process.stdout.write(JSON.stringify({
          Self: { UserID: 7 }, User: { 7: { LoginName: 'me@example.test' } }
        }));
      `;
      return child.execFile(
        process.execPath,
        ['-e', app, '--', ...args],
        { ...options, env },
        done,
      );
    },
  };
});

const macLaunch = {
  executable: TAILSCALE_MACOS_APP_CLI,
  env: {
    HOME: bare.HOME,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    TAILSCALE_BE_CLI: '1',
  },
};

test('reads this Mac’s own login when started without a shell', async () => {
  const runner = createTailscaleRunner({ platform: 'darwin' });
  expect(await readHostTailnetLogin(runner)).toBe('me@example.test');
  expect(launches).toEqual([macLaunch]);
});

test('the shared CLI reads status from the Mac app without a shell', async () => {
  const cli = createTailscaleCli({ platform: 'darwin' });
  const status = await cli(['status', '--json']);
  expect(status.exitCode).toBe(0);
  expect(JSON.parse(status.stdout).Self.UserID).toBe(7);
  expect(launches).toEqual([macLaunch]);
});

test.each(['linux', 'win32'] as const)(
  '%s keeps the inherited environment in both runners',
  async (platform) => {
    await readHostTailnetLogin(createTailscaleRunner({ platform }));
    await createTailscaleCli({ platform })(['status', '--json']);
    expect(launches).toEqual([
      { executable: 'tailscale', env: bare },
      { executable: 'tailscale', env: bare },
    ]);
  },
);
