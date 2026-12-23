import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { runReadinessProbe } from '../cli-auth.js';
import { forgetCliProbes } from '../shared-cli-probe.js';

const makeTempDir = trackTempDirs();
beforeEach(() => forgetCliProbes());

/** A real program that answers for the account in its home, and counts runs. */
function engine() {
  const dir = makeTempDir('station-probe-accounts-');
  const command = join(dir, 'engine');
  const runs = join(dir, 'runs');
  writeFileSync(runs, '');
  writeFileSync(
    command,
    `#!/bin/sh\necho "$CODEX_HOME" >> "${runs}"\nif [ -f "$CODEX_HOME/auth" ]; then echo "Logged in as $(cat "$CODEX_HOME/auth")"; else echo "Not logged in" >&2; exit 1; fi\n`,
  );
  chmodSync(command, 0o755);
  const home = (name: string, account?: string) => {
    const path = join(dir, name);
    mkdirSync(path);
    if (account) writeFileSync(join(path, 'auth'), account);
    return path;
  };
  const ask = (path: string) =>
    runReadinessProbe(command, ['login', 'status'], undefined, {
      CODEX_HOME: path,
    });
  const count = () => readFileSync(runs, 'utf8').split('\n').length - 1;
  return { ask, count, home };
}

test.skipIf(process.platform === 'win32')(
  'two engines of one kind on different accounts never share an answer',
  async () => {
    const { ask, count, home } = engine();
    const work = home('work', 'work@example.test');
    const own = home('own', 'own@example.test');
    const out = home('out');
    const answers = await Promise.all(
      [work, own, out, work, own].map((path) => ask(path)),
    );
    expect(answers.map((answer) => answer?.stdout.trim())).toEqual([
      'Logged in as work@example.test',
      'Logged in as own@example.test',
      '',
      'Logged in as work@example.test',
      'Logged in as own@example.test',
    ]);
    expect(answers[2]?.code).toBe(1);
    expect(count()).toBe(3);
  },
);

test.skipIf(process.platform === 'win32')(
  'signing in and checking at once shows signed in',
  async () => {
    const { ask, home } = engine();
    const path = home('fresh');
    expect((await ask(path))?.code).toBe(1);
    writeFileSync(join(path, 'auth'), 'new@example.test');
    expect((await ask(path))?.stdout.trim()).toBe(
      'Logged in as new@example.test',
    );
  },
);
