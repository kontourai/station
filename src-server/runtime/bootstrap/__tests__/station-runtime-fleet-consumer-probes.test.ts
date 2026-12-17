/**
 * The `fleet-consumer-probes` Feature Preview, driven through its one real
 * consumer: `StationRuntime.fleetRouting().resolveCandidates()`, the
 * resolution Dispatch runs for an agent that opted into fleet routing.
 *
 * The peer is a scripted local HTTP server on an ephemeral loopback port
 * (port 0), so concurrent suites never collide. It counts every request, so "no probe while off" is an
 * observed count of billable completion calls reaching the peer, not a
 * selector return value.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { FleetContributionManifest } from '@kontourai/station-contracts/fleet-contribution';
import {
  FLEET_PEER_ATTESTED_EVIDENCE_LABEL,
  FLEET_PROBE_VERIFIED_EVIDENCE_LABEL,
} from '@kontourai/station-contracts/fleet-routing-receipt';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ConfigLoader } from '../../../domain/config-loader.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import type { FleetCandidateResolution } from '../../../services/inference/fleet-candidate-service.js';
import {
  ActionOperationService,
  FileActionOperationStore,
} from '../../../services/operations/action-operation-service.js';
import { PeerCredentialStore } from '../../../services/peers/peer-credential-store.js';
import type { Logger } from '../../../utils/logger.js';
import type { DispatchFleetRouting } from '../../types.js';
import { StationRuntime } from '../station-runtime.js';

vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLockAsync: (lock: string) =>
        actual.acquireFileMutationLockAsync(lock, {
          birthFingerprint: () => 'station-runtime-fleet-probe-test',
        }),
    };
  },
);

const PREVIEW_ID = 'fleet-consumer-probes';
const PEER_ENV = 'env-fake-peer';
const MODEL_ID = 'ollama/qwen3';

const makeTempDir = trackTempDirs();
const logger: Logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};

type CompletionMode = 'accept' | 'refuse' | 'hang';

interface FakePeer {
  readonly apiBase: string;
  readonly requests: string[];
  completions(): number;
  close(): Promise<void>;
}

const servers: FakePeer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

function manifest(): FleetContributionManifest {
  const at = new Date().toISOString();
  return {
    schemaVersion: 'station.fleet-contribution/v1',
    projectedAt: at,
    sourceObservedAt: at,
    participation: 'contributing',
    models: [
      {
        id: MODEL_ID,
        connectionId: 'conn-1',
        providerModel: 'qwen3:32b',
        model: { id: 'qwen3:32b', revision: null, quantization: null },
        aliases: [],
        displayName: 'Qwen3 32B',
        locality: 'local',
        availability: 'available',
        freshness: 'live',
        observedAt: at,
        effectiveContextTokens: 32_000,
        toolSurface: null,
        supportsVision: null,
      },
    ],
    diagnostics: [],
  };
}

async function startFakePeer(mode: CompletionMode): Promise<FakePeer> {
  const requests: string[] = [];
  const hanging: ServerResponse[] = [];
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server: Server = createServer(
    (req: IncomingMessage, res: ServerResponse) => {
      requests.push(`${req.method} ${req.url}`);
      req.resume();
      if (req.url === '/.well-known/station/v1') {
        return json(res, 200, {
          environmentId: PEER_ENV,
          capabilities: { fleetInference: true },
        });
      }
      if (req.url === '/api/inference/manifest') {
        return json(res, 200, { manifest: manifest() });
      }
      if (req.url === '/api/inference/completions' && req.method === 'POST') {
        if (mode === 'hang') {
          hanging.push(res);
          return;
        }
        if (mode === 'refuse') {
          return json(res, 409, {
            schemaVersion: 'station.fleet-inference-refusal/v1',
            code: 'model-not-contributed',
            message: 'scripted refusal',
          });
        }
        return json(res, 200, {
          schemaVersion: 'station.fleet-inference-completion/v1',
          delivery: 'buffered',
          model: {
            id: MODEL_ID,
            connectionId: 'conn-1',
            providerModel: 'qwen3:32b',
            displayName: 'Qwen3 32B',
          },
          servedAt: new Date().toISOString(),
          content: 'pong',
          stop: 'provider',
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1 },
          elapsedMs: 1,
        });
      }
      return json(res, 404, { error: 'unexpected' });
    },
  );
  // Port 0: the OS assigns a free ephemeral loopback port (never 3000/3141).
  const address = await new Promise<AddressInfo>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const bound = server.address();
      if (bound === null || typeof bound === 'string') {
        reject(new Error(`fake peer bound a non-TCP address: ${bound}`));
        return;
      }
      resolve(bound);
    });
  });
  const peer: FakePeer = {
    apiBase: `http://127.0.0.1:${address.port}`,
    requests,
    completions: () =>
      requests.filter((r) => r === 'POST /api/inference/completions').length,
    close: () =>
      new Promise<void>((resolve) => {
        for (const res of hanging.splice(0)) res.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  servers.push(peer);
  return peer;
}

async function stationHome(peer: FakePeer): Promise<string> {
  const home = makeTempDir('station-fleet-probe-preview-');
  mkdirSync(join(home, 'security'), { mode: 0o700 });
  await new PeerCredentialStore(home).upsert({
    environmentId: PEER_ENV,
    apiBase: peer.apiBase,
    scope: 'inference:invoke',
    credential: 'scripted-fake-peer-credential-0000',
    label: 'Fake peer',
  });
  return home;
}

/**
 * The private StationRuntime members this suite composes on a bare
 * prototype instance, typed as the runtime declares them.
 */
