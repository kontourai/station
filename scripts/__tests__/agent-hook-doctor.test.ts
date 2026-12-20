import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from '../lib/bounded-capture.mjs';
import { sanitizedGitEnvironment } from '../lib/git-environment.mjs';
import { npmInvocation } from '../lib/npm-cli.mjs';

const makeTempDir = trackTempDirs();

it('checks the installed dispatcher independently of host trust and never executes user hooks', () => {
  const home = makeTempDir('station-doctor-');
  const options = {
    env: { ...sanitizedGitEnvironment(), CODEX_HOME: home },
    encoding: 'utf8' as const,
    timeout: 60000,
    windowsHide: true,
  };
  const doctor = () =>
    spawnSyncBounded(
      process.execPath,
      ['scripts/agent-hook-doctor.mjs'],
      options,
    );
  const config = join(home, 'hooks.json');
  const missing = doctor();
  expect(missing.status, missing.stderr).toBe(2);
  expect(missing.stdout).toContain(
    'PASS project configuration and simulated apply_patch guidance',
  );
  expect(existsSync(config)).toBe(false);
  const { command, args } = npmInvocation([
    'run',
    '--silent',
    'veritas:codex-hook:install',
  ]);
  execFileSyncBounded(command, args, options);
  const original = JSON.parse(readFileSync(config, 'utf8'));
  const groups = original.hooks.PreToolUse;
  const correct = structuredClone(groups[0]);
  groups.push({
    matcher: 'Other',
    hooks: [{ type: 'command', statusMessage: 'Unrelated', command: 'exit 1' }],
  });
  writeFileSync(config, JSON.stringify(original));
  const installed = doctor();
  expect(installed.status, installed.stderr).toBe(0);
  expect(installed.stdout).toContain('Repository dispatcher: matched');
  expect(installed.stdout).toContain('NOT_VERIFIED');
  const marker = join(home, 'unexpected');
  original.hooks.PreToolUse[0].hooks[0].command =
    "node -e \"require('fs').writeFileSync(process.env.CODEX_HOME+'/unexpected','executed')\"";
  writeFileSync(config, JSON.stringify(original));
  const altered = doctor();
  expect(altered.status, altered.stderr).toBe(2);
  expect(altered.stdout).toContain('missing or different');
  groups.push(correct);
  writeFileSync(config, JSON.stringify(original));
  const duplicate = doctor();
  expect(duplicate.status, duplicate.stderr).toBe(2);
  expect(duplicate.stdout).toContain('Repository dispatcher: duplicate');
  expect(existsSync(marker)).toBe(false);
  writeFileSync(config, 'private-fixture-value');
  const invalid = doctor();
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain('Cannot read hooks.json');
  expect(invalid.stderr).not.toContain('private-fixture-value');
}, 90000);
