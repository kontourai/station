import { describe, expect, test, vi } from 'vitest';
import { cancelSharedDeviceCodeLogins } from '../../../services/connections/device-code-login.js';
import { closeSharedGitHubSignIn } from '../../../services/projects/github-sign-in.js';
import { startRuntimeHealthChecks } from '../runtime-health.js';
import {
  registerConversationDeliveryShutdown,
  shutdownRuntimeServices,
} from '../runtime-shutdown.js';

vi.mock('../../../services/connections/device-code-login.js', () => ({
  cancelSharedDeviceCodeLogins: vi.fn(),
}));
vi.mock('../../../services/projects/github-sign-in.js', () => ({
  closeSharedGitHubSignIn: vi.fn(),
}));

describe('shutdownRuntimeServices', () => {
  test('expires all optional network work once, then continues required teardown', async () => {
    vi.useFakeTimers();
    const schedulerService = { stop: vi.fn(async () => {}) };
    const signals: AbortSignal[] = [];
    const shutdown = shutdownRuntimeServices({
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
      timers: [],
      schedulerService,
      optionalNetworkShutdownBudgetMs: 20,
      optionalNetworkShutdownTasks: ['usage', 'otel'].map((name) => ({
        name,
        shutdown: (signal: AbortSignal) => {
          signals.push(signal);
          return new Promise<void>(() => {});
        },
      })),
      mcpConfigs: new Map(),
      activeAgents: new Map(),
      acpBridge: { shutdown: vi.fn(async () => {}) },
      feedbackService: { stop: vi.fn() },
      voiceService: { stop: vi.fn(async () => {}) },
      configLoader: { dispose: vi.fn(async () => {}) },
    });
    await vi.advanceTimersByTimeAsync(19);
    expect(signals).toHaveLength(2);
    expect(schedulerService.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(shutdown).resolves.toBeUndefined();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(schedulerService.stop).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  test('shutdown drains the scheduled health maintenance before closing orchestration', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const maintainOwnedWork = vi.fn(() => pending);
    const timers: NodeJS.Timeout[] = [];
    const stopHealthChecks = vi.fn(
      await startRuntimeHealthChecks({
        timers,
        logger: { debug: vi.fn(), warn: vi.fn() },
        interval: 1000,
        maintainOwnedWork,
        runHealthChecks: async () => {},
      }),
    );
    const orchestrationService = { shutdown: vi.fn(async () => {}) };
    const shutting = shutdownRuntimeServices({
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
      timers,
      stopHealthChecks,
      orchestrationService,
      mcpConfigs: new Map(),
      activeAgents: new Map(),
      acpBridge: { shutdown: vi.fn(async () => {}) },
      feedbackService: { stop: vi.fn() },
      voiceService: { stop: vi.fn(async () => {}) },
      configLoader: { dispose: vi.fn(async () => {}) },
    });
    try {
      await vi.waitFor(() => expect(stopHealthChecks).toHaveBeenCalledOnce());
      expect(orchestrationService.shutdown).not.toHaveBeenCalled();
    } finally {
      finish();
      await shutting;
    }
    await vi.advanceTimersByTimeAsync(2000);
    expect(maintainOwnedWork).toHaveBeenCalledOnce();
    expect(orchestrationService.shutdown).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  test('stops runtime services, disconnects MCPs, and clears state', async () => {
    const timer = setTimeout(() => {}, 60_000);
    const schedulerService = { stop: vi.fn(async () => {}) };
    const orchestrationService = { shutdown: vi.fn(async () => {}) };
    const sshEnvironmentService = { shutdown: vi.fn(async () => {}) };
    const httpServer = { stop: vi.fn(async () => {}) };
    const voltAgent = { shutdown: vi.fn(async () => {}) };
    const activeAgents = new Map([['default', { id: 'default' }]]);
    const mcpConfigs = new Map([
      ['alpha', { disconnect: vi.fn(async () => {}) }],
      ['beta', { disconnect: vi.fn(async () => {}) }],
    ]);
    const retiredMcp = { disconnect: vi.fn(async () => {}) };
    const retiredMcpConfigs = new Set([retiredMcp]);
    const connectionService = { dispose: vi.fn() };
    const modelCatalog = { dispose: vi.fn() };
    const logger = { info: vi.fn(), error: vi.fn() };

    await shutdownRuntimeServices({
      logger,
      timers: [timer],
      schedulerService,
      orchestrationService,
      sshEnvironmentService,
      httpServer,
      voltAgent,
      mcpConfigs,
      retiredMcpConfigs,
      activeAgents,
      connectionService,
      modelCatalog,
      acpBridge: { shutdown: vi.fn(async () => {}) },
      feedbackService: { stop: vi.fn() },
      notificationService: { shutdown: vi.fn() },
      voiceService: { stop: vi.fn(async () => {}) },
      configLoader: { dispose: vi.fn(async () => {}) },
    });

    expect(schedulerService.stop).toHaveBeenCalledTimes(1);
    expect(orchestrationService.shutdown).toHaveBeenCalledTimes(1);
    expect(sshEnvironmentService.shutdown).toHaveBeenCalledTimes(1);
    expect(voltAgent.shutdown).toHaveBeenCalledTimes(1);
    // #6654: Station stops its own API server, before the agent framework.
    expect(httpServer.stop).toHaveBeenCalledTimes(1);
    expect(httpServer.stop.mock.invocationCallOrder[0]).toBeLessThan(
      voltAgent.shutdown.mock.invocationCallOrder[0]!,
    );
    expect(connectionService.dispose).toHaveBeenCalledTimes(1);
    expect(modelCatalog.dispose).toHaveBeenCalledTimes(1);
    expect(mcpConfigs.size).toBe(0);
    expect(retiredMcp.disconnect).toHaveBeenCalledTimes(1);
    expect(retiredMcpConfigs.size).toBe(0);
    expect(activeAgents.size).toBe(0);
    expect(logger.info).toHaveBeenCalledWith('Shutdown complete');
  });

  test('records an absent configLoader rather than skipping it silently (station#1815)', async () => {
    // The parameter became optional so `StationRuntime` can dispose its own
    // loader after the native-engine adoption window settles. Optional is one
    // keystroke from forgotten, and a forgotten teardown step here produces
    // no compile error and no failure — so the absence has to leave a trace.
    // The line says "had no target here", not "delegated" and not "was not
    // run": from inside that function a deliberate handover and an omission
    // are the same observation, and the only production caller usually
    // disposes its loader moments later — so a claim that the step did not
    // run would be false on most real emissions, and unknowable to this
    // function on the rest.
    const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn() };
    const configLoader = { dispose: vi.fn(async () => {}) };
    const base = {
      timers: [],
      mcpConfigs: new Map(),
      activeAgents: new Map(),
      acpBridge: { shutdown: vi.fn(async () => {}) },
      feedbackService: { stop: vi.fn() },
      voiceService: { stop: vi.fn(async () => {}) },
    };

    await shutdownRuntimeServices({ ...base, logger, configLoader });
    expect(configLoader.dispose).toHaveBeenCalledTimes(1);
    expect(logger.info).not.toHaveBeenCalledWith(
      'Shutdown step had no target here',
      expect.anything(),
    );

    logger.info.mockClear();
    await shutdownRuntimeServices({ ...base, logger });
    expect(logger.info).toHaveBeenCalledWith(
      'Shutdown step had no target here',
      { step: 'configLoader.dispose' },
    );
  });

  test('awaits notification service shutdown before runtime shutdown resolves', async () => {
    let release!: () => void;
    const notificationShutdown = new Promise<void>((resolve) => {
      release = resolve;
    });
    const notificationService = {
      shutdown: vi.fn(() => notificationShutdown),
    };
    const shutdown = shutdownRuntimeServices({
      logger: { info: vi.fn(), error: vi.fn() },
      timers: [],
      mcpConfigs: new Map(),
      activeAgents: new Map(),
      acpBridge: { shutdown: vi.fn(async () => {}) },
      feedbackService: { stop: vi.fn() },
      notificationService,
      voiceService: { stop: vi.fn(async () => {}) },
      configLoader: { dispose: vi.fn(async () => {}) },
    });
    let settled = false;
    void shutdown.then(() => {
      settled = true;
    });
    await vi.waitFor(() =>
      expect(notificationService.shutdown).toHaveBeenCalledTimes(1),
    );
    expect(settled).toBe(false);

    release();
    await expect(shutdown).resolves.toBeUndefined();
  });

  test('tolerates route services that were never assigned during partial initialization', async () => {
    const configLoader = { dispose: vi.fn(async () => {}) };

    await expect(
      shutdownRuntimeServices({
        logger: { info: vi.fn(), error: vi.fn() },
        timers: [],
        schedulerService: undefined,
        mcpConfigs: new Map(),
        activeAgents: new Map(),
        acpBridge: { shutdown: vi.fn(async () => {}) },
        feedbackService: { stop: vi.fn() },
        notificationService: undefined,
        voiceService: { stop: vi.fn(async () => {}) },
        configLoader,
      }),
    ).resolves.toBeUndefined();

    expect(configLoader.dispose).toHaveBeenCalledTimes(1);
  });

  test('stops attached-session polling before it closes orchestration', async () => {
    const calls: string[] = [];

    await shutdownRuntimeServices({
      logger: { info: vi.fn(), error: vi.fn() },
      timers: [],
      attachedSessionFollowService: { stop: () => calls.push('follow') },
      orchestrationService: {
        shutdown: async () => {
          calls.push('orchestration');
        },
      },
      mcpConfigs: new Map(),
      activeAgents: new Map(),
      acpBridge: { shutdown: vi.fn(async () => {}) },
      feedbackService: { stop: vi.fn() },
      voiceService: { stop: vi.fn(async () => {}) },
      configLoader: { dispose: vi.fn(async () => {}) },
    });

    expect(calls).toEqual(['follow', 'orchestration']);
  });

  test('attempts every cleanup and returns aggregate failures with step identity', async () => {
    const calls: string[] = [];
    const failure = (step: string) => () => {
      calls.push(step);
      throw new Error(`${step} failed`);
    };
    const asyncFailure = (step: string) => async () => failure(step)();
    const mcpConfigs = new Map([
      ['alpha', { disconnect: vi.fn(asyncFailure('mcp:alpha')) }],
    ]);
    const activeAgents = new Map([['default', { id: 'default' }]]);

    const shutdown = shutdownRuntimeServices({
      logger: { info: vi.fn(), error: vi.fn() },
      timers: [],
      schedulerService: { stop: vi.fn(asyncFailure('scheduler')) },
      orchestrationService: {
        shutdown: vi.fn(asyncFailure('orchestration')),
      },
      voltAgent: { shutdown: vi.fn(asyncFailure('voltagent')) },
      mcpConfigs,
      activeAgents,
      connectionService: { dispose: vi.fn(failure('connection')) },
      acpBridge: { shutdown: vi.fn(asyncFailure('acp')) },
      feedbackService: { stop: vi.fn(failure('feedback')) },
      notificationService: { shutdown: vi.fn(failure('notification')) },
      voiceService: { stop: vi.fn(asyncFailure('voice')) },
      mcpUiFrameServer: { close: vi.fn(asyncFailure('mcp-ui-frame')) },
      terminalSessions: { dispose: vi.fn(asyncFailure('terminal')) },
      monitoringEmitter: { flush: vi.fn(asyncFailure('monitoring')) },
      configLoader: { dispose: vi.fn(asyncFailure('config')) },
    });

    await expect(shutdown).rejects.toMatchObject({
      name: 'AggregateError',
      errors: expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('scheduler'),
        }),
        expect.objectContaining({ message: expect.stringContaining('config') }),
      ]),
    });
    expect(calls).toEqual([
      'scheduler',
      'orchestration',
      'voltagent',
      'mcp:alpha',
      'connection',
      'acp',
      'feedback',
      'notification',
      'voice',
      'mcp-ui-frame',
      'terminal',
      'monitoring',
      'config',
    ]);
    expect([...mcpConfigs.keys()]).toEqual(['alpha']); // Failed cleanup retains its handle.
    expect(activeAgents.size).toBe(0);
  });

  test('bounds retired MCP disconnects and retains timed-out configs for retry', async () => {
    vi.useFakeTimers();
    try {
      const configLoader = { dispose: vi.fn(async () => {}) };
      const retiredMcp = {
        disconnect: vi.fn(() => new Promise<void>(() => undefined)),
      };
      const retiredMcpConfigs = new Set([retiredMcp]);
      const shutdown = shutdownRuntimeServices({
        logger: { info: vi.fn(), error: vi.fn() },
        timers: [],
        mcpConfigs: new Map(),
        retiredMcpConfigs,
        activeAgents: new Map(),
        acpBridge: { shutdown: vi.fn(async () => {}) },
        feedbackService: { stop: vi.fn() },
        voiceService: { stop: vi.fn(async () => {}) },
        configLoader,
      });
      const caughtShutdown = shutdown.catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(2_000);

      await expect(caughtShutdown).resolves.toMatchObject({
        name: 'AggregateError',
        errors: expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining('retiredMcpConfigs.0.disconnect'),
          }),
        ]),
      });
      expect(configLoader.dispose).toHaveBeenCalledTimes(1);
      expect(retiredMcp.disconnect).toHaveBeenCalledTimes(1);
      expect(retiredMcpConfigs.has(retiredMcp)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('retains rejected retired MCP disconnects for retry', async () => {
    const failure = new Error('disconnect failed');
    const retiredMcp = {
      disconnect: vi.fn(async () => {
        throw failure;
      }),
    };
    const retiredMcpConfigs = new Set([retiredMcp]);

    await expect(
      shutdownRuntimeServices({
        logger: { info: vi.fn(), error: vi.fn() },
        timers: [],
        mcpConfigs: new Map(),
        retiredMcpConfigs,
        activeAgents: new Map(),
        acpBridge: { shutdown: vi.fn(async () => {}) },
        feedbackService: { stop: vi.fn() },
        voiceService: { stop: vi.fn(async () => {}) },
        configLoader: { dispose: vi.fn(async () => {}) },
      }),
    ).rejects.toMatchObject({
      name: 'AggregateError',
      errors: expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('retiredMcpConfigs.0.disconnect'),
        }),
      ]),
    });

    expect(retiredMcp.disconnect).toHaveBeenCalledTimes(1);
    expect(retiredMcpConfigs.has(retiredMcp)).toBe(true);
  });
});

