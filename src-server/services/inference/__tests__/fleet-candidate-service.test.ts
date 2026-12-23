/**
 * archive#1398 — the consuming side's admission gates and, more
 * importantly, its refusals. Every test below is about a way this module
 * could quietly claim more than it knows (`docs/design/inference-fleet.md`
 * §4.4, §4.5, §8).
 */

import type { FleetContributionManifest } from '@kontourai/station-contracts/fleet-contribution';
import { FLEET_PEER_ATTESTED_EVIDENCE_LABEL } from '@kontourai/station-contracts/fleet-routing-receipt';
import { describe, expect, it } from 'vitest';
import {
  FleetCandidateService,
  type FleetPeerCredential,
  peerAttestedLevelFromManifestModel,
} from '../fleet-candidate-service.js';

const PEER: FleetPeerCredential = {
  environmentId: 'env-workstation',
  apiBase: 'https://workstation.example',
  scope: 'inference:invoke',
  label: 'Workstation',
  credential: 'peer-credential-value-0000000000',
};

function manifest(
  overrides: Partial<FleetContributionManifest> = {},
): FleetContributionManifest {
  return {
    schemaVersion: 'station.fleet-contribution/v1',
    projectedAt: '2026-08-01T00:00:00.000Z',
    sourceObservedAt: '2026-08-01T00:00:00.000Z',
    participation: 'contributing',
    models: [
      {
        id: 'ollama/qwen3',
        connectionId: 'conn-1',
        providerModel: 'qwen3:32b',
        model: { provider: 'ollama', family: null, id: 'qwen3:32b' } as never,
        aliases: [],
        displayName: 'Qwen3 32B',
        locality: 'local',
        availability: 'available',
        freshness: 'live',
        observedAt: '2026-08-01T00:00:00.000Z',
        effectiveContextTokens: 32_000,
        toolSurface: null,
        supportsVision: null,
      },
    ],
    diagnostics: [],
    ...overrides,
  };
}

function respondingFetch(
  handlers: Record<string, () => Response>,
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    const key = Object.keys(handlers).find((path) => url.endsWith(path));
    if (!key) throw new Error(`unexpected fetch: ${url}`);
    return handlers[key]!();
  }) as typeof fetch;
}

const HANDSHAKE_OK = () =>
  new Response(
    JSON.stringify({
      environmentId: 'env-workstation',
      capabilities: { fleetInference: true },
    }),
    { status: 200 },
  );

function service(
  peers: FleetPeerCredential[],
  handlers: Record<string, () => Response>,
) {
  return new FleetCandidateService({
    peers: { listFleetPeers: () => peers },
    fetchImpl: respondingFetch(handlers),
    now: () => new Date('2026-08-01T12:00:00.000Z'),
  });
}

describe('routing without consumer probes (removed 2026-12-23)', () => {
  const handlers = {
    '/.well-known/station/v1': HANDSHAKE_OK,
    '/api/inference/manifest': () =>
      new Response(JSON.stringify({ manifest: manifest() }), { status: 200 }),
  };

  it('a peer’s model routes on its capped, peer-attested claim and is never probed', async () => {
    const resolution = await service([PEER], handlers).resolve();
    expect(resolution.candidates).toHaveLength(1);
    expect(resolution.candidates[0]!.evidence.level).toBe('declared');
    expect(resolution.candidates[0]!.evidence.provenance).toBe('peer-attested');
    expect(resolution.candidates[0]!.evidence.probe).toBeNull();
  });
});

describe('peer capability claims are peer-attested, never verified', () => {
  it('caps a peer’s strongest possible claim at declared and labels it honestly', async () => {
    // The peer says `available` + `live` — the best a manifest can say. The
    // pre-cap mapping grades that `confirmed`; the cap must take it back
    // down, because nothing on THIS Station observed a completion.
    expect(
      peerAttestedLevelFromManifestModel({
        availability: 'available',
        freshness: 'live',
      }),
    ).toBe('confirmed');

    const resolution = await service([PEER], {
      '/.well-known/station/v1': HANDSHAKE_OK,
      '/api/inference/manifest': () =>
        new Response(JSON.stringify({ manifest: manifest() }), { status: 200 }),
    }).resolve();

    expect(resolution.candidates).toHaveLength(1);
    const candidate = resolution.candidates[0]!;
    expect(candidate.evidence.level).toBe('declared');
    expect(candidate.evidence.provenance).toBe('peer-attested');
    expect(candidate.evidence.label).toBe(FLEET_PEER_ATTESTED_EVIDENCE_LABEL);
    // The peer's raw claim survives beside the capped level, so a reader can
    // see what was claimed AND what was routed on.
    expect(candidate.evidence.peerAttested).toMatchObject({
      availability: 'available',
      freshness: 'live',
      observedAt: '2026-08-01T00:00:00.000Z',
    });
  });
});

