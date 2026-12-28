/** @vitest-environment jsdom */

/**
 * The related-pane capability a plugin occurrence is given
 * (`PaneRelatedPanesHost`, docs/design/pane-relationships.md), through the
 * real hook a direct pane's SDK boundary and a frame's transport both call:
 * the real navigation store, region model, relations owner (with exclusive
 * locks) and Station fence. Only the Project's pane catalog, the dock's
 * Project and the plugin registry's admission are stubbed — the facts the
 * host admits against, which each test sets.
 */

import type { LayoutCatalogContribution } from '@kontourai/station-contracts/layout';
import {
  parseWorkspacePaneDescriptor,
  parseWorkspacePaneInstance,
  type WorkspacePaneDescriptor,
  type WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import type {
  PaneRelatedPanesHost,
  RelatedPaneOpenRequest,
} from '@kontourai/station-contracts/workspace-pane-host-contract';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RegionSurfaceHost } from '../../__tests__/fixtures/RegionSurfaceHost';
import {
  type FramePaneHost,
  type FramePaneHostOutboundMessage,
  useFramePaneHost,
} from '../../components/plugins/framePaneHost';
import { pluginRelatedPaneBudget } from '../../components/plugins/plugin-frame-budget';
import {
  type Authority,
  AuthorityHarness,
  authoritySwitch,
  installFakeLocks,
  removeLocks,
  settledStorageSnapshot,
} from '../../contexts/__tests__/paneRelationsHarness';
import { KeyboardShortcutsProvider } from '../../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../../contexts/NavigationContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  PaneRelationsProvider,
  type PaneRelationsValue,
  usePaneRelations,
} from '../../contexts/PaneRelationsContext';
import {
  RegionModelProvider,
  useRegionModel,
} from '../../contexts/RegionModelContext';
import { MOBILE_MEDIA_QUERY } from '../../hooks/useIsMobile';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { readPaneFence } from '../../regions/pane-fence';
import {
  PANE_RELATIONS_STORAGE_KEY,
  parsePaneRelations,
} from '../../regions/pane-relations';
import { readPluginPaneState } from '../pluginPaneOccurrence';
import {
  type RelatedPaneCaller,
  relatedPaneCaller,
  useRelatedPanesHost,
} from '../relatedPanesHost';
import { scopeRelatedPanes } from '../relatedPanesScope';
import type { ResolvedWorkspacePaneCatalogEntry } from '../resolvedWorkspacePaneCatalog';
import { readTerminalPaneState } from '../terminalPaneOccurrence';

const PROJECT = { projectId: 'project-uuid', projectSlug: 'station' };

function contribution(
  version = '1.0.0',
  lifecycleGeneration?: string | null,
): LayoutCatalogContribution {
  return {
    id: 'plugin:reports',
    version,
    ...(lifecycleGeneration === undefined ? {} : { lifecycleGeneration }),
    sourceIdentity: { kind: 'local', id: 'reports', source: 'plugins/reports' },
    provenance: { origin: 'plugin', pluginId: 'reports' },
  } as LayoutCatalogContribution;
}

function descriptor(
  name: string,
  extra: Record<string, unknown> = {},
  pluginId = 'reports',
): WorkspacePaneDescriptor {
  const parsed = parseWorkspacePaneDescriptor({
    version: '1.0',
    id: `pane:plugin%3A${pluginId}:${name}`,
    name,
    rendererId: `renderer:plugin%3A${pluginId}:plugin-component:${name}`,
    renderer: { kind: 'plugin-component', name },
    placement: { supportedRegions: ['primary'], preferredRegion: 'primary' },
    modes: [
      { id: 'project', contextRequirement: { project: true } },
      { id: 'task', contextRequirement: { project: true, task: true } },
    ],
    provenance: { origin: 'plugin', pluginId },
    lifecycle: { stage: 'stable' },
    ...extra,
  });
  if (!parsed) throw new Error(`invalid fixture descriptor ${name}`);
  return parsed;
}

const LIST = descriptor('list');
const DETAIL = descriptor('detail');
const TOOL = descriptor('tool', { relationRole: 'tool' });
const FOREIGN = descriptor('foreign', {}, 'other');

function entryOf(
  paneDescriptor: WorkspacePaneDescriptor,
  version = '1.0.0',
  project = PROJECT,
  lifecycleGeneration?: string | null,
): ResolvedWorkspacePaneCatalogEntry {
  const pluginId = paneDescriptor.provenance.pluginId as string;
  const instance = parseWorkspacePaneInstance({
    version: '1.0',
    descriptorId: paneDescriptor.id,
    instanceId: `instance:plugin:${project.projectId}:${paneDescriptor.id}`,
    stateKey: `state:plugin:${project.projectId}:${paneDescriptor.id}`,
    boundContext: {
      projectId: project.projectId,
      contribution:
        pluginId === 'reports'
          ? contribution(version, lifecycleGeneration)
          : {
              ...contribution(version),
              id: 'plugin:other',
              sourceIdentity: {
                kind: 'local',
                id: 'other',
                source: 'plugins/other',
              },
              provenance: { origin: 'plugin', pluginId: 'other' },
            },
    },
  });
  if (!instance) throw new Error('invalid fixture instance');
  return {
    descriptor: paneDescriptor,
    instance,
    availability: { state: 'available' },
    clientRendererPresence: 'present',
  } as ResolvedWorkspacePaneCatalogEntry;
}

/** The facts the host admits against; each test sets what it needs. */
const facts = vi.hoisted(() => ({
  catalog: {
    projectId: 'project-uuid' as string | undefined,
    projectSlug: 'station' as string | undefined,
    entries: [] as unknown[],
  },
  dock: { projectId: 'project-uuid', projectSlug: 'station' } as {
    projectId: string | null;
    projectSlug: string | null;
  },
  /** The installed version whose renderers the registry admits. */
  registryVersion: '1.0.0' as string | null,
}));

vi.mock('../resolvedWorkspacePaneCatalog', () => ({
  useResolvedWorkspacePaneCatalog: () => ({
    ...facts.catalog,
    isPending: false,
    isError: false,
    data: {},
  }),
}));

/**
 * The viewer's terminal grant and the server's terminal reads a terminal
 * target is admitted against; each test sets what it needs.
 */
const terminalFacts = vi.hoisted(() => ({
  authority: 'operate' as 'operate' | 'observe' | null,
  /** Thread id -> the Project slug its session recorded. */
  threads: {} as Record<string, string>,
  /** `${projectId}|${bindingKey}|${terminalId}` of each running session. */
  running: new Set<string>(),
  started: [] as unknown[],
  ended: [] as string[],
  nextId: '0f8fad5b-d9cb-469f-a165-70867728950e' as string | null,
}));

vi.mock('../relatedTerminalSessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../relatedTerminalSessions')>()),
  useRelatedTerminalSessions: () => ({
    authority: terminalFacts.authority,
    threadProjectSlug: async (threadId: string) =>
      terminalFacts.threads[threadId] ?? null,
    running: async (
      scope: { projectId: string; bindingKey: string },
      terminalId: string,
    ) =>
      terminalFacts.running.has(
        `${scope.projectId}|${scope.bindingKey}|${terminalId}`,
      ),
    start: async (scope: unknown, launch: unknown) => {
      terminalFacts.started.push({ scope, launch });
      return terminalFacts.nextId;
    },
    end: async (_projectSlug: string, terminalId: string) => {
      terminalFacts.ended.push(terminalId);
    },
  }),
}));

