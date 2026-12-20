#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { npmInvocation } from './lib/npm-cli.mjs';
import {
  codexHookFeatureFindings,
  codexPreEditHookFindings,
} from './proof-family-lane.mjs';

function readHooks(home) {
  const file = join(home, 'hooks.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Cannot read hooks.json as JSON');
  }
}

// Ask the pinned installer for the definition bound to this Git common
// directory. Never run commands read from the user's hooks file.
function dispatcherStatus(home) {
  const scratch = mkdtempSync(join(tmpdir(), 'station-hook-probe-'));
  try {
    const { command, args } = npmInvocation([
      'run',
      '--silent',
      'veritas:codex-hook:install',
    ]);
    execFileSyncBounded(command, args, {
      env: { ...process.env, CODEX_HOME: scratch },
      timeout: 30000,
      windowsHide: true,
      stdio: 'pipe',
    });
    const [expected] = readHooks(scratch).hooks.PreToolUse;
    const groups = readHooks(home).hooks?.PreToolUse ?? [];
    const identity = expected.hooks[0].statusMessage;
    if (!identity) throw new Error('Installer returned no dispatcher identity');
    const matches = groups.flatMap((group) =>
      group.hooks
        .filter((handler) => handler.statusMessage === identity)
        .map(() => group),
    );
    if (matches.length > 1) return 'duplicate';
    return isDeepStrictEqual(matches[0], expected)
      ? 'matched'
      : 'missing or different';
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function probeGuidance() {
  const file = 'scripts/run-focused-tests.mjs';
  const input = JSON.stringify({
    cwd: process.cwd(),
    hook_event_name: 'PreToolUse',
    tool_name: 'apply_patch',
    tool_input: {
      command: `*** Begin Patch\n*** Update File: ${file}\n*** End Patch`,
    },
  });
  const { command, args } = npmInvocation([
    'exec',
    '--no',
    '--',
    'veritas',
    'hooks',
    'codex',
    'pre-tool-use',
  ]);
  const output = JSON.parse(
    execFileSyncBounded(command, args, {
      input,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      stdio: 'pipe',
    }),
  );
  const hook = output.hookSpecificOutput;
  return (
    hook?.hookEventName === 'PreToolUse' &&
    !hook.permissionDecision &&
    hook.additionalContext?.includes(file) &&
    hook.additionalContext.includes('Rule code-hygiene')
  );
}

function main() {
  const errors = [
    ...codexPreEditHookFindings(readHooks('.codex')),
    ...codexHookFeatureFindings(readFileSync('.codex/config.toml', 'utf8')),
  ];
  if (errors.length) throw new Error(errors.join('\n'));
  if (!probeGuidance())
    throw new Error('Veritas did not supply expected edit guidance');
  console.log('PASS project configuration and simulated apply_patch guidance');
  const status = dispatcherStatus(
    process.env.CODEX_HOME || join(homedir(), '.codex'),
  );
  console.log(`Repository dispatcher: ${status}`);
  if (status !== 'matched') {
    console.log(
      'Review the repository dispatcher before using npm run veritas:codex-hook:install.',
    );
    process.exitCode = 2;
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('Hook check incomplete:', error.message);
    process.exitCode = 1;
  }
  console.log(
    'NOT_VERIFIED host activation and trust. Check /hooks and a normal edit in this host. For shell edits run npm run gate:for -- <paths> and npm run check:implementation.',
  );
}