interface FleetRuntimeSeam {
  featurePreviews: FeaturePreviewRegistry;
  logger: Logger;
  stationEnvironmentId: string | null;
  configLoader: Pick<ConfigLoader, 'getProjectHomeDir'>;
  actionOperations: ActionOperationService;
  bindFleetConsumerProbesPreview(): void;
  fleetRouting(): DispatchFleetRouting | undefined;
}

function runtimeFor(home: string, registry: FeaturePreviewRegistry) {
  const runtime: FleetRuntimeSeam = Object.create(StationRuntime.prototype);
  runtime.featurePreviews = registry;
  runtime.logger = logger;
  runtime.stationEnvironmentId = 'env-consumer';
  runtime.configLoader = { getProjectHomeDir: () => home };
  runtime.actionOperations = new ActionOperationService(
    new FileActionOperationStore(join(home, 'operations')),
  );
  runtime.bindFleetConsumerProbesPreview();
  return runtime;
}

function resolve(runtime: FleetRuntimeSeam): Promise<FleetCandidateResolution> {
  const routing = runtime.fleetRouting();
  if (!routing) throw new Error('fleet routing is unavailable');
  return routing.resolveCandidates();
}

function savedChoice(home: string): unknown {
  return JSON.parse(
    readFileSync(join(home, 'config', 'feature-previews.json'), 'utf8'),
  );
}

