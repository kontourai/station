/**
 * Fleet consumer probes were removed on 2026-12-23 (they were the
 * `fleetConsumerProbes` setting, before that the `fleet-consumer-probes`
 * Feature Preview). Driven through the one real consumer,
 * `StationRuntime.fleetRouting().resolveCandidates()`, the resolution
 * Dispatch runs for an agent that opted into fleet routing: a peer's model
 * routes on the peer's own claim and nothing billable reaches the peer, even
 * for a home that saved the old setting on.
 *
 * The peer is a scripted local HTTP server on an ephemeral loopback port
 * (port 0), so concurrent suites never collide. It counts every request, so
 * "no probe" is an observed count of completion calls reaching the peer.
 */
import { mkdirSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { FleetContributionManifest } from '@kontourai/station-contracts/fleet-contribution';
import { FLEET_PEER_ATTESTED_EVIDENCE_LABEL } from '@kontourai/station-contracts/fleet-routing-receipt';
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
  const home = makeTempDir('station-fleet-probe-setting-');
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
  configLoader: Pick<ConfigLoader, 'getProjectHomeDir' | 'readAppConfigSync'>;
  actionOperations: ActionOperationService;
  fleetRouting(): DispatchFleetRouting | undefined;
}

/** Saved app config, which may still carry the removed setting's key. */
type SavedSettings = { fleetConsumerProbes?: boolean };

function runtimeFor(home: string, settings: SavedSettings) {
  const runtime: FleetRuntimeSeam = Object.create(StationRuntime.prototype);
  runtime.featurePreviews = new FeaturePreviewRegistry(home, logger);
  runtime.logger = logger;
  runtime.stationEnvironmentId = 'env-consumer';
  runtime.configLoader = {
    getProjectHomeDir: () => home,
    readAppConfigSync: () => ({
      defaultModel: '',
      invokeModel: '',
      structureModel: '',
      ...settings,
    }),
  };
  runtime.actionOperations = new ActionOperationService(
    new FileActionOperationStore(join(home, 'operations')),
  );
  return runtime;
}

function resolve(runtime: FleetRuntimeSeam): Promise<FleetCandidateResolution> {
  const routing = runtime.fleetRouting();
  if (!routing) throw new Error('fleet routing is unavailable');
  return routing.resolveCandidates();
}

describe('fleet routing without consumer probes', () => {
  test.each([
    ['no saved choice', {}],
    ['the removed setting saved on', { fleetConsumerProbes: true }],
  ] as const)(
    '%s: routes on the peer’s claim and sends no completion',
    async (_label, settings) => {
      const peer = await startFakePeer('accept');
      const home = await stationHome(peer);
      const runtime = runtimeFor(home, settings);
      for (let look = 0; look < 3; look += 1) {
        const resolution = await resolve(runtime);
        expect(resolution.candidates).toHaveLength(1);
        expect(resolution.candidates[0]!.evidence.label).toBe(
          FLEET_PEER_ATTESTED_EVIDENCE_LABEL,
        );
        expect(resolution.candidates[0]!.evidence.probe).toBeNull();
      }
      expect(peer.completions()).toBe(0);
      expect(peer.requests.every((request) => request.startsWith('GET '))).toBe(
        true,
      );
    },
  );
});
