/** @vitest-environment jsdom */
import { HIDDEN_ARGUMENT } from '@kontourai/station-contracts/tool-server-arguments';
import { _setApiBase, type IntegrationViewModel } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { IntegrationsView } from '../views/IntegrationsView';

vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));
const connection = vi.hoisted(() => ({ current: false }));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () =>
    connection.current ? { isCurrent: () => true } : null,
}));

const clients: QueryClient[] = [];
afterEach(() => {
  connection.current = false;
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

const fixture: IntegrationViewModel[] = [
  {
    id: 'reports',
    kind: 'mcp',
    displayName: 'Reports',
    enabled: false,
    transport: 'streamable-http',
  },
  { id: 'calendar', kind: 'mcp', displayName: 'Calendar' },
  {
    id: 'station-docs',
    kind: 'mcp',
    displayName: 'Station Docs',
    builtin: true,
    probe: { ok: true, toolCount: 3, checkedAt: '2026-08-10T12:00:00Z' },
  },
];

function mount(
  servers = fixture,
  onEnable?: () => Promise<void>,
  selectedId: string | null = null,
  write?: (path: string, body: unknown) => Response,
) {
  _setApiBase('http://station.test');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input, 'http://station.test').pathname;
      if (
        (init?.body ||
          (init?.method === 'POST' && path.endsWith('/reconnect'))) &&
        write
      )
        return write(
          path,
          init?.body ? JSON.parse(String(init.body)) : undefined,
        );
      if (
        path.endsWith('/integrations') &&
        (!init?.method || init.method === 'GET')
      )
        return Response.json({ success: true, data: servers });
      const detail = servers.find((server) =>
        path.endsWith(`/integrations/${server.id}`),
      );
      if (detail && (!init?.method || init.method === 'GET'))
        return Response.json({ success: true, data: detail });
      if (
        path.endsWith('/integrations/reports/enabled') &&
        init?.method === 'POST' &&
        onEnable
      ) {
        expect(JSON.parse(String(init.body))).toEqual({ enabled: true });
        await onEnable();
        return Response.json({
          success: true,
          data: { ...servers[0], restartRequired: true },
        });
      }
      throw new Error(`Unexpected fixture request: ${path}`);
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <NavigationProvider>
        <IntegrationsView
          selection={{ selectedId, select: vi.fn(), deselect: vi.fn() }}
        />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

test('shows a tool server reaching the agents you give it to and their new chats', async () => {
  mount();
  const flow = screen.getByRole('region', {
    name: 'How tool servers reach chats',
  });
  expect(flow.textContent).toMatch(
    /Tool server.*Agents you give it to.*Their chats/,
  );
  expect(
    screen.getByText(
      'Add a tool server once. Agents you give it to can use it in new chats.',
    ),
  ).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'Reports' })).toBeTruthy();
});

test('each row offers the action its state needs and Turn on reports its outcome in the row', async () => {
  let finish = () => {};
  const completion = new Promise<void>((resolve) => {
    finish = resolve;
  });
  mount(fixture, () => completion);
  const added = within(await screen.findByRole('region', { name: 'Added' }));
  expect(added.getAllByRole('button', { name: 'Check now' })).toHaveLength(1);
  fireEvent.click(added.getByRole('button', { name: 'Turn on' }));
  expect(await added.findByText('Turning on…')).toBeTruthy();
  finish();
  expect(await added.findByText('Restart Station to apply')).toBeTruthy();
  expect(added.queryByRole('button', { name: 'Turn on' })).toBeNull();
});

test('Station servers have their own group and show implicit users', async () => {
  mount();
  const builtIn = within(
    await screen.findByRole('region', { name: /Built into Station/ }),
  );
  expect(builtIn.getByRole('button', { name: 'Station Docs' })).toBeTruthy();
  expect(builtIn.getByText(/Station Assistant \(always\)/)).toBeTruthy();
  expect(builtIn.queryByRole('button', { name: 'Remove' })).toBeNull();
});

