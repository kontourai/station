import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  lastFatalServerLogLine,
  serverStartFailureContext,
} from '../commands/lifecycle.js';

const makeTempDir = trackTempDirs();

describe('start failure names its cause (#4382)', () => {
  test("names the server log's last fatal line since this start, and the log", () => {
    const dir = makeTempDir('station-start-failure-');
    const log = join(dir, 'station-x.log');
    const fatal =
      "Error: STATION_HOME_RESET_REQUIRED: Station home '/h' uses an incompatible schema.";
    writeFileSync(
      log,
      [
        '--- 2026-10-31T19:00:00.000Z station lifecycle start instance=x build=a pid=1 ---',
        'Error: listen EADDRINUSE: address already in use 127.0.0.1:1',
        '',
        '--- 2026-10-31T19:16:29.000Z station lifecycle start instance=x build=a pid=2 supervised ---',
        '[station-supervisor] 2026-10-31T19:16:29.260Z generation 1 started (pid 3)',
        `\u001b[31m${fatal}\u001b[39m`,
        '    at reset (file:///x/command-station.js:1:1)',
        '    at main (file:///x/command-station.js:2:2)',
        '[station-supervisor] 2026-10-31T19:16:54.262Z generation 1 exited code=1 signal=null',
        '',
      ].join('\n'),
    );
    expect(lastFatalServerLogLine(log)).toBe(fatal);
    expect(serverStartFailureContext(log)).toEqual([
      `Last server error: ${fatal}`,
      `Server log: ${log}`,
    ]);

    // No error since this start's header: an earlier boot's is not named.
    writeFileSync(
      log,
      [
        'Error: an earlier boot',
        '--- 2026-10-31T19:20:00.000Z station lifecycle start instance=x build=a pid=4 ---',
        'starting',
      ].join('\n'),
    );
    expect(lastFatalServerLogLine(log)).toBeNull();
    const missing = join(dir, 'missing.log');
    expect(serverStartFailureContext(missing)).toEqual([
      `Server log: ${missing}`,
    ]);
  });

  test('names a managed-policy refusal over the generic fatal line after it', () => {
    const dir = makeTempDir('station-start-policy-failure-');
    const log = join(dir, 'station-x.log');
    const refusal =
      'STATION_MANAGED_POLICY_INVALID: Station cannot use the managed policy at /etc/station/policy.json: it is not valid JSON (x). Station will not start until an administrator fixes or removes it.';
    writeFileSync(
      log,
      [
        '--- 2026-10-31T19:00:00.000Z station lifecycle start instance=x build=a pid=1 ---',
        'STATION_MANAGED_POLICY_INVALID: an earlier boot',
        '--- 2026-10-31T19:16:29.000Z station lifecycle start instance=x build=a pid=2 ---',
        `\u001b[31m${refusal}\u001b[39m`,
        // The logger's copy follows, with the path redacted (the real
        // server log's shape); the server's own line must win.
        '[2026-10-31 19:16:29.300 +0000] \u001b[41mFATAL\u001b[49m (station): Failed to start Station',
        '    err: {',
        '      "type": "Error",',
        '      "message": "STATION_MANAGED_POLICY_INVALID: Station cannot use the managed policy at [REDACTED_PATH] it is not valid JSON (x).",',
        '      "stack":',
        '          ManagedPolicyInvalidError: STATION_MANAGED_POLICY_INVALID: Station cannot use the managed policy at [REDACTED_PATH] it is not valid JSON (x).',
        '              at decodeManagedPolicy ([REDACTED_URL]',
        '      "name": "ManagedPolicyInvalidError"',
        '    }',
        '',
      ].join('\n'),
    );
    expect(lastFatalServerLogLine(log)).toBe(refusal);

    // A marker from an earlier start is not this start's cause.
    writeFileSync(
      log,
      [
        'STATION_MANAGED_POLICY_INVALID: an earlier boot',
        '--- 2026-10-31T19:20:00.000Z station lifecycle start instance=x build=a pid=4 ---',
        'starting',
      ].join('\n'),
    );
    expect(lastFatalServerLogLine(log)).toBeNull();
  });
});