vi.mock('../useDockProject', () => ({
  useDockProject: () => ({ ...facts.dock, pending: false }),
}));

vi.mock('../../contexts/ConfigContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../contexts/ConfigContext')>()),
  useConfig: () => ({ mcpUiHost: true }),
}));

vi.mock('../../core/PluginRegistry', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../core/PluginRegistry')>();
  const Renderer = () => null;
  return {
    ...actual,
    pluginRegistry: {
      getTrustedLayout: (
        _name: string,
        bound: LayoutCatalogContribution | undefined,
      ) =>
        bound !== undefined && bound.version === facts.registryVersion
          ? Renderer
          : null,
      subscribe: () => () => {},
      getLoadStatus: () => ({ state: 'ready' }),
    },
  };
});

const probe = {
  host: undefined as PaneRelatedPanesHost | undefined,
  /** The first caller's frame transport, over the same capability. */
  frame: null as FramePaneHost | null,
  framePosted: [] as FramePaneHostOutboundMessage[],
  other: undefined as PaneRelatedPanesHost | undefined,
  model: null as ReturnType<typeof useRegionModel> | null,
  relations: null as PaneRelationsValue | null,
  /** Render again, reading `callers` and `facts` as they are now. */
  rerender: null as (() => void) | null,
  /** Unmount the first caller's occurrence. */
  detachFirst: null as (() => void) | null,
};

function caller(
  occurrenceId: string,
  scope: Record<string, string> = {},
  target: RelatedPaneCaller['target'] = null,
  {
    project = PROJECT,
    version = '1.0.0',
    lifecycle,
    projectPane = false,
    descriptorId = LIST.id,
  }: {
    project?: typeof PROJECT;
    version?: string;
    lifecycle?: string | null;
    projectPane?: boolean;
    descriptorId?: string;
  } = {},
): RelatedPaneCaller {
  const instance = parseWorkspacePaneInstance({
    version: '1.0',
    descriptorId,
    instanceId: occurrenceId,
    stateKey: occurrenceId,
    boundContext: {
      projectId: project.projectId,
      ...scope,
      contribution: contribution(version, lifecycle),
    },
  }) as WorkspacePaneInstance;
  const made = relatedPaneCaller({
    occurrenceId,
    instance,
    ...project,
    layoutSlug: 'reports',
    projectPane,
    label: 'Reports',
    target,
  });
  if (!made) throw new Error('fixture caller must resolve');
  return made;
}

const callers = {
  first: caller('instance:list'),
  second: caller('instance:list-elsewhere'),
};

function FirstCaller() {
  const host = useRelatedPanesHost(callers.first);
  const frame = useFramePaneHost({
    pluginName: 'reports',
    granted: [],
    active: true,
    relatedPanes: host,
    navigate: null,
    post: (message) => {
      probe.framePosted.push(message);
    },
  });
  useEffect(() => {
    probe.host = host;
    probe.frame = frame;
  }, [host, frame]);
  return null;
}

function Probe() {
  const [, setRenders] = useState(0);
  const [firstMounted, setFirstMounted] = useState(true);
  probe.rerender = () => setRenders((count) => count + 1);
  probe.detachFirst = () => setFirstMounted(false);
  const other = useRelatedPanesHost(callers.second);
  const model = useRegionModel();
  const relations = usePaneRelations();
  useEffect(() => {
    probe.other = other;
    probe.model = model;
    probe.relations = relations;
  }, [other, model, relations]);
  return firstMounted ? <FirstCaller /> : null;
}

async function mount(initial: Authority = { station: 'station-a' }) {
  render(
    <KeyboardShortcutsProvider>
      <NavigationProvider>
        <AuthorityHarness initial={initial}>
          <RegionModelProvider>
            <RegionSurfaceHost />
            <PaneRelationsProvider>
              <Probe />
            </PaneRelationsProvider>
          </RegionModelProvider>
        </AuthorityHarness>
      </NavigationProvider>
    </KeyboardShortcutsProvider>,
  );
  await waitFor(() => expect(probe.host).toBeDefined());
}

function host(): PaneRelatedPanesHost {
  if (!probe.host) throw new Error('no host');
  return probe.host;
}

async function run<T>(call: () => Promise<T>): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await call();
  });
  return result;
}

// Untrusted on purpose: a frame's request is whatever it sends.
const open = (request: Record<string, unknown>) =>
  run(() =>
    host().open({
      descriptorId: DETAIL.id,
      modeId: 'project',
      key: 'weekly',
      ...request,
    } as RelatedPaneOpenRequest),
  );

function regions() {
  if (!probe.model) throw new Error('probe never rendered');
  return probe.model.regions;
}

function relationOf(id: string) {
  return parsePaneRelations(
    localStorage.getItem(PANE_RELATIONS_STORAGE_KEY),
  ).record.entries.find((entry) => entry.instanceId === id);
}

