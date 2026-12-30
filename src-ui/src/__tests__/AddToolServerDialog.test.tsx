/** @vitest-environment jsdom */
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  acceptedArguments,
  argumentRuleRepresentatives,
  unparsedFixtureUrlArgument,
} from '../../../packages/contracts/src/__tests__/tool-server-arguments.fixture';
import curation from '../../../packages/shared/src/curated/station-mcp-subregistry.json';
import type { RegistryItem } from '../components/registry/registryCatalogModel';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AddToolServerDialog } from '../views/integrations/AddToolServerDialog';

vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({ isCurrent: () => true }),
}));

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});
const accountSentinel = 'fixture-local-environment-value';
const server = {
  id: 'reports',
  displayName: 'Reports',
  kind: 'mcp',
  transport: 'stdio',
  instanceId: '18837c71-f868-46c5-93fb-fae1d207957d',
  executionReview: 'e'.repeat(64),
  enabled: false,
};

function mount({
  authorization,
  failSecure = false,
  failCreate,
  loseEnable,
  rollbackReason,
  catalogue,
}: {
  authorization?: 'awaiting-operator-consent' | 'client-id-required';
  failSecure?: boolean;
  failCreate?: boolean;
  loseEnable?: boolean;
  rollbackReason?: string;
  catalogue?: RegistryItem[];
} = {}) {
  const calls: Array<{ path: string; body: unknown }> = [];
  const onOpen = vi.fn();
  let clientSecretLinked = false;
  let liveReads = 0;
  const githubServer = {
    ...server,
    id: 'github',
    displayName: 'GitHub',
    transport: 'streamable-http',
    oauthClient: {
      issuer: 'https://accounts.example.test',
      clientId: 'fixture-client-id',
    },
  };
  _setApiBase('http://station.test');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname.replace(/^\/api(?=\/)/, '');
      calls.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      switch (path) {
        case '/registry/integrations':
          return Response.json({ success: true, data: catalogue ?? [] });
        case '/registry/sources':
          return Response.json({ success: true, data: [] });
        case '/registry/integrations/review':
          return Response.json({
            success: true,
            data: {
              execution: {
                transport: 'streamable-http',
                endpoint: 'https://tools.example.test/mcp',
              },
              revision: 'fixture-revision',
            },
          });
        case '/registry/integrations/install-reviewed':
        case '/integrations/github/reconnect':
        case '/integrations/github':
          return Response.json({
            success: true,
            data: {
              ...githubServer,
              executionReview: clientSecretLinked
                ? 'f'.repeat(64)
                : server.executionReview,
            },
          });
        case '/secret-bindings':
          return Response.json({
            success: true,
            data: [
              {
                id: 'fixture-binding',
                name: 'Fixture app credential',
                revision: 3,
                availability: { backend: 'local' },
              },
            ],
          });
        case '/secret-bindings/integrations/github':
          return Response.json({
            success: true,
            data: {
              integrationId: 'github',
              secretEnvBindingIds: {},
              oauthClientSecretBindingId: clientSecretLinked
                ? 'fixture-binding'
                : undefined,
            },
          });
        case '/secret-bindings/fixture-binding/bind':
          clientSecretLinked = true;
          return Response.json({ success: true, data: { outcome: 'bound' } });
        case '/integrations/reports':
          return Response.json({
            success: true,
            data: { ...server, enabled: true },
          });
        case '/integrations':
          return Response.json({
            success: true,
            data: [{ ...server, enabled: true, connected: ++liveReads > 1 }],
          });
        case '/integrations/reports/enabled':
          if (loseEnable) throw new TypeError('Lost reply');
          if (rollbackReason)
            return Response.json(
              { success: false, error: rollbackReason, persisted: false },
              { status: 400 },
            );
          return Response.json({
            success: true,
            data: { id: 'reports', enabled: true },
          });
        case '/integrations/reviewed':
        case '/integrations/reports/environment':
        case '/integrations/reports/reconnect':
          if (
            (failCreate && path === '/integrations/reviewed') ||
            (failSecure && path.endsWith('/environment'))
          )
            return Response.json(
              { success: false, error: 'Fixture write refused.' },
              { status: 409 },
            );
          return Response.json({
            success: true,
            data: authorization
              ? {
                  ...server,
                  transport: 'streamable-http',
                  ...(path.endsWith('/reconnect') && {
                    probe: {
                      ok: false,
                      toolCount: 0,
                      authorization: { state: authorization },
                    },
                  }),
                }
              : server,
          });
        default:
          throw new Error(`Unexpected fixture request: ${path}`);
      }
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  render(
    <NavigationProvider>
      <QueryClientProvider client={client}>
        <AddToolServerDialog
          initialTab={catalogue ? 'list' : 'own'}
          onClose={vi.fn()}
          onOpen={onOpen}
        />
      </QueryClientProvider>
    </NavigationProvider>,
  );
  return { calls, client, onOpen };
}