describe('fleet consumer probes through StationRuntime.fleetRouting', () => {
  test('off sends no completion, on probes once, off again stops using and sending probes', async () => {
    const peer = await startFakePeer('accept');
    const home = await stationHome(peer);
    const registry = new FeaturePreviewRegistry(home, logger);
    const runtime = runtimeFor(home, registry);

    // OFF (default): ordinary peer resolution still routes the candidate on
    // the peer's own claim, and nothing billable reaches the peer.
    const off = await resolve(runtime);
    expect(off.candidates).toHaveLength(1);
    expect(off.candidates[0]!.evidence.label).toBe(
      FLEET_PEER_ATTESTED_EVIDENCE_LABEL,
    );
    expect(off.candidates[0]!.evidence.probe).toBeNull();
    expect(peer.requests).toEqual([
      'GET /.well-known/station/v1',
      'GET /api/inference/manifest',
    ]);

    // ON: the explicit choice persists, the first resolution does not wait
    // for the probe, and exactly one bounded completion upgrades the
    // candidate on a later resolution.
    await registry.setEnabled(PREVIEW_ID, true);
    expect(savedChoice(home)).toMatchObject({
      [PREVIEW_ID]: { enabled: true },
    });
    const firstOn = await resolve(runtime);
    expect(firstOn.candidates[0]!.evidence.probe).toBeNull();
    await vi.waitFor(async () => {
      const verified = await resolve(runtime);
      expect(verified.candidates[0]!.evidence.label).toBe(
        FLEET_PROBE_VERIFIED_EVIDENCE_LABEL,
      );
    });
    expect(peer.completions()).toBe(1);

    // OFF again: the cached pass is no longer applied, routing continues on
    // the peer's claim, and no further completion is sent.
    await registry.setEnabled(PREVIEW_ID, false);
    expect(savedChoice(home)).toMatchObject({
      [PREVIEW_ID]: { enabled: false },
    });
    const offAgain = await resolve(runtime);
    expect(offAgain.candidates).toHaveLength(1);
    expect(offAgain.candidates[0]!.evidence.probe).toBeNull();
    expect(offAgain.candidates[0]!.evidence.label).toBe(
      FLEET_PEER_ATTESTED_EVIDENCE_LABEL,
    );
    expect(peer.completions()).toBe(1);

    // The explicit off choice survives a restart of the preview state.
    const restarted = runtimeFor(
      home,
      new FeaturePreviewRegistry(home, logger),
    );
    const afterRestart = await resolve(restarted);
    expect(afterRestart.candidates[0]!.evidence.probe).toBeNull();
    expect(peer.completions()).toBe(1);
  });

  test('a peer refusal withholds the candidate only while the preview is on', async () => {
    const peer = await startFakePeer('refuse');
    const home = await stationHome(peer);
    const registry = new FeaturePreviewRegistry(home, logger);
    const runtime = runtimeFor(home, registry);
    await registry.setEnabled(PREVIEW_ID, true);

    expect((await resolve(runtime)).candidates).toHaveLength(1);
    await vi.waitFor(async () => {
      const refused = await resolve(runtime);
      expect(refused.candidates).toHaveLength(0);
      expect(refused.exclusions).toEqual([
        expect.objectContaining({
          code: 'probe-failed',
          environmentId: PEER_ENV,
          modelId: MODEL_ID,
          message: expect.stringContaining('model-not-contributed'),
        }),
      ]);
    });
    expect(peer.completions()).toBe(1);

    // Turning it off removes the probe's verdict from routing; it does not
    // leave a stale exclusion behind or send another completion.
    await registry.setEnabled(PREVIEW_ID, false);
    const off = await resolve(runtime);
    expect(off.exclusions).toEqual([]);
    expect(off.candidates).toHaveLength(1);
    expect(peer.completions()).toBe(1);

    // The explicit on choice survives a restart. The probe cache is process
    // memory, so the restarted runtime probes once more; that proves the
    // persisted choice, not a remembered verdict, selected the probe.
    await registry.setEnabled(PREVIEW_ID, true);
    const restarted = runtimeFor(
      home,
      new FeaturePreviewRegistry(home, logger),
    );
    expect(savedChoice(home)).toMatchObject({
      [PREVIEW_ID]: { enabled: true },
    });
    await resolve(restarted);
    await vi.waitFor(() => expect(peer.completions()).toBe(2));
  });

  test('a hanging probe never delays routing, and disabling starts no second probe', async () => {
    const peer = await startFakePeer('hang');
    const home = await stationHome(peer);
    const registry = new FeaturePreviewRegistry(home, logger);
    const runtime = runtimeFor(home, registry);
    await registry.setEnabled(PREVIEW_ID, true);

    const first = await resolve(runtime);
    expect(first.candidates).toHaveLength(1);
    await vi.waitFor(() => expect(peer.completions()).toBe(1));

    // The probe is still outstanding; routing answers on the peer's claim.
    const whileHung = await resolve(runtime);
    expect(whileHung.candidates).toHaveLength(1);
    expect(whileHung.candidates[0]!.evidence.probe).toBeNull();

    await registry.setEnabled(PREVIEW_ID, false);
    const off = await resolve(runtime);
    expect(off.candidates).toHaveLength(1);
    expect(peer.completions()).toBe(1);
  });
});