beforeEach(() => {
  probe.frame = null;
  probe.framePosted = [];
  terminalFacts.authority = 'operate';
  terminalFacts.threads = {};
  terminalFacts.running = new Set();
  terminalFacts.started = [];
  terminalFacts.ended = [];
  terminalFacts.nextId = '0f8fad5b-d9cb-469f-a165-70867728950e';
  probe.host = undefined;
  probe.other = undefined;
  probe.model = null;
  probe.relations = null;
  probe.rerender = null;
  probe.detachFirst = null;
  facts.catalog = {
    ...PROJECT,
    entries: [entryOf(LIST), entryOf(DETAIL), entryOf(TOOL), entryOf(FOREIGN)],
  };
  facts.dock = { ...PROJECT };
  facts.registryVersion = '1.0.0';
  callers.first = caller('instance:list');
  callers.second = caller('instance:list-elsewhere');
  pluginRelatedPaneBudget.reset();
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  installFakeLocks();
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: 1280,
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  removeLocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('a plugin opens its own related panes', () => {
  test.each([false, true])(
    'the exact updated Project caller attests its old report (kept: %s) without replacing its state',
    async (kept) => {
      await mount();
      const first = await open({});
      if (first.status !== 'opened') throw new Error('Report was not opened');
      if (kept)
        await run(async () => {
          await probe.relations?.keep(first.handle);
        });
      const relation = relationOf(first.handle)!;
      const state = readPluginPaneState(localStorage, first.handle);
      expect(relation.opener.source).not.toHaveProperty('projectPane');
      await rerenderWith(() => {
        callers.first = caller('instance:list', {}, null, {
          projectPane: true,
        });
      });
      expect(await open({})).toEqual({
        status: 'focused',
        handle: first.handle,
        presentation: 'beside',
      });
      expect(relationOf(first.handle)).toEqual({
        ...relation,
        opener: {
          ...relation.opener,
          source: {
            ...relation.opener.source,
            projectPane: { descriptorId: LIST.id, instanceId: 'instance:list' },
          },
        },
      });
      expect(readPluginPaneState(localStorage, first.handle)).toEqual(state);
      expect(regions().right.panes).toEqual([first.handle]);
    },
  );

  test('an upgraded Project caller replaces its old unkept preview for another target', async () => {
    await mount();
    const first = await open({ key: 'weekly' });
    if (first.status !== 'opened') throw new Error('Report was not opened');
    await rerenderWith(() => {
      callers.first = caller('instance:list', {}, null, { projectPane: true });
    });
    const next = await open({ key: 'monthly' });
    expect(next.status).toBe('replaced');
    if (next.status !== 'replaced') throw new Error('Preview was not replaced');
    expect(regions().right.panes).toEqual([next.handle]);
    expect(relationOf(first.handle)).toBeUndefined();
    expect(readPluginPaneState(localStorage, first.handle)).toBeNull();
  });

  test.each([
    `pane:plugin%3Areports:${'x'.repeat(278)}`,
    'pane:plugin%3Areports:li\tst',
  ])(
    'an unrepresentable Project descriptor retains readable new and kept fallback records: %j',
    async (descriptorId) => {
      await mount();
      const first = await open({});
      if (first.status !== 'opened') throw new Error('Report was not opened');
      expect(relationOf(first.handle)).toBeDefined();
      expect(relationOf(first.handle)?.opener.source).not.toHaveProperty(
        'projectPane',
      );
      await run(async () => {
        await probe.relations?.keep(first.handle);
      });
      act(() => {
        callers.first = caller('instance:list', {}, null, {
          descriptorId,
          projectPane: true,
        });
        probe.rerender?.();
      });
      const before = relationOf(first.handle);
      expect(await open({})).toMatchObject({
        status: 'focused',
        handle: first.handle,
      });
      expect(relationOf(first.handle)).toEqual(before);
      const next = await open({ key: 'another' });
      expect(next.status).toBe('opened');
      if (next.status !== 'opened') throw new Error('Report was not opened');
      expect(relationOf(next.handle)).toBeDefined();
      expect(relationOf(next.handle)?.opener.source).not.toHaveProperty(
        'projectPane',
      );
      expect(relationOf(first.handle)).toEqual(before);
    },
  );

  test('a direct Project pane captures its catalog-issued descriptor and instance for Up', async () => {
    callers.first = caller('instance:list', {}, null, { projectPane: true });
    await mount();
    const outcome = await open({});
    expect(outcome.status).toBe('opened');
    if (outcome.status !== 'opened') throw new Error('Report was not opened');
    expect(relationOf(outcome.handle)?.opener.source).toMatchObject({
      projectPane: { descriptorId: LIST.id, instanceId: 'instance:list' },
    });
  });
  test('a new occurrence is fenced to this Station and records the caller’s scope and generation', async () => {
    callers.first = caller('instance:list', { taskId: 'task-7' });
    await mount();
    const outcome = await open({ title: 'Weekly report' });
    expect(outcome).toMatchObject({ status: 'opened', presentation: 'beside' });
    const handle = (outcome as { handle: string }).handle;
    expect(handle).toMatch(/^plugin-pane:[0-9a-f]{32}$/);
    expect(regions().right.panes).toEqual([handle]);
    expect(readPaneFence(localStorage, handle)).toEqual({
      status: 'fenced',
      stationId: 'station-a',
    });
    expect(readPluginPaneState(localStorage, handle)).toEqual({
      version: 1,
      ...PROJECT,
      pluginId: 'reports',
      generation: callers.first.generation,
      descriptorId: DETAIL.id,
      modeId: 'project',
      key: 'weekly',
      title: 'Weekly report',
      scope: { taskId: 'task-7' },
    });
    expect(relationOf(handle)).toMatchObject({
      stationId: 'station-a',
      generation: callers.first.generation,
      opener: {
        occurrenceId: 'instance:list',
        label: 'Reports',
        source: {
          kind: 'plugin-occurrence',
          projectSlug: 'station',
          layoutSlug: 'reports',
        },
      },
      target: {
        kind: 'plugin',
        pluginId: 'reports',
        descriptorId: DETAIL.id,
        modeId: 'project',
        key: 'weekly',
      },
      kept: false,
    });
    expect(await run(() => host().target())).toBeNull();
  });

  test('the same target focuses, another key replaces the one preview, and a kept pane stays', async () => {
    await mount();
    const first = (await open({ key: 'a' })) as { handle: string };
    expect(await open({ key: 'a' })).toEqual({
      status: 'focused',
      handle: first.handle,
      presentation: 'beside',
    });
    const second = (await open({ key: 'b' })) as {
      status: string;
      handle: string;
    };
    expect(second.status).toBe('replaced');
    expect(regions().right.panes).toEqual([second.handle]);
    // The replaced occurrence is gone with its state and fence.
    expect(readPluginPaneState(localStorage, first.handle)).toBeNull();
    expect(readPaneFence(localStorage, first.handle).status).toBe('none');
    await run(async () => {
      await probe.relations?.keep(second.handle);
    });
    const third = (await open({ key: 'c' })) as {
      status: string;
      handle: string;
    };
    expect(third.status).toBe('opened');
    expect(regions().right.panes).toEqual([second.handle, third.handle]);
  });

  test('a tool opens with the Tools', async () => {
    await mount();
    const outcome = (await open({ descriptorId: TOOL.id })) as {
      status: string;
      handle: string;
      presentation: string;
    };
    expect(outcome).toMatchObject({ status: 'opened', presentation: 'tool' });
    expect(regions().bottom.panes).toContain(outcome.handle);
    expect(regions().right.panes).not.toContain(outcome.handle);
  });

  test.each([
    ['past a bound', { key: 'k'.repeat(257) }, 'invalid-request'],
    ['with a control character', { key: 'a\u0007b' }, 'invalid-request'],
    [
      'naming a field the contract does not define',
      { path: '/etc/passwd' },
      'invalid-request',
    ],
    [
      'for another plugin’s descriptor',
      { descriptorId: FOREIGN.id },
      'unknown-descriptor',
    ],
    [
      'for a built-in pane',
      { descriptorId: 'pane:builtin:workspace-preview:file-preview' },
      'unknown-descriptor',
    ],
    ['for an undeclared mode', { modeId: 'run' }, 'mode-unsatisfiable'],
    [
      'for a mode the caller’s own scope cannot satisfy',
      { modeId: 'task' },
      'mode-unsatisfiable',
    ],
  ])(
    'a request %s is refused and writes nothing',
    async (_name, request, reason) => {
      await mount();
      const before = await settledStorageSnapshot();
      const arrangement = structuredClone(regions());
      expect(await open(request)).toEqual({ status: 'unavailable', reason });
      expect(await settledStorageSnapshot()).toEqual(before);
      expect(regions()).toEqual(arrangement);
    },
  );

  test.each([
    [
      'another Project on screen',
      () => {
        facts.dock = { projectId: 'other-uuid', projectSlug: 'other' };
      },
      { station: 'station-a' } as Authority,
      'context-mismatch',
    ],
    [
      'the plugin updated since the caller was mounted',
      () => {
        facts.catalog = {
          ...PROJECT,
          entries: [entryOf(LIST, '1.1.0'), entryOf(DETAIL, '1.1.0')],
        };
        facts.registryVersion = '1.1.0';
      },
      { station: 'station-a' } as Authority,
      'not-authorized',
    ],
    [
      'the plugin disabled since the caller was mounted',
      () => {
        facts.catalog = { ...PROJECT, entries: [] };
      },
      { station: 'station-a' } as Authority,
      'not-authorized',
    ],
    [
      'an unverified Station',
      () => {},
      'unverified' as Authority,
      'station-unverified',
    ],
  ])(
    'with %s, an open is refused before anything is written',
    async (_name, arrange, authority, reason) => {
      arrange();
      await mount(authority);
      const before = await settledStorageSnapshot();
      expect(await open({})).toEqual({ status: 'unavailable', reason });
      expect(await settledStorageSnapshot()).toEqual(before);
      expect(regions().right.panes).toEqual([]);
    },
  );

  test('a renderer the registry no longer admits is not opened', async () => {
    await mount();
    const before = await settledStorageSnapshot();
    facts.registryVersion = null;
    expect(await open({})).toEqual({
      status: 'unavailable',
      reason: 'not-authorized',
    });
    expect(await settledStorageSnapshot()).toEqual(before);
  });

  // Admission is asked again inside the lock, after any guard answered: a
  // plugin disabled while the covered pane's guard was up opens nothing.
  test('a plugin disabled while a guard is answering is refused inside the lock', async () => {
    await mount();
    act(() => probe.model?.placeSurface('device', 'right'));
    const before = await settledStorageSnapshot();
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('covered pane'),
      (continueNavigation) => {
        facts.registryVersion = null;
        continueNavigation();
      },
      'device',
    );
    try {
      expect(await open({})).toEqual({
        status: 'unavailable',
        reason: 'not-authorized',
      });
    } finally {
      unregister();
    }
    expect(regions().right.panes).toEqual(['device']);
    expect(await settledStorageSnapshot()).toEqual(before);
  });

  test('requests spend one shared budget', async () => {
    await mount();
    const outcomes = [];
    for (let attempt = 0; attempt < 5; attempt += 1)
      outcomes.push(await open({ key: 'same' }));
    expect(outcomes.slice(0, 4).map((outcome) => outcome.status)).toEqual([
      'opened',
      'focused',
      'focused',
      'focused',
    ]);
    expect(outcomes[4]).toEqual({
      status: 'unavailable',
      reason: 'rate-limited',
    });
  });

  test('a close that asks nothing spends nothing; one that would ask a guard spends, and asks nothing when refused', async () => {
    await mount();
    const { handle: kept } = (await open({ key: 'kept' })) as {
      handle: string;
    };
    await run(async () => {
      await probe.relations?.keep(kept);
    });
    const { handle: guarded } = (await open({ key: 'guarded' })) as {
      handle: string;
    };
    await run(async () => {
      await probe.relations?.keep(guarded);
    });
    await open({ key: 'third' });
    await open({ key: 'fourth' });
    expect(await open({ key: 'fifth' })).toEqual({
      status: 'unavailable',
      reason: 'rate-limited',
    });
    const asked = vi.fn();
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('dirty related pane'),
      (continueNavigation) => {
        asked();
        continueNavigation();
      },
      guarded,
    );
    try {
      expect(await run(() => host().close(guarded))).toEqual({
        status: 'unavailable',
        reason: 'rate-limited',
      });
      expect(asked).not.toHaveBeenCalled();
      expect(
        Object.values(regions()).flatMap((region) => region.panes),
      ).toContain(guarded);
    } finally {
      unregister();
    }
    expect(await run(() => host().close(kept))).toEqual({ status: 'closed' });
  });
});