function pasteConfig(text: string) {
  fireEvent.paste(screen.getByRole('textbox', { name: 'Config' }), {
    clipboardData: { getData: () => text },
  });
}

test.each([
  ['awaiting-operator-consent', 'Sign in', 'http://127.0.0.1:48202/mcp'],
  ['client-id-required', 'Set up', 'https://workspace.example/mcp'],
] as const)(
  'pasted address requires review and routes %s to server settings',
  async (authorization, action, endpoint) => {
    const { calls, onOpen } = mount({ authorization });
    pasteConfig('  ' + endpoint + '  ');
    expect(screen.getByLabelText<HTMLInputElement>('Address').value).toBe(
      endpoint,
    );
    const add = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Add and check',
    });
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Reports' },
    });
    expect(calls).toEqual([]);
    fireEvent.click(add);
    const enable = await screen.findByRole('button', { name: 'Turn on' });
    await waitFor(() =>
      expect(screen.getByText(/Turn it on, then/)).toBeTruthy(),
    );
    expect(calls[0]).toMatchObject({
      path: '/integrations/reviewed',
      body: {
        id: 'reports',
        displayName: 'Reports',
        transport: 'streamable-http',
        endpoint,
      },
    });
    expect(calls.map((c) => c.path)).toEqual([
      '/integrations/reviewed',
      '/integrations/reports/reconnect',
    ]);
    fireEvent.click(enable);
    fireEvent.click(await screen.findByRole('button', { name: action }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('reports');
    expect(screen.queryByText('Give it to agents')).toBeNull();
    expect(calls.at(-1)).toMatchObject({
      path: '/integrations/reports/enabled',
      body: { enabled: true },
    });
  },
);

test.each([
  'https://user:private@workspace.example/mcp',
  'https://workspace.example/mcp?code=private',
  'https://workspace.example/mcp#private',
  'https://workspace.example/mcp\nprivate',
])('an unsafe address stays out of the form and requests (%#)', (endpoint) => {
  const { calls } = mount();
  pasteConfig(endpoint);
  expect(screen.getByText(/can’t keep credentials/)).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>('Config').value).toBe('');
  expect(screen.queryByLabelText('Address')).toBeNull();
  expect(document.body.innerHTML).not.toContain('private');
  expect(calls).toEqual([]);
});

test('asks which pasted server to add and runs the local check only after explicit consent', async () => {
  const { calls } = mount();
  pasteConfig(
    JSON.stringify({
      mcpServers: {
        reports: { command: 'fixture-tool', env: { TOKEN: accountSentinel } },
        calendar: { command: 'fixture-calendar' },
      },
    }),
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Which one?' }), {
    target: { value: 'reports' },
  });
  const raw = screen.getByRole<HTMLInputElement>('textbox', {
    name: 'Config',
  });
  expect(raw.value).toContain('${TOKEN}');
  expect(raw.value).not.toContain(accountSentinel);
  expect(
    screen.getByLabelText<HTMLInputElement>('TOKEN secret value').value,
  ).toBe(accountSentinel);
  expect(screen.getByText(/This program runs on this computer/)).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  await waitFor(() =>
    expect(calls.map(({ path }) => path)).toEqual([
      '/integrations/reviewed',
      '/integrations/reports/environment',
      '/integrations/reports/reconnect',
    ]),
  );
  expect(JSON.stringify(calls[0].body)).not.toContain(accountSentinel);
  expect(JSON.stringify(calls[1].body)).toContain(accountSentinel);
  expect(JSON.stringify(calls[2].body)).not.toContain(accountSentinel);
  expect(await screen.findByText('Off')).toBeTruthy();
});

