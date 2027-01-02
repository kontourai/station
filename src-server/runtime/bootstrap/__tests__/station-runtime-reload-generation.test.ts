import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

const reloadRuntimeAgents = vi.hoisted(() => vi.fn());

vi.mock('../../agents/runtime-agent-lifecycle.js', async () => {
  const actual = await vi.importActual<
    typeof import('../../agents/runtime-agent-lifecycle.js')
  >('../../agents/runtime-agent-lifecycle.js');
  return { ...actual, reloadRuntimeAgents };
});

const bootstrapRuntimeDefaultAgent = vi.hoisted(() => vi.fn());

vi.mock('../../agents/runtime-default-agent.js', async () => {
  const actual = await vi.importActual<
    typeof import('../../agents/runtime-default-agent.js')
  >('../../agents/runtime-default-agent.js');
  return { ...actual, bootstrapRuntimeDefaultAgent };
});

import { createMCPToolProvenanceGeneration } from '../../../services/orchestration/mcp-tool-provenance.js';
import {
  mintWorkItemResultProjectorProvenanceForReviewedLoader,
  WorkItemResultProjector,
} from '../../../services/orchestration/work-item-result-projector.js';
import { UsageTelemetryService } from '../../../services/usage-telemetry-service.js';
import { StationRuntime } from '../station-runtime.js';

function createRuntime(): any {
  const runtime = Object.create(StationRuntime.prototype) as any;
  // The loader verifies the selected package generation through the store's
  // admission journal on every reload; a harness with no store would fail
  // closed, so it carries a journal that observes an empty selection.
  runtime.orchestrationEventStore = {
    createPackageMcpAdmissionJournal: () => ({
      selectedInstallations: () => ({ state: 'observed', installations: [] }),
    }),
  };
  runtime.activeAgents = new Map();
  runtime.agentFixedTokens = new Map();
  runtime.agentHooksMap = new Map();
  runtime.agentMetadataMap = new Map();
  runtime.agentSpecs = new Map();
  runtime.agentTools = new Map();
  runtime.globalToolRegistry = new Map();
  runtime.integrationMetadata = new Map();
  runtime.mcpConfigs = new Map();
  runtime.mcpConnectionStatus = new Map();
  runtime.memoryAdapters = new Map();
  runtime.retiredMcpConfigs = new Set();
  runtime.toolNameMapping = new Map();
  runtime.toolNameReverseMapping = new Map();
  runtime.mcpToolProvenanceGeneration = createMCPToolProvenanceGeneration();
  runtime.loadedProviderLaunchabilityRevision = 0;
  runtime.loadedAppConfigLaunchabilityRevision = 0;
  runtime.providerService = {
    getLaunchabilityRevision: vi.fn(() => 4),
  };
  runtime.configLoader = {
    getLaunchabilityRevision: vi.fn(() => 6),
    // Station's own engine, chosen: a reload has no adoption to record.
    loadAppConfig: vi.fn(async () => ({
      builtinAgentEngineConnectionId: null,
    })),
  };
  runtime.logger = { error: vi.fn(), info: vi.fn() };
  runtime.eventBus = { emit: vi.fn() };
  runtime.appConfig = {};
  runtime.reloadDefaultAgentFromConfig = vi.fn();
  return runtime;
}

afterEach(() => {
  reloadRuntimeAgents.mockReset();
  bootstrapRuntimeDefaultAgent.mockReset();
});