describe('a handle reveals and closes only what its caller opened', () => {
  test('reveal focuses it; another occurrence of the same plugin cannot use it', async () => {
    await mount();
    const { handle } = (await open({})) as { handle: string };
    act(() => probe.model?.placeSurface('device', 'right'));
    expect(regions().right.occupant).toBe('device');
    expect(await run(() => host().reveal(handle))).toEqual({
      status: 'focused',
      presentation: 'beside',
    });
    expect(regions().right.occupant).toBe(handle);
    const other = probe.other as PaneRelatedPanesHost;
    expect(await run(() => other.reveal(handle))).toEqual({
      status: 'unavailable',
      reason: 'unknown-handle',
    });
    expect(await run(() => other.close(handle))).toEqual({
      status: 'unavailable',
      reason: 'unknown-handle',
    });
    expect(await run(() => host().close('file-preview:0'))).toEqual({
      status: 'unavailable',
      reason: 'unknown-handle',
    });
    expect(regions().right.panes).toContain(handle);
  });

  test('close asks the pane’s own guard: Cancel keeps everything, Discard removes it with its state, fence and relation', async () => {
    await mount();
    const { handle } = (await open({})) as { handle: string };
    let answer: 'cancel' | 'continue' = 'cancel';
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('dirty related pane'),
      (continueNavigation, cancel) =>
        answer === 'cancel' ? cancel?.() : continueNavigation(),
      handle,
    );
    try {
      expect(await run(() => host().close(handle))).toEqual({
        status: 'unavailable',
        reason: 'guard-cancelled',
      });
      expect(regions().right.panes).toEqual([handle]);
      expect(readPluginPaneState(localStorage, handle)).not.toBeNull();
      answer = 'continue';
      expect(await run(() => host().close(handle))).toEqual({
        status: 'closed',
      });
    } finally {
      unregister();
    }
    expect(regions().right.panes).toEqual([]);
    expect(readPluginPaneState(localStorage, handle)).toBeNull();
    expect(readPaneFence(localStorage, handle).status).toBe('none');
    await waitFor(() => expect(relationOf(handle)).toBeUndefined());
  });

  test('a related occurrence reads the target it was opened for', async () => {
    callers.first = caller(
      'instance:detail',
      {},
      {
        descriptorId: DETAIL.id,
        modeId: 'project',
        key: 'weekly',
      },
    );
    await mount();
    expect(await run(() => host().target())).toEqual({
      descriptorId: DETAIL.id,
      modeId: 'project',
      key: 'weekly',
    });
  });
});

const PROJECT_B = { projectId: 'project-b-uuid', projectSlug: 'other' };

/**
 * An unsaved-changes guard for `owner` that answers LATER, as a person
 * reading a prompt does: the test holds the answer and gives it.
 */
function deferredGuard(owner: string) {
  const asked = vi.fn();
  let pending: { proceed: () => void; cancel?: () => void } | null = null;
  const unregister = navigationStore.registerNavigationGuard(
    Symbol(`${owner} draft`),
    (proceed, cancel) => {
      asked();
      pending = { proceed, cancel };
    },
    owner,
  );
  const answer = (choice: 'proceed' | 'cancel') =>
    act(() => {
      const current = pending;
      pending = null;
      if (choice === 'proceed') current?.proceed();
      else current?.cancel?.();
    });
  return { asked, answer, unregister };
}

function pluginPaneKeys() {
  return Object.keys({ ...localStorage })
    .filter((key) => key.includes('plugin-pane:'))
    .sort();
}

async function rerenderWith(change: () => void) {
  const previous = probe.host;
  change();
  act(() => probe.rerender?.());
  await waitFor(() => expect(probe.host).not.toBe(previous));
}

describe('a related target is the exact occurrence, never one bound elsewhere', () => {
  test.each([
    [
      'another Project',
      () => {
        facts.catalog = {
          ...PROJECT_B,
          entries: [
            entryOf(LIST, '1.0.0', PROJECT_B),
            entryOf(DETAIL, '1.0.0', PROJECT_B),
          ],
        };
        facts.dock = { ...PROJECT_B };
        callers.first = caller(
          'instance:list',
          { sessionId: 'session-a', runId: 'run-a' },
          null,
          { project: PROJECT_B },
        );
      },
    ],
    [
      'another Session',
      () => {
        callers.first = caller('instance:list', {
          sessionId: 'session-b',
          runId: 'run-a',
        });
      },
    ],
    [
      'another run',
      () => {
        callers.first = caller('instance:list', {
          sessionId: 'session-a',
          runId: 'run-b',
        });
      },
    ],
    [
      'a later installation of the plugin',
      () => {
        facts.catalog = {
          ...PROJECT,
          entries: [entryOf(LIST, '1.1.0'), entryOf(DETAIL, '1.1.0')],
        };
        facts.registryVersion = '1.1.0';
        callers.first = caller(
          'instance:list',
          { sessionId: 'session-a', runId: 'run-a' },
          null,
          { version: '1.1.0' },
        );
      },
    ],
  ])(
    'a kept report is not focused for a caller bound to %s',
    async (_name, rebind) => {
      callers.first = caller('instance:list', {
        sessionId: 'session-a',
        runId: 'run-a',
      });
      await mount();
      const kept = (await open({})) as { handle: string };
      await run(async () => {
        await probe.relations?.keep(kept.handle);
      });
      const record = readPluginPaneState(localStorage, kept.handle);
      await rerenderWith(rebind);
      const outcome = (await open({})) as { status: string; handle: string };
      expect(outcome.status).toBe('opened');
      expect(outcome.handle).not.toBe(kept.handle);
      expect(readPluginPaneState(localStorage, kept.handle)).toEqual(record);
    },
  );
});

