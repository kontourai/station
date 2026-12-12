import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  contributionFreshness,
  isWellFormedContributionProjection,
} from '@kontourai/station-contracts/contribution';
import { describe, expect, test, vi } from 'vitest';
import { putProject } from '../../../domain/__tests__/file-storage-test-helpers.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectBindingsStore } from '../project-binding-store.js';
import {
  ProjectContributionService,
  portableConsentOfStartedMetadata,
  receiverAdmittedCwd,
  requirePortableIncarnationMatch,
} from '../project-contribution-service.js';
import {
  ProjectManifestStore,
  projectManifestPath,
} from '../project-manifest-store.js';
import { ProjectResourceResolver } from '../project-resource-resolver.js';

const manifest = {
  schemaVersion: 1 as const,
  id: 'prj_shared',
  slug: 'local',
  name: 'Local',
  repos: [
    {
      kind: 'git' as const,
      id: 'git.example/acme/repo',
      canonicalRemote: 'git.example/acme/repo',
    },
    {
      kind: 'git' as const,
      id: 'git.example/acme/other',
      canonicalRemote: 'git.example/acme/other',
    },
  ],
  knowledge: [],
  agents: [],
  integrations: [],
  layouts: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function fixture(
  options: {
    offered?: boolean;
    bound?: boolean;
    verifiedAt?: number | null;
    /** Runs inside mutateAppConfig, BEFORE the mutation closure — the queued-save seam. */
    duringMutation?: () => void;
    /** Runs inside the async resolver, BEFORE it settles — the deferred-query seam. */
    duringResolve?: () => void;
    missingProjectRecord?: boolean;
  } = {},
) {
  let config: any = options.offered
    ? {
        contribution: {
          'project:prj_shared': {
            enabled: true,
            execution: { repoIds: ['git.example/acme/repo'] },
          },
        },
      }
    : {};
  let project: any = {
    id: 'local-id',
    slug: 'local',
    name: 'Local',
    createdAt: '',
    updatedAt: '',
    workingDirectory: '/fixture/checkout',
    hasWorkingDirectory: true,
    layoutCount: 0,
    hasKnowledge: false,
  };
  // Per-test OWNED deep clone: an in-place mutation inside one test can
  // never leak into the shared module fixture or another test.
  let manifestNow = structuredClone(manifest);
  let binding: any =
    options.verifiedAt === undefined
      ? undefined
      : {
          verifiedAt: options.verifiedAt,
          projectId: manifest.id,
          resourceId: manifest.repos[0].id,
        };
  let resolveResolution: ((value: unknown) => void) | undefined;
  const resolutionGate = options.duringResolve
    ? new Promise<void>((resolve) => {
        resolveResolution = resolve as (value: unknown) => void;
      })
    : undefined;
  // #484 phase A: the resolver owner's checked canonical path, mutable
  // per-test so a rebind (same binding row, different directory) can be
  // staged between capture and recheck.
  let resolutionPath = '/private/not-projected';
  let executionRootValue: string | undefined;
  const service = new ProjectContributionService({
    source: {
      listProjects: () => [project],
      projectRevision: () => ({
        value: options.missingProjectRecord ? undefined : project,
        replace: vi.fn(),
        remove: vi.fn(),
        createLayout: vi.fn(),
        withCurrentRead: async (op: any) => op(project),
      }),
    },
    manifests: { readProjectManifest: () => manifestNow },
    bindings: { findBinding: () => binding },
    resolver: {
      resolveProjectExecutionRoot: vi.fn(async () => executionRootValue),
      resolveProjectResource: vi.fn(async () => {
        if (resolutionGate) {
          options.duringResolve?.();
          await resolutionGate;
        }
        return options.bound
          ? {
              state: 'bound' as const,
              resourceId: manifest.repos[0].id,
              path: resolutionPath,
            }
          : {
              state: 'missing' as const,
              resourceId: manifest.repos[0].id,
              record: 'binding' as const,
              declaredPath: '/private/not-projected',
              reason: '/private/not-projected',
            };
      }),
    },
    config: {
      loadAppConfig: async () => config,
      mutateAppConfig: async (mutate: any) => {
        options.duringMutation?.();
        config = { ...config, ...mutate(config) };
        return config;
      },
    },
    now: () => new Date('2026-09-20T12:00:00.000Z'),
  });
  return {
    service,
    getConfig: () => config,
    setManifest: (next: typeof manifest | undefined) => {
      manifestNow = (next ?? {
        ...manifest,
        id: 'prj_other',
      }) as typeof manifest;
    },
    setBinding: (next: any) => {
      binding = next;
    },
    getManifest: () => manifestNow,
    getBinding: () => binding,
    setProject: (next: any) => {
      project = next;
    },
    setResolutionPath: (next: string) => {
      resolutionPath = next;
    },
    setExecutionRootValue: (next: string | undefined) => {
      executionRootValue = next;
    },
    resolveResolution: () => resolveResolution?.(undefined),
  };
}

/** Every returned outcome must be the contract shape — never an invented one. */
async function expectWellFormed(run: () => Promise<any>) {
  const projection = await run();
  expect(
    isWellFormedContributionProjection(projection),
    JSON.stringify(projection),
  ).toBe(true);
  return projection;
}

const QUERY = {
  portableProjectId: 'prj_shared',
  resourceId: 'git.example/acme/repo',
};

const OFFER = {
  ...QUERY,
  localProjectId: 'local-id',
  expected: null,
  enabled: true,
};

describe('ProjectContributionService', () => {
  test('a binding without an offer remains disabled and discloses no path', async () => {
    const { service } = fixture({ bound: true, verifiedAt: 1000 });
    const projection = await expectWellFormed(() =>
      service.query(QUERY, () => true),
    );
    expect(projection.participation).toBe('disabled');
    expect(projection.execution).toEqual([]);
    expect(JSON.stringify(projection)).not.toContain('/private');
  });

  test('projects only the exact offered bound resource using stored observation freshness', async () => {
    const verifiedAt = Date.parse('2026-09-20T11:00:00.000Z');
    const { service } = fixture({
      offered: true,
      bound: true,
      verifiedAt,
    });
    const projection = await expectWellFormed(() =>
      service.query(QUERY, () => true),
    );
    expect(projection).toMatchObject({
      participation: 'contributing',
      sourceObservedAt: '2026-09-20T11:00:00.000Z',
      execution: [{ repoId: 'git.example/acme/repo', bound: true, verifiedAt }],
    });
    expect(projection.projectedAt).toBe('2026-09-20T12:00:00.000Z');
    expect(
      contributionFreshness(projection, {
        now: Date.parse(projection.projectedAt),
        maxAgeMs: 30 * 60 * 1000,
      }),
    ).toBe('stale');
  });

  test('compat resolution never fabricates a binding observation', async () => {
    const { service } = fixture({ offered: true, bound: true });
    await expectWellFormed(() => service.query(QUERY, () => true)).then(
      (projection) =>
        expect(projection).toMatchObject({
          sourceObservedAt: null,
          execution: [{ verifiedAt: null }],
        }),
    );
  });

  test('an offered-but-empty scope reports nothing-contributed as the contract shape', async () => {
    const f = fixture({ offered: true });
    f.getConfig().contribution['project:prj_shared'] = { enabled: true };
    const projection = await expectWellFormed(() =>
      f.service.query(QUERY, () => true),
    );
    expect(projection).toMatchObject({
      participation: 'nothing-contributed',
      execution: [],
    });
  });

  test('owner review reads an exact path-free offer guard for changes and withdrawal', async () => {
    const { service, getConfig } = fixture({ bound: true });
    const { localProjectId, portableProjectId } = OFFER;
    const key = { localProjectId, portableProjectId };
    expect(await service.reviewExecutionOffer(key)).toEqual({
      ...key,
      expected: null,
    });
    expect(getConfig()).toEqual({});
    const enabled = await service.setExecutionOffer(OFFER, () => true);
    const review = await service.reviewExecutionOffer(key);
    expect(review).toEqual({ ...key, expected: enabled });
    await expect(
      service.reviewExecutionOffer({ ...key, localProjectId: 'replaced' }),
    ).rejects.toThrow();
    await service.setExecutionOffer(
      { ...OFFER, ...review, enabled: false },
      () => true,
    );
    expect((await service.reviewExecutionOffer(key)).expected?.enabled).toBe(
      false,
    );
  });

  test('reviewed offers check the confirmed folder and queued binding before writing', async () => {
    const input = { ...OFFER, expectedFolder: '/private/not-projected' };
    const f = fixture({ bound: true, verifiedAt: 42 });
    await expect(
      f.service.setExecutionOffer(
        { ...input, expectedFolder: '/stale' },
        () => true,
      ),
    ).rejects.toThrow('Project folder changed');
    const missing = fixture();
    await expect(
      missing.service.setExecutionOffer(input, () => true),
    ).rejects.toThrow('Project folder changed');
    const queued = fixture({
      bound: true,
      verifiedAt: 42,
      duringMutation: () => {
        queued.getBinding().verifiedAt = 43;
      },
    });
    await expect(
      queued.service.setExecutionOffer(input, () => true),
    ).rejects.toThrow('Project folder changed');
    for (const failed of [f, missing, queued])
      expect(failed.getConfig()).toEqual({});
    const result = await f.service.setExecutionOffer(input, () => true);
    expect(result.enabled).toBe(true);
    expect(JSON.stringify(f.getConfig())).not.toContain(input.expectedFolder);
  });

  test('owner review refuses unknown settings or malformed scope lists', async () => {
    const f = fixture({ offered: true });
    for (const malformed of [
      { file: '/private' },
      { execution: { path: '/private' } },
      { agents: { slugs: 'all' } },
      { inference: { connectionIds: ['ok', 2] } },
      { enabled: 1 },
    ]) {
      f.getConfig().contribution['project:prj_shared'] = malformed;
      await expect(f.service.reviewExecutionOffer(OFFER)).rejects.toThrow(
        'Invalid contribution settings',
      );
    }
  });

  test('offer mutation uses exact config and Project association guards', async () => {
    const { service, getConfig } = fixture();
    await expect(
      service.setExecutionOffer(OFFER, () => true),
    ).resolves.toMatchObject({ enabled: true });
    expect(
      getConfig().contribution['project:prj_shared'].execution.repoIds,
    ).toEqual(['git.example/acme/repo']);
    await expect(
      service.setExecutionOffer({ ...OFFER, enabled: false }, () => true),
    ).rejects.toMatchObject({ code: 'file_storage_conflict' });
  });

  test('a credential revoked before the offer refuses inside the serialized config mutation', async () => {
    const { service, getConfig } = fixture();
    await expect(service.setExecutionOffer(OFFER, () => false)).rejects.toThrow(
      /Offer authority changed/,
    );
    expect(getConfig().contribution).toBeUndefined();
  });

  test('an operator authority revoked while queued refuses inside the config mutation', async () => {
    let revoked = false;
    const f = fixture({
      duringMutation: () => {
        revoked = true;
      },
    });
    await expect(
      f.service.setExecutionOffer(OFFER, () => !revoked),
    ).rejects.toThrow(/Offer authority changed/);
    expect(f.getConfig().contribution).toBeUndefined();
  });

  test('a same-slug manifest replaced while queued refuses the stale offer', async () => {
    let handle: ReturnType<typeof fixture> | undefined;
    const f = fixture({
      duringMutation: () => {
        // Same slug, DIFFERENT portable id: the Project this offer named was
        // replaced between the entry snapshot and the serialized mutation.
        handle!.setManifest({ ...manifest, id: 'prj_replaced' });
      },
    });
    handle = f;
    await expect(
      f.service.setExecutionOffer(OFFER, () => true),
    ).rejects.toThrow(/Project association changed/);
    expect(f.getConfig().contribution).toBeUndefined();
  });

  test('a manifest that drops the offered resource while queued refuses', async () => {
    let handle: ReturnType<typeof fixture> | undefined;
    const f = fixture({
      duringMutation: () => {
        // Same slug, same portable id, but the offered repo is gone from the
        // re-read manifest — the exact resource is no longer declared.
        handle!.setManifest({ ...manifest, repos: [manifest.repos[1]] });
      },
    });
    handle = f;
    await expect(
      f.service.setExecutionOffer(OFFER, () => true),
    ).rejects.toThrow(/Project association changed/);
    expect(f.getConfig().contribution).toBeUndefined();
  });

  test('removing the last offered execution keeps unrelated consent active', async () => {
    const f = fixture({ offered: true });
    const seeded = {
      enabled: true,
      execution: { repoIds: ['git.example/acme/repo'] },
      agents: { slugs: ['planner'] },
      inference: { connectionIds: ['conn-1'] },
    };
    f.getConfig().contribution['project:prj_shared'] = seeded;
    await expect(
      f.service.setExecutionOffer(
        { ...OFFER, expected: seeded, enabled: false },
        () => true,
      ),
    ).resolves.toMatchObject({
      enabled: true,
      agents: { slugs: ['planner'] },
      inference: { connectionIds: ['conn-1'] },
      execution: { repoIds: [] },
    });
  });

  test('enabling a disabled master with dormant unrelated declarations refuses', async () => {
    const f = fixture();
    const dormant = {
      execution: { repoIds: ['git.example/acme/other'] },
    };
    f.getConfig().contribution = { 'project:prj_shared': dormant };
    await expect(
      f.service.setExecutionOffer(
        { ...OFFER, resourceId: 'git.example/acme/repo', expected: dormant },
        () => true,
      ),
    ).rejects.toThrow(/activate unrelated contribution/);
    expect(
      f.getConfig().contribution['project:prj_shared'].enabled,
    ).toBeUndefined();
  });

  test('enabling on a disabled master with no other declarations activates only this resource', async () => {
    const { service } = fixture();
    await expect(service.setExecutionOffer(OFFER, () => true)).resolves.toEqual(
      {
        enabled: true,
        execution: { repoIds: ['git.example/acme/repo'] },
      },
    );
  });

  test('a query authority revoked at response release refuses instead of answering', async () => {
    const { service } = fixture({
      offered: true,
      bound: true,
      verifiedAt: 1000,
    });
    await expect(service.query(QUERY, () => false)).rejects.toThrow(
      /Query authority changed/,
    );
  });

  test('a resource replaced WITHOUT a timestamp change is not answered from the captured resolution', async () => {
    const verifiedAt = Date.parse('2026-09-20T11:00:00.000Z');
    let handle: ReturnType<typeof fixture> | undefined;
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt,
      duringResolve: () => {
        // Same manifest id, slug, AND updatedAt — only the repo content
        // changed (the offered repo was replaced by another remote). A
        // timestamp comparison would call this "the same project".
        handle!.setManifest({
          ...manifest,
          repos: [
            {
              kind: 'git' as const,
              id: 'git.example/acme/replaced',
              canonicalRemote: 'git.example/acme/replaced',
            },
          ],
        });
      },
    });
    handle = f;
    const pending = expectWellFormed(() => f.service.query(QUERY, () => true));
    handle.resolveResolution();
    await expect(pending).resolves.toMatchObject({
      participation: 'contributed-unavailable',
      sourceObservedAt: null,
      execution: [{ bound: false, verifiedAt: null }],
    });
  });

  test('a workingDirectory replacement WITHOUT a timestamp change is not answered from the captured resolution', async () => {
    const verifiedAt = Date.parse('2026-09-20T11:00:00.000Z');
    let handle: ReturnType<typeof fixture> | undefined;
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt,
      duringResolve: () => {
        // The compat workingDirectory — what the resolver resolves against —
        // changed while every visible timestamp stayed put.
        handle!.setProject({
          id: 'local-id',
          slug: 'local',
          workingDirectory: '/fixture/other-checkout',
        });
      },
    });
    handle = f;
    const pending = expectWellFormed(() => f.service.query(QUERY, () => true));
    handle.resolveResolution();
    await expect(pending).resolves.toMatchObject({
      participation: 'contributed-unavailable',
      sourceObservedAt: null,
      execution: [{ bound: false, verifiedAt: null }],
    });
  });

  test('a repo replaced IN PLACE during the resolver wait is not answered from the mutated reference', async () => {
    const verifiedAt = Date.parse('2026-09-20T11:00:00.000Z');
    let handle: ReturnType<typeof fixture> | undefined;
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt,
      duringResolve: () => {
        // Same object, same updatedAt: only the repo ENTRY CONTENT changes
        // in place. A snapshot holding the live array reference sees the
        // mutation too and would falsely match.
        const live = handle!.getManifest();
        live.repos[0] = {
          kind: 'git' as const,
          id: 'git.example/acme/replaced-in-place',
          canonicalRemote: 'git.example/acme/replaced-in-place',
        };
      },
    });
    handle = f;
    const pending = expectWellFormed(() => f.service.query(QUERY, () => true));
    handle.resolveResolution();
    await expect(pending).resolves.toMatchObject({
      participation: 'contributed-unavailable',
      sourceObservedAt: null,
      execution: [{ bound: false, verifiedAt: null }],
    });
  });

  test('a binding UPDATED IN PLACE during the resolver wait is not projected with the stale resolution', async () => {
    const verifiedAt = Date.parse('2026-09-20T11:00:00.000Z');
    let handle: ReturnType<typeof fixture> | undefined;
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt,
      duringResolve: () => {
        // Same binding OBJECT, fields mutated in place (withdraw + rebind
        // recorded onto the same row): a snapshot holding the returned
        // reference would project the NEW observation under the OLD
        // resolution verdict.
        const live = handle!.getBinding();
        live.verifiedAt = verifiedAt + 5_000;
        live.resourceId = 'git.example/acme/replaced-in-place';
      },
    });
    handle = f;
    const pending = expectWellFormed(() => f.service.query(QUERY, () => true));
    handle.resolveResolution();
    await expect(pending).resolves.toMatchObject({
      participation: 'contributed-unavailable',
      sourceObservedAt: null,
      execution: [{ bound: false, verifiedAt: null }],
    });
  });

  test('an offer withdrawn while resolution is pending never returns the old bound status', async () => {
    const { service, resolveResolution, getConfig } = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
      duringResolve: () => {
        // The operator withdraws the offer while the resolver is in flight.
        delete getConfig().contribution['project:prj_shared'];
      },
    });
    const pending = expectWellFormed(() => service.query(QUERY, () => true));
    resolveResolution();
    await expect(pending).resolves.toMatchObject({
      participation: 'contributed-unavailable',
      sourceObservedAt: null,
      execution: [{ bound: false, verifiedAt: null }],
    });
  });

  test('a binding rebound while resolution is pending is not reported with a stale observation', async () => {
    const verifiedAt = Date.parse('2026-09-20T11:00:00.000Z');
    const { service, resolveResolution, setBinding } = fixture({
      offered: true,
      bound: true,
      verifiedAt,
      duringResolve: () => {
        // The old binding is replaced (withdraw + rebind): a NEW observation
        // exists, but it was not the one captured before the async read.
        setBinding({
          verifiedAt: verifiedAt + 5_000,
          projectId: 'prj_shared',
          resourceId: 'git.example/acme/repo',
        });
      },
    });
    const pending = expectWellFormed(() => service.query(QUERY, () => true));
    resolveResolution();
    await expect(pending).resolves.toMatchObject({
      participation: 'contributed-unavailable',
      sourceObservedAt: null,
      execution: [{ bound: false, verifiedAt: null }],
    });
  });

  test('a missing full Project record is unavailable, not an unset workspace policy', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      missingProjectRecord: true,
    });
    await expect(
      f.service.authorizeReceiverExecution(QUERY, () => true),
    ).rejects.toMatchObject({ code: 'receiver_execution_unavailable' });
  });

  test('in-place offer withdrawal during the admission capture refuses', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
      duringResolve: () => {
        // The operator withdraws the offer (in place) while the binding
        // resolver runs.
        delete f!.getConfig().contribution['project:prj_shared'];
      },
    });
    const pending = f.service.authorizeReceiverExecution(QUERY, () => true);
    f.resolveResolution();
    await expect(pending).rejects.toMatchObject({
      code: 'receiver_execution_not_offered',
    });
  });

  test('admission recheck refuses after the offer is withdrawn in place', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    delete f.getConfig().contribution['project:prj_shared'].enabled;
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_not_offered',
    });
  });

  test('admission recheck refuses when the workingDirectory changed under the same slug', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.admittedProject.workingDirectory).toBe(
      '/fixture/checkout',
    );
    f.setProject({
      id: 'local-id',
      slug: 'local',
      workingDirectory: '/fixture/other-checkout',
    });
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('admission recheck refuses when the authority is revoked at the effect boundary', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    let current = true;
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => current,
    );
    current = false;
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_not_offered',
    });
  });

  test('admission expands the stored tilde workingDirectory and never returns an empty root', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    f.setProject({
      id: 'local-id',
      slug: 'local',
      workingDirectory: '~/fixture/tilde-checkout',
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    const compatRoot = admission.admittedProject.workingDirectory;
    expect(compatRoot).not.toMatch(/^~/);
    expect(compatRoot?.endsWith('fixture/tilde-checkout')).toBe(true);
  });

  test('the admission captures the exact consent identity it was admitted for', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.portableProjectId).toBe(QUERY.portableProjectId);
    expect(admission.resourceId).toBe(QUERY.resourceId);
  });

  test('the admission captures the ORIGINAL local Project incarnation', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    // The receiver Project record id the admission was captured against
    // — the incarnation the persisted marker and the effect guards
    // compare, so a same-path successor cannot inherit this admission.
    expect(admission.admittedProject.localProjectId).toBe('local-id');
  });

  test('admission recheck refuses a same-path Project replacement (new record id)', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.admittedProject.localProjectId).toBe('local-id');
    // The Project is removed and recreated at the SAME path and slug: a
    // new record id. The offer still names the portable association, but
    // the admission was captured for a DIFFERENT incarnation.
    f.setProject({
      id: 'local-id-2',
      slug: 'local',
      name: 'Local',
      createdAt: '',
      updatedAt: '',
      workingDirectory: '/fixture/checkout',
      hasWorkingDirectory: true,
      layoutCount: 0,
      hasKnowledge: false,
    });
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('admission refuses an unoffered resource and a present-but-unoffered binding', async () => {
    const f = fixture({ bound: true, verifiedAt: 1000 });
    await expect(
      f.service.authorizeReceiverExecution(QUERY, () => true),
    ).rejects.toMatchObject({ code: 'receiver_execution_not_offered' });
    const g = fixture({ offered: true, verifiedAt: 1000 });
    await expect(
      g.service.authorizeReceiverExecution(QUERY, () => true),
    ).rejects.toMatchObject({ code: 'receiver_execution_unavailable' });
  });

  test('the admission captures the exact bound resource path, not the compat default', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    // The fixture project default ('/fixture/checkout') and the resolver
    // owner's checked path for the requested resource differ: the
    // admission must name the checked path — executing the default would
    // run the wrong checkout for a non-default bound repo.
    expect(admission.admittedProject.workingDirectory).toBe(
      '/fixture/checkout',
    );
    expect(admission.admittedProject.resourcePath).toBe(
      '/private/not-projected',
    );
    expect(admission.admittedProject.executionRoot).toBeUndefined();
    expect(receiverAdmittedCwd(admission.admittedProject)).toBe(
      '/private/not-projected',
    );
  });

  test('admission recheck refuses when the resource is rebound to a different path', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    // Same slug, same workingDirectory, same manifest, same binding row —
    // only the resolver owner's checked directory moved. The pre-fix
    // recheck compared slug+workingDirectory only and would PASS here,
    // silently re-targeting the new directory.
    f.setResolutionPath('/private/rebound-elsewhere');
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('a repository-relative execution root selecting the resource is admitted and rechecked', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    f.setManifest({
      ...f.getManifest(),
      executionRoot: {
        repoId: 'git.example/acme/repo',
        path: 'sub/dir',
      },
    } as never);
    f.setExecutionRootValue('/private/not-projected/sub/dir');
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.admittedProject.resourcePath).toBe(
      '/private/not-projected',
    );
    expect(admission.admittedProject.executionRoot).toBe(
      '/private/not-projected/sub/dir',
    );
    expect(receiverAdmittedCwd(admission.admittedProject)).toBe(
      '/private/not-projected/sub/dir',
    );
    // The root moves (but stays inside the same checkout): the recheck
    // must refuse rather than start in the moved directory.
    f.setExecutionRootValue('/private/not-projected/sub/moved');
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('an execution root declared for another resource does not move this admission', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    f.setManifest({
      ...f.getManifest(),
      executionRoot: {
        repoId: 'git.example/acme/other',
        path: 'sub/dir',
      },
    } as never);
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.admittedProject.executionRoot).toBeUndefined();
    expect(receiverAdmittedCwd(admission.admittedProject)).toBe(
      '/private/not-projected',
    );
  });

  test('admission refuses when the execution-root selection changed during the capture awaits', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
      duringResolve: () => {
        // The manifest gains an execution-root selection while the binding
        // resolver runs: the capture cloned "no selection" before the
        // await, so the final freshness check must refuse the stale
        // rootless admission rather than start under it.
        f!.setManifest({
          ...f!.getManifest(),
          executionRoot: {
            repoId: 'git.example/acme/repo',
            path: 'sub/dir',
          },
        } as never);
      },
    });
    const pending = f.service.authorizeReceiverExecution(QUERY, () => true);
    f.resolveResolution();
    await expect(pending).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('an unchanged admission and its recheck stay valid (positive control)', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    await expect(admission.recheck()).resolves.toBeUndefined();
    // A second recheck against the same unchanged state stays valid too:
    // the baseline is the ORIGINAL capture, not a drifting re-resolution.
    await expect(admission.recheck()).resolves.toBeUndefined();
  });

  test('an unchanged execution-root admission and its recheck stay valid (positive control)', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    f.setManifest({
      ...f.getManifest(),
      executionRoot: {
        repoId: 'git.example/acme/repo',
        path: 'sub/dir',
      },
    } as never);
    f.setExecutionRootValue('/private/not-projected/sub/dir');
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.admittedProject.executionRoot).toBe(
      '/private/not-projected/sub/dir',
    );
    await expect(admission.recheck()).resolves.toBeUndefined();
  });

  test('admission recheck refuses when the Project record was replaced under the same slug and cwd', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    // Same slug, same checkout, same manifest, same binding row — only the
    // Project RECORD identity changed. The pre-fix recheck compared
    // slug+cwd+path only and would PASS here, executing a different
    // project's checkout as the admitted one.
    f.setProject({
      id: 'other-id',
      slug: 'local',
      workingDirectory: '/fixture/checkout',
    });
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('admission recheck refuses when the binding row was replaced under the same cwd', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    // Same project, same manifest, same directory — only the binding ROW
    // (its verification identity) changed. Within-invocation before/after
    // equality passes on the fresh row, so only the ORIGINAL-admission
    // baseline can refuse this.
    f.setBinding({
      verifiedAt: Date.parse('2026-09-20T11:30:00.000Z'),
      projectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
    });
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('the admission carries the receiver Project workspace-isolation policy', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    f.setProject({
      id: 'local-id',
      slug: 'local',
      workingDirectory: '/fixture/checkout',
      defaultWorkspaceIsolation: 'worktree',
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    // A receiver Project configured for worktree isolation must stay a
    // worktree through the portable path: dropping the policy here lets
    // the resolver fall through to the Station default (or shared) and
    // silently run the offered resource in the shared checkout.
    expect(admission.admittedProject.defaultWorkspaceIsolation).toBe(
      'worktree',
    );
    await expect(admission.recheck()).resolves.toBeUndefined();
  });

  test('admission recheck refuses when the Project isolation policy changed under the same slug and cwd', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.admittedProject.defaultWorkspaceIsolation).toBeUndefined();
    // Same slug, same checkout, same manifest, same binding — only the
    // operator's isolation policy flipped. Executing under the captured
    // (shared) mode would silently ignore the new worktree policy.
    f.setProject({
      id: 'local-id',
      slug: 'local',
      workingDirectory: '/fixture/checkout',
      defaultWorkspaceIsolation: 'worktree',
    });
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('admission recheck refuses when the Station default isolation changed during the capture awaits', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    await expect(admission.recheck()).resolves.toBeUndefined();
    // The Station default feeds the same resolution the admission was
    // captured for: a flip here must refuse rather than run under a mode
    // the operator just changed.
    f.getConfig().defaultWorkspaceIsolation = 'worktree';
    await expect(admission.recheck()).rejects.toMatchObject({
      code: 'receiver_execution_unavailable',
    });
  });

  test('a bound resource with no compat workingDirectory is admitted from its checked path', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    // No compat workingDirectory at all — the project binds this resource
    // receiver-locally (its binding row), not through the default checkout.
    f.setProject({ id: 'local-id', slug: 'local' });
    const admission = await f.service.authorizeReceiverExecution(
      QUERY,
      () => true,
    );
    expect(admission.admittedProject.workingDirectory).toBeUndefined();
    expect(admission.admittedProject.resourcePath).toBe(
      '/private/not-projected',
    );
    expect(receiverAdmittedCwd(admission.admittedProject)).toBe(
      '/private/not-projected',
    );
    await expect(admission.recheck()).resolves.toBeUndefined();
  });

  test('a REAL store admission binds a receiver-local resource with no compat workingDirectory', async () => {
    // The full owning stack — real project store, manifest sidecar,
    // binding row, and resolver (only the git remote read is stubbed, the
    // same seam the resolver suite stubs): the project has NO compat
    // workingDirectory, yet the exact requested resource is bound
    // receiver-locally and must admit from its checked path.
    const home = mkdtempSync(join(tmpdir(), 'station-receiver-real-home-'));
    const checkout = mkdtempSync(
      join(tmpdir(), 'station-receiver-real-checkout-'),
    );
    try {
      const adapter = new FileStorageAdapter(home);
      const bindings = new ProjectBindingsStore(home);
      const remoteUrl = 'git@github.com:acme/station.git';
      const readRemotes = async () => ({
        ok: true as const,
        remotes: [{ name: 'origin', url: remoteUrl }],
      });
      const manifests = new ProjectManifestStore(home, adapter, {
        bindings,
        readRemotes,
      });
      const resolver = new ProjectResourceResolver({
        homeDir: home,
        source: adapter,
        bindings,
        manifests,
        readRemotes,
      });
      const now = new Date().toISOString();
      await putProject(adapter, {
        id: 'real-id',
        slug: 'real',
        name: 'Real',
        createdAt: now,
        updatedAt: now,
        defaultWorkspaceIsolation: 'shared',
      });
      mkdirSync(join(home, 'projects', 'real'), { recursive: true });
      writeFileSync(
        projectManifestPath(home, 'real'),
        JSON.stringify({
          schemaVersion: 1,
          id: 'prj_real',
          repos: [
            {
              kind: 'git',
              id: 'github.com/acme/station',
              canonicalRemote: 'github.com/acme/station',
            },
          ],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
      );
      await bindings.upsertProjectBinding({
        projectId: 'prj_real',
        resourceId: 'github.com/acme/station',
        kind: 'git-checkout',
        path: checkout,
        remotes: [remoteUrl],
        verifiedAt: Date.now(),
        state: 'bound',
      });
      const config: any = {
        contribution: {
          'project:prj_real': {
            enabled: true,
            execution: { repoIds: ['github.com/acme/station'] },
          },
        },
      };
      const service = new ProjectContributionService({
        source: adapter,
        manifests,
        bindings,
        resolver,
        config: {
          loadAppConfig: async () => config,
          mutateAppConfig: async () => config,
        },
      });
      const admission = await service.authorizeReceiverExecution(
        {
          portableProjectId: 'prj_real',
          resourceId: 'github.com/acme/station',
        },
        () => true,
      );
      // The real Project incarnation flows through untouched: same slug,
      // the checked binding path (not an invented checkout), and the
      // Project's own policy carried for the resolver.
      expect(admission.admittedProject.slug).toBe('real');
      expect(admission.admittedProject.workingDirectory).toBeUndefined();
      expect(admission.admittedProject.resourcePath).toBe(checkout);
      expect(admission.admittedProject.defaultWorkspaceIsolation).toBe(
        'shared',
      );
      expect(receiverAdmittedCwd(admission.admittedProject)).toBe(checkout);
      await expect(admission.recheck()).resolves.toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(checkout, { recursive: true, force: true });
    }
  });

  test('admission refuses a wrong portable id and a same-slug association change', async () => {
    const f = fixture({
      offered: true,
      bound: true,
      verifiedAt: Date.parse('2026-09-20T11:00:00.000Z'),
    });
    // No offer exists for the wrong portable id at all: the offer check
    // runs before association, so this refuses not-offered — still a
    // refusal before any effect, never a re-target.
    await expect(
      f.service.authorizeReceiverExecution(
        { portableProjectId: 'prj_other', resourceId: QUERY.resourceId },
        () => true,
      ),
    ).rejects.toMatchObject({ code: 'receiver_execution_not_offered' });
    // Same slug, but the requested resource was never offered execution:
    // refusal (not-offered) rather than executing the admitted workspace
    // under a different resource association.
    await expect(
      f.service.authorizeReceiverExecution(
        {
          portableProjectId: QUERY.portableProjectId,
          resourceId: 'git.example/acme/other',
        },
        () => true,
      ),
    ).rejects.toMatchObject({ code: 'receiver_execution_not_offered' });
  });
});

describe('portable consent incarnation readers (#484 continuation)', () => {
  const KEY = 'portableExecutionConsent';
  const threeField = {
    [KEY]: {
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
      localProjectId: 'local-id',
    },
  };
  const twoField = {
    [KEY]: {
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
    },
  };

  test('the reader retains old markers for explicit refusal and current markers for admission', () => {
    expect(portableConsentOfStartedMetadata(twoField)).toEqual({
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
    });
    expect(portableConsentOfStartedMetadata(threeField)).toEqual({
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
      localProjectId: 'local-id',
    });
    expect(portableConsentOfStartedMetadata(undefined)).toBeUndefined();
  });

  test('the incarnation match proves the exact association or fails closed', () => {
    const admitted = {
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
      localProjectId: 'local-id',
    };
    // Exact match passes.
    expect(() =>
      requirePortableIncarnationMatch(admitted, {
        portableProjectId: 'prj_shared',
        resourceId: 'git.example/acme/repo',
        localProjectId: 'local-id',
      }),
    ).not.toThrow();
    // Absent consent is never promoted: unavailable, not stale.
    expect(() => requirePortableIncarnationMatch(admitted, undefined)).toThrow(
      expect.objectContaining({ code: 'receiver_execution_unavailable' }),
    );
    // A different association is never mapped: unavailable.
    expect(() =>
      requirePortableIncarnationMatch(admitted, {
        portableProjectId: 'prj_other',
        resourceId: 'git.example/acme/repo',
        localProjectId: 'local-id',
      }),
    ).toThrow(
      expect.objectContaining({ code: 'receiver_execution_unavailable' }),
    );
    // A pre-incarnation marker fails closed stale, never upgraded.
    expect(() =>
      requirePortableIncarnationMatch(admitted, {
        portableProjectId: 'prj_shared',
        resourceId: 'git.example/acme/repo',
      }),
    ).toThrow(
      expect.objectContaining({ code: 'receiver_execution_consent_stale' }),
    );
    // A same-path successor incarnation refuses unavailable.
    expect(() =>
      requirePortableIncarnationMatch(admitted, {
        portableProjectId: 'prj_shared',
        resourceId: 'git.example/acme/repo',
        localProjectId: 'local-id-2',
      }),
    ).toThrow(
      expect.objectContaining({ code: 'receiver_execution_unavailable' }),
    );
  });
});