test('refuses a credential-bearing environment assignment in launch arguments', () => {
  const { calls } = mount();
  pasteConfig(
    JSON.stringify({
      mcpServers: {
        reports: {
          command: 'fixture-tool',
          args: ['-e', 'REPORT_API_KEY=fixture-opaque-value'],
        },
      },
    }),
  );
  expect(
    screen.getByText(/Station can’t keep a secret in argument 2/),
  ).toBeTruthy();
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: 'Config' }).value,
  ).toBe('');
  expect(calls).toEqual([]);
});

test.each(argumentRuleRepresentatives)(
  '$rule refuses a pasted credential inline with its argument number',
  ({ args, sentinel }) => {
    const { calls } = mount();
    pasteConfig(JSON.stringify({ command: 'fixture-bridge', args }));
    const config = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Config',
    });
    expect(config.value).toBe('');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(
      /Station can’t keep a secret in argument [12]/,
    );
    expect(alert.textContent).not.toContain(sentinel);
    const description = document.getElementById(
      config.getAttribute('aria-describedby') ?? '',
    );
    expect(description?.textContent).toBe(alert.textContent);
    expect(screen.queryByLabelText('Local program caution')).toBeNull();
    expect(calls).toEqual([]);
  },
);

test.each(acceptedArguments)(
  'Add saves accepted pasted arguments verbatim $args',
  async ({ args, secureEnvNames }) => {
    const { calls } = mount();
    pasteConfig(
      JSON.stringify({
        mcpServers: {
          reports: {
            command: 'fixture-bridge',
            args,
            env: Object.fromEntries(
              (secureEnvNames ?? []).map((name) => [name, accountSentinel]),
            ),
          },
        },
      }),
    );
    const add = screen.getByRole('button', { name: 'Add and run a check' });
    expect((add as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() =>
      expect(calls.some(({ path }) => path.endsWith('/reconnect'))).toBe(true),
    );
    expect(calls[0].body).toMatchObject({ args });
    expect(JSON.stringify(calls[0])).not.toContain(accountSentinel);
  },
);

test('saves a header placeholder with its secure field before checking the local program', async () => {
  const { calls } = mount();
  const args = ['--header', 'Authorization: Bearer ${REPORT_TOKEN}'];
  pasteConfig(
    JSON.stringify({
      mcpServers: {
        reports: {
          command: 'fixture-bridge',
          args,
          env: { REPORT_TOKEN: accountSentinel },
        },
      },
    }),
  );
  expect(
    screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Config' }).value,
  ).not.toContain(accountSentinel);
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  await waitFor(() =>
    expect(calls.map(({ path }) => path)).toEqual([
      '/integrations/reviewed',
      '/integrations/reports/environment',
      '/integrations/reports/reconnect',
    ]),
  );
  expect(calls[0].body).toMatchObject({
    args,
    secureArgumentNames: ['REPORT_TOKEN'],
  });
  expect(calls[1].body).toMatchObject({
    executionReview: server.executionReview,
    values: { REPORT_TOKEN: accountSentinel },
  });
  expect(JSON.stringify([calls[0], calls[2]])).not.toContain(accountSentinel);
});

test('an advisory argument can be kept or moved before the requests', async () => {
  const { calls } = mount();
  const opaque = 'aF12345678ABCDEFGHIJKLMNOPQRSTUVWXYZxy';
  pasteConfig(
    JSON.stringify({
      mcpServers: {
        reports: { command: 'fixture-bridge', args: ['--message', opaque] },
      },
    }),
  );
  expect(
    screen.getByText('This might be a secret. Move it to a secure field?'),
  ).toBeTruthy();
  expect(
    (
      screen.getByRole('button', {
        name: 'Add and run a check',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  expect(
    screen.getByText('Secure field suggestions for argument 2.', {
      selector: '[role=status]',
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Keep as setting for argument 2' }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Move argument 2 to a secure field' }),
  );
  const rewritten = ['--message', '${ARG_2}'];
  expect(
    screen.getByLabelText<HTMLTextAreaElement>('Config').value,
  ).not.toContain(opaque);
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  await waitFor(() =>
    expect(calls.some(({ path }) => path.endsWith('/reconnect'))).toBe(true),
  );
  expect(calls[0].body).toMatchObject({
    args: rewritten,
    secureArgumentNames: ['ARG_2'],
  });
  expect(calls[1].body).toMatchObject({ values: { ARG_2: opaque } });
  expect(JSON.stringify([calls[0], calls[2]])).not.toContain(opaque);
  expect(
    JSON.stringify(
      clients
        .at(-1)
        ?.getMutationCache()
        .getAll()
        .map((item) => item.state.variables),
    ),
  ).not.toContain(opaque);
});

test('the Add form accepts a URL-like argument with trailing text and submits it verbatim', async () => {
  const { calls } = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Fill in a form' }));
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'Reports' },
  });
  fireEvent.change(screen.getByLabelText('Command'), {
    target: { value: 'fixture-reader' },
  });
  const input = screen.getByLabelText<HTMLTextAreaElement>('Arguments');
  fireEvent.change(input, { target: { value: unparsedFixtureUrlArgument } });
  expect(input.value).toBe(unparsedFixtureUrlArgument);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  await waitFor(() =>
    expect(
      calls.find(({ path }) => path === '/integrations/reviewed')?.body,
    ).toMatchObject({ args: [unparsedFixtureUrlArgument] }),
  );
});

test('preserves the local form and clears only secret values when creation fails', async () => {
  const { calls } = mount({ failCreate: true });
  fireEvent.click(screen.getByRole('button', { name: 'Fill in a form' }));
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'Reports' },
  });
  fireEvent.change(screen.getByLabelText('Command'), {
    target: { value: 'fixture-reader' },
  });
  fireEvent.change(screen.getByLabelText('Arguments'), {
    target: { value: 'report' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
  fireEvent.change(screen.getByPlaceholderText('KEY'), {
    target: { value: 'REPORT_TOKEN' },
  });
  fireEvent.change(screen.getByLabelText('REPORT_TOKEN secret value'), {
    target: { value: accountSentinel },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Could not finish adding',
  );
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).value,
  ).toBe('Reports');
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: 'Command' }).value,
  ).toBe('fixture-reader');
  expect(
    screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Arguments' })
      .value,
  ).toBe('report');
  expect(
    screen.getByLabelText<HTMLInputElement>('REPORT_TOKEN secret value').value,
  ).toBe('');
  expect(
    screen.getByRole<HTMLButtonElement>('button', {
      name: 'Add and run a check',
    }).disabled,
  ).toBe(false);
  expect(JSON.stringify(calls)).not.toContain(accountSentinel);
});