describe('StationRuntime configuration generation reload', () => {
  test('rejects a delayed default-agent MCP result after full reload revokes its startup generation', async () => {
    const runtime = createRuntime();
    runtime.toolNameMapping.set('github_createIssue', {
      original: 'github_create_issue',
      normalized: 'github_createIssue',
      server: 'github',
      tool: 'create_issue',
    });
    runtime.toolNameReverseMapping.set(
      'github_create_issue',
      'github_createIssue',
    );
    const loaderRecord = runtime.mcpToolProvenanceGeneration.mint({
      serverId: 'github',
      originalToolName: 'create_issue',
      runtimeName: 'github_createIssue',
      integrationId: 'github',
    });
    const provenance =
      mintWorkItemResultProjectorProvenanceForReviewedLoader(loaderRecord);
    expect(provenance).not.toBeNull();
    reloadRuntimeAgents.mockImplementation(async (options) => {
      options.commitPreparedResources();
      return {};
    });

    await runtime.reloadAgentsFromDisk();

    // A removed tool's stale identity cannot survive into the replacement
    // generation and make a later same-name loader look like a collision.
    expect(runtime.toolNameMapping).toEqual(new Map());
    expect(runtime.toolNameReverseMapping).toEqual(new Map());

    expect(
      new WorkItemResultProjector().project({
        associationId: 'association-delayed',
        sessionId: 'session-1',
        conversationId: 'conversation-1',
        turnId: 'turn-1',
        toolCallId: 'call-1',
        terminalStatus: 'success',
        provenance: provenance!,
        githubArguments: {
          owner: 'kontourai',
          repo: 'station',
          title: 'Delayed startup result',
        },
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              id: '1234567890',
              url: 'https://github.com/kontourai/station/issues/235',
            }),
          },
        ],
      }),
    ).toBeNull();
  });

  test('rebuilds the default agent and global tools before publishing source revisions', async () => {
    const runtime = createRuntime();
    const customTool = { name: 'custom-tool', execute: vi.fn() };
    const defaultTool = { name: 'default-tool', execute: vi.fn() };
    const order: string[] = [];
    reloadRuntimeAgents.mockImplementation(async () => {
      order.push('custom');
      runtime.agentTools.set('worker', [customTool]);
      return { defaultModel: 'current-model' };
    });
    runtime.reloadDefaultAgentFromConfig.mockImplementation(
      async (appConfig: unknown) => {
        order.push('default');
        expect(appConfig).toEqual({ defaultModel: 'current-model' });
        runtime.agentTools.set('default', [defaultTool]);
      },
    );

    await runtime.reloadAgentsFromDisk();

    expect(order).toEqual(['custom', 'default']);
    expect(runtime.globalToolRegistry).toEqual(
      new Map([
        ['default-tool', defaultTool],
        ['custom-tool', customTool],
      ]),
    );
    expect(runtime.loadedProviderLaunchabilityRevision).toBe(4);
    expect(runtime.loadedAppConfigLaunchabilityRevision).toBe(6);
  });
  test('PRIVACY TOGGLE DEFECT: the existing config reload seam stops and discards live telemetry', async () => {
    const runtime = createRuntime();
    const home = await mkdtemp(join(tmpdir(), 'station-telemetry-runtime-'));
    const fetch = vi.fn();
    const telemetry = new UsageTelemetryService({
      homeDir: home,
      appConfig: {} as any,
      version: '1.2.3',
      logger: { warn: vi.fn() },
      env: { STATION_TELEMETRY_ENDPOINT: 'https://ingest.test' },
      fetch,
      setInterval: vi.fn() as any,
      clearInterval: vi.fn() as any,
    });
    await telemetry.stationStarted();
    runtime.usageTelemetry = telemetry;
    reloadRuntimeAgents.mockResolvedValue({ telemetryEnabled: false });
    try {
      await runtime.reloadAgentsFromDisk();
      await telemetry.shutdown();
      expect(
        telemetry.bufferedCount,
        'config reload saved telemetryEnabled=false but left consented events buffered',
      ).toBe(0);
      expect(
        fetch,
        'config reload saved telemetryEnabled=false but live telemetry still sent',
      ).not.toHaveBeenCalled();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('does not mark a generation current when a source changes during default rebuild', async () => {
    const runtime = createRuntime();
    let providerRevision = 4;
    runtime.providerService.getLaunchabilityRevision.mockImplementation(
      () => providerRevision,
    );
    reloadRuntimeAgents.mockResolvedValue({ defaultModel: 'current-model' });
    runtime.reloadDefaultAgentFromConfig.mockImplementation(async () => {
      providerRevision += 1;
    });

    await expect(runtime.reloadAgentsFromDisk()).rejects.toThrow(
      'Runtime configuration changed while agents were being reloaded.',
    );

    expect(runtime.loadedProviderLaunchabilityRevision).toBeNull();
    expect(runtime.loadedAppConfigLaunchabilityRevision).toBeNull();
  });

  // An engine that becomes ready after startup is recorded by the first reload
  // that resolves it. That write is the reload's own, not a competing change.
  test.each(['reloadAgentsFromDisk', 'reloadDefaultAgent'] as const)(
    '%s records an adopted engine without refusing its own reload',
    async (reload) => {
      const runtime = createRuntime();
      let revision = 6;
      let stored: Record<string, unknown> = {};
      runtime.configLoader = {
        getLaunchabilityRevision: () => revision,
        getProjectHomeDir: () => '/unused',
        loadAppConfig: vi.fn(async () => ({ ...stored })),
        mutateAppConfig: vi.fn(
          async (mutate: (current: object) => Record<string, unknown>) => {
            stored = { ...stored, ...mutate(stored) };
            revision += 1;
            return stored;
          },
        ),
      };
      runtime.applyPersistedNetworkConfiguration = vi.fn();
      runtime.mutateAgentConfiguration = (operation: () => Promise<void>) =>
        operation();
      runtime.listEngineConnections = vi.fn(async () => []);
      runtime.computeBuiltinEngineBinding = vi.fn(async () => ({
        connectionId: 'codex',
      }));
      // The real default-agent rebuild; only the agent it builds is stood in.
      delete runtime.reloadDefaultAgentFromConfig;
      reloadRuntimeAgents.mockImplementation((options) =>
        options.loadAppConfig(),
      );

      await runtime[reload]();
      await runtime[reload]();

      expect(stored).toEqual({ builtinAgentEngineConnectionId: 'codex' });
      expect(runtime.configLoader.mutateAppConfig).toHaveBeenCalledOnce();
      expect(bootstrapRuntimeDefaultAgent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          appConfig: stored,
          builtinEngineBinding: { connectionId: 'codex' },
        }),
      );
      expect(runtime.loadedAppConfigLaunchabilityRevision).toBe(revision);

      // Ready only once the reload is under way: used now, recorded next time.
      stored = {};
      runtime.configLoader.mutateAppConfig.mockClear();
      runtime.computeBuiltinEngineBinding.mockResolvedValueOnce(null);
      await runtime[reload]();
      expect(runtime.configLoader.mutateAppConfig).not.toHaveBeenCalled();
      expect(bootstrapRuntimeDefaultAgent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          builtinEngineBinding: { connectionId: 'codex' },
        }),
      );
      await runtime[reload]();
      expect(stored).toEqual({ builtinAgentEngineConnectionId: 'codex' });
    },
  );
});
