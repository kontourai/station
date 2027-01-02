// @vitest-environment jsdom

import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import * as ruleSupport from '@kontourai/station-contracts/tool-rule-support';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Suspense } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ApprovalModeChip } from '../../../components/badges/ApprovalModeChip';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { PermissionsSettings } from '../PermissionsSettings';

const fixture = vi.hoisted(() => ({
  preview: true,
  deviceScope: undefined as
    | undefined
    | { apiBase: string; authorityKey: string; isCurrent: () => boolean },
  deviceQuery: vi.fn(() => ({ data: [] as unknown[] })),
  codexPreview: false,
  chatLogRequests: undefined as
    | undefined
    | { id: string; enabled: boolean; graduated?: boolean },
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
    {
      slug: 'codex-rules',
      name: 'Codex agent',
      execution: { agentConnectionId: 'codex' },
      toolsConfig: {
        autoApprove: [
          'mcp/station-browser/browser_status',
          'station-control_device_*',
          'mcp__station-control__list_agents',
          'Bash',
          'mcp/github/read',
        ],
      },
    },
    {
      slug: 'three',
      name: 'Three',
      toolsConfig: { autoApprove: ['Read'] },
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
    data: [
      { id: 'permissions-preview', enabled: fixture.preview },
      { id: 'codex-bound-browser-device-tools', enabled: fixture.codexPreview },
      ...(fixture.chatLogRequests ? [fixture.chatLogRequests] : []),
    ],
  }),
  usePairedDevicesQuery: fixture.deviceQuery,
}));

vi.mock('../../../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => fixture.deviceScope,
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
  fixture.deviceScope = undefined;
  fixture.deviceQuery.mockReturnValue({ data: [] });
  fixture.codexPreview = false;
  fixture.chatLogRequests = undefined;
  fixture.projectError = false;
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
});

test('the device total uses this account and counts an active login review but never a waiting or revoked device', async () => {
  fixture.deviceScope = {
    apiBase: 'https://station.example.test',
    authorityKey: 'another',
    isCurrent: () => true,
  };
  fixture.deviceQuery.mockReturnValue({
    data: [
      { revokedAt: null, ownerConfirmation: 'unconfirmed' },
      { revokedAt: null, ownerConfirmation: 'self-binding-review' },
      {
        revokedAt: null,
        suspended: { by: 'managed-policy', organization: 'Studio' },
      },
      { revokedAt: 1 },
    ],
  });
  await setup();
  expect(fixture.deviceQuery).toHaveBeenCalledWith(
    fixture.deviceScope.apiBase,
    expect.objectContaining({
      requestScope: fixture.deviceScope,
      requireRequestScope: true,
      enabled: true,
      keepPreviousData: false,
    }),
  );
  const link = screen.getByRole('link', { name: 'Devices with access' });
  expect(link.closest('dt')?.nextElementSibling?.textContent).toBe('1');
});

test('the composer shares the four Settings modes and explains the selected mode for Codex', async () => {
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
      within(options).getByRole('radio', {
        name:
          label === 'Full access'
            ? `${label} Caution ${description} Stays until you change it.`
            : label === 'Ask first'
              ? 'Ask first Codex asks about untrusted commands; its configured reviewer may approve sandbox escalations automatically.'
              : `${label} ${description}`,
      }),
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
    ['Saved approval guardian', 'Checks supported approval requests'],
    [
      'Autopilot',
      'Automatically approves routine requests for a limited time. Workspace and policy limits still apply.',
    ],
    ['Delegation', 'Grants specify what delegated work can do'],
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
    'would start in Auto, because the Demo Project sets it.',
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
      name: 'Settings › Permissions and safety',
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
      .map((row) => Array.from(row.children, (item) => item.textContent));
  expect(rows('One')).toEqual([
    ['Read', 'Partial'],
    ['Read*', 'Partial'],
    ['mcp/github/read', 'Partial'],
    ['station-control_*', 'Partial'],
  ]);
  expect(rows('Two')).toEqual([
    ['Search', 'Partial'],
    ['mcp/github/read', 'Not supported'],
    ['station-control_*', 'Not supported'],
  ]);
  expect(rows('Three')).toEqual([['Read', 'Supported']]);
  const detail = screen.getByRole('button', {
    name: 'More about Two’s rule support',
  });
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(detail);
  expect(screen.getByRole('tooltip').textContent).toBe(
    'Rules apply when the engine asks for approval and names the tool.',
  );
});

test.each([false, true])(
  'Codex chips reflect bound tool coverage with preview enabled=%s',
  async (enabled) => {
    fixture.codexPreview = enabled;
    await setup();
    const rules = screen.getByText('Rules by agent').closest('details')!;
    rules.open = true;
    const list = screen.getByRole('list', {
      name: 'Codex agent always-allowed tools',
    });
    const bound = enabled ? 'Partial' : 'Not supported';
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((row) => Array.from(row.children, (cell) => cell.textContent)),
    ).toEqual([
      ['mcp/station-browser/browser_status', bound],
      ['station-control_device_*', bound],
      ['mcp__station-control__list_agents', bound],
      ['Bash', 'Not supported'],
      ['mcp/github/read', 'Not supported'],
    ]);
  },
);

test('a Member with previews off sees no empty grant headings', async () => {
  fixture.preview = false;
  await setup({ readOnly: true });
  const safety = within(screen.getByLabelText('Safety status'));
  expect(safety.getByText('Approval guardian')).toBeTruthy();
  expect(safety.getByText('Off')).toBeTruthy();
  expect(safety.getAllByText('Owner only')).toHaveLength(2);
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

test.each([
  {
    host: 'a personal Station, which lists the graduated entry',
    entry: { id: 'chat-server-log-approval', enabled: false, graduated: true },
    shown: true,
  },
  {
    host: 'a hosted Station, which lists no entry',
    entry: undefined,
    shown: false,
  },
  {
    host: 'a Station from before the setting, which offers the old preview',
    entry: { id: 'chat-server-log-approval', enabled: false },
    shown: false,
  },
])(
  'Log requests in chat is offered on $host: $shown',
  async ({ entry, shown }) => {
    fixture.chatLogRequests = entry;
    await setup();
    expect(
      screen.getByRole('switch', { name: 'Approval guardian' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('switch', { name: 'Log requests in chat' }) !== null,
    ).toBe(shown);
  },
);

test('a change to the bound adapter’s wildcard support affects only wildcard rules', async () => {
  const original = ruleSupport.adapterToolRuleSupport;
  const support = vi
    .spyOn(ruleSupport, 'adapterToolRuleSupport')
    .mockImplementation((engine, rule) =>
      engine === 'claude' && rule === 'Read*'
        ? 'unsupported'
        : original(engine, rule),
    );
  try {
    await setup();
    const rules = screen.getByText('Rules by agent').closest('details')!;
    rules.open = true;
    const agentRules = within(
      screen.getByRole('list', { name: 'One always-allowed tools' }),
    );
    expect(
      agentRules
        .getAllByRole('listitem')
        .map((row) => Array.from(row.children, (item) => item.textContent)),
    ).toEqual([
      ['Read', 'Partial'],
      ['Read*', 'Not supported'],
      ['mcp/github/read', 'Partial'],
      ['station-control_*', 'Partial'],
    ]);
  } finally {
    support.mockRestore();
  }
});
