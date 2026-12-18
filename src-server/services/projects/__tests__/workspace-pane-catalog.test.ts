import type {
  LayoutCatalogItem,
  ResolvedCatalogLayout,
} from '@kontourai/station-contracts/distribution';
import { WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR } from '@kontourai/station-contracts/workspace-browser-preview';
import {
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  WORKSPACE_PLAN_PANE_DESCRIPTOR,
  WORKSPACE_PLAN_PANE_INSTANCE_ID,
  WORKSPACE_PLAN_PANE_SOURCE_ID,
  WORKSPACE_READINESS_PANE_DESCRIPTOR,
  WORKSPACE_READINESS_PANE_INSTANCE_ID,
  WORKSPACE_READINESS_PANE_SOURCE_ID,
  WORKSPACE_TRUST_PANE_DESCRIPTOR,
  WORKSPACE_TRUST_PANE_INSTANCE_ID,
  WORKSPACE_TRUST_PANE_SOURCE_ID,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import { WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR } from '@kontourai/station-contracts/workspace-file-preview';
import { parseWorkspacePaneDescriptor } from '@kontourai/station-contracts/workspace-pane';
import { resolveWorkspacePaneAvailability } from '@kontourai/station-contracts/workspace-pane-availability';
import {
  WORKSPACE_SPATIAL_BOARD_PANE_DESCRIPTOR,
  WORKSPACE_SPATIAL_BOARD_PANE_SOURCE_ID,
} from '@kontourai/station-contracts/workspace-spatial-board';
import { describe, expect, test, vi } from 'vitest';
import type { DistributionProfileService } from '../../plugins/distribution-profile-service';
import { isPortableKitPaneId } from '../portable-kit-workspace-panes';
import { readCurrentWorkspacePaneCatalog } from '../workspace-pane-catalog';
import { KNOWN_WORKSPACE_PANE_DECLARATIONS } from '../workspace-pane-known-declarations';

const knownDescriptorCount = KNOWN_WORKSPACE_PANE_DECLARATIONS.length;
/**
 * Built-in declarations that materialize an INSTANCE (they carry an instance
 * factory) rather than contributing a descriptor alone. Chat and Work Board
 * are fixed Project panes in this set, so deriving their count keeps the next
 * such move from reddening this case for a reason it has nothing to do with
 * (archive#2221).
 */
const knownInstanceFactoryCount = KNOWN_WORKSPACE_PANE_DECLARATIONS.filter(
  (declaration) => typeof declaration.createInstance === 'function',
).length;

const builtin: LayoutCatalogItem = {
  id: 'builtin:coding',
  source: 'builtin',
  name: 'Coding',
  slug: 'coding',
  type: 'coding',
  sourceIdentity: { id: 'builtin', kind: 'builtin' },
  contribution: {
    id: 'builtin:coding',
    version: '1.0.0',
    sourceIdentity: { id: 'builtin', kind: 'builtin' },
    provenance: { origin: 'builtin' },
  },
  lifecycle: {
    itemId: 'builtin:coding',
    state: 'installed',
    source: 'builtin',
  },
  visible: true,
  installable: false,
  enabled: true,
  policy: {},
};

const plugin: LayoutCatalogItem = {
  id: 'plugin:fixture:review',
  source: 'plugin',
  plugin: 'fixture',
  name: 'Review',
  slug: 'review',
  type: 'review',
  sourceIdentity: { id: 'fixture', kind: 'local', source: 'plugins/fixture' },
  contribution: {
    id: 'plugin:fixture:review',
    version: '1.2.3',
    sourceIdentity: { id: 'fixture', kind: 'local', source: 'plugins/fixture' },
    provenance: { origin: 'plugin', pluginId: 'fixture' },
  },
  lifecycle: {
    itemId: 'plugin:fixture:review',
    state: 'installed',
    source: 'fixture',
  },
  visible: true,
  installable: false,
  enabled: true,
  policy: {},
};

const secondPlugin: LayoutCatalogItem = {
  ...plugin,
  id: 'plugin:fixture-two:review',
  plugin: 'fixture-two',
  sourceIdentity: {
    id: 'fixture-two',
    kind: 'local',
    source: 'plugins/fixture-two',
  },
  contribution: {
    id: 'plugin:fixture-two:review',
    version: '2.0.0',
    sourceIdentity: {
      id: 'fixture-two',
      kind: 'local',
      source: 'plugins/fixture-two',
    },
    provenance: { origin: 'plugin', pluginId: 'fixture-two' },
  },
  lifecycle: {
    itemId: 'plugin:fixture-two:review',
    state: 'disabled',
    source: 'fixture-two',
  },
  enabled: false,
};

const builtinRendererPlugin: LayoutCatalogItem = {
  ...plugin,
  id: 'plugin:fixture-builtin-renderer:review',
  plugin: 'fixture-builtin-renderer',
  sourceIdentity: {
    id: 'fixture-builtin-renderer',
    kind: 'local',
    source: 'plugins/fixture-builtin-renderer',
  },
  contribution: {
    id: 'plugin:fixture-builtin-renderer:review',
    version: '3.0.0',
    sourceIdentity: {
      id: 'fixture-builtin-renderer',
      kind: 'local',
      source: 'plugins/fixture-builtin-renderer',
    },
    provenance: { origin: 'plugin', pluginId: 'fixture-builtin-renderer' },
  },
  lifecycle: {
    itemId: 'plugin:fixture-builtin-renderer:review',
    state: 'installed',
    source: 'fixture-builtin-renderer',
  },
};

const resolved = new Map<string, ResolvedCatalogLayout>([
  [
    builtin.id,
    {
      item: builtin,
      definition: { name: 'Coding', slug: 'coding', type: 'coding', tabs: [] },
    },
  ],
  [
    plugin.id,
    {
      item: plugin,
      pluginName: 'fixture',
      definition: {
        name: 'Review',
        slug: 'review',
        type: 'review',
        tabs: [
          {
            id: 'trusted',
            label: 'Trusted',
            component: { kind: 'plugin-component', name: 'review-queue' },
          },
          {
            id: 'sandboxed',
            label: 'Sandboxed',
            component: { kind: 'mcp-tool-ui', ref: 'fixture-mcp/issues' },
          },
        ],
      },
    },
  ],
  [
    secondPlugin.id,
    {
      item: secondPlugin,
      pluginName: 'fixture-two',
      definition: {
        name: 'Review',
        slug: 'review',
        type: 'review',
        tabs: [
          {
            id: 'sandboxed',
            label: 'Sandboxed',
            component: { kind: 'mcp-tool-ui', ref: 'fixture-mcp/issues' },
          },
        ],
      },
    },
  ],
  [
    builtinRendererPlugin.id,
    {
      item: builtinRendererPlugin,
      pluginName: 'fixture-builtin-renderer',
      definition: {
        name: 'Review',
        slug: 'review',
        type: 'review',
        tabs: [
          {
            id: 'shared',
            label: 'Shared Built-in',
            component: { kind: 'builtin-component', name: 'file-tree' },
          },
        ],
      },
    },
  ],
]);

function nestedInitialArguments(depth: number): Record<string, unknown> {
  let initialArguments: Record<string, unknown> = { value: 'leaf' };
  for (let index = 0; index < depth; index += 1) {
    initialArguments = { nested: initialArguments };
  }
  return initialArguments;
}

describe('current Workspace Pane catalog adapter', () => {
  test('rejects Proxy ingress data before any Proxy meta trap can run', () => {
    const metaTrapReads = {
      get: 0,
      getOwnPropertyDescriptor: 0,
      getPrototypeOf: 0,
      has: 0,
      ownKeys: 0,
    };
    const hostileLayouts = new Proxy([builtin], {
      get: () => {
        metaTrapReads.get += 1;
        throw new Error('get trap must not run');
      },
      getOwnPropertyDescriptor: () => {
        metaTrapReads.getOwnPropertyDescriptor += 1;
        throw new Error('getOwnPropertyDescriptor trap must not run');
      },
      getPrototypeOf: () => {
        metaTrapReads.getPrototypeOf += 1;
        throw new Error('getPrototypeOf trap must not run');
      },
      has: () => {
        metaTrapReads.has += 1;
        throw new Error('has trap must not run');
      },
      ownKeys: () => {
        metaTrapReads.ownKeys += 1;
        throw new Error('ownKeys trap must not run');
      },
    });
    const catalogSource = {
      listLayouts: () => hostileLayouts,
      resolveForCatalog: () => {
        throw new Error('unsafe layouts must not be resolved');
      },
    } as unknown as DistributionProfileService;

    expect(() =>
      readCurrentWorkspacePaneCatalog(catalogSource, 'project-a'),
    ).toThrow('Workspace Pane catalog contains unsafe ingress data');
    expect(metaTrapReads).toEqual({
      get: 0,
      getOwnPropertyDescriptor: 0,
      getPrototypeOf: 0,
      has: 0,
      ownKeys: 0,
    });
  });

  test('enumerates disabled contributions without applying them and retains plugin contribution for shared MCP renderers', () => {
    const catalogSource = {
      listLayouts: () => [plugin, secondPlugin, builtin],
      resolveForCatalog: (id: string) => resolved.get(id)!,
      resolveForApply: () => {
        throw new Error('catalog reads must not apply layouts');
      },
    } as unknown as DistributionProfileService;

    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
    );

    const placedDescriptorIds = new Set(
      snapshot.instances.map((instance) => instance.descriptorId),
    );
    const placedDescriptors = snapshot.descriptors.filter((descriptor) =>
      placedDescriptorIds.has(descriptor.id),
    );
    expect(placedDescriptors.map((entry) => entry.provenance)).toEqual(
      expect.arrayContaining([
        { origin: 'builtin' },
        {
          origin: 'plugin',
          pluginId: 'fixture-two',
          mcpServerId: 'fixture-mcp',
        },
        { origin: 'plugin', pluginId: 'fixture' },
        {
          origin: 'plugin',
          pluginId: 'fixture',
          mcpServerId: 'fixture-mcp',
        },
      ]),
    );
    expect(placedDescriptors.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('plugin%3Afixture:'),
        expect.stringContaining('plugin%3Afixture-two:'),
      ]),
    );
    expect(new Set(snapshot.descriptors.map((entry) => entry.id)).size).toBe(
      4 + knownDescriptorCount,
    );
    expect(snapshot.contributions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: secondPlugin.id,
          lifecycle: expect.objectContaining({ state: 'disabled' }),
          enabled: false,
          disabledReason:
            'Disabled by distribution policy or lifecycle override',
        }),
      ]),
    );
    expect(snapshot.instances).toHaveLength(4 + knownInstanceFactoryCount);
    expect(snapshot.instances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          descriptorId: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR.id,
          boundContext: {
            projectId: 'project-a',
            sourceId: 'builtin:workspace-coding-file-browser',
            workspaceId: 'project-a',
          },
        }),
        expect.objectContaining({
          descriptorId: WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR.id,
          boundContext: {
            projectId: 'project-a',
            workspaceId: 'project-a',
            sourceId: 'builtin:workspace-coding-diff',
          },
        }),
        expect.objectContaining({
          descriptorId: WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR.id,
          boundContext: {
            projectId: 'project-a',
            sourceId: 'builtin:workspace-coding-terminal',
          },
        }),
        {
          version: '1.0',
          descriptorId: WORKSPACE_PLAN_PANE_DESCRIPTOR.id,
          instanceId: WORKSPACE_PLAN_PANE_INSTANCE_ID,
          stateKey: WORKSPACE_PLAN_PANE_INSTANCE_ID,
          boundContext: {
            projectId: 'project-a',
            workspaceId: 'project-a',
            sourceId: WORKSPACE_PLAN_PANE_SOURCE_ID,
          },
        },
        {
          version: '1.0',
          descriptorId: WORKSPACE_READINESS_PANE_DESCRIPTOR.id,
          instanceId: WORKSPACE_READINESS_PANE_INSTANCE_ID,
          stateKey: WORKSPACE_READINESS_PANE_INSTANCE_ID,
          boundContext: {
            projectId: 'project-a',
            workspaceId: 'project-a',
            sourceId: WORKSPACE_READINESS_PANE_SOURCE_ID,
          },
        },
        {
          version: '1.0',
          descriptorId: WORKSPACE_TRUST_PANE_DESCRIPTOR.id,
          instanceId: WORKSPACE_TRUST_PANE_INSTANCE_ID,
          stateKey: WORKSPACE_TRUST_PANE_INSTANCE_ID,
          boundContext: {
            projectId: 'project-a',
            workspaceId: 'project-a',
            sourceId: WORKSPACE_TRUST_PANE_SOURCE_ID,
          },
        },
        {
          version: '1.0',
          descriptorId: WORKSPACE_SPATIAL_BOARD_PANE_DESCRIPTOR.id,
          instanceId: 'workspace-spatial-board:project-a',
          stateKey: 'workspace-spatial-board:project-a',
          boundContext: {
            projectId: 'project-a',
            sourceId: WORKSPACE_SPATIAL_BOARD_PANE_SOURCE_ID,
          },
        },
      ]),
    );
    for (const [descriptor, instanceId] of [
      [WORKSPACE_PLAN_PANE_DESCRIPTOR, WORKSPACE_PLAN_PANE_INSTANCE_ID],
      [
        WORKSPACE_READINESS_PANE_DESCRIPTOR,
        WORKSPACE_READINESS_PANE_INSTANCE_ID,
      ],
      [WORKSPACE_TRUST_PANE_DESCRIPTOR, WORKSPACE_TRUST_PANE_INSTANCE_ID],
    ] as const) {
      expect(snapshot.descriptors).toContainEqual(descriptor);
      expect(
        snapshot.availability.find(
          (entry) =>
            entry.descriptorId === descriptor.id &&
            entry.instanceId === instanceId,
        ),
      ).toMatchObject({
        input: {
          rollout: 'available',
          distribution: 'enabled',
          renderer: 'unknown',
          context: { project: 'present' },
        },
        availability: {
          state: 'unsupported',
          reason: { code: 'renderer-unknown', source: 'renderer' },
        },
      });
    }
    expect(snapshot.availability).toHaveLength(4 + knownDescriptorCount);
    const builtinDescriptor = placedDescriptors.find(
      (entry) => entry.provenance.origin === 'builtin',
    )!;
    const builtinAvailability = snapshot.availability.find(
      (entry) => entry.descriptorId === builtinDescriptor.id,
    )!;
    expect(builtinAvailability.input).toEqual({
      rollout: 'available',
      distribution: 'enabled',
      renderer: 'unknown',
      context: { project: 'present' },
    });
    expect(
      resolveWorkspacePaneAvailability(
        { ...builtinAvailability.input, renderer: 'present' },
        builtinDescriptor.modes[0].contextRequirement,
      ),
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });
    expect(snapshot.availability).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          availability: {
            state: 'not-configured',
            reason: {
              code: 'distribution-disabled',
              source: 'distribution-policy',
            },
            action: { type: 'setup', code: 'enable-distribution' },
          },
        }),
      ]),
    );
    // #1969: every issued occurrence binds this Project EXCEPT Device's,
    // which binds nothing — the device list belongs to the Station's host
    // rather than to a checkout. Asserted as an exact split rather than by
    // relaxing the rule, so a second projectless pane arriving unnoticed
    // still reds this.
    expect(
      snapshot.instances
        .filter((entry) => entry.descriptorId !== 'pane:builtin:device')
        .every((entry) => entry.boundContext?.projectId === 'project-a'),
    ).toBe(true);
    expect(
      snapshot.instances.find(
        (entry) => entry.descriptorId === 'pane:builtin:device',
      )?.boundContext?.projectId,
    ).toBeUndefined();
    const layoutDerivedInstances = snapshot.instances.filter((entry) =>
      entry.descriptorId.includes('fixture'),
    );
    expect(
      layoutDerivedInstances.every(
        (entry) => entry.boundContext?.contribution?.id,
      ),
    ).toBe(true);
    expect(
      layoutDerivedInstances.map((entry) => entry.boundContext?.contribution),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'plugin:fixture:review',
          version: '1.2.3',
          provenance: { origin: 'plugin', pluginId: 'fixture' },
        }),
      ]),
    );
    const knownEntries = snapshot.availability.filter(
      (entry) => entry.instanceId === undefined,
    );
    expect(knownEntries).toHaveLength(
      knownDescriptorCount - knownInstanceFactoryCount,
    );
    const filePreviewEntry = knownEntries.find(
      (entry) =>
        entry.descriptorId === WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR.id,
    );
    expect(filePreviewEntry).toMatchObject({
      input: {
        rollout: 'available',
        distribution: 'enabled',
        renderer: 'unknown',
        context: { project: 'present' },
      },
      availability: {
        state: 'unsupported',
        reason: { code: 'renderer-unknown', source: 'renderer' },
      },
    });
    // #90 wave 2: the Browser pane has a catalogue occurrence (the grid's
    // Open path) and requires the server-derived `browser-pane` deployment
    // fact. With no fact supplied (this composition has no host), it is
    // refused on deployment grounds — never offered by default.
    const browserPreviewEntry = snapshot.availability.find(
      (entry) =>
        entry.descriptorId === WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR.id,
    );
    expect(browserPreviewEntry?.instanceId).toMatch(
      /^browser-preview:[0-9a-f]{32}$/,
    );
    expect(browserPreviewEntry).toMatchObject({
      input: {
        rollout: 'available',
        distribution: 'enabled',
        context: { project: 'present' },
        requirements: { deploymentCapabilities: ['browser-pane'] },
      },
      availability: {
        state: 'unsupported',
        reason: { source: 'deployment' },
      },
    });
    expect(
      knownEntries.find(
        (entry) =>
          entry.descriptorId ===
          'pane:builtin:workspace-preview:flow-run-console',
      ),
    ).toMatchObject({
      input: { rollout: 'coming-soon' },
      availability: {
        state: 'coming-soon',
        reason: { code: 'coming-soon', source: 'product-rollout' },
      },
    });
  });

  test('issues the builtin Coding occurrence with the source identity required by its renderer gate', () => {
    const catalogSource = {
      listLayouts: () => [builtin],
      resolveForCatalog: (id: string) => resolved.get(id)!,
    } as unknown as DistributionProfileService;
    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
    );
    const coding = snapshot.instances.find(
      (instance) => instance.descriptorId === 'pane:builtin:coding:coding',
    );
    expect(coding).toBeDefined();
    expect(coding?.boundContext).toMatchObject({
      projectId: 'project-a',
      sourceId: 'builtin:coding',
    });
  });

  test('projects a direct plugin Pane declaration without invoking the Layout adapter', () => {
    const descriptor = parseWorkspacePaneDescriptor({
      version: '1.0',
      id: 'review-plugin-pane',
      name: 'Review Plugin Pane',
      rendererId: 'review-plugin.review',
      renderer: { kind: 'plugin-component', name: 'review' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId: 'review-plugin' },
      lifecycle: { stage: 'stable' },
    })!;
    const contribution = {
      id: 'plugin:review-plugin:pane-0123456789ab',
      version: '1.2.3',
      sourceIdentity: {
        id: 'review-plugin',
        kind: 'local' as const,
        source: 'plugins/review-plugin',
      },
      provenance: { origin: 'plugin' as const, pluginId: 'review-plugin' },
    };
    const catalogSource = {
      listLayouts: () => [],
      listPluginWorkspacePaneContributions: () => [
        {
          id: contribution.id,
          pluginName: 'review-plugin',
          enabled: true as const,
          descriptor,
          contribution,
        },
      ],
      resolveForCatalog: () => {
        throw new Error('direct Pane declarations must not resolve a Layout');
      },
    } as unknown as DistributionProfileService;

    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
    );
    expect(snapshot.descriptors).toContainEqual(descriptor);
    // archive#3543: the declaration receives one server-issued occurrence
    // whose binding is the distribution service's on-disk contribution
    // snapshot — the fact the renderer trust check evaluates.
    const instances = snapshot.instances.filter(
      (instance) => instance.descriptorId === descriptor.id,
    );
    expect(instances).toEqual([
      expect.objectContaining({
        descriptorId: descriptor.id,
        instanceId: `instance:plugin:project-a:${contribution.id}`,
        stateKey: `state:plugin:project-a:${contribution.id}`,
        boundContext: { projectId: 'project-a', contribution },
      }),
    ]);
    expect(snapshot.availability).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          descriptorId: descriptor.id,
          instanceId: instances[0].instanceId,
          input: expect.objectContaining({
            distribution: 'enabled',
            renderer: 'unknown',
            context: expect.objectContaining({ project: 'present' }),
          }),
        }),
      ]),
    );
  });

  test('a disabled direct plugin Pane keeps its occurrence while availability reports the distribution fact', () => {
    const descriptor = parseWorkspacePaneDescriptor({
      version: '1.0',
      id: 'review-plugin-pane',
      name: 'Review Plugin Pane',
      rendererId: 'review-plugin.review',
      renderer: { kind: 'plugin-component', name: 'review' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId: 'review-plugin' },
      lifecycle: { stage: 'stable' },
    })!;
    const contribution = {
      id: 'plugin:review-plugin:pane-0123456789ab',
      version: '1.2.3',
      sourceIdentity: {
        id: 'review-plugin',
        kind: 'local' as const,
        source: 'plugins/review-plugin',
      },
      provenance: { origin: 'plugin' as const, pluginId: 'review-plugin' },
    };
    const catalogSource = {
      listLayouts: () => [],
      listPluginWorkspacePaneContributions: () => [
        {
          id: contribution.id,
          pluginName: 'review-plugin',
          enabled: false as const,
          descriptor,
          contribution,
        },
      ],
      resolveForCatalog: () => {
        throw new Error('direct Pane declarations must not resolve a Layout');
      },
    } as unknown as DistributionProfileService;

    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
    );
    expect(snapshot.instances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ descriptorId: descriptor.id }),
      ]),
    );
    expect(snapshot.availability).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          descriptorId: descriptor.id,
          input: expect.objectContaining({ distribution: 'disabled' }),
        }),
      ]),
    );
  });

  test('a direct plugin contribution without an issuance snapshot yields no occurrence', () => {
    const descriptor = parseWorkspacePaneDescriptor({
      version: '1.0',
      id: 'review-plugin-pane',
      name: 'Review Plugin Pane',
      rendererId: 'review-plugin.review',
      renderer: { kind: 'plugin-component', name: 'review' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId: 'review-plugin' },
      lifecycle: { stage: 'stable' },
    })!;
    const catalogSource = {
      listLayouts: () => [],
      // An older catalog source shape: descriptor present, no on-disk
      // contribution snapshot. Issuing an unattributed occurrence would be
      // worse than issuing none — no renderer trust check could bind it.
      listPluginWorkspacePaneContributions: () => [
        {
          id: descriptor.id,
          pluginName: 'review-plugin',
          enabled: true as const,
          descriptor,
        },
      ],
      resolveForCatalog: () => {
        throw new Error('direct Pane declarations must not resolve a Layout');
      },
    } as unknown as DistributionProfileService;

    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
    );
    expect(snapshot.descriptors).toContainEqual(descriptor);
    expect(snapshot.instances).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ descriptorId: descriptor.id }),
      ]),
    );
  });

  test('direct declaration can preserve the descriptor produced by the legacy Layout bridge', () => {
    const legacySource = {
      listLayouts: () => [plugin],
      resolveForCatalog: (id: string) => resolved.get(id)!,
    } as unknown as DistributionProfileService;
    const legacy = readCurrentWorkspacePaneCatalog(legacySource, 'project-a');
    const bridged = legacy.descriptors.find(
      (descriptor) => descriptor.provenance.origin === 'plugin',
    )!;
    const directSource = {
      listLayouts: () => [],
      listPluginWorkspacePaneContributions: () => [
        {
          id: bridged.id,
          pluginName: 'fixture',
          enabled: true as const,
          descriptor: bridged,
        },
      ],
      resolveForCatalog: () => {
        throw new Error('direct declaration must not read a Layout');
      },
    } as unknown as DistributionProfileService;
    const direct = readCurrentWorkspacePaneCatalog(directSource, 'project-a');
    expect(direct.descriptors).toContainEqual(bridged);
  });

  test('attributes a plugin-contributed built-in renderer to its plugin', () => {
    const catalogSource = {
      listLayouts: () => [builtinRendererPlugin],
      resolveForCatalog: (id: string) => resolved.get(id)!,
    } as unknown as DistributionProfileService;

    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
    );

    expect(snapshot.descriptors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'pane:plugin%3Afixture-builtin-renderer:review:shared',
          renderer: { kind: 'builtin-component', name: 'file-tree' },
          provenance: {
            origin: 'plugin',
            pluginId: 'fixture-builtin-renderer',
          },
        }),
      ]),
    );
    expect(snapshot.descriptors).toHaveLength(1 + knownDescriptorCount);
  });

  test('keeps Files and Diff disabled until the catalog receives authoritative workspace and Git facts', () => {
    const catalogSource = {
      listLayouts: () => [builtin],
      resolveForCatalog: (id: string) => resolved.get(id)!,
    } as unknown as DistributionProfileService;
    const directPaneInput = (
      workspace: 'present' | 'missing',
      gitRepository?: 'present' | 'missing',
    ) => ({
      resolveInput: ({ descriptor }: { descriptor: { id: string } }) =>
        descriptor.id === WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR.id ||
        descriptor.id === WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR.id
          ? {
              renderer: 'present' as const,
              context: {
                workspace,
                ...(gitRepository ? { gitRepository } : {}),
              },
            }
          : {},
    });
    const find = (
      snapshot: ReturnType<typeof readCurrentWorkspacePaneCatalog>,
      descriptorId: string,
    ) =>
      snapshot.availability.find(
        (entry) => entry.descriptorId === descriptorId,
      )!;

    const withoutWorkspace = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
      directPaneInput('missing'),
    );
    expect(
      find(withoutWorkspace, WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR.id)
        .availability,
    ).toMatchObject({
      state: 'not-configured',
      reason: { code: 'missing-workspace', source: 'context' },
      action: { type: 'setup', code: 'select-workspace' },
    });
    expect(
      find(withoutWorkspace, WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR.id)
        .availability,
    ).toMatchObject({
      state: 'not-configured',
      reason: { code: 'missing-workspace', source: 'context' },
    });

    const withoutGitRepository = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
      directPaneInput('present', 'missing'),
    );
    expect(
      find(
        withoutGitRepository,
        WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR.id,
      ).availability,
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });
    expect(
      find(withoutGitRepository, WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR.id)
        .availability,
    ).toMatchObject({
      state: 'not-configured',
      reason: { code: 'missing-git-repository', source: 'context' },
      action: { type: 'setup', code: 'select-git-repository' },
    });

    const ready = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
      directPaneInput('present', 'present'),
    );
    expect(
      find(ready, WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR.id).availability,
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });
  });

  test('keeps depth-32 MCP arguments in the catalog and rejects depth 33', () => {
    const depthPlugin: LayoutCatalogItem = {
      ...plugin,
      id: 'plugin:fixture:depth-boundary',
      contribution: {
        ...plugin.contribution,
        id: 'plugin:fixture:depth-boundary',
      },
    };
    const catalogAtDepth = (depth: number) =>
      ({
        listLayouts: () => [depthPlugin],
        resolveForCatalog: () => ({
          item: depthPlugin,
          pluginName: 'fixture',
          definition: {
            name: 'Depth boundary',
            slug: 'depth-boundary',
            type: 'review',
            tabs: [
              {
                id: 'mcp-depth',
                label: 'MCP depth',
                component: {
                  kind: 'mcp-tool-ui',
                  ref: 'fixture-mcp/depth',
                  initialArguments: nestedInitialArguments(depth),
                },
              },
            ],
          },
        }),
      }) as unknown as DistributionProfileService;

    expect(
      readCurrentWorkspacePaneCatalog(catalogAtDepth(32), 'project-a')
        .descriptors,
    ).toHaveLength(1 + knownDescriptorCount);
    expect(() =>
      readCurrentWorkspacePaneCatalog(catalogAtDepth(33), 'project-a'),
    ).toThrow(/invalid Pane adaptation/);
  });

  test('adapts valid maximum-length project and source IDs without making the composed scope oversized', () => {
    const maxProjectId = 'p'.repeat(128);
    const maxSourceId = 's'.repeat(128);
    const longIdBuiltin: LayoutCatalogItem = {
      ...builtin,
      id: maxSourceId,
      contribution: { ...builtin.contribution, id: maxSourceId },
      lifecycle: {
        itemId: maxSourceId,
        state: 'installed',
        source: 'builtin',
      },
    };
    const catalogSource = {
      listLayouts: () => [longIdBuiltin],
      resolveForCatalog: () => ({
        item: longIdBuiltin,
        definition: {
          name: 'Coding',
          slug: 'coding',
          type: 'coding',
          tabs: [],
        },
      }),
    } as unknown as DistributionProfileService;

    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      maxProjectId,
    );

    expect(snapshot.instances).toHaveLength(1 + knownInstanceFactoryCount);
    // The subject is the hashed-scope instance this case authors, selected by
    // IDENTITY: built-in instances share the array, so a positional pick
    // silently retargets the assertion (archive#2221).
    const scoped = snapshot.instances.find((instance) =>
      /^instance:scope-h1-/.test(instance.instanceId),
    );
    expect(scoped?.instanceId).toMatch(
      /^instance:scope-h1-[1-9a-z][0-9a-z]*-[0-9a-f]{16}:/,
    );
    expect(scoped?.stateKey).toMatch(
      /^state:scope-h1-[1-9a-z][0-9a-z]*-[0-9a-f]{16}:/,
    );
  });

  test('normalizes empty baseline tab decorations instead of failing the read-only catalog', () => {
    const emptyDecorationBuiltin: LayoutCatalogItem = {
      ...builtin,
      id: 'builtin:empty-decorations',
      contribution: {
        ...builtin.contribution,
        id: 'builtin:empty-decorations',
      },
      lifecycle: {
        itemId: 'builtin:empty-decorations',
        state: 'installed',
        source: 'builtin',
      },
    };
    const catalogSource = {
      listLayouts: () => [emptyDecorationBuiltin],
      resolveForCatalog: () => ({
        item: emptyDecorationBuiltin,
        definition: {
          name: 'Empty decorations',
          slug: 'empty-decorations',
          type: 'coding',
          tabs: [
            {
              id: 'files',
              label: 'Files',
              component: { kind: 'builtin-component', name: 'file-tree' },
              icon: '',
              description: '',
            },
          ],
        },
      }),
    } as unknown as DistributionProfileService;

    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
    );

    const adaptedDescriptor = snapshot.descriptors.find((descriptor) =>
      descriptor.id.includes('empty-decorations'),
    );
    expect(snapshot.descriptors).toHaveLength(1 + knownDescriptorCount);
    expect(adaptedDescriptor).not.toHaveProperty('icon');
    expect(adaptedDescriptor).not.toHaveProperty('description');
  });
});

