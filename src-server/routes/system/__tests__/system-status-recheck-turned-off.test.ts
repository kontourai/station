// @vitest-environment node

import {
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * #5486 through the registry re-check: looking for an engine again must start
 * no program of an engine that is turned off. The real Codex adapter is
 * registered with a program on its path, and the re-check's look runs through
 * the real registry. The lowest seam a probe runs a program through is
 * recorded, so any start counts, whichever helper made it.
 */
const started = vi.hoisted(() => [] as string[]);
vi.mock('@kontourai/station-shared/child-workload', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@kontourai/station-shared/child-workload')
  >()),
  execFileChildWorkload: vi.fn(async (command: string, args: string[]) => {
    started.push([command, ...args].join(' '));
    return { stdout: 'codex-cli 0.0.0', stderr: '' };
  }),
}));
vi.mock('../../../utils/cli-detection.js', () => ({
  observeCliOnPath: async () => true,
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (
    _command: string,
    _args: string[],
    _options: unknown,
    callback: (error: null) => void,
  ) => callback(null),
}));
vi.mock('../../../telemetry/metrics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../telemetry/metrics.js')>()),
  onboardingRecommendations: { add: vi.fn() },
  systemOps: { add: vi.fn() },
}));
vi.mock('../../../providers/llm/aws-traces.js', () => ({
  hasLocalAwsCredentials: vi.fn().mockResolvedValue(false),
}));
vi.mock('../../../providers/llm/bedrock.js', () => ({
  checkBedrockCredentials: vi.fn().mockResolvedValue(false),
}));
vi.mock('../../../services/agents/skill-service.js', () => ({
  SkillService: vi.fn(),
}));

const { CodexAdapter } = await import(
  '../../../providers/adapters/codex-adapter.js'
);
const { clearAll, registerProviderAdapter } = await import(
  '../../../providers/registries/registry.js'
);
const { createStatusDiscoveryCache } = await import(
  '../system-status-routes.js'
);

const ran: string[] = [];
function deps(enabled: boolean) {
  return {
    getACPStatus: () => ({ connected: false, connections: [] }),
    listProviderConnections: () => [],
    checkOllamaAvailability: async () => false,
    getAppConfig: () => ({ defaultModel: 'm', runtime: 'voltagent' }),
    appConfig: { runtime: 'voltagent' },
    port: 3141,
    skillService: { listSkills: () => [] },
    listEngineConnectionStates: async () => [
      {
        engineId: engineId('codex'),
        engineConnectionId: engineConnectionId('codex'),
        enabled,
      },
    ],
  } as never;
}

beforeEach(() => {
  started.length = 0;
  ran.length = 0;
  registerProviderAdapter(
    new CodexAdapter({
      findBinary: () => '/usr/local/bin/codex',
      runCommand: async (command, args) => {
        ran.push([command, ...args].join(' '));
        return { code: 0, stdout: 'codex-cli 0.0.0', stderr: '' };
      },
    }) as never,
    { builtin: true },
  );
});
afterEach(() => clearAll());

describe('the registry re-check’s look at Codex', () => {
  test('a turned-off engine is found on its path and started nowhere: no version check, no sign-in check', async () => {
    const discovery = createStatusDiscoveryCache(deps(false));
    const result = await discovery.observeAfter(discovery.scansBegun());
    expect(result).toMatchObject({
      status: 'observed',
      engines: [{ engineId: 'codex', detected: true, reason: 'disabled' }],
    });
    expect(ran).toEqual([]);
    expect(started).toEqual([]);
  });

  test('the same look at an engine that is added and on does start its program, so the recorder above would have seen a start', async () => {
    const discovery = createStatusDiscoveryCache(deps(true));
    const result = await discovery.observeAfter(discovery.scansBegun());
    expect(result.status).toBe('observed');
    expect(ran.length + started.length).toBeGreaterThan(0);
  });
});
