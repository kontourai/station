import { join } from 'node:path';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { expect, test } from 'vitest';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import { resolveEngineProgram } from '../engine-program.js';

test.each([
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['muse', 'muse'],
  ['copilot-sdk', 'copilot'],
] as const)(
  '%s chooses the organization pin, the connection program, then discovery',
  (engine, command) => {
    const binaryPath = process.execPath;
    const managedPath = join(binaryPath, '..', 'managed-program');
    const config = { binaryPath };
    const policy = parseManagedPolicyDocument({
      schemaVersion: 1,
      organization: 'Acme',
      limits: {
        engines: {
          instances: { [engine]: { locked: false, binaryPath: managedPath } },
        },
      },
    });
    if (!policy.ok) throw new Error(JSON.stringify(policy.problems));
    installManagedEngineLimits({
      document: policy.document,
      summary: summarizeManagedPolicy(policy.document),
    });
    try {
      expect(resolveEngineProgram(engine, config)).toEqual({
        command: managedPath,
        source: 'managed',
      });
    } finally {
      installManagedEngineLimits(null);
    }
    expect(resolveEngineProgram(engine, config)).toEqual({
      command: binaryPath,
      source: 'connection',
    });
    expect(resolveEngineProgram(engine, undefined)).toEqual({
      command,
      source: 'auto',
    });
  },
);
