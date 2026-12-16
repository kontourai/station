/**
 * archive#1426 fix round (SF-7): a production-binding test for
 * `StationRuntime.dispatchEvidenceSource()` — the closure that backs
 * `AgentCreationConfig.dispatchEvidenceSource`/
 * `RuntimeContext.dispatchEvidenceSource` with the real `ConnectionService`.
 * Everything else in this arc (dispatch-model-policy.test.ts,
 * runtime-agent-builder.test.ts) exercises the grading logic against a fake
 * evidence source; this is the one test that proves the real
 * `ConnectionService`-backed implementation resolves and batches correctly
 * (SF-5: one `listConnections()` call regardless of how many/which
 * connection ids are requested).
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectionReadinessEvidence } from '@kontourai/station-contracts/tool';
import { describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createLogger } from '../../../utils/logger.js';
import {
  createAuthorizedTurnCorrelation,
  runWithAuthorizedTurnCorrelation,
} from '../../conversation/authorized-turn-correlation.js';
import * as hostedPersistence from '../hosted-persistence-boundary.js';
import { HOSTED_TENANT_REGISTRY_FILE_ENV } from '../hosted-tenant-mode.js';
import { StationRuntime } from '../station-runtime.js';

const makeTempDir = trackTempDirs();

test('the composed failover policy reads the live preview and writes the accepted connection to its authorized turn', async () => {
  const runtime = new StationRuntime({
    projectHomeDir: makeTempDir('dispatch-failover-'),
    port: 43199,
    logLevel: 'error',
  });
  const store = runtime['orchestrationEventStore'];
  const orchestration = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
    eventBus: new EventBus(),
    eventStore: store,
    logger: createLogger({ name: 'dispatch-failover-test' }),
  });
  runtime['orchestrationService'] = orchestration;
  try {
    const previews = runtime['featurePreviews'];
    const policy = runtime['dispatchEvidenceSource']().modelConnectionFailover!;
    const turn = createAuthorizedTurnCorrelation({
      accountId: 'owner',
      sessionId: 'failover-session',
    });
    orchestration.seedSessionRecord({
      threadId: turn.sessionId,
      provider: 'station-agent',
      ownerUserId: 'owner',
    });
    await runtime['providerService'].saveProviderConnection({
      id: 'alternate',
      name: 'Alternate',
      type: 'ollama',
      enabled: true,
      capabilities: ['llm'],
      config: {
        baseUrl: 'http://127.0.0.1:43123',
        defaultModel: 'alternate-model',
      },
    });
    await runtime['configLoader'].updateAppConfig({
      modelConnectionFallbacks: { primary: ['alternate'] },
    });
    expect(previews.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'provider-failover', enabled: false }),
      ]),
    );
    expect(runWithAuthorizedTurnCorrelation(turn, policy.enabled)).toBe(false);
    await previews.setEnabled('provider-failover', true);
    expect(policy.enabled()).toBe(false);
    const candidates = await policy.candidates('primary');
    expect(candidates).toMatchObject([
      { connection: { id: 'alternate' }, modelId: 'alternate-model' },
    ]);
    const [candidate] = candidates;
    if (!candidate) throw new Error('Expected the saved fallback connection');
    policy.accepted('primary', candidate);
    expect(
      store
        .listEvents(turn.sessionId)
        .filter((event) => event.method === 'runtime.warning'),
    ).toEqual([]);
    runWithAuthorizedTurnCorrelation(turn, () => {
      expect(policy.enabled()).toBe(true);
      policy.accepted('primary', candidate);
    });
    expect(
      store
        .listEvents(turn.sessionId)
        .filter((event) => event.method === 'runtime.warning'),
    ).toMatchObject([
      {
        threadId: turn.sessionId,
        turnId: turn.turnId,
        payload: {
          code: 'model_connection_failover',
          details: {
            primaryId: 'primary',
            connectionId: 'alternate',
            providerType: 'ollama',
            modelId: 'alternate-model',
          },
        },
      },
    ]);
    await previews.setEnabled('provider-failover', false);
    expect(runWithAuthorizedTurnCorrelation(turn, policy.enabled)).toBe(false);
  } finally {
    await runtime.shutdown();
  }
});

test('a hosted Station does not offer provider failover', async () => {
  const home = makeTempDir('dispatch-failover-hosted-');
  const registry = join(
    makeTempDir('dispatch-tenant-registry-'),
    'tenants.json',
  );
  writeFileSync(
    registry,
    JSON.stringify({
      schemaVersion: 1,
      tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
    }),
  );
  vi.stubEnv(HOSTED_TENANT_REGISTRY_FILE_ENV, registry);
  // Supply the deployment ACL boundary so composition can run on Windows.
  const persistence = vi
    .spyOn(hostedPersistence, 'assertHostedPersistenceBeforeSchemaSync')
    .mockImplementation(() => {});
  const preparePersistence = vi
    .spyOn(hostedPersistence, 'prepareHostedPersistenceAfterSchemaSync')
    .mockImplementation(() => {});
  try {
    const runtime = new StationRuntime({
      projectHomeDir: home,
      port: 43200,
      logLevel: 'error',
    });
    try {
      expect(
        runtime['featurePreviews'].list().map(({ id }) => id),
      ).not.toContain('provider-failover');
    } finally {
      await runtime.shutdown();
    }
  } finally {
    preparePersistence.mockRestore();
    persistence.mockRestore();
    vi.unstubAllEnvs();
  }
});

function readiness(
  level: ConnectionReadinessEvidence['level'],
): ConnectionReadinessEvidence {
  return {
    evidenceVersion: 1,
    level,
    observedAt: '2026-08-01T00:00:00.000Z',
    freshness: 'fresh',
    summary: `test evidence at ${level}`,
    smoke: {
      status: level === 'smoke-passed' ? 'passed' : 'not-tested',
      freshness: level === 'smoke-passed' ? 'fresh' : 'unknown',
      turnLimit: 1,
    },
  };
}

function createRuntime(listConnections: ReturnType<typeof vi.fn>): any {
  const runtime = Object.create(StationRuntime.prototype) as any;
  runtime.connectionService = { listConnections };
  return runtime;
}

describe('StationRuntime.dispatchEvidenceSource (production binding)', () => {
  test('resolves readiness evidence for the requested connection ids from exactly one listConnections() call', async () => {
    const listConnections = vi.fn(async () => [
      { id: 'conn-a', readinessEvidence: readiness('smoke-passed') },
      { id: 'conn-b', readinessEvidence: undefined },
      { id: 'conn-c', readinessEvidence: readiness('discovered') },
    ]);
    const runtime = createRuntime(listConnections);
    const source = runtime.dispatchEvidenceSource();

    const evidence = await source.getConnectionReadinessEvidence([
      'conn-a',
      'conn-c',
      'conn-missing',
    ]);

    expect(listConnections).toHaveBeenCalledTimes(1);
    expect(evidence.get('conn-a')?.level).toBe('smoke-passed');
    expect(evidence.get('conn-c')?.level).toBe('discovered');
    // Not requested, and unknown to the connection service, respectively:
    // neither should appear in the returned map.
    expect(evidence.has('conn-b')).toBe(false);
    expect(evidence.has('conn-missing')).toBe(false);
  });

  test('a connection with no readinessEvidence is simply absent from the map, not present as undefined', async () => {
    const listConnections = vi.fn(async () => [
      { id: 'conn-a', readinessEvidence: undefined },
    ]);
    const runtime = createRuntime(listConnections);
    const source = runtime.dispatchEvidenceSource();

    const evidence = await source.getConnectionReadinessEvidence(['conn-a']);

    expect(evidence.has('conn-a')).toBe(false);
  });

  test('an empty id request never calls listConnections at all', async () => {
    const listConnections = vi.fn();
    const runtime = createRuntime(listConnections);
    const source = runtime.dispatchEvidenceSource();

    const evidence = await source.getConnectionReadinessEvidence([]);

    expect(evidence.size).toBe(0);
    expect(listConnections).not.toHaveBeenCalled();
  });

  test('a duplicated connection id in the request still resolves from one listConnections() call', async () => {
    const listConnections = vi.fn(async () => [
      { id: 'conn-a', readinessEvidence: readiness('catalog-ready') },
    ]);
    const runtime = createRuntime(listConnections);
    const source = runtime.dispatchEvidenceSource();

    const evidence = await source.getConnectionReadinessEvidence([
      'conn-a',
      'conn-a',
    ]);

    expect(listConnections).toHaveBeenCalledTimes(1);
    expect(evidence.get('conn-a')?.level).toBe('catalog-ready');
  });
});
