/** @vitest-environment jsdom */
import type { PluginRegistryTrust } from '@kontourai/station-contracts/registry-trust';
import type { PaneRelatedPanesHost } from '@kontourai/station-contracts/workspace-pane-host-contract';
import { SDKProvider, useRelatedPanes } from '@kontourai/station-sdk';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode, useEffect, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { pluginRegistry } from '../../../core/PluginRegistry';
import { TaskApps } from '../TaskApps';

const scope = {
  projectId: 'project-one',
  projectSlug: 'one',
  taskId: 'task-a',
};
const provenance = { origin: 'plugin', pluginId: 'field-notes' };
const descriptor = {
  version: '1.0',
  name: 'Review',
  id: 'field-observations',
  rendererId: 'observations',
  renderer: { kind: 'plugin-component', name: 'notes' },
  placement: { supportedRegions: ['primary'] },
  modes: [
    { id: 'list', contextRequirement: { project: true } },
    { id: 'observations', contextRequirement: { project: true, task: true } },
  ],
  provenance,
  lifecycle: { stage: 'preview' },
};
function installation(registryTrust: PluginRegistryTrust = { state: 'none' }) {
  return {
    name: 'field-notes',
    version: '1.0.0',
    displayName: 'Builder Kit',
    hasBundle: true,
    installationGeneration: 'installed',
    installationReadiness: { state: 'ready' },
    permissions: { missing: [] as string[] },
    registryTrust,
    workspacePanes: [descriptor],
  };
}
function snapshot() {
  const instance = {
    version: '1.0',
    descriptorId: descriptor.id,
    instanceId: 'instance:notes',
    stateKey: 'state:notes',
    boundContext: {
      projectId: scope.projectId,
      contribution: {
        id: 'plugin:field-notes:pane',
        version: '1.0.0',
        sourceIdentity: {
          kind: 'local',
          id: 'field-notes',
          source: 'plugins/field-notes',
        },
        provenance,
        lifecycleGeneration: 'incarnation-1',
      },
    },
  };
  const input = {
    context: { project: 'present', task: 'missing' },
    installation: 'ready',
    rollout: 'available',
    distribution: 'enabled',
    permission: 'granted',
    pluginVisibility: 'visible',
  };
  return {
    projectId: scope.projectId,
    projectSlug: scope.projectSlug,
    descriptors: [descriptor],
    instances: [instance],
    availability: [
      { descriptorId: descriptor.id, instanceId: instance.instanceId, input },
    ],
  };
}
let catalog = snapshot();
let inventory = [installation()];
let failed = false;
let fetched = true;
let stationId = 'station';

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  usePluginsQuery: () => ({
    data: inventory,
    isError: failed,
    isFetchedAfterMount: fetched,
  }),
}));
vi.mock('@kontourai/station-sdk/workspace-pane', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/workspace-pane')>()),
  useProjectWorkspacePanesQuery: () => ({
    data: catalog,
    isFetchedAfterMount: fetched,
  }),
}));
vi.mock(
  '../../../workspace-panes/workspacePaneAvailabilityAdapters',
  async (original) => ({
    ...(await original<
      typeof import('../../../workspace-panes/workspacePaneAvailabilityAdapters')
    >()),
    useWorkspacePaneAvailabilityFacts: () => ({}),
  }),
);
vi.mock('../../../contexts/PaneRelationsContext', () => ({
  usePaneRelations: () => ({ stationId }),
}));
vi.mock('../../../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => ({}),
}));
vi.mock('../../../workspace-panes/useDockProject', () => ({
  useDockProject: () => scope,
}));
vi.mock('../../../workspace-panes/relatedTerminalSessions', () => ({
  useRelatedTerminalSessions: () => ({ authority: null }),
}));
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => ({}),
  useConfigSettled: () => true,
}));
vi.mock('../../../core/SDKAdapter', () => ({
  SDKAdapter: ({
    children,
    relatedPanes,
  }: {
    children: ReactNode;
    relatedPanes: PaneRelatedPanesHost;
  }) => (
    <SDKProvider value={{ apiBase: '', contexts: {}, hooks: {}, relatedPanes }}>
      {children}
    </SDKProvider>
  ),
}));

function Review() {
  const related = useRelatedPanes();
  const [text, setText] = useState('Opening');
  useEffect(() => {
    void related
      .target()
      .then((target) => setText(`${target?.modeId} for ${target?.key}`));
  }, [related]);
  return <article>{text}</article>;
}

const owner = {
  pluginId: 'field-notes',
  version: '1.0.0',
  source: 'plugins/field-notes',
  generation: 0,
};
beforeEach(() => {
  catalog = snapshot();
  inventory = [installation()];
  failed = false;
  fetched = true;
  stationId = 'station';
  pluginRegistry.layouts.set('notes', { component: Review, owner });
  pluginRegistry.pluginMeta.set('field-notes', installation());
});
afterEach(() => {
  cleanup();
  pluginRegistry.layouts.delete('notes');
  pluginRegistry.pluginMeta.delete('field-notes');
});