describe('every peer that does not route leaves a named exclusion', () => {
  it('refuses to send a request when our own credential lacks inference:invoke', async () => {
    const resolution = await service(
      [{ ...PEER, scope: 'orchestration:read orchestration:operate' }],
      // No handlers at all: the assertion is that nothing is fetched.
      {},
    ).resolve();
    expect(resolution.candidates).toHaveLength(0);
    expect(resolution.exclusions).toHaveLength(1);
    expect(resolution.exclusions[0]).toMatchObject({
      code: 'peer-scope-denied',
      environmentId: 'env-workstation',
    });
  });

  it('names a peer that does not advertise fleetInference', async () => {
    const resolution = await service([PEER], {
      '/.well-known/station/v1': () =>
        new Response(JSON.stringify({ environmentId: 'env-workstation' }), {
          status: 200,
        }),
    }).resolve();
    expect(resolution.exclusions[0]?.code).toBe('peer-protocol-unsupported');
  });

  it('names an unreachable peer instead of dropping it', async () => {
    const resolution = await new FleetCandidateService({
      peers: { listFleetPeers: () => [PEER] },
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch,
    }).resolve();
    expect(resolution.candidates).toHaveLength(0);
    expect(resolution.exclusions[0]?.code).toBe('peer-unreachable');
    expect(resolution.exclusions[0]?.message).toContain(
      'unknown rather than empty',
    );
  });

  it('distinguishes a revoked credential from an unreachable peer', async () => {
    const resolution = await service([PEER], {
      '/.well-known/station/v1': HANDSHAKE_OK,
      '/api/inference/manifest': () => new Response('{}', { status: 403 }),
    }).resolve();
    expect(resolution.exclusions[0]?.code).toBe('peer-scope-denied');
  });

  it('says WHICH empty a non-contributing peer is', async () => {
    const resolution = await service([PEER], {
      '/.well-known/station/v1': HANDSHAKE_OK,
      '/api/inference/manifest': () =>
        new Response(
          JSON.stringify({
            manifest: manifest({
              participation: 'nothing-contributed',
              models: [],
            }),
          }),
          { status: 200 },
        ),
    }).resolve();
    expect(resolution.exclusions[0]?.code).toBe('not-contributed');
    expect(resolution.exclusions[0]?.message).toContain(
      'no connection marked as contributed',
    );
  });

  it('excludes a stale-evidence model by name rather than routing on it', async () => {
    const stale = manifest();
    stale.models[0]!.freshness = 'stale-snapshot';
    const resolution = await service([PEER], {
      '/.well-known/station/v1': HANDSHAKE_OK,
      '/api/inference/manifest': () =>
        new Response(JSON.stringify({ manifest: stale }), { status: 200 }),
    }).resolve();
    expect(resolution.candidates).toHaveLength(0);
    expect(resolution.exclusions[0]).toMatchObject({
      code: 'evidence-stale',
      modelId: 'ollama/qwen3',
    });
  });

  it('refuses a non-local contribution as a reference, not as a dead model', async () => {
    const remote = manifest();
    remote.models[0]!.locality = 'remote';
    const resolution = await service([PEER], {
      '/.well-known/station/v1': HANDSHAKE_OK,
      '/api/inference/manifest': () =>
        new Response(JSON.stringify({ manifest: remote }), { status: 200 }),
    }).resolve();
    expect(resolution.candidates).toHaveLength(0);
    expect(resolution.exclusions[0]?.code).toBe('reference-unresolvable');
  });
});
