/**
 * Every sign-in Station runs itself, and the question that confirms it, start
 * the engine through `cliProgramInvocation`. Without it an engine npm
 * installed on Windows (`codex.cmd`) is "not found" by its bare name. The
 * lookup is stood in for, so the real starts are what runs, on every host.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

const lookup = vi.hoisted(() => ({
  start:
    vi.fn<
      (
        command: string,
        args: readonly string[],
      ) => { command: string; args: string[] }
    >(),
}));
vi.mock('../../../providers/auth/cli-auth.js', async (original) => ({
  ...(await original<typeof import('../../../providers/auth/cli-auth.js')>()),
  cliProgramInvocation: lookup.start,
}));
vi.mock('../engine-login-capabilities.js', async (original) => ({
  ...(await original<typeof import('../engine-login-capabilities.js')>()),
  engineLoginCapabilities: async (engine: string) => ({
    engine,
    observedAt: '2026-12-25T00:00:00.000Z',
    evidence: [
      engine === 'claude'
        ? {
            mechanism: 'browser-code',
            observedCommand: [],
            observedMatch: '--claudeai',
            argument: '--claudeai',
          }
        : {
            mechanism: 'device-code',
            observedCommand: [],
            observedMatch: '--device-auth',
            argument: '--device-auth',
          },
    ],
  }),
}));

import { BrowserCodeLoginManager } from '../browser-code-login.js';
import { verifyEnrolment } from '../credential-enrolment.js';
import { DeviceCodeLoginManager } from '../device-code-login.js';

const temp = trackTempDirs();
let ran: string;
const calls = () =>
  existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n') : [];

beforeEach(() => {
  const dir = temp('station-sign-in-program-');
  ran = join(dir, 'ran');
  const program = join(dir, 'engine.cjs');
  writeFileSync(
    program,
    `const args = process.argv.slice(2).join(' ');
require('node:fs').appendFileSync(${JSON.stringify(ran)}, args + '\\n');
if (args.endsWith('codex login status')) { console.error('Not logged in'); process.exitCode = 1; }
if (args.endsWith('claude auth status')) console.log('{"loggedIn":false}');
`,
  );
  lookup.start.mockImplementation((command, args) => ({
    command: process.execPath,
    args: [program, command, ...args],
  }));
});

test('asks for the sign-in through the program that was found', async () => {
  const answer = await verifyEnrolment('codex', temp('station-profile-'));
  expect(answer.state).toBe('unauthenticated');
  expect(calls()).toEqual(['codex login status']);
});

test("starts Claude Code's sign-in through the program that was found", async () => {
  const logins = new BrowserCodeLoginManager();
  await logins.start(temp('station-profile-'), () => true);
  await vi.waitFor(() =>
    expect(calls()).toContain('claude auth login --claudeai'),
  );
});

test("starts Codex's sign-in through the program that was found", async () => {
  const logins = new DeviceCodeLoginManager();
  await logins.start('codex', temp('station-profile-'));
  await vi.waitFor(() =>
    expect(calls()).toContain('codex login --device-auth'),
  );
});