test.each([
  [{ kind: 'station' }, 'Built into Station'],
  [
    { kind: 'registry', registryId: 'mcp-subregistry:station-curated' },
    "From Station's checked list",
  ],
  [
    { kind: 'registry', registryId: 'fixture', registryName: 'Team List' },
    'From Team List',
  ],
  [{ kind: 'plugin', pluginName: 'fixture-app' }, 'From the app fixture-app'],
  [{ kind: 'manual' }, 'Added by you'],
  [{ kind: 'unavailable' }, 'Source no longer available'],
] as const)('says where the server came from ($1)', async (origin, label) => {
  mount([{ ...fixture[0], origin }], undefined, 'reports');
  const details = within(
    await screen.findByRole('region', { name: 'Details' }),
  );
  expect(details.getByText('Where it came from')).toBeTruthy();
  expect(details.getByText(label)).toBeTruthy();
  if (origin.kind === 'plugin')
    expect(
      details.getByRole('link', { name: label }).getAttribute('href'),
    ).toBe('/apps/library/fixture-app');
});

test('Advanced Raw rejects private paste and only sends local environment values through the secure writer', async () => {
  const saved: IntegrationViewModel = {
    ...fixture[0],
    transport: 'stdio',
    command: 'fixture-report',
    instanceId: '18837c71-f868-46c5-93fb-fae1d207957d',
    executionReview: 'e'.repeat(64),
  };
  const write = vi.fn((_path: string, _body: unknown) =>
    Response.json({ success: true, data: saved }),
  );
  mount([saved], undefined, 'reports', write);
  await screen.findByRole('region', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  fireEvent.click(screen.getByRole('button', { name: 'Raw JSON' }));
  const raw = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Raw MCP configuration',
  });
  const paste = (value: string) =>
    fireEvent.paste(raw, {
      clipboardData: { getData: () => value },
    });

  const rejected = 'fixture-private-header-sentinel';
  paste(
    JSON.stringify({
      mcpServers: {
        reports: {
          url: 'https://reports.example.test/mcp',
          headers: { 'Custom-Trace': rejected },
        },
        extra: { command: 'fixture-extra' },
      },
    }),
  );
  expect(raw.value).not.toContain(rejected);
  expect(document.body.textContent).not.toContain(rejected);
  expect(write).not.toHaveBeenCalled();

  const allowed = 'fixture-secure-local-sentinel';
  paste(
    JSON.stringify({
      mcpServers: {
        reports: { command: saved.command, env: { REPORT_TOKEN: allowed } },
      },
    }),
  );
  expect(raw.value).toContain('${REPORT_TOKEN}');
  expect(raw.value).not.toContain(allowed);
  expect(write).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith('/integrations/reports/environment', {
      executionReview: saved.executionReview,
      values: { REPORT_TOKEN: allowed },
    }),
  );
  for (const [path, body] of write.mock.calls) {
    expect(JSON.stringify(body)).not.toContain(rejected);
    if (path !== '/integrations/reports/environment')
      expect(JSON.stringify(body)).not.toContain(allowed);
  }
});

