import { join } from 'node:path';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { expect, test } from 'vitest';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import { resolveEngineProgram } from '../engine-program.js';

const ENGINES = [
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['muse', 'muse'],
  ['copilot-sdk', 'copilot'],
] as const;

function installPin(engine: string, locked: boolean, binaryPath: string) {
  const policy = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { engines: { instances: { [engine]: { locked, binaryPath } } } },
  });
  if (!policy.ok) throw new Error(JSON.stringify(policy.problems));
  installManagedEngineLimits({
    document: policy.document,
    summary: summarizeManagedPolicy(policy.document),
  });
}

test.each(ENGINES)(
  '%s: a locked pin is the program run, over the connection program and discovery',
  (engine, command) => {
    const binaryPath = process.execPath;
    const managedPath = join(binaryPath, '..', 'managed-program');
    installPin(engine, true, managedPath);
    try {
      expect(resolveEngineProgram(engine, { binaryPath })).toEqual({
        command: managedPath,
        source: 'managed',
      });
      expect(resolveEngineProgram(engine, undefined)).toEqual({
        command: managedPath,
        source: 'managed',
      });
    } finally {
      installManagedEngineLimits(null);
    }
    expect(resolveEngineProgram(engine, { binaryPath })).toEqual({
      command: binaryPath,
      source: 'connection',
    });
    expect(resolveEngineProgram(engine, undefined)).toEqual({
      command,
      source: 'auto',
    });
  },
);

test.each(ENGINES)(
  '%s: an unlocked pin fills only what the connection left unset',
  (engine, command) => {
    const binaryPath = process.execPath;
    const managedPath = join(binaryPath, '..', 'managed-program');
    installPin(engine, false, managedPath);
    try {
      // The connection's own program comes first.
      expect(resolveEngineProgram(engine, { binaryPath })).toEqual({
        command: binaryPath,
        source: 'connection',
      });
      // An invalid saved choice is still the connection's, and blocks the pin.
      expect(resolveEngineProgram(engine, { binaryPath: 'claude' })).toEqual({
        command: '',
        source: 'connection',
      });
      // With none set, the pin beats automatic discovery.
      expect(resolveEngineProgram(engine, undefined)).toEqual({
        command: managedPath,
        source: 'managed',
      });
      expect(resolveEngineProgram(engine, {})).toEqual({
        command: managedPath,
        source: 'managed',
      });
    } finally {
      installManagedEngineLimits(null);
    }
    expect(resolveEngineProgram(engine, undefined)).toEqual({
      command,
      source: 'auto',
    });
  },
);
