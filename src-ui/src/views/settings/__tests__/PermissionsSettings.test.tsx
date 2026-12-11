// @vitest-environment jsdom

import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import { ADAPTER_TOOL_RULE_SUPPORT } from '@kontourai/station-contracts/tool-rule-support';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Suspense } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ApprovalModeChip } from '../../../components/badges/ApprovalModeChip';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { PermissionsSettings } from '../PermissionsSettings';

const fixture = vi.hoisted(() => ({
  preview: true,
  projectRefetch: vi.fn(),
  projectError: false,
  projectRead: vi.fn(),
  change: vi.fn(),
  agents: [
    {
      slug: 'one',
      name: 'One',
      execution: { agentConnectionId: 'adapter-a' },
      toolsConfig: {
        autoApprove: ['Read', 'Read*', 'mcp/github/read', 'station-control_*'],
      },
    },
    {
      slug: 'two',
      name: 'Two',
      execution: { agentConnectionId: 'adapter-b' },
      toolsConfig: {
        autoApprove: ['Search', 'mcp/github/read', 'station-control_*'],
      },
    },
  ],
  engines: [
    { id: 'codex', type: 'codex', name: 'Codex', config: {} },
    { id: 'adapter-a', type: 'claude', config: {} },
    { id: 'adapter-b', type: 'acp', config: {} },
  ],
}));

vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useAgentsQuery: () => ({ data: fixture.agents }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useEngineConnectionsQuery: () => ({ data: fixture.engines }),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'permissions-preview', enabled: fixture.preview }],
  }),
  usePairedDevicesQuery: () => ({ data: [] }),
}));

vi.mock('../../../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('../../../contexts/ProjectsContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/ProjectsContext')>()),
  useScopedProjectChatDefaultsQuery: (slug?: string) => {
    if (slug) fixture.projectRead(slug);
    return {
      data:
        slug === 'demo' && !fixture.projectError
          ? {
              approvalMode: {
                resolved: { approvalMode: 'auto', source: 'fixed' },
              },
            }
          : undefined,
      isPending: false,
      refetch: fixture.projectRefetch,
    };
  },
}));

const projects: ProjectMetadata[] = [
  {
    id: 'project-demo',
    slug: 'demo',
    name: 'Demo',
    hasWorkingDirectory: true,
    hasKnowledge: false,
    layoutCount: 0,
    defaultApprovalMode: 'auto',
  },
];

async function setup({ withComposer = false, readOnly = false } = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NavigationProvider>
        <Suspense fallback={null}>
          <PermissionsSettings
            config={{ defaultApprovalMode: 'never' }}
            savedConfig={{ defaultApprovalMode: 'ask' }}
            onChange={fixture.change}
            projects={projects}
            readOnly={readOnly}
          />
          {withComposer && (
            <ApprovalModeChip
              engineConnectionId="codex"
              stationDefault="ask"
              onChange={vi.fn()}
            />
          )}
        </Suspense>
      </NavigationProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'Permissions and safety' });
}

beforeEach(() => {
  fixture.preview = true;
  fixture.projectError = false;
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
});

test('the composer and Permissions page show the same four mode descriptions', async () => {
  await setup({ withComposer: true });
  const chip = screen.getByRole('button', {
    name: /^Approval mode:.*Ask first/,
  });
  expect(chip.textContent).toContain('Approval Ask');
  expect(chip.title).toContain('Ask first');
  fireEvent.click(chip);
  const options = await screen.findByRole('radiogroup', {
    name: 'Approval mode',
  });
  const page = screen.getByLabelText('Approval modes');
  for (const [label, description] of [
    ['Default', 'Uses saved defaults or the engine’s own rules.'],
    ['Ask first', 'Asks before actions outside the engine’s own rules.'],
    [
      'Auto',
      'Allows some actions automatically. Each engine sets the boundary.',
    ],
    [
      'Full access',
      'Skips routine approval prompts. Engine and policy limits still apply.',
    ],
  ]) {
    expect(
      within(options).getByRole('radio', { name: `${label} ${description}` }),
    ).toBeTruthy();
    expect(within(page).getByText(description)).toBeTruthy();
  }
});