test('clears rejected paste and evicts secure values after a failed write without checking', async () => {
  const { calls, client } = mount({ failSecure: true });
  pasteConfig(
    `{"mcpServers":{"reports":{"command":"fixture-tool","env":{"TOKEN":"${accountSentinel}"}}},`,
  );
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: 'Config' }).value,
  ).toBe('');
  expect(screen.queryByText(accountSentinel)).toBeNull();
  pasteConfig(
    JSON.stringify({
      mcpServers: {
        reports: { command: 'fixture-tool', env: { TOKEN: accountSentinel } },
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  expect(
    await screen.findByText(/Could not finish adding and checking/),
  ).toBeTruthy();
  expect(calls.map(({ path }) => path)).toEqual([
    '/integrations/reviewed',
    '/integrations/reports/environment',
  ]);
  expect(
    JSON.stringify(
      client
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    ),
  ).not.toContain(accountSentinel);
  expect(screen.queryByLabelText('TOKEN secret value')).toBeNull();
});

const github = curation.servers.find(
  ({ server }) => server.name === 'io.github.github/github-mcp-server',
);
if (!github) throw new Error('The bundled GitHub catalogue entry is missing');

const githubQualification = github._meta['ai.kontour.station/curation'];
const catalogueItem = (
  displayName: string,
  state: NonNullable<RegistryItem['mcpServer']>['qualification']['state'],
): RegistryItem => ({
  id: displayName.toLowerCase().replaceAll(' ', '-'),
  displayName,
  installed: false,
  toolOrigin: { kind: 'station', registryId: 'station' },
  mcpServer: {
    name: github.server.name,
    version: github.server.version,
    schema: github.server.$schema,
    authMode:
      state === 'setup-required' ? 'pre-registered-required' : 'unknown',
    qualification: {
      state,
      summary:
        state === 'setup-required'
          ? githubQualification.summary
          : state === 'blocked'
            ? 'This service has paused new connections.'
            : undefined,
    },
    unavailable: [],
  },
});

test('From the list shows all four qualification labels and explains a blocked entry', async () => {
  mount({
    catalogue: [
      catalogueItem('Checked fixture', 'qualified'),
      catalogueItem('GitHub', 'setup-required'),
      catalogueItem('Unchecked fixture', 'unqualified'),
      catalogueItem('Blocked fixture', 'blocked'),
    ],
  });

  expect(await screen.findByText('Checked by Station')).toBeTruthy();
  expect(screen.getByText('Needs your own sign-in app')).toBeTruthy();
  expect(screen.getByText('Not checked by Station')).toBeTruthy();
  expect(screen.getByText('Not available yet')).toBeTruthy();
  expect(
    screen.getByText('This service has paused new connections.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Blocked fixture/ })).toBeNull();
});

test('GitHub explains the sign-in app and remote token limit before Add', async () => {
  const { calls } = mount({
    catalogue: [catalogueItem('GitHub', 'setup-required')],
  });
  fireEvent.click(await screen.findByRole('button', { name: /GitHub/ }));

  expect(screen.getByRole('heading', { name: 'About' })).toBeTruthy();
  expect(
    screen.getByText(/GitHub doesn't let Station register itself/),
  ).toBeTruthy();
  expect(
    screen.getByText(/Station can't keep one for a remote server yet/),
  ).toBeTruthy();
  expect(screen.getByLabelText('Client ID').getAttribute('type')).toBe(
    'password',
  );
  expect(
    screen.getByText(/value stays with the selected secret store/),
  ).toBeTruthy();
  await waitFor(() =>
    expect(calls.some(({ path }) => path.endsWith('/review'))).toBe(true),
  );
  expect(calls.every(({ body }) => body === undefined)).toBe(true);
});

test('catalogue Add links the OAuth client secret through the selected store after saving off', async () => {
  const { calls } = mount({
    catalogue: [catalogueItem('GitHub', 'setup-required')],
  });
  fireEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
  fireEvent.change(screen.getByLabelText('Client ID'), {
    target: { value: 'fixture-client-id' },
  });
  fireEvent.change(screen.getByLabelText('Authorization server'), {
    target: { value: 'https://accounts.example.test' },
  });
  const add = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Add and check',
  });
  await waitFor(() => expect(add.disabled).toBe(false));
  fireEvent.click(add);

  fireEvent.change(
    await screen.findByLabelText('Client secret', { selector: 'select' }),
    {
      target: { value: 'fixture-binding' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Link' }));
  expect(
    await screen.findByText('Fixture app credential', { selector: 'span' }),
  ).toBeTruthy();
  expect(calls.find(({ path }) => path.endsWith('/bind'))?.body).toEqual({
    kind: 'mcp-integration-oauth-client',
    integrationId: 'github',
    expectedRevision: 3,
  });
  expect(screen.getByText('Off')).toBeTruthy();
});

test('turning on a new tool server reads its live state after a lost reply and never starts it twice', async () => {
  const { calls } = mount({ loseEnable: true });
  await turnOnReports();
  await screen.findByText('No answer');
  expect(
    screen.queryByRole('button', { name: 'Give it to agents' }),
  ).toBeNull();
  await screen.findByRole('button', { name: 'Give it to agents' });
  expect(calls.filter((call) => call.path.endsWith('/enabled'))).toHaveLength(
    1,
  );
  expect(calls.filter((call) => call.path.endsWith('/reconnect'))).toHaveLength(
    1,
  );
  expect(calls.filter((call) => call.path === '/integrations')).toHaveLength(2);
});

async function turnOnReports() {
  pasteConfig('https://reports.example.test/mcp');
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'Reports' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add and check' }));
  const button = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Turn on',
  });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}

test('a tool server rolled back by Station shows its reason beside Turn on', async () => {
  const rollbackReason =
    'Station restored the previous settings because the program failed to start.';
  const { calls } = mount({ rollbackReason });
  await turnOnReports();
  const reason = await screen.findByText(rollbackReason);
  expect(reason.closest('[role="status"]')?.textContent).toContain(
    'Not turned on',
  );
  expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy();
  expect(calls.filter((call) => call.path.endsWith('/enabled'))).toHaveLength(
    1,
  );
  expect(calls.map((call) => call.path)).not.toContain('/integrations');
});