describe('a layout this project does not offer contributes no Pane (station#3778)', () => {
  const sessionBoard: LayoutCatalogItem = {
    ...builtin,
    id: 'builtin:session-board',
    name: 'Session Board',
    slug: 'session-board',
    type: 'session-board',
    contribution: {
      id: 'builtin:session-board',
      version: '1.0.0',
      sourceIdentity: { id: 'builtin', kind: 'builtin' },
      provenance: { origin: 'builtin' },
    },
    lifecycle: {
      itemId: 'builtin:session-board',
      state: 'installed',
      source: 'builtin',
    },
  };
  const resolvedWithBoard = new Map(resolved);
  resolvedWithBoard.set(sessionBoard.id, {
    item: sessionBoard,
    definition: {
      name: 'Session Board',
      slug: 'session-board',
      type: 'session-board',
      tabs: [],
    },
  });
  const catalogSource = {
    listLayouts: () => [builtin, sessionBoard],
    resolveForCatalog: (id: string) => resolvedWithBoard.get(id)!,
  } as unknown as DistributionProfileService;

  const boardPaneIds = (snapshot: {
    descriptors: readonly { id: string }[];
    availability: readonly { descriptorId: string }[];
  }) => ({
    descriptors: snapshot.descriptors
      .map((descriptor) => descriptor.id)
      .filter((id) => id.includes('session-board')),
    availability: snapshot.availability
      .map((entry) => entry.descriptorId)
      .filter((id) => id.includes('session-board')),
  });

  test('offered: a layout that IS a Pane contributes one', () => {
    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
      undefined,
      [],
      { offersLayout: () => true },
    );

    // archive#3778's property, restated against a layout this build renders: an
    // offer-everything predicate removes nothing. It used to be stated with
    // the Board, which archive#3798 established is not a Pane at all — see
    // the test below.
    expect(
      snapshot.descriptors.some((descriptor) =>
        descriptor.id.includes('builtin:coding'),
      ),
    ).toBe(true);
  });

  test('a builtin layout with no Pane renderer contributes none even when offered (station#3798)', () => {
    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
      undefined,
      [],
      { offersLayout: () => true },
    );

    // The Board is reached as a route; `session-board` is not in the build's
    // Pane renderer inventory and never will be. Advertising it made the
    // client explain a missing renderer as "Temporarily unavailable" — a
    // transient sentence, with a Retry that cannot help, for a permanent
    // structural fact. Omission is the same shape archive#3778 chose above.
    expect(boardPaneIds(snapshot)).toEqual({
      descriptors: [],
      availability: [],
    });
    expect(
      snapshot.instances.filter((instance) =>
        instance.descriptorId.includes('session-board'),
      ),
    ).toEqual([]);
    // Still installed, and the catalogue still says so.
    expect(
      snapshot.contributions.map((contribution) => contribution.id),
    ).toContain('builtin:session-board');
  });

  test('not offered: no descriptor, no instance, no availability entry', () => {
    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
      undefined,
      [],
      { offersLayout: (layout) => layout.type !== 'session-board' },
    );

    // A card explaining a Pane whose subject does not exist here is the defect:
    // the nav entry and the route guard simply omit the Board, and so does this.
    expect(boardPaneIds(snapshot)).toEqual({
      descriptors: [],
      availability: [],
    });
    expect(
      snapshot.instances.filter((instance) =>
        instance.descriptorId.includes('session-board'),
      ),
    ).toEqual([]);
    // The layout is still INSTALLED, and the catalogue still says so.
    expect(
      snapshot.contributions.map((contribution) => contribution.id),
    ).toContain('builtin:session-board');
  });

  test('the other layouts are untouched by the omission', () => {
    const snapshot = readCurrentWorkspacePaneCatalog(
      catalogSource,
      'project-a',
      undefined,
      [],
      { offersLayout: (layout) => layout.type !== 'session-board' },
    );

    expect(
      snapshot.descriptors.some((descriptor) =>
        descriptor.id.includes('builtin:coding'),
      ),
    ).toBe(true);
  });
});