test('Preview only changes the example and resolves a Project exception ahead of the saved Station default', async () => {
  await setup({ readOnly: true });
  const summary = within(
    screen.getByRole('region', { name: 'How it is set up now' }),
  );
  const change = within(
    screen.getByRole('region', { name: 'Change settings' }),
  );
  for (const [label, explanation] of [
    ["Where a chat's mode comes from", 'Read left to right'],
    ['Station default', 'Used when nothing above sets a mode'],
  ]) {
    const button = screen.getByRole('button', { name: `More about ${label}` });
    fireEvent.click(button);
    expect(screen.getByRole('tooltip').textContent).toContain(explanation);
    fireEvent.click(button);
  }
  expect(
    change
      .getByRole('combobox', { name: 'Default approval mode' })
      .matches(':disabled'),
  ).toBe(true);
  expect(
    summary
      .getByRole('combobox', { name: 'Preview engine' })
      .matches(':disabled'),
  ).toBe(false);
  expect(
    summary.queryByRole('combobox', { name: 'Default approval mode' }),
  ).toBeNull();
  expect(
    change.getByRole('combobox', { name: 'Default approval mode' }),
  ).toHaveProperty('value', 'never');
  fireEvent.click(summary.getByRole('button', { name: 'More about Preview' }));
  expect(screen.getByRole('tooltip').textContent).toContain(
    'Preview shows what a new chat would start with',
  );
  fireEvent.change(summary.getByRole('combobox', { name: 'Preview engine' }), {
    target: { value: 'codex' },
  });
  expect(summary.getByRole('status').textContent).toContain(
    'would start in Ask first, because the Station default sets it.',
  );
  fireEvent.change(summary.getByRole('combobox', { name: 'Preview project' }), {
    target: { value: 'demo' },
  });
  expect(summary.getByRole('status').textContent).toContain(
    'would start in Auto, because the Demo project sets it.',
  );
  expect(
    change.getByRole('combobox', { name: 'Default approval mode' }),
  ).toHaveProperty('value', 'never');
  expect(fixture.change).not.toHaveBeenCalled();
});

test('the summary jumps to its fact and the composer opens Settings in app', async () => {
  await setup({ withComposer: true });
  const summary = within(
    screen.getByRole('region', { name: 'How it is set up now' }),
  );
  fireEvent.click(summary.getByRole('button', { name: 'Managed limit' }));
  expect(document.activeElement?.id).toBe('permissions-managed-limit');
  expect(window.location.pathname).toBe('/');
  fireEvent.click(screen.getByRole('button', { name: /^Approval mode:/ }));
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Permissions and safety settings',
    }),
  );
  expect(window.location.pathname + window.location.search).toBe(
    '/settings?view=permissions',
  );
  expect(screen.queryByRole('dialog', { name: 'Approval mode' })).toBeNull();
});

test('a failed Project read leaves the Preview unresolved and retryable', async () => {
  fixture.projectError = true;
  await setup();
  fireEvent.change(screen.getByRole('combobox', { name: 'Preview engine' }), {
    target: { value: 'codex' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Preview project' }), {
    target: { value: 'demo' },
  });
  expect(screen.getByText('Couldn’t read project defaults')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(fixture.projectRefetch).toHaveBeenCalledOnce();
});

test('agent rule coverage follows the bound adapter, including custom connection ids', async () => {
  fixture.preview = false;
  await setup();
  expect(
    screen.queryByRole('combobox', { name: 'Preview project' }),
  ).toBeNull();
  expect(fixture.projectRead).not.toHaveBeenCalled();
  const rules = screen.getByText('Rules by agent').closest('details')!;
  rules.open = true;
  const rows = (agent: string) =>
    within(screen.getByRole('list', { name: `${agent} always-allowed tools` }))
      .getAllByRole('listitem')
      .map((row) => row.textContent);
  expect(rows('One')).toEqual([
    'Read · Applies to eligible calls the engine asks about',
    'Read* · Applies to eligible calls the engine asks about',
    'mcp/github/read · Applies to eligible calls the engine asks about',
    'station-control_* · Applies to eligible calls the engine asks about',
  ]);
  expect(rows('Two')).toEqual([
    'Search · Only calls that invoke requestPermission and report a tool name enter this policy seam.',
    'mcp/github/read · This rule does not apply',
    'station-control_* · This rule does not apply',
  ]);
});

test('a Member with previews off sees no empty grant headings', async () => {
  fixture.preview = false;
  await setup({ readOnly: true });
  const change = within(
    screen.getByRole('region', { name: 'Change settings' }),
  );
  expect(
    change.getByRole('heading', { name: 'Guard rails and safety' }),
  ).toBeTruthy();
  expect(
    change.queryByRole('heading', { name: /Autopilot|Delegation/ }),
  ).toBeNull();
});

test('a change to the bound adapter’s wildcard support affects only wildcard rules', async () => {
  const original = ADAPTER_TOOL_RULE_SUPPORT.claude;
  if (!original) throw new Error('Expected Claude’s rule declaration');
  ADAPTER_TOOL_RULE_SUPPORT.claude = { ...original, wildcard: 'unsupported' };
  try {
    await setup();
    const rules = screen.getByText('Rules by agent').closest('details')!;
    rules.open = true;
    const agentRules = within(
      screen.getByRole('list', { name: 'One always-allowed tools' }),
    );
    expect(
      agentRules.getAllByRole('listitem').map((row) => row.textContent),
    ).toEqual([
      'Read · Applies to eligible calls the engine asks about',
      'Read* · This rule does not apply',
      'mcp/github/read · Applies to eligible calls the engine asks about',
      'station-control_* · Applies to eligible calls the engine asks about',
    ]);
  } finally {
    ADAPTER_TOOL_RULE_SUPPORT.claude = original;
  }
});