describe('a relation names an occurrence; only its own record says what it is', () => {
  test('a kept occurrence whose stored record is bound elsewhere is not focused for the relation’s target', async () => {
    await mount();
    const kept = (await open({})) as { handle: string };
    await run(async () => {
      await probe.relations?.keep(kept.handle);
    });
    // The occurrence's own record now says another Session; the relation
    // still names this caller's exact target.
    const key = `station:plugin-pane-state:v1:${kept.handle}`;
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
    localStorage.setItem(
      key,
      JSON.stringify({ ...stored, scope: { sessionId: 'session-z' } }),
    );
    const outcome = (await open({})) as { status: string; handle: string };
    expect(outcome.status).toBe('opened');
    expect(outcome.handle).not.toBe(kept.handle);
  });
});

describe('a capability acts only for the occurrence and Station it was given to', () => {
  test('one taken on a Station opens nothing once another Station is verified', async () => {
    await mount();
    const stale = host();
    act(() => authoritySwitch.set?.('unverified'));
    act(() => authoritySwitch.set?.({ station: 'station-b' }));
    await waitFor(() => expect(probe.relations?.stationId).toBe('station-b'));
    const before = await settledStorageSnapshot();
    const arrangement = structuredClone(regions());
    expect(
      await run(() =>
        stale.open({ descriptorId: DETAIL.id, modeId: 'project', key: 'w' }),
      ),
    ).toEqual({ status: 'unavailable', reason: 'context-mismatch' });
    expect(await settledStorageSnapshot()).toEqual(before);
    expect(regions()).toEqual(arrangement);
    await waitFor(() => expect(probe.host).not.toBe(stale));
    expect(await open({ key: 'w' })).toMatchObject({ status: 'opened' });
  });

  test('an open whose caller unmounts while a guard is up opens nothing', async () => {
    await mount();
    act(() => probe.model?.placeSurface('device', 'right'));
    const guard = deferredGuard('device');
    try {
      const before = await settledStorageSnapshot();
      const arrangement = structuredClone(regions());
      let opening!: Promise<unknown>;
      act(() => {
        opening = host().open({
          descriptorId: DETAIL.id,
          modeId: 'project',
          key: 'weekly',
        });
      });
      await waitFor(() => expect(guard.asked).toHaveBeenCalledTimes(1));
      act(() => probe.detachFirst?.());
      guard.answer('proceed');
      expect(await run(() => opening)).toEqual({
        status: 'unavailable',
        reason: 'context-mismatch',
      });
      expect(await settledStorageSnapshot()).toEqual(before);
      expect(regions()).toEqual(arrangement);
    } finally {
      guard.unregister();
    }
  });

  test.each([
    ['stays current', true],
    ['ends', false],
  ] as const)(
    'a narrowed capability whose scope %s while a guard is up commits only while it is current',
    async (_name, current) => {
      await mount();
      act(() => probe.model?.placeSurface('device', 'right'));
      const guard = deferredGuard('device');
      try {
        const before = await settledStorageSnapshot();
        let live = true;
        const narrowed = scopeRelatedPanes(host(), () => live);
        let opening!: Promise<{ status: string }>;
        act(() => {
          opening = narrowed.open({
            descriptorId: DETAIL.id,
            modeId: 'project',
            key: 'weekly',
          }) as Promise<{ status: string }>;
        });
        await waitFor(() => expect(guard.asked).toHaveBeenCalledTimes(1));
        live = current;
        guard.answer('proceed');
        const outcome = await run(() => opening);
        if (current) expect(outcome.status).toBe('opened');
        else {
          expect(outcome).toEqual({
            status: 'unavailable',
            reason: 'context-mismatch',
          });
          expect(await settledStorageSnapshot()).toEqual(before);
        }
      } finally {
        guard.unregister();
      }
    },
  );

  test.each([
    [
      'the Station changes',
      () => authoritySwitch.set?.({ station: 'station-b' }),
    ],
    [
      'the plugin is disabled',
      () => {
        facts.catalog = { ...PROJECT, entries: [] };
        probe.rerender?.();
      },
    ],
    [
      'the plugin is updated',
      () => {
        facts.catalog = {
          ...PROJECT,
          entries: [entryOf(LIST, '1.1.0'), entryOf(DETAIL, '1.1.0')],
        };
        facts.registryVersion = '1.1.0';
        probe.rerender?.();
      },
    ],
    ['its caller unmounts', () => probe.detachFirst?.()],
    [
      'more unsaved work is registered for it',
      () => {
        navigationStore.registerNavigationGuard(
          Symbol('more unsaved work'),
          (proceed) => proceed(),
          closingHandle ?? '',
        );
      },
    ],
  ])(
    'a close whose guard answers after %s removes nothing',
    async (_name, change) => {
      await mount();
      const { handle } = (await open({})) as { handle: string };
      closingHandle = handle;
      const guard = deferredGuard(handle);
      try {
        const before = await settledStorageSnapshot();
        const arrangement = structuredClone(regions());
        const closer = host();
        let closing!: Promise<unknown>;
        act(() => {
          closing = closer.close(handle);
        });
        await waitFor(() => expect(guard.asked).toHaveBeenCalledTimes(1));
        act(() => change());
        guard.answer('proceed');
        expect(await run(() => closing)).toMatchObject({
          status: 'unavailable',
        });
        expect(await settledStorageSnapshot()).toEqual(before);
        expect(regions()).toEqual(arrangement);
      } finally {
        guard.unregister();
        closingHandle = null;
      }
    },
  );
});

let closingHandle: string | null = null;

