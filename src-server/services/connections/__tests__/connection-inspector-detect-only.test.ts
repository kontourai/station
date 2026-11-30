import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { engineIdForAdapter } from '../../../providers/adapter-identity.js';
import { setProviderAdapterRegistrationProvenance } from '../../../providers/adapter-shape.js';
import { ClaudeAdapter } from '../../../providers/adapters/claude-adapter.js';
import { CodexAdapter } from '../../../providers/adapters/codex-adapter.js';
import { MuseAdapter } from '../../../providers/adapters/muse-adapter.js';
import type { CliCommandResult } from '../../../providers/auth/cli-auth.js';
import { createConnectionInspector } from '../connection-inspector.js';

/**
 * Listing engines detects them without starting them: an engine connection
 * that is turned off, or that was never added, has its program neither run for
 * a version or a sign-in check nor asked for its models. Only an engine that
 * is added and turned on is. Each case runs the real adapter and the real
 * inspector over a fake executor that records every program it is asked to run.
 */
describe('ConnectionInspector detects an engine without starting it', () => {
  let configDir: string;

  beforeEach(() => {
    // The Claude sign-in read looks in its config folder; keep it in a folder
    // of this test so nothing outside it is read.
    configDir = mkdtempSync(join(tmpdir(), 'station-detect-only-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    for (const key of [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN',
    ])
      vi.stubEnv(key, '');
    vi.stubEnv('CODEX_HOME', configDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(configDir, { recursive: true, force: true });
  });

  const started: string[] = [];
  const executor = async (
    command: string,
    args: string[],
  ): Promise<CliCommandResult | null> => {
    started.push([command, ...args].join(' '));
    return { stdout: '2.1.0 (test)', stderr: '', code: 0 };
  };

  type Case = {
    name: 'claude' | 'codex' | 'muse';
    build: () => {
      adapter: ClaudeAdapter | CodexAdapter | MuseAdapter;
      /** Absent for an engine with no live model catalogue (Muse). */
      catalog?: ReturnType<typeof vi.spyOn>;
    };
  };

  const cases: Case[] = [
    {
      name: 'claude',
      build: () => {
        const adapter = new ClaudeAdapter({
          findBinary: async () => '/opt/test/claude',
          executablePlatform: 'linux',
          executableFileExists: () => true,
          readBundledVersion: () => '2.0.0',
          runCommand: executor,
          runAuthStatusCommand: executor,
        });
        return {
          adapter,
          catalog: vi.spyOn(adapter, 'listModelCatalog').mockResolvedValue({
            models: [{ id: 'm', name: 'M', originalId: 'm' }],
          }),
        };
      },
    },
    {
      name: 'codex',
      build: () => {
        const adapter = new CodexAdapter({
          findBinary: () => '/opt/test/codex',
          runCommand: executor,
        });
        return {
          adapter,
          catalog: vi.spyOn(adapter, 'listModelCatalog').mockResolvedValue({
            models: [{ id: 'm', name: 'M', originalId: 'm' }],
          }),
        };
      },
    },
    {
      name: 'muse',
      build: () => {
        const adapter = new MuseAdapter({
          findBinary: () => '/opt/test/muse',
          runCommand: executor,
          credentialFileExists: () => false,
          env: {},
        });
        return { adapter };
      },
    },
  ];

  function inspect(
    adapter: ClaudeAdapter | CodexAdapter | MuseAdapter,
    state: { enabled: boolean; added: boolean },
  ) {
    setProviderAdapterRegistrationProvenance(adapter as never, 'builtin');
    const id = engineIdForAdapter(adapter as never) as string;
    return createConnectionInspector({
      adapters: () => [adapter as never],
      appConfig: () =>
        ({
          agentConnections: state.added
            ? { [id]: { enabled: state.enabled, config: {} } }
            : {},
        }) as unknown as AppConfig,
      acpConnections: () => [],
      acpStatus: () => ({}),
      publicConnection: (engineId) => ({
        id: engineConnectionId(id),
        engineId,
      }),
      engineAdded: () => state.added,
      now: () => Date.parse('2026-11-30T00:00:00.000Z'),
    }).inspect({ kind: 'runtime-capability-inventory' });
  }

  describe.each(cases)('$name', ({ build }) => {
    beforeEach(() => {
      started.length = 0;
    });

    test('a turned-off engine is found on the path and started by nothing', async () => {
      const { adapter, catalog } = build();
      const outcome = await inspect(adapter, { enabled: false, added: true });
      expect(started).toEqual([]);
      if (catalog) expect(catalog).not.toHaveBeenCalled();
      const [view] = outcome.connections;
      expect(view).toMatchObject({
        enabled: false,
        status: 'disabled',
        setup: { detected: true, configured: true },
      });
      expect(view?.runtimeCatalog?.source).toBe('none');
      expect(view?.runtimeCatalog?.reason).toMatch(/added and turned on/);
    });

    test('an engine that was never added is found on the path and started by nothing', async () => {
      const { adapter, catalog } = build();
      const outcome = await inspect(adapter, { enabled: true, added: false });
      expect(started).toEqual([]);
      if (catalog) expect(catalog).not.toHaveBeenCalled();
      expect(outcome.connections[0]).toMatchObject({
        setup: { state: 'available', detected: true, configured: false },
      });
    });

    test('an engine that is added and turned on is still checked and still lists its models', async () => {
      const { adapter, catalog } = build();
      const outcome = await inspect(adapter, { enabled: true, added: true });
      // The executor ran the engine's program for the readiness check…
      expect(started.some((line) => line.includes('--version'))).toBe(true);
      // …and the adapter was asked for its models.
      if (catalog) expect(catalog).toHaveBeenCalledTimes(1);
      expect(outcome.connections[0]?.enabled).toBe(true);
    });
  });
});
