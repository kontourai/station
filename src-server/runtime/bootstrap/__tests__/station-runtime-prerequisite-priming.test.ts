// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from 'vitest';

const primeEnginePrerequisites = vi.hoisted(() =>
  vi.fn(async (_options: unknown) => {}),
);
vi.mock('../engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites,
}));

const { StationRuntime } = await import('../station-runtime.js');

/**
 * Boot warms Claude Code's `--version` probe so the first session does not pay
 * for it. That probe runs the program, so it is for an engine connection that
 * is added and turned on; a Claude Code nobody added is never started at boot.
 */
describe('boot priming of the Claude Code prerequisite probe', () => {
  beforeEach(() => {
    primeEnginePrerequisites.mockClear();
  });

  function runtime(input: { registered: string[]; claudeEnabled?: boolean }) {
    const instance = Object.create(StationRuntime.prototype) as any;
    instance.logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    instance.claudeAdapter = { provider: 'claude' };
    instance.enginePrerequisitePrimingAbort = new AbortController();
    instance.connectionService = {
      listEngineConnectionIdentities: vi.fn(async () =>
        input.registered.map((engineId) => ({ id: engineId, engineId })),
      ),
    };
    instance.configLoader = {
      loadAppConfig: vi.fn(async () => ({
        agentConnections:
          input.claudeEnabled === undefined
            ? {}
            : { claude: { enabled: input.claudeEnabled } },
      })),
    };
    return instance;
  }

  test('does not warm Claude Code when it was never added', async () => {
    const instance = runtime({ registered: ['codex'] });
    await instance.primeClaudePrerequisitesWhenAddedAndOn();
    expect(primeEnginePrerequisites).not.toHaveBeenCalled();
  });

  test('does not warm Claude Code when it is added but turned off', async () => {
    const instance = runtime({ registered: ['claude'], claudeEnabled: false });
    await instance.primeClaudePrerequisitesWhenAddedAndOn();
    expect(primeEnginePrerequisites).not.toHaveBeenCalled();
  });

  test('warms Claude Code when it is added and turned on', async () => {
    const instance = runtime({ registered: ['claude'] });
    await instance.primeClaudePrerequisitesWhenAddedAndOn();
    expect(primeEnginePrerequisites).toHaveBeenCalledOnce();
    expect(primeEnginePrerequisites).toHaveBeenCalledWith(
      expect.objectContaining({ adapters: [instance.claudeAdapter] }),
    );
  });

  test('a registry that cannot be read skips the warm-up instead of failing boot', async () => {
    const instance = runtime({ registered: ['claude'] });
    instance.connectionService.listEngineConnectionIdentities = vi.fn(
      async () => {
        throw new Error('registry unreadable');
      },
    );
    await expect(
      instance.primeClaudePrerequisitesWhenAddedAndOn(),
    ).resolves.toBeUndefined();
    expect(primeEnginePrerequisites).not.toHaveBeenCalled();
    expect(instance.logger.warn).toHaveBeenCalled();
  });
});