describe('what a guard was asked about is what the open commits over', () => {
  test.each(['renamed Project', 'foreign fence', 'unreadable fence'])(
    'an old kept opener is not attested through %s',
    async (change) => {
      await mount();
      const opened = await open({});
      if (opened.status !== 'opened') throw new Error('Report was not opened');
      await run(async () => {
        await probe.relations?.keep(opened.handle);
      });
      const relation = relationOf(opened.handle);
      await rerenderWith(() => {
        const project = {
          ...PROJECT,
          projectSlug:
            change === 'renamed Project' ? 'renamed' : PROJECT.projectSlug,
        };
        callers.first = caller('instance:list', {}, null, {
          project,
          projectPane: true,
        });
        facts.catalog = { ...facts.catalog, ...project };
        facts.dock = project;
      });
      if (change !== 'renamed Project')
        localStorage.setItem(
          `station:pane-fence:v1:${encodeURIComponent(opened.handle)}`,
          change === 'foreign fence'
            ? JSON.stringify({ version: 1, stationId: 'station-b' })
            : 'unreadable',
        );
      expect(await open({})).toMatchObject({
        status: 'focused',
        handle: opened.handle,
      });
      expect(relationOf(opened.handle)).toEqual(relation);
    },
  );

  test.each(['another occurrence', 'another layout', 'already attested'])(
    'reopening kept work from %s does not rewrite its opener',
    async (change) => {
      if (change === 'already attested')
        callers.first = caller('instance:list', {}, null, {
          projectPane: true,
        });
      await mount();
      const opened = await open({});
      if (opened.status !== 'opened') throw new Error('Report was not opened');
      await run(async () => {
        await probe.relations?.keep(opened.handle);
      });
      const before = relationOf(opened.handle);
      await rerenderWith(() => {
        callers.first = {
          ...caller(
            change === 'another occurrence'
              ? 'instance:elsewhere'
              : 'instance:list',
            {},
            null,
            { projectPane: true },
          ),
          ...(change === 'another layout' ? { layoutSlug: 'elsewhere' } : {}),
          label: 'Renamed Reports',
        };
      });
      expect(await open({})).toMatchObject({
        status: 'focused',
        handle: opened.handle,
      });
      expect(relationOf(opened.handle)).toEqual(before);
    },
  );

  test.each([
    ['Cancel', 'guard-cancelled'],
    ['unverified Station', 'context-mismatch'],
    ['another Station', 'context-mismatch'],
    ['changed source', 'superseded'],
    ['new guard', 'superseded'],
    ['contended lock', 'contended'],
  ])(
    'legacy focus after %s neither enriches nor reveals',
    async (change, reason) => {
      await mount();
      const opened = await open({});
      if (opened.status !== 'opened') throw new Error('Report was not opened');
      await run(async () => {
        await probe.relations?.keep(opened.handle);
      });
      await rerenderWith(() => {
        callers.first = caller('instance:list', {}, null, {
          projectPane: true,
        });
      });
      act(() => probe.model?.placeSurface('device', 'right'));
      const first = deferredGuard('device');
      let second: ReturnType<typeof deferredGuard> | undefined;
      let release: (() => void) | undefined;
      try {
        let pending!: ReturnType<PaneRelatedPanesHost['open']>;
        act(() => {
          pending = host().open({
            descriptorId: DETAIL.id,
            modeId: 'project',
            key: 'weekly',
          });
        });
        await waitFor(() => expect(first.asked).toHaveBeenCalledTimes(1));
        if (change === 'unverified Station')
          act(() => authoritySwitch.set?.('unverified'));
        if (change === 'another Station')
          act(() => authoritySwitch.set?.({ station: 'station-b' }));
        if (change === 'changed source') {
          await run(async () => {
            await probe.relations?.transact((tx) => {
              if (
                !tx.write({
                  ...tx.record,
                  entries: tx.record.entries.map((entry) =>
                    entry.instanceId === opened.handle
                      ? {
                          ...entry,
                          opener: {
                            ...entry.opener,
                            source: {
                              kind: 'plugin-occurrence',
                              projectSlug: PROJECT.projectSlug,
                              layoutSlug: 'changed',
                            },
                          },
                        }
                      : entry,
                  ),
                })
              )
                return { ok: false, reason: 'storage' };
              return { ok: true, value: undefined };
            });
          });
        }
        if (change === 'new guard') second = deferredGuard('device');
        if (change === 'contended lock')
          release = installFakeLocks().holdExternally();
        const before = await settledStorageSnapshot();
        const arrangement = structuredClone(regions());
        first.answer(change === 'Cancel' ? 'cancel' : 'proceed');
        expect(await run(() => pending)).toEqual({
          status: 'unavailable',
          reason,
        });
        expect(await settledStorageSnapshot()).toEqual(before);
        expect(regions()).toEqual(arrangement);
        expect(relationOf(opened.handle)?.opener.source).not.toHaveProperty(
          'projectPane',
        );
        if (second) expect(second.asked).not.toHaveBeenCalled();
      } finally {
        first.unregister();
        second?.unregister();
        release?.();
      }
    },
  );

  async function keptReportUnderDevice() {
    await mount();
    const { handle } = (await open({ key: 'weekly' })) as { handle: string };
    await run(async () => {
      await probe.relations?.keep(handle);
    });
    act(() => probe.model?.placeSurface('device', 'right'));
    expect(regions().right.occupant).toBe('device');
    return handle;
  }

  const requests: Array<
    [string, (kept: string) => Promise<{ status: string; reason?: string }>]
  > = [
    [
      'a new report',
      () =>
        host().open({
          descriptorId: DETAIL.id,
          modeId: 'project',
          key: 'monthly',
        }) as Promise<{ status: string; reason?: string }>,
    ],
    [
      'the kept report again',
      () =>
        host().open({
          descriptorId: DETAIL.id,
          modeId: 'project',
          key: 'weekly',
        }) as Promise<{ status: string; reason?: string }>,
    ],
    [
      'a reveal of the kept report',
      (kept) =>
        host().reveal(kept) as Promise<{ status: string; reason?: string }>,
    ],
  ];

  test.each(requests)(
    'opening %s over a guard that moves other unsaved work in before it answers opens nothing',
    async (_name, request) => {
      const kept = await keptReportUnderDevice();
      const agentsDirty = vi.fn();
      const unregisterAgents = navigationStore.registerNavigationGuard(
        Symbol('agents draft'),
        (_proceed, cancel) => {
          agentsDirty();
          cancel?.();
        },
        'workspace-agents',
      );
      const unregister = navigationStore.registerNavigationGuard(
        Symbol('activity draft'),
        (proceed) => {
          // Before answering, in the same event and before any render:
          // another pane with unsaved work takes the region's front.
          probe.model?.placeSurface('workspace-agents', 'right');
          proceed();
        },
        'device',
      );
      try {
        const relations = localStorage.getItem(PANE_RELATIONS_STORAGE_KEY);
        const plugin = pluginPaneKeys();
        expect(await run(() => request(kept))).toMatchObject({
          status: 'unavailable',
        });
        expect(agentsDirty).not.toHaveBeenCalled();
        expect(regions().right.occupant).toBe('workspace-agents');
        expect(localStorage.getItem(PANE_RELATIONS_STORAGE_KEY)).toBe(
          relations,
        );
        expect(pluginPaneKeys()).toEqual(plugin);
      } finally {
        unregister();
        unregisterAgents();
      }
    },
  );

  test.each(requests)(
    'opening %s while more unsaved work is registered for the asked pane opens nothing',
    async (_name, request) => {
      const kept = await keptReportUnderDevice();
      const first = deferredGuard('device');
      let second: ReturnType<typeof deferredGuard> | null = null;
      try {
        const before = await settledStorageSnapshot();
        const arrangement = structuredClone(regions());
        let pending!: Promise<{ status: string; reason?: string }>;
        act(() => {
          pending = request(kept);
        });
        await waitFor(() => expect(first.asked).toHaveBeenCalledTimes(1));
        second = deferredGuard('device');
        first.answer('proceed');
        expect(await run(() => pending)).toMatchObject({
          status: 'unavailable',
        });
        expect(second.asked).not.toHaveBeenCalled();
        expect(await settledStorageSnapshot()).toEqual(before);
        expect(regions()).toEqual(arrangement);
      } finally {
        first.unregister();
        second?.unregister();
      }
    },
  );
});

