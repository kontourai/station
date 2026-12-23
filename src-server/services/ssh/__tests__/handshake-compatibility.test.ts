import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePublicStationHandshake } from '@kontourai/station-contracts';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import packageJson from '../../../../package.json' with { type: 'json' };
import { resolveStationCapabilityFlags } from '../../../capabilities/station-capability-flags.js';
import { HOSTED_TENANT_REGISTRY_FILE_ENV } from '../../../runtime/bootstrap/hosted-tenant-mode.js';
import { configureRuntimePublicRoutes } from '../../../runtime/routes/runtime-routes.js';
import { projectFleetContributionManifest } from '../../connections/fleet-contribution-manifest.js';
import { EnvironmentSecurityService } from '../environment-security-service.js';

const homes: string[] = [];

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'station-handshake-compat-'));
  homes.push(home);
  return home;
}

// Personal, explicitly: hosted mode withdraws flags (#4177), so these tests
// must not depend on whatever the test process environment holds. The service
// reads process.env by default, which is the path production takes.
beforeEach(() => {
  vi.stubEnv(HOSTED_TENANT_REGISTRY_FILE_ENV, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('public handshake compatibility block', () => {
  test('advertises the contract versions and the real package version', async () => {
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });

    const handshake = await service.getPublicHandshake();

    expect(handshake.compatibility).toEqual({
      // Not a hardcoded string: a build can never advertise a version it is
      // not. This is the one field that is a release version, on purpose.
      serverVersion: packageJson.version,
      protocolVersion: 4,
      minClientProtocol: 1,
      capabilities: {
        remoteAuth: 1,
        devicePairing: 1,
        environmentProof: 1,
        // Literal on purpose: clients key on this exact name (#2962).
        clientProtocolHeader: 1,
        productTelemetryAcknowledgement: 2,
      },
    });
  });

  test('is purely additive: every pre-existing handshake field is unchanged', async () => {
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });

    const handshake = await service.getPublicHandshake();
    const { compatibility, capabilities, ...legacyView } = handshake;

    // What a client built before this contract sees after JSON round-trip:
    // byte-identical to the previous document, plus two ignored keys.
    expect(legacyView).toEqual({
      schemaVersion: 1,
      environmentId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      authentication: { scheme: 'bearer', protocolVersion: 1 },
      transports: { http: 1, sse: 1, websocket: 1 },
    });
    expect(compatibility).toBeDefined();
    expect(capabilities).toBeDefined();
    expect(Object.keys(handshake).sort()).toEqual([
      'authentication',
      'capabilities',
      'compatibility',
      'environmentId',
      'schemaVersion',
      'transports',
    ]);
  });
});