test('Advanced Save keeps a replacement secret bound to the launch the editor reviewed', async () => {
  const saved: IntegrationViewModel = {
    ...fixture[0],
    transport: 'stdio',
    command: 'fixture-report',
    instanceId: '18837c71-f868-46c5-93fb-fae1d207957d',
    executionReview: 'e'.repeat(64),
    secretEnvKeys: ['REPORT_TOKEN'],
  };
  const concurrent = {
    ...saved,
    command: 'fixture-other-editor',
    executionReview: 'f'.repeat(64),
  };
  const servers = [saved];
  const write = vi.fn((path: string, body: unknown) => {
    servers[0] = concurrent;
    if (
      path.endsWith('/environment') &&
      (body as { executionReview?: string }).executionReview !==
        concurrent.executionReview
    )
      return Response.json(
        { success: false, error: 'Review the saved settings again.' },
        { status: 409 },
      );
    return Response.json({ success: true, data: concurrent });
  });
  mount(servers, undefined, 'reports', write);
  await screen.findByRole('region', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  fireEvent.change(screen.getByLabelText('Command'), {
    target: { value: 'fixture-reviewed-launch' },
  });
  const input = screen.getByLabelText<HTMLInputElement>(
    'REPORT_TOKEN secret value',
  );
  expect(input.value).toBe('');
  expect(input.type).toBe('password');
  expect(input.autocomplete).toBe('new-password');
  fireEvent.change(input, { target: { value: 'fixture-opaque-value' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  expect(await screen.findByText(/Could not confirm the save/)).toBeTruthy();
  expect(write.mock.calls).toEqual([
    [
      '/integrations/reports/environment',
      {
        executionReview: saved.executionReview,
        launch: { command: 'fixture-reviewed-launch', args: [] },
        values: { REPORT_TOKEN: 'fixture-opaque-value' },
      },
    ],
  ]);
  expect(
    screen.getByLabelText<HTMLInputElement>('REPORT_TOKEN secret value').value,
  ).toBe('');
});

test('Advanced Save switches an existing local command to an HTTP address', async () => {
  const saved: IntegrationViewModel = {
    ...fixture[0],
    transport: 'stdio',
    command: 'fixture-report',
    args: ['read'],
  };
  const servers = [saved];
  const write = vi.fn((_path: string, body: unknown) => {
    servers[0] = {
      ...saved,
      command: undefined,
      args: undefined,
      ...(body as Partial<IntegrationViewModel>),
    };
    return Response.json({ success: true });
  });
  mount(servers, undefined, 'reports', write);
  await screen.findByRole('region', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Connection type' }), {
    target: { value: 'streamable-http' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Endpoint URL' }), {
    target: { value: 'https://reports.example.test/mcp' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(write.mock.calls).toEqual([
    [
      '/integrations/reports',
      {
        kind: 'mcp',
        transport: 'streamable-http',
        endpoint: 'https://reports.example.test/mcp',
      },
    ],
  ]);
});

test('Advanced locks the hidden argument and sends Move by index without its value', async () => {
  const sentinel = 'old-station-header-fixture-value';
  const saved: IntegrationViewModel = {
    ...fixture[0],
    transport: 'stdio',
    command: 'fixture-bridge',
    args: ['before', 'Authorization: Bearer ' + sentinel, 'after'],
    executionReview: 'e'.repeat(64),
  };
  const servers = [saved];
  const write = vi.fn(() => {
    servers[0] = {
      ...saved,
      args: ['before', '${ARG_2}', 'after'],
      enabled: false,
      secretEnvKeys: ['ARG_2'],
    };
    return Response.json({ success: true, data: servers[0] });
  });
  mount(servers, undefined, saved.id, write);
  await screen.findByRole('region', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  const args = screen.getByLabelText<HTMLTextAreaElement>('Arguments');
  expect(args.readOnly).toBe(true);
  expect(args.value.split('\n')).toEqual(['before', HIDDEN_ARGUMENT, 'after']);
  expect(screen.getByLabelText<HTMLInputElement>('Command').value).toBe(
    'fixture-bridge',
  );
  expect(
    screen.getByText('Hidden: this argument holds a credential.'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Raw JSON' }));
  const raw = screen.getByLabelText<HTMLTextAreaElement>(
    'Raw MCP configuration',
  );
  expect(raw.value).not.toContain(sentinel);
  expect(
    screen.getByText('Hidden: this argument holds a credential.'),
  ).toBeTruthy();
  fireEvent.change(raw, { target: { value: raw.value + '\n' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Move to secure fields' }),
  );
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith('/integrations/reports/environment', {
      executionReview: saved.executionReview,
      moveArguments: [{ index: 1, name: 'ARG_2' }],
    }),
  );
  expect(JSON.stringify(write.mock.calls)).not.toContain(sentinel);
});

test('Advanced keeps a credential JSON line intact and refuses by its line number', async () => {
  const write = vi.fn();
  mount(
    [
      {
        ...fixture[0],
        transport: 'stdio',
        command: 'fixture-bridge',
        args: ['before'],
      },
    ],
    undefined,
    'reports',
    write,
  );
  await screen.findByRole('region', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  const args = screen.getByLabelText<HTMLTextAreaElement>('Arguments');
  expect(args.rows).toBe(3);
  const hint = screen.getByText('One argument per line.').parentElement;
  expect(hint?.classList.contains('editor-field-hint')).toBe(true);
  expect(args.getAttribute('aria-describedby')?.split(' ')).toContain(hint?.id);
  expect(hint?.textContent).toMatch(
    /Station fills in the value when it starts the program, so other programs on this computer can see it while the server runs/,
  );
  fireEvent.change(args, {
    target: {
      value: Array.from({ length: 12 }, (_, i) => 'setting-' + i).join('\n'),
    },
  });
  expect(args.rows).toBe(10);
  fireEvent.change(args, {
    target: {
      value:
        'before\n--config {"headers":{"Authorization":"Bearer fx-0paque-Value-123"}}',
    },
  });
  expect(
    screen.getByText(/Station can’t keep a secret in argument 2/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(write).not.toHaveBeenCalled();
});

test('Advanced preserves a spaced header reference and spaced JSON after a save', async () => {
  const saved: IntegrationViewModel = {
    ...fixture[0],
    transport: 'stdio',
    command: 'fixture-bridge',
    args: ['Authorization: Bearer ${T}'],
    secretEnvKeys: ['T'],
  };
  const write = vi.fn(() => Response.json({ success: true }));
  mount([saved], undefined, saved.id, write);
  await screen.findByRole('region', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  const args = screen.getByLabelText<HTMLTextAreaElement>('Arguments');
  const config = '{"headers": {"Accept": "application/json"}}';
  fireEvent.change(args, {
    target: { value: saved.args?.join('\n') + '\n--config\n' + config + '\n' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith(
      '/integrations/reports',
      expect.objectContaining({
        args: [...saved.args!, '--config', config],
      }),
    ),
  );
});

test('Advanced directs multiline arguments to Raw JSON', async () => {
  mount(
    [
      {
        ...fixture[0],
        transport: 'stdio',
        command: 'fixture-bridge',
        args: ['line one\nline two'],
      },
    ],
    undefined,
    'reports',
  );
  await screen.findByRole('region', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  expect(screen.getByLabelText<HTMLTextAreaElement>('Arguments').readOnly).toBe(
    true,
  );
  expect(
    screen.getByText('Edit arguments with line breaks in Raw JSON.'),
  ).toBeTruthy();
});

test('Advanced Save confirms when a stored variable removal turns the server off', async () => {
  const saved: IntegrationViewModel = {
    ...fixture[0],
    transport: 'stdio',
    command: 'fixture-reader',
    enabled: true,
    secretEnvKeys: ['REPORT_TOKEN'],
  };
  const servers = [saved];
  const write = vi.fn(() => {
    servers[0] = { ...saved, enabled: false, secretEnvKeys: [] };
    return Response.json({ success: true, data: { enabled: false } });
  });
  mount(servers, undefined, saved.id, write);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Remove REPORT_TOKEN' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(
    await screen.findByText('Saved. It’s off until you turn it on again.'),
  ).toBeTruthy();
  expect(write).toHaveBeenCalledWith(
    '/integrations/reports',
    expect.objectContaining({ removeSecretEnvKeys: ['REPORT_TOKEN'] }),
  );
});

test('a lost check reply reads the new probe without running a second check', async () => {
  connection.current = true;
  const servers: IntegrationViewModel[] = [{ ...fixture[1], enabled: true }];
  const check = vi.fn(() => {
    servers[0] = {
      ...servers[0],
      probe: { ok: true, toolCount: 2, checkedAt: '2026-12-27T20:00:00Z' },
    };
    return Response.json({ success: false }, { status: 503 });
  });
  mount(servers, undefined, null, check);
  fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
  await screen.findByText('Connected · 2 tools');
  expect(check).toHaveBeenCalledTimes(1);
});