describe('an installation enabled again or reinstalled is a new generation', () => {
  const installed = (lifecycle: string) => {
    facts.catalog = {
      ...PROJECT,
      entries: [
        entryOf(LIST, '1.0.0', PROJECT, lifecycle),
        entryOf(DETAIL, '1.0.0', PROJECT, lifecycle),
      ],
    };
  };

  test.each([
    ['disabled and enabled again', 'incarnation-1:r2'],
    ['reinstalled at the same version', 'incarnation-2:r0'],
  ])(
    'after the plugin is %s, the earlier caller opens nothing and its kept report is not the new one’s',
    async (_name, next) => {
      installed('incarnation-1:r0');
      callers.first = caller('instance:list', {}, null, {
        lifecycle: 'incarnation-1:r0',
      });
      await mount();
      const kept = (await open({})) as { handle: string };
      await run(async () => {
        await probe.relations?.keep(kept.handle);
      });
      installed(next);
      act(() => probe.rerender?.());
      const before = await settledStorageSnapshot();
      expect(await open({ key: 'monthly' })).toEqual({
        status: 'unavailable',
        reason: 'not-authorized',
      });
      expect(await settledStorageSnapshot()).toEqual(before);
      await rerenderWith(() => {
        callers.first = caller('instance:list', {}, null, { lifecycle: next });
      });
      const outcome = (await open({})) as { status: string; handle: string };
      expect(outcome.status).toBe('opened');
      expect(outcome.handle).not.toBe(kept.handle);
    },
  );
});

function stubPhone() {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: 390,
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === MOBILE_MEDIA_QUERY || query === '(pointer: coarse)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

describe('on a phone, what an open folds over is what it asks', () => {
  test.each(['cancel', 'proceed'] as const)(
    'a first related pane over Chat asks the guarded pane Chat’s region shows, once, and %s',
    async (answer) => {
      stubPhone();
      await mount();
      act(() => probe.model?.placeSurface('chat', 'bottom'));
      act(() => probe.model?.placeSurface('workspace-agents', 'bottom'));
      expect(regions().bottom.occupant).toBe('workspace-agents');
      expect(probe.model?.phoneLayer).toBeNull();
      const asked = vi.fn();
      const unregister = navigationStore.registerNavigationGuard(
        Symbol('agents draft'),
        (proceed, cancel) => {
          asked();
          if (answer === 'cancel') cancel?.();
          else proceed();
        },
        'workspace-agents',
      );
      try {
        const before = await settledStorageSnapshot();
        const arrangement = structuredClone(regions());
        const outcome = await open({});
        expect(asked).toHaveBeenCalledTimes(1);
        if (answer === 'cancel') {
          expect(outcome).toEqual({
            status: 'unavailable',
            reason: 'guard-cancelled',
          });
          expect(await settledStorageSnapshot()).toEqual(before);
          expect(regions()).toEqual(arrangement);
        } else
          expect(outcome).toMatchObject({
            status: 'opened',
            presentation: 'child',
          });
      } finally {
        unregister();
      }
    },
  );
});

describe('a close or replacement whose storage fails never unfences what remains', () => {
  const stateKey = (handle: string) => `station:plugin-pane-state:v1:${handle}`;
  function failRemoving(key: string) {
    const original = Storage.prototype.removeItem;
    return vi
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(function (this: Storage, name: string) {
        if (name === key) throw new Error('storage refused');
        return original.call(this, name);
      });
  }

  test('a closed pane whose record cannot be removed keeps it fenced to its Station', async () => {
    await mount();
    const { handle } = (await open({})) as { handle: string };
    failRemoving(stateKey(handle));
    expect(await run(() => host().close(handle))).toEqual({ status: 'closed' });
    expect(
      Object.values(regions()).flatMap((region) => region.panes),
    ).not.toContain(handle);
    expect(readPluginPaneState(localStorage, handle)).not.toBeNull();
    expect(readPaneFence(localStorage, handle)).toEqual({
      status: 'fenced',
      stationId: 'station-a',
    });
  });

  test('a close whose relation record cannot be written removes nothing', async () => {
    await mount();
    const { handle } = (await open({})) as { handle: string };
    const before = await settledStorageSnapshot();
    const arrangement = structuredClone(regions());
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      name: string,
      value: string,
    ) {
      if (name === PANE_RELATIONS_STORAGE_KEY)
        throw new Error('storage refused');
      return original.call(this, name, value);
    });
    expect(await run(() => host().close(handle))).toMatchObject({
      status: 'unavailable',
    });
    vi.restoreAllMocks();
    expect(regions()).toEqual(arrangement);
    expect(await settledStorageSnapshot()).toEqual(before);
  });

  test('a replaced preview whose record cannot be removed keeps it fenced to its Station', async () => {
    await mount();
    const first = (await open({ key: 'a' })) as { handle: string };
    failRemoving(stateKey(first.handle));
    expect(await open({ key: 'b' })).toMatchObject({ status: 'replaced' });
    expect(regions().right.panes).not.toContain(first.handle);
    expect(readPluginPaneState(localStorage, first.handle)).not.toBeNull();
    expect(readPaneFence(localStorage, first.handle)).toEqual({
      status: 'fenced',
      stationId: 'station-a',
    });
  });
});

describe('a plugin whose lifecycle history the Station cannot vouch for', () => {
  const installed = (lifecycle: string | null) => {
    facts.catalog = {
      ...PROJECT,
      entries: [
        entryOf(LIST, '1.0.0', PROJECT, lifecycle),
        entryOf(DETAIL, '1.0.0', PROJECT, lifecycle),
      ],
    };
  };

  test('gives its panes no related-pane capability', () => {
    const instance = parseWorkspacePaneInstance({
      version: '1.0',
      descriptorId: LIST.id,
      instanceId: 'instance:list',
      stateKey: 'instance:list',
      boundContext: {
        projectId: PROJECT.projectId,
        contribution: contribution('1.0.0', null),
      },
    }) as WorkspacePaneInstance;
    expect(instance.boundContext?.contribution?.lifecycleGeneration).toBeNull();
    expect(
      relatedPaneCaller({
        occurrenceId: 'instance:list',
        instance,
        ...PROJECT,
        layoutSlug: 'reports',
        label: 'Reports',
      }),
    ).toBeNull();
  });

  // Treating `null` as "no lifecycle generation issued" would make it the
  // plain installation tuple again, which a caller or an occurrence from
  // such a host already carries.
  test('admits nothing for a caller whose generation names no lifecycle', async () => {
    installed(null);
    callers.first = caller('instance:list');
    await mount();
    const before = await settledStorageSnapshot();
    expect(await open({})).toEqual({
      status: 'unavailable',
      reason: 'not-authorized',
    });
    expect(await settledStorageSnapshot()).toEqual(before);
  });

  test('admits nothing for a caller mounted before its history was lost', async () => {
    installed('incarnation-1:aaaa.r0');
    callers.first = caller('instance:list', {}, null, {
      lifecycle: 'incarnation-1:aaaa.r0',
    });
    await mount();
    installed(null);
    act(() => probe.rerender?.());
    const before = await settledStorageSnapshot();
    expect(await open({})).toEqual({
      status: 'unavailable',
      reason: 'not-authorized',
    });
    expect(await settledStorageSnapshot()).toEqual(before);
  });
});