describe('public handshake capability flags (station#1095)', () => {
  test('the current producer handshake is accepted by the consumer parser with its session window flag', async () => {
    const handshake = await new EnvironmentSecurityService({
      homeDir: makeHome(),
    }).getPublicHandshake();

    expect(parsePublicStationHandshake(handshake)?.capabilities).toMatchObject({
      sessionEventWindow: true,
    });
  });

  test('a personal deployment advertises served flags and withholds the disabled chat preview', async () => {
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });

    const handshake = await service.getPublicHandshake();

    expect(handshake.capabilities).toEqual(
      resolveStationCapabilityFlags({ hosted: false }),
    );
    expect(handshake.capabilities).toEqual({
      accessRequestMatchNumberV1: true,
      apiRouteAliasesV1: true,
      delegationLocalConversationV1: true,
      childWorkSteering: true,
      privateOperationalOutcomes: true,
      projectRoomMessageActions: true,
      projectRoomLive: true,
      scheduledConversationTarget: true,
      projectSchedules: true,
      schedulerJobDisplayName: true,
      projectRoomCoordinator: true,
      agentStewardship: true,
      sshEnvironments: true,
      remoteSessionHistory: true,
      conversationStationHandoff: true,
      pullRequestFeedback: true,
      projectLibrary: true,
      projectAgentInstructions: true,
      projectViewPreferences: true,
      taskResume: true,
      privateMemoryReview: true,
      webPushNotifications: true,
      eventStreamResume: true,
      sessionEventWindow: true,
      sessionInventoryInputRead: true,
      readMarkers: true,
      scopedPairing: true,
      fleetInference: true,
      portableExecutionOffers: true,
      machineLoad: true,
      delegationAttemptClaims: true,
      delegationAttemptSettlement: true,
      executionPreparation: true,
      delegatedInputAnswers: true,
      connectionRoutes: true,
      coordinatorSession: true,
      sessionPersonReads: true,
      troubleshootPrepare: true,
      usageConnectionFilters: true,
      followUpAttachments: true,
      newChatDefault: true,
      cliSessionGroups: true,
      pluginAgentEngines: true,
      pluginPaneApps: true,
      pluginPaneAppRemoval: true,
      pluginLayoutApps: true,
      personalAppOrder: true,
      pluginRegistryAgentEngines: true,
    });
  });

  test('the hosted HTTP handshake withdraws personal Station capabilities', async () => {
    vi.stubEnv(HOSTED_TENANT_REGISTRY_FILE_ENV, 'test-hosted-registry.json');
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });
    const app = new Hono();
    configureRuntimePublicRoutes(app as never, service, () => false, true);

    const response = await app.request('/.well-known/station/v1');
    expect(response.status).toBe(200);
    const handshake = (await response.json()) as {
      capabilities?: Record<string, boolean>;
    };
    expect(handshake.capabilities).not.toHaveProperty('projectRoomCoordinator');
    expect(handshake.capabilities).not.toHaveProperty(
      'delegationAttemptSettlement',
    );
    expect(handshake.capabilities).toHaveProperty('projectRoomLive', true);
  });

  test('server route test: the live HTTP response includes the seeded flags', async () => {
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });
    const app = new Hono();
    // `app as never`: established pattern for this exact configurator in
    // runtime-auth-boundary.test.ts (its `HonoApp` parameter type is the
    // OpenAPIHono type `@voltagent/server-hono`'s configureApp expects,
    // which isn't independently constructible without a direct
    // `@hono/zod-openapi` dependency this repo doesn't take).
    configureRuntimePublicRoutes(app as never, service);

    const response = await app.request('/.well-known/station/v1');
    const body = (await response.json()) as {
      capabilities?: Record<string, boolean>;
    };

    expect(response.status).toBe(200);
    // archive#1887: `devicePairingApproval` is deliberately absent. Its token
    // and enforcement shipped without the operator surfaces (CLI verb, host
    // route, device-list toggle), so advertising it would promise clients an
    // affordance no human can reach. Add it here only in the change that
    // ships those surfaces.
    expect(body.capabilities).toEqual({
      accessRequestMatchNumberV1: true,
      apiRouteAliasesV1: true,
      delegationLocalConversationV1: true,
      childWorkSteering: true,
      privateOperationalOutcomes: true,
      projectRoomMessageActions: true,
      projectRoomLive: true,
      scheduledConversationTarget: true,
      projectSchedules: true,
      schedulerJobDisplayName: true,
      projectRoomCoordinator: true,
      agentStewardship: true,
      sshEnvironments: true,
      remoteSessionHistory: true,
      conversationStationHandoff: true,
      pullRequestFeedback: true,
      projectLibrary: true,
      projectAgentInstructions: true,
      projectViewPreferences: true,
      taskResume: true,
      privateMemoryReview: true,
      webPushNotifications: true,
      eventStreamResume: true,
      sessionEventWindow: true,
      sessionInventoryInputRead: true,
      readMarkers: true,
      scopedPairing: true,
      fleetInference: true,
      portableExecutionOffers: true,
      machineLoad: true,
      delegationAttemptClaims: true,
      delegationAttemptSettlement: true,
      executionPreparation: true,
      delegatedInputAnswers: true,
      connectionRoutes: true,
      coordinatorSession: true,
      sessionPersonReads: true,
      troubleshootPrepare: true,
      usageConnectionFilters: true,
      followUpAttachments: true,
      newChatDefault: true,
      cliSessionGroups: true,
      pluginAgentEngines: true,
      pluginPaneApps: true,
      pluginPaneAppRemoval: true,
      pluginLayoutApps: true,
      personalAppOrder: true,
      pluginRegistryAgentEngines: true,
    });
    for (const buildIdentityField of [
      'build',
      'buildSha',
      'builtAt',
      'channel',
      'dirty',
      'shaSource',
    ]) {
      expect(body).not.toHaveProperty(buildIdentityField);
    }
  });

  // archive#1398 §5.2 rule 1: whatever the fleet arc eventually advertises
  // here is a static protocol fact only. It must never become "this machine
  // has a GPU worth asking about" — the handshake is public and
  // unauthenticated, so anything in this body is readable by any LAN or
  // tailnet scanner. Written now, ahead of the flag, so the flag cannot
  // land without this guard already in place.
  //
  // The fixture is what makes this non-vacuous: the home this Station is
  // serving from has contribution turned ON and names a connection, and the
  // manifest projected from that same state provably contains the strings
  // asserted absent below. Without it the value-level assertions could only
  // ever pass.
  test('the public handshake discloses nothing about what this Station contributes', async () => {
    const homeDir = makeHome();
    const fleetContribution = {
      enabled: true,
      connectionIds: ['ollama-workstation'],
    };
    mkdirSync(join(homeDir, 'config'), { recursive: true });
    writeFileSync(
      join(homeDir, 'config', 'app.json'),
      JSON.stringify(
        {
          defaultModel: 'qwen3-coder:30b',
          invokeModel: 'qwen3-coder:30b',
          structureModel: 'qwen3-coder:30b',
          fleetContribution,
        },
        null,
        2,
      ),
    );

    // Proof the fixture is live: this Station's own contributed subset does
    // carry the connection id and the provider model name.
    const manifest = projectFleetContributionManifest({
      projectedAt: new Date().toISOString(),
      config: fleetContribution,
      inventory: {
        schemaVersion: 'station.model-inventory/v2',
        observedAt: new Date().toISOString(),
        models: [
          {
            id: 'model:ollama-workstation:qwen3-coder:30b',
            connectionId: 'ollama-workstation',
            connectionKind: 'model',
            providerId: 'ollama-workstation',
            runtime: { id: 'ollama', version: null },
            adapter: null,
            model: {
              id: 'qwen3-coder:30b',
              revision: null,
              quantization: null,
            },
            providerModel: 'qwen3-coder:30b',
            aliases: ['qwen3-coder:30b'],
            displayName: 'qwen3-coder:30b',
            locality: 'local',
            availability: 'available',
            freshness: 'live',
            observedAt: new Date().toISOString(),
            effectiveContextTokens: 32_768,
            toolSurface: null,
            supportsVision: null,
          },
        ],
        diagnostics: [],
      },
    });
    const contributed = JSON.stringify(manifest).toLowerCase();
    expect(manifest.participation).toBe('contributing');
    expect(contributed).toContain('ollama-workstation');
    expect(contributed).toContain('qwen3-coder');

    const service = new EnvironmentSecurityService({ homeDir });
    const app = new Hono();
    configureRuntimePublicRoutes(app as never, service);

    const response = await app.request('/.well-known/station/v1');
    const body = (await response.text()).toLowerCase();

    expect(response.status).toBe(200);
    for (const forbidden of [
      'contribut',
      'connectionids',
      // A key naming contributed models (e.g. a boolean `models` flag) is a
      // participation signal even when its value is only `true`.
      'models',
      'providermodel',
      'participation',
      'ollama-workstation',
      'qwen3-coder',
    ]) {
      expect(body).not.toContain(forbidden);
    }
  });
});