function openReview() {
  fireEvent.click(screen.getByRole('button', { name: /Review.*field-notes/ }));
}

test('an independently named pane receives only the selected Task target on demand', async () => {
  const view = render(<TaskApps {...scope} />);
  expect(screen.getByText(/Unverified publisher/)).toBeTruthy();
  expect(screen.queryByText(/Builder Kit/)).toBeNull();
  expect(screen.queryByRole('article')).toBeNull();
  openReview();
  expect(await screen.findByText('observations for task-a')).toBeTruthy();
  view.rerender(<TaskApps {...scope} taskId="task-b" />);
  expect(screen.queryByRole('article')).toBeNull();
  openReview();
  expect(await screen.findByText('observations for task-b')).toBeTruthy();
  openReview();
  expect(screen.queryByRole('article')).toBeNull();
});

test('a signer comes from the installation receipt even if the pane uses a product label', () => {
  const digest = `sha256:${'1'.repeat(64)}`;
  inventory = [
    installation({
      state: 'verified',
      revision: digest,
      receipt: {
        version: 1,
        policyScope: 'station',
        policyEpoch: '1',
        policyFingerprint: digest,
        registryKeyDigest: digest,
        registryId: 'notes',
        claimDigest: digest,
        packageDigest: digest,
        signer: { keyId: 'field-team', spkiFingerprint: digest },
      },
    }),
  ];
  catalog.descriptors = [{ ...descriptor, name: 'Deliver' }];
  inventory[0].workspacePanes = catalog.descriptors;
  render(<TaskApps {...scope} />);
  expect(
    screen.getByRole('button', {
      name: /Deliver.*field-notes.*Signing key field-team/,
    }),
  ).toBeTruthy();
  expect(screen.queryByText(/Builder Kit/)).toBeNull();
});

test('waits for current authority and closes on a Station switch', async () => {
  fetched = false;
  const view = render(<TaskApps {...scope} />);
  expect(screen.queryByRole('button')).toBeNull();
  fetched = true;
  view.rerender(<TaskApps {...scope} />);
  openReview();
  expect(await screen.findByText('observations for task-a')).toBeTruthy();
  stationId = 'another';
  view.rerender(<TaskApps {...scope} />);
  expect(screen.queryByRole('article')).toBeNull();
});

test.each([
  [
    'unreadable receipt',
    () => {
      inventory = [installation({ state: 'unavailable' })];
    },
  ],
  [
    'stale declaration',
    () => {
      inventory[0].workspacePanes = [
        { ...descriptor, name: 'New observations' },
      ];
    },
  ],
  [
    'version change',
    () => {
      inventory[0].version = '2.0.0';
    },
  ],
  [
    'disabled browser code',
    () => {
      Object.assign(inventory[0], { browserDisabled: true });
    },
  ],
  [
    'removal',
    () => {
      inventory = [];
    },
  ],
  [
    'refused catalog access',
    () => {
      catalog.availability[0].input.pluginVisibility = 'hidden';
    },
  ],
  [
    'distribution disabled',
    () => {
      catalog.availability[0].input.distribution = 'disabled';
    },
  ],
  [
    'permission required',
    () => {
      catalog.availability[0].input.permission = 'required';
    },
  ],
  [
    'withdrawn grant',
    () => {
      inventory[0].permissions.missing.push('files.read');
    },
  ],
  [
    'failed refresh with cached data',
    () => {
      failed = true;
    },
  ],
  [
    'another Project',
    () => {
      catalog.instances[0].boundContext.projectId = 'other';
    },
  ],
  [
    'incompatible mode',
    () => {
      catalog.descriptors = [{ ...descriptor, modes: [descriptor.modes[0]] }];
    },
  ],
  [
    'colliding renderer',
    () => {
      pluginRegistry.layouts.set('notes', {
        component: Review,
        owner: { ...owner, pluginId: 'other' },
      });
    },
  ],
  [
    'replacement bundle',
    () => {
      inventory[0].installationGeneration = 'replacement';
    },
  ],
] as const)(
  'withdraws the selected pane on %s and requires a new choice',
  async (_, withdraw) => {
    const view = render(<TaskApps {...scope} />);
    openReview();
    expect(await screen.findByText('observations for task-a')).toBeTruthy();
    withdraw();
    view.rerender(<TaskApps {...scope} />);
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    failed = false;
    catalog = snapshot();
    inventory = [installation()];
    pluginRegistry.layouts.set('notes', { component: Review, owner });
    view.rerender(<TaskApps {...scope} />);
    expect(
      screen
        .getByRole('button', { name: /Review/ })
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(screen.queryByRole('article')).toBeNull();
  },
);

let broken = false;
function Broken() {
  if (broken) throw new Error('Report unavailable');
  return <Review />;
}

test('a broken renderer stays inside its pane and can be retried', async () => {
  broken = true;
  pluginRegistry.layouts.set('notes', { component: Broken, owner });
  render(<TaskApps {...scope} />);
  openReview();
  expect(screen.getByText('Review couldn’t open')).toBeTruthy();
  broken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('observations for task-a')).toBeTruthy();
});