describe('a plugin opens a terminal through the closed built-in target', () => {
  const RUNNING = '3b241101-e2bb-4255-8caf-4136c566a962';
  const openTerminal = (request: Record<string, unknown>) =>
    run(() =>
      host().open({ kind: 'terminal', ...request } as Parameters<
        PaneRelatedPanesHost['open']
      >[0]),
    );
  /** The same request through the frame transport, answered by the same host. */
  let frameRequests = 0;
  async function openTerminalInFrame(request: Record<string, unknown>) {
    const id = `terminal-${++frameRequests}`;
    await act(async () => {
      probe.frame?.receive({
        method: 'pane-host/related-open',
        params: { id, request: { kind: 'terminal', ...request } },
      });
    });
    let answer: unknown;
    await waitFor(() => {
      answer = probe.framePosted.find(
        (message) =>
          message.method === 'pane-host/related-result' &&
          (message.params as { id?: string }).id === id,
      );
      expect(answer).toBeDefined();
    });
    return (answer as { params: { data: unknown } }).params.data;
  }
  function terminalPanes() {
    return [...regions().right.panes, ...regions().bottom.panes].filter((id) =>
      id.startsWith('terminal-pane:'),
    );
  }

  test('a new shell on the Project binding opens with the Tools, as a server-resolved shell', async () => {
    await mount();
    const outcome = await openTerminal({ binding: 'project', new: {} });
    expect(outcome).toMatchObject({ status: 'opened', presentation: 'tool' });
    if (outcome.status !== 'opened') throw new Error('terminal not opened');
    expect(regions().bottom.panes).toContain(outcome.handle);
    expect(terminalFacts.started).toEqual([
      {
        scope: { projectId: PROJECT.projectId, bindingKey: 'project' },
        launch: { kind: 'shell' },
      },
    ]);
    expect(readTerminalPaneState(localStorage, outcome.handle)).toEqual({
      version: 1,
      ...PROJECT,
      binding: 'project',
      terminalId: terminalFacts.nextId,
    });
    expect(relationOf(outcome.handle)?.target).toEqual({
      kind: 'terminal',
      projectId: PROJECT.projectId,
      binding: 'project',
      terminalId: terminalFacts.nextId,
    });
    expect(readPaneFence(localStorage, outcome.handle)).toEqual({
      status: 'fenced',
      stationId: 'station-a',
    });
  });

  test('an existing session in the captured Project opens, and opening it again focuses it', async () => {
    terminalFacts.running.add(`${PROJECT.projectId}|project|${RUNNING}`);
    await mount();
    const first = await openTerminal({
      binding: 'project',
      terminalId: RUNNING,
    });
    if (first.status !== 'opened') throw new Error('terminal not opened');
    expect(
      await openTerminal({ binding: 'project', terminalId: RUNNING }),
    ).toEqual({
      status: 'focused',
      handle: first.handle,
      presentation: 'tool',
    });
    expect(terminalFacts.started).toEqual([]);
    expect(terminalPanes()).toEqual([first.handle]);
  });

  test('without terminal:operate an existing session still opens, to watch', async () => {
    terminalFacts.authority = 'observe';
    terminalFacts.running.add(`${PROJECT.projectId}|project|${RUNNING}`);
    await mount();
    expect(
      await openTerminal({ binding: 'project', terminalId: RUNNING }),
    ).toMatchObject({ status: 'opened' });
  });

  test('without terminal:operate a new shell is refused and nothing starts', async () => {
    terminalFacts.authority = 'observe';
    await mount();
    expect(await openTerminal({ binding: 'project', new: {} })).toEqual({
      status: 'unavailable',
      reason: 'not-authorized',
    });
    expect(terminalFacts.started).toEqual([]);
    expect(terminalPanes()).toEqual([]);
  });

  test('with no terminal grant at all even watching is refused', async () => {
    terminalFacts.authority = null;
    terminalFacts.running.add(`${PROJECT.projectId}|project|${RUNNING}`);
    await mount();
    expect(
      await openTerminal({ binding: 'project', terminalId: RUNNING }),
    ).toEqual({ status: 'unavailable', reason: 'not-authorized' });
    expect(terminalPanes()).toEqual([]);
  });

  test('a thread of another Project is a context mismatch, and starts nothing', async () => {
    terminalFacts.threads = { 'thread-elsewhere': 'other-project' };
    await mount();
    expect(
      await openTerminal({ binding: 'thread:thread-elsewhere', new: {} }),
    ).toEqual({ status: 'unavailable', reason: 'context-mismatch' });
    expect(terminalFacts.started).toEqual([]);
    expect(terminalPanes()).toEqual([]);
  });

  test('a thread of the captured Project opens a shell bound to that thread', async () => {
    terminalFacts.threads = { 'thread-here': PROJECT.projectSlug };
    await mount();
    const outcome = await openTerminal({
      binding: 'thread:thread-here',
      new: {},
    });
    if (outcome.status !== 'opened') throw new Error('terminal not opened');
    expect(readTerminalPaneState(localStorage, outcome.handle)?.binding).toBe(
      'thread:thread-here',
    );
  });

  test('a session that is not running in the captured Project and binding is a context mismatch', async () => {
    terminalFacts.running.add(`other-project-uuid|project|${RUNNING}`);
    terminalFacts.running.add(`${PROJECT.projectId}|thread:t1|${RUNNING}`);
    await mount();
    expect(
      await openTerminal({ binding: 'project', terminalId: RUNNING }),
    ).toEqual({ status: 'unavailable', reason: 'context-mismatch' });
    expect(terminalPanes()).toEqual([]);
  });

  test('with another Project on screen a terminal open is a context mismatch', async () => {
    facts.dock = { projectId: 'other-uuid', projectSlug: 'other' };
    await mount();
    expect(await openTerminal({ binding: 'project', new: {} })).toEqual({
      status: 'unavailable',
      reason: 'context-mismatch',
    });
    expect(terminalFacts.started).toEqual([]);
  });

  test('a profile the server does not resolve for related opens is unsupported', async () => {
    await mount();
    expect(
      await openTerminal({ binding: 'project', new: { profile: 'zsh' } }),
    ).toEqual({ status: 'unavailable', reason: 'unsupported' });
    expect(terminalFacts.started).toEqual([]);
  });

  test.each([
    { binding: 'project', new: {}, cwd: '/' },
    { binding: 'project', new: { cwd: '/etc' } },
    { binding: 'project', new: { profile: 'shell', file: '/bin/sh' } },
    { binding: '/tmp', new: {} },
  ])('a request carrying a path or program is invalid: %j', async (request) => {
    await mount();
    expect(await openTerminal(request)).toEqual({
      status: 'unavailable',
      reason: 'invalid-request',
    });
    expect(terminalFacts.started).toEqual([]);
  });

  test('the frame transport decodes through the same host', async () => {
    await mount();
    expect(
      await openTerminalInFrame({ binding: 'project', new: {}, cwd: '/' }),
    ).toEqual({ status: 'unavailable', reason: 'invalid-request' });
    expect(terminalFacts.started).toEqual([]);
    const opened = (await openTerminalInFrame({
      binding: 'project',
      new: {},
    })) as { status: string; handle: string };
    expect(opened).toMatchObject({ status: 'opened', presentation: 'tool' });
    expect(readTerminalPaneState(localStorage, opened.handle)?.terminalId).toBe(
      terminalFacts.nextId,
    );
  });

  test('reveal and close act on the terminal handle this caller opened, and on no other', async () => {
    await mount();
    const outcome = await openTerminal({ binding: 'project', new: {} });
    if (outcome.status !== 'opened') throw new Error('terminal not opened');
    const other = probe.other;
    if (!other) throw new Error('no second caller');
    expect(await run(() => other.reveal(outcome.handle))).toEqual({
      status: 'unavailable',
      reason: 'unknown-handle',
    });
    expect(await run(() => host().reveal(outcome.handle))).toEqual({
      status: 'focused',
      presentation: 'tool',
    });
    expect(await run(() => host().close(outcome.handle))).toEqual({
      status: 'closed',
    });
    expect(terminalPanes()).toEqual([]);
    expect(readTerminalPaneState(localStorage, outcome.handle)).toBeNull();
  });
});
