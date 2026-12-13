/**
 * An install is offered for Claude Code or Codex only on a positive miss: a
 * completed lookup found no program, the engine is not turned off, and the
 * managed policy lets it run. A lookup that failed, a program that is there
 * but will not start, an engine that is off and a policy refusal each offer
 * nothing, so nothing invites an install over a program that may be present.
 */
import { installRecipeForPlatform } from '@kontourai/station-contracts/acp';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CodexAdapter } from '../../../providers/adapters/codex-adapter.js';
import { nativeEngineInstall } from '../../../providers/llm/native-engine-installs.js';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import { resolveExternalEngineReadiness } from '../system-status-routes.js';

type Status = 'installed' | 'missing' | 'error';

function adapter(
  id: 'claude' | 'codex',
  prerequisites: { id: string; status: Status; category?: 'required' }[],
) {
  return {
    provider: id,
    metadata: {
      displayName: id,
      description: 'test',
      capabilities: ['agent-runtime'],
      runtimeId: `${id}-runtime`,
      engineId: id,
    },
    getPrerequisites: vi.fn().mockResolvedValue(
      prerequisites.map((item) => ({
        ...item,
        name: item.id,
        description: item.id,
        category: item.category ?? 'required',
      })),
    ),
  } as never;
}

async function readRow(
  id: 'claude' | 'codex',
  prerequisites: { id: string; status: Status }[],
  enabled = true,
) {
  const readiness = await resolveExternalEngineReadiness(
    [adapter(id, prerequisites)],
    undefined,
    () => enabled,
  );
  return readiness.engines.find((engine) => engine.engineId === id);
}

const expected = (id: string) =>
  installRecipeForPlatform(nativeEngineInstall(id)?.install, process.platform);

afterEach(() => installManagedEngineLimits(null));

describe('the install offer on a native engine row', () => {
  test.each(['claude', 'codex'] as const)(
    '%s is offered an install when a completed lookup found it missing',
    async (id) => {
      const row = await readRow(id, [
        { id: `${id}-cli`, status: 'missing' },
        { id: `${id}-auth`, status: 'missing' },
      ]);
      expect(row).toMatchObject({ detected: false, ready: false });
      expect(row?.install).toEqual(expected(id));
    },
  );

  test('a lookup that failed is not an observation of absence: no offer', async () => {
    const row = await readRow('claude', [
      { id: 'claude-cli', status: 'error' },
      { id: 'claude-auth', status: 'error' },
    ]);
    expect(row).not.toHaveProperty('install');
  });

  test('a program that is there but will not start: no offer to install over it', async () => {
    const row = await readRow('codex', [
      { id: 'codex-cli', status: 'error' },
      { id: 'codex-auth', status: 'missing' },
    ]);
    expect(row).not.toHaveProperty('install');
  });

  test('an installed engine that only needs a sign-in has nothing to install', async () => {
    const row = await readRow('claude', [
      { id: 'claude-cli', status: 'installed' },
      { id: 'claude-auth', status: 'missing' },
    ]);
    expect(row).toMatchObject({ detected: true, reason: 'sign_in_required' });
    expect(row).not.toHaveProperty('install');
  });

  test('an engine turned off is offered nothing', async () => {
    const row = await readRow(
      'codex',
      [{ id: 'codex-cli', status: 'missing' }],
      false,
    );
    expect(row).toMatchObject({ reason: 'disabled' });
    expect(row).not.toHaveProperty('install');
  });

  test('a managed policy that does not let the engine run offers nothing, and the other engine still is', async () => {
    const { parseManagedPolicyDocument, summarizeManagedPolicy } = await import(
      '@kontourai/station-contracts/managed-policy'
    );
    const parsed = parseManagedPolicyDocument({
      schemaVersion: 1,
      organization: 'Acme',
      limits: { engines: { allowed: ['codex'] } },
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    installManagedEngineLimits({
      document: parsed.document,
      summary: summarizeManagedPolicy(parsed.document),
    });
    const claude = await readRow('claude', [
      { id: 'claude-cli', status: 'missing' },
    ]);
    const codex = await readRow('codex', [
      { id: 'codex-cli', status: 'missing' },
    ]);
    expect(claude).not.toHaveProperty('install');
    expect(codex?.install).toEqual(expected('codex'));
  });
});

/**
 * Through the real Codex adapter, with a stand-in for the program lookup and
 * for what the program prints. Nothing is installed and no program runs.
 */
describe('a found program that fails its version check, through the Codex adapter', () => {
  async function codexRow(options: {
    found: boolean;
    versionCode: number | null;
  }) {
    const adapter = new CodexAdapter({
      findBinary: () => (options.found ? '/stand-in/codex' : null),
      runCommand: async (_command: string, args: string[]) => {
        if (options.versionCode === null && args[0] === '--version')
          return null;
        return {
          code: args[0] === '--version' ? options.versionCode : 0,
          stdout: 'codex-cli 0.0.0\n',
          stderr: '',
        };
      },
    } as never);
    const readiness = await resolveExternalEngineReadiness(
      [adapter as never],
      undefined,
      () => true,
    );
    return readiness.engines.find((engine) => engine.engineId === 'codex');
  }

  test('is detected, not ready, and offered no install over it', async () => {
    const row = await codexRow({ found: true, versionCode: 7 });
    expect(row).toMatchObject({
      detected: true,
      ready: false,
      reason: 'missing_prerequisites',
    });
    expect(row).not.toHaveProperty('install');
  });

  test('a program that is not there is not detected, and is offered the install', async () => {
    const row = await codexRow({ found: false, versionCode: 0 });
    expect(row).toMatchObject({ detected: false, ready: false });
    expect(row?.install).toEqual(expected('codex'));
  });
});