describe('shutdownRuntimeServices and conversation delivery', () => {
  const rest = () => ({
    logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
    timers: [],
    mcpConfigs: new Map(),
    activeAgents: new Map(),
    acpBridge: { shutdown: vi.fn(async () => {}) },
    feedbackService: { stop: vi.fn() },
    voiceService: { stop: vi.fn(async () => {}) },
    configLoader: { dispose: vi.fn(async () => {}) },
  });

  test('stops a registered delivery before any await, and waits for its in-flight placement before the orchestration service shuts down', async () => {
    const order: string[] = [];
    let finishPlacement!: () => void;
    const placement = new Promise<void>((resolve) => {
      finishPlacement = resolve;
    });
    const orchestrationService = {
      shutdown: vi.fn(async () => {
        order.push('orchestration.shutdown');
      }),
    };
    registerConversationDeliveryShutdown(orchestrationService, {
      name: 'inbox',
      stop: () => {
        order.push('inbox.stop');
      },
      idle: async () => {
        order.push('inbox.idle');
        await placement;
        order.push('inbox.idle settled');
      },
    });
    const shutting = shutdownRuntimeServices({
      ...rest(),
      orchestrationService,
      schedulerService: {
        stop: async () => {
          order.push('scheduler.stop');
        },
      },
    });
    // Synchronously, with the other admission fences.
    expect(order).toEqual(['inbox.stop']);
    await vi.waitFor(() => expect(order).toContain('inbox.idle'));
    expect(orchestrationService.shutdown).not.toHaveBeenCalled();
    finishPlacement();
    await shutting;
    expect(order).toEqual([
      'inbox.stop',
      'scheduler.stop',
      'inbox.idle',
      'inbox.idle settled',
      'orchestration.shutdown',
    ]);
  });

  test('a placement that never finishes delays the orchestration shutdown only for a bounded time', async () => {
    vi.useFakeTimers();
    try {
      const params = rest();
      const orchestrationService = { shutdown: vi.fn(async () => {}) };
      registerConversationDeliveryShutdown(orchestrationService, {
        name: 'inbox',
        stop: () => {},
        idle: () => new Promise<void>(() => {}),
      });
      const shutting = shutdownRuntimeServices({
        ...params,
        orchestrationService,
      });
      await vi.advanceTimersByTimeAsync(999);
      expect(orchestrationService.shutdown).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(shutting).resolves.toBeUndefined();
      expect(orchestrationService.shutdown).toHaveBeenCalledOnce();
      expect(params.logger.warn).toHaveBeenCalledWith(
        'Conversation delivery was still placing at shutdown',
        { delivery: 'inbox' },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test('a delivery whose stop throws is reported, and the rest of shutdown still runs', async () => {
    const params = rest();
    const orchestrationService = { shutdown: vi.fn(async () => {}) };
    const idle = vi.fn(async () => {});
    registerConversationDeliveryShutdown(orchestrationService, {
      name: 'inbox',
      stop: () => {
        throw new Error('stop failed');
      },
      idle,
    });
    await expect(
      shutdownRuntimeServices({ ...params, orchestrationService }),
    ).rejects.toThrow('Station Runtime shutdown failed in 1 cleanup step');
    expect(idle).toHaveBeenCalledOnce();
    expect(orchestrationService.shutdown).toHaveBeenCalledOnce();
  });

  test('a delivery registered against another orchestration service is left alone', async () => {
    const other = { shutdown: vi.fn(async () => {}) };
    const stop = vi.fn();
    registerConversationDeliveryShutdown(other, {
      name: 'inbox',
      stop,
      idle: async () => {},
    });
    await shutdownRuntimeServices({
      ...rest(),
      orchestrationService: { shutdown: vi.fn(async () => {}) },
    });
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('shutdownRuntimeServices and engine device-code logins', () => {
  test('cancels live device-code logins, so a restart does not leave them running', async () => {
    // The mock is module-wide and every shutdown in this file calls it; count
    // only the shutdown this test performs.
    vi.mocked(cancelSharedDeviceCodeLogins).mockClear();
    vi.mocked(closeSharedGitHubSignIn).mockClear();

    await shutdownRuntimeServices({
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
      timers: [],
      schedulerService: { stop: vi.fn(async () => {}) },
      mcpConfigs: new Map(),
      activeAgents: new Map(),
      acpBridge: { shutdown: vi.fn(async () => {}) },
      feedbackService: { stop: vi.fn() },
      voiceService: { stop: vi.fn(async () => {}) },
      configLoader: { dispose: vi.fn(async () => {}) },
    });

    expect(cancelSharedDeviceCodeLogins).toHaveBeenCalledOnce();
    expect(closeSharedGitHubSignIn).toHaveBeenCalledOnce();
  });
});