/**
 * Per-principal plugin visibility (#2067) at the CATALOGUE, which is the
 * instance's plugin enumeration in a second costume: a contribution carries
 * the plugin's name, version, `plugins/<name>` source and lifecycle state.
 */
describe('plugin visibility projects the catalogue by absence', () => {
  const pluginDescriptor = (pluginId: string) =>
    parseWorkspacePaneDescriptor({
      version: '1.0',
      id: `${pluginId}-pane`,
      name: 'Secret Pane',
      rendererId: `${pluginId}.review`,
      renderer: { kind: 'plugin-component', name: 'review' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId },
      lifecycle: { stage: 'stable' },
    })!;

  const pluginContribution = (pluginId: string) => ({
    id: `plugin:${pluginId}:pane-0123456789ab`,
    version: '1.2.3',
    sourceIdentity: {
      id: pluginId,
      kind: 'local' as const,
      source: `plugins/${pluginId}`,
    },
    provenance: { origin: 'plugin' as const, pluginId },
  });

  const source = (pluginIds: string[]) =>
    ({
      listLayouts: () => [],
      listPluginWorkspacePaneContributions: () =>
        pluginIds.map((pluginId) => ({
          id: pluginContribution(pluginId).id,
          pluginName: pluginId,
          enabled: true as const,
          descriptor: pluginDescriptor(pluginId),
          contribution: pluginContribution(pluginId),
        })),
      resolveForCatalog: () => {
        throw new Error('direct Pane declarations must not resolve a Layout');
      },
    }) as unknown as DistributionProfileService;

  test('an ungranted plugin leaves no trace anywhere in the serialized response', () => {
    const snapshot = readCurrentWorkspacePaneCatalog(
      source(['secret-notes', 'shared-timers']),
      'project-a',
      { canSeePlugin: (pluginId) => pluginId === 'shared-timers' },
    );
    // Asserted on the WHOLE serialized body rather than field by field: the
    // defect this replaces was a response whose availability entry said
    // an unavailable reason while `contributions[]` still carried the plugin's
    // name, version, on-disk path and `lifecycle.state`. A field-by-field
    // assertion would not have caught it, and would not catch the next field
    // somebody adds either.
    const body = JSON.stringify(snapshot);
    expect(body).not.toContain('secret-notes');
    expect(body).toContain('shared-timers');
  });

  test('the caller who can see the plugin still gets it', () => {
    const snapshot = readCurrentWorkspacePaneCatalog(
      source(['secret-notes']),
      'project-a',
      { canSeePlugin: () => true },
    );
    expect(JSON.stringify(snapshot)).toContain('secret-notes');
  });

  test('a composition with no caller projects nothing away', () => {
    // The layout-only route tests and the install transaction's own catalog
    // read are not answering a person; they must behave exactly as before.
    const snapshot = readCurrentWorkspacePaneCatalog(
      source(['secret-notes']),
      'project-a',
    );
    expect(JSON.stringify(snapshot)).toContain('secret-notes');
  });

  test('a plugin-contributed LAYOUT is dropped by the same projection', () => {
    const item = {
      installationReadiness: { state: 'ready' as const },
      source: 'plugin',
      plugin: 'secret-notes',
      name: 'Secret layout',
      slug: 'secret-layout',
      type: 'coding',
      id: 'plugin:secret-notes:layout',
      sourceIdentity: {
        id: 'secret-notes',
        kind: 'local' as const,
        source: 'plugins/secret-notes',
      },
      contribution: {
        id: 'plugin:secret-notes:layout',
        version: '1.0.0',
        sourceIdentity: {
          id: 'secret-notes',
          kind: 'local' as const,
          source: 'plugins/secret-notes',
        },
        provenance: { origin: 'plugin' as const, pluginId: 'secret-notes' },
      },
      lifecycle: {
        itemId: 'plugin:secret-notes:layout',
        state: 'installed' as const,
        source: 'secret-notes',
      },
      visible: true,
      installable: false,
      enabled: true,
      policy: {},
      tabCount: 1,
    } as unknown as LayoutCatalogItem;
    const snapshot = readCurrentWorkspacePaneCatalog(
      {
        listLayouts: () => [item],
        listPluginWorkspacePaneContributions: () => [],
        resolveForCatalog: () => {
          throw new Error('a hidden layout must never be resolved');
        },
      } as unknown as DistributionProfileService,
      'project-a',
      { canSeePlugin: () => false },
    );
    // `resolveForCatalog` throwing is the proof that the refusal happens
    // BEFORE the layout is read, not after it is assembled and filtered.
    expect(JSON.stringify(snapshot)).not.toContain('secret-notes');
  });

  test('a portable Kit pane is not a plugin and is not hidden by a plugin grant', () => {
    // A Kit pane carries `origin: 'plugin'` with the Kit's contribution ref,
    // because the provenance union has no Kit origin. That ref has no
    // `plugins/<name>` directory and never appears in `GET /api/plugins`, so
    // an operator cannot grant it. Handing it to the projection unchanged
    // would hide every Kit pane from every non-operator forever.
    const kit = {
      contributionRef: 'partner-review',
      incarnation: 1,
      contribution: {
        spec: { package_ref: 'npm:@example/partner-review@2.4.0' },
      },
      experience: {
        standardViews: [
          {
            id: 'kit-partner-review-run_summary',
            kind: 'standard-view',
            projection: 'run_summary',
            schemaRef: 'https://example.test/run-summary.json',
          },
        ],
      },
    } as any;
    const snapshot = readCurrentWorkspacePaneCatalog(
      source([]),
      'project-a',
      { canSeePlugin: () => false },
      [kit],
    );
    const body = JSON.stringify(snapshot);
    expect(body).toContain('partner-review');
    const kitAvailability = snapshot.availability.filter((entry) =>
      entry.descriptorId.includes('partner-review'),
    );
    expect(kitAvailability.length).toBeGreaterThan(0);
    for (const entry of kitAvailability) {
      expect(entry.input.pluginVisibility).toBeUndefined();
      expect(entry.availability.reason.code).not.toBe(
        'pane-not-available-to-viewer',
      );
    }
  });

  /**
   * #2901. A Kit and an installed plugin can share a name, and the Kit's
   * portable pane carries that name as its `pluginId`. The exemption used to
   * test the NAME, so the Kit pane took the plugin's per-viewer verdict.
   */
  const namedKit = (contributionRef: string) =>
    ({
      contributionRef,
      incarnation: 1,
      lifecycle: 'installed',
      contribution: {
        spec: { package_ref: `npm:@example/${contributionRef}@2.4.0` },
      },
      experience: {
        standardViews: [
          {
            id: 'run_summary',
            kind: 'standard-view',
            projection: 'run_summary',
            schemaRef: 'https://example.test/run-summary.json',
          },
        ],
      },
    }) as any;
  const sharedName = 'partner-review';
  const portableDescriptorId = `pane:plugin%3A${sharedName}:portable:run_summary`;
  const kitEntries = (
    snapshot: ReturnType<typeof readCurrentWorkspacePaneCatalog>,
  ) =>
    snapshot.availability.filter(
      (entry) => entry.descriptorId === portableDescriptorId,
    );

  test('a Kit named like a plugin the viewer cannot see stays visible, and the plugin pane stays hidden (#2901)', () => {
    const withoutViewer = readCurrentWorkspacePaneCatalog(
      source([sharedName]),
      'project-a',
      undefined,
      [namedKit(sharedName)],
    );
    const canSeePlugin = vi.fn((pluginId: string) => pluginId !== sharedName);
    const snapshot = readCurrentWorkspacePaneCatalog(
      source([sharedName]),
      'project-a',
      { canSeePlugin },
      [namedKit(sharedName)],
    );
    const kit = kitEntries(snapshot);
    expect(kit).toHaveLength(1);
    expect(kit[0]!.input.pluginVisibility).toBeUndefined();
    expect(kit[0]!.availability.reason.code).not.toBe(
      'pane-not-available-to-viewer',
    );
    // The Kit's verdict is exactly the one a composition with no viewer
    // computes: nothing about the same-named plugin reached it.
    expect(kit).toEqual(kitEntries(withoutViewer));
    // The plugin's own pane is still withheld from this viewer, by absence.
    const pluginPaneId = pluginDescriptor(sharedName).id;
    expect(
      snapshot.descriptors.some((entry) => entry.id === pluginPaneId),
    ).toBe(false);
    expect(
      snapshot.availability.some(
        (entry) => entry.descriptorId === pluginPaneId,
      ),
    ).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain(
      pluginContribution(sharedName).id,
    );
    // And the grant record was never asked about the Kit pane.
    for (const [, candidate] of canSeePlugin.mock.calls as unknown as Array<
      [string, { descriptor: { id: string } } | undefined]
    >) {
      expect(candidate?.descriptor.id).not.toBe(portableDescriptorId);
    }
  });

  test('a Kit named like a plugin the viewer can see gets no plugin-visibility fact, while the plugin pane does (#2901)', () => {
    const snapshot = readCurrentWorkspacePaneCatalog(
      source([sharedName]),
      'project-a',
      { canSeePlugin: () => true },
      [namedKit(sharedName)],
    );
    const kit = kitEntries(snapshot);
    expect(kit).toHaveLength(1);
    expect(kit[0]!.input.pluginVisibility).toBeUndefined();
    const pluginPane = snapshot.availability.filter(
      (entry) => entry.descriptorId === pluginDescriptor(sharedName).id,
    );
    expect(pluginPane).toHaveLength(1);
    expect(pluginPane[0]!.input.pluginVisibility).toBe('visible');
  });

  describe('portable Kit pane ids and plugin pane ids cannot collide (#2901)', () => {
    const directSource = (descriptor: unknown) =>
      ({
        listLayouts: () => [],
        listPluginWorkspacePaneContributions: () => [
          {
            id: pluginContribution(sharedName).id,
            pluginName: sharedName,
            enabled: true as const,
            descriptor,
            contribution: pluginContribution(sharedName),
          },
        ],
        resolveForCatalog: () => {
          throw new Error('direct Pane declarations must not resolve a Layout');
        },
      }) as unknown as DistributionProfileService;

    /** What the catalogue says about the Kit pane when no plugin collides. */
    const kitOnly = (kit = namedKit(sharedName)) => {
      const snapshot = readCurrentWorkspacePaneCatalog(
        source([]),
        'project-a',
        { canSeePlugin: () => true },
        [kit],
      );
      return {
        descriptor: snapshot.descriptors.find(
          (entry) => entry.id === portableDescriptorId,
        ),
        instances: snapshot.instances.filter(
          (entry) => entry.descriptorId === portableDescriptorId,
        ),
        availability: kitEntries(snapshot),
      };
    };
    const kitView = (
      snapshot: ReturnType<typeof readCurrentWorkspacePaneCatalog>,
    ) => ({
      descriptor: snapshot.descriptors.find(
        (entry) => entry.id === portableDescriptorId,
      ),
      instances: snapshot.instances.filter(
        (entry) => entry.descriptorId === portableDescriptorId,
      ),
      availability: kitEntries(snapshot),
    });

    test('a plugin pane that declares a Kit pane id is refused, and the catalogue still answers', () => {
      const impostor = parseWorkspacePaneDescriptor({
        ...pluginDescriptor(sharedName),
        id: portableDescriptorId,
      })!;
      const snapshot = readCurrentWorkspacePaneCatalog(
        directSource(impostor),
        'project-a',
        { canSeePlugin: () => true },
        [namedKit(sharedName)],
      );
      // The install preflight refuses this id namespace by shape.
      expect(isPortableKitPaneId(portableDescriptorId)).toBe(true);
      expect(isPortableKitPaneId(pluginDescriptor(sharedName).id)).toBe(false);
      // The Kit pane is exactly what it is with no plugin installed, and the
      // plugin's declaration left no occurrence under the Kit's identity.
      expect(kitView(snapshot)).toEqual(kitOnly());
      expect(kitView(snapshot).descriptor?.renderer.kind).toBe('standard-data');
      expect(
        snapshot.instances.some((entry) =>
          entry.instanceId.startsWith('instance:plugin:'),
        ),
      ).toBe(false);
    });

    test('a plugin layout whose adapted pane id matches a Kit pane id keeps its other panes and cannot take the Kit identity', () => {
      const layout: LayoutCatalogItem = {
        ...plugin,
        id: `plugin:${sharedName}:portable`,
        plugin: sharedName,
        slug: 'portable',
        sourceIdentity: pluginContribution(sharedName).sourceIdentity,
        contribution: {
          ...pluginContribution(sharedName),
          id: `plugin:${sharedName}:portable`,
        },
        lifecycle: {
          itemId: `plugin:${sharedName}:portable`,
          state: 'installed',
          source: sharedName,
        },
      };
      const layoutSource = {
        listLayouts: () => [layout],
        listPluginWorkspacePaneContributions: () => [],
        resolveForCatalog: () => ({
          item: layout,
          pluginName: sharedName,
          definition: {
            name: 'Portable',
            slug: 'portable',
            type: 'review',
            tabs: [
              {
                id: 'run_summary',
                label: 'Run summary',
                component: { kind: 'plugin-component', name: 'run-summary' },
              },
              {
                id: 'other',
                label: 'Other',
                component: { kind: 'plugin-component', name: 'other' },
              },
            ],
          },
        }),
      } as unknown as DistributionProfileService;
      // The adapter mints `pane:plugin%3A<plugin>:<layout slug>:<tab>`, which
      // for this layout's first tab is the Kit pane's own id.
      const withoutKit = readCurrentWorkspacePaneCatalog(
        layoutSource,
        'project-a',
      ).descriptors.map((entry) => entry.id);
      expect(withoutKit).toContain(portableDescriptorId);
      const otherPaneId = `pane:plugin%3A${sharedName}:portable:other`;
      expect(withoutKit).toContain(otherPaneId);

      const snapshot = readCurrentWorkspacePaneCatalog(
        layoutSource,
        'project-a',
        { canSeePlugin: () => true },
        [namedKit(sharedName)],
      );
      expect(kitView(snapshot)).toEqual(kitOnly());
      // The layout's other pane is untouched.
      expect(snapshot.descriptors.map((entry) => entry.id)).toContain(
        otherPaneId,
      );
      expect(
        snapshot.availability.some(
          (entry) => entry.descriptorId === otherPaneId,
        ),
      ).toBe(true);
    });

    test('a plugin pane that copies the Kit descriptor exactly is refused, and a disabled Kit pane stays disabled', () => {
      const disabledKit = { ...namedKit(sharedName), lifecycle: 'disabled' };
      const kitDescriptor = kitOnly(disabledKit).descriptor!;
      expect(kitDescriptor).toBeDefined();
      const snapshot = readCurrentWorkspacePaneCatalog(
        directSource(kitDescriptor),
        'project-a',
        { canSeePlugin: () => true },
        [disabledKit],
      );
      const view = kitView(snapshot);
      expect(view).toEqual(kitOnly(disabledKit));
      // One occurrence, the Kit's, answering from the Kit's own record.
      expect(view.instances).toHaveLength(1);
      expect(view.instances[0]!.instanceId).toMatch(/^instance:kit:/);
      expect(view.availability[0]!.input.distribution).toBe('disabled');
      expect(view.availability[0]!.input.pluginVisibility).toBeUndefined();
    });
  });
});
