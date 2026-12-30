// @vitest-environment jsdom
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const initialScope = {
  apiBase: 'https://sign-in.example.test',
  authorityKey: 'operator-test',
  isCurrent: () => true,
};
let scope: typeof initialScope | undefined = initialScope;
const navigate = vi.fn();
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
let presentation:
  | { deviceClass: 'host' | 'paired'; hostName: string }
  | undefined = { deviceClass: 'host', hostName: 'studio' };
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => presentation,
}));
const openLink = vi.fn();
vi.mock('../platform/openExternalLink', () => ({
  openExternalLink: (url: string) => openLink(url),
}));
vi.mock('../components/coding-layout/TerminalPanel', () => ({
  TerminalPanel: (props: Record<string, unknown>) => (
    <div data-testid="terminal" data-props={JSON.stringify(props)} />
  ),
}));

import { EngineSignInPanel } from '../components/engine-sign-in/EngineSignInPanel';

afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  openLink.mockClear();
  navigate.mockClear();
  presentation = { deviceClass: 'host', hostName: 'studio' };
  scope = initialScope;
});

type Call = { path: string; method: string; body?: string };

function serve(
  initialView: Record<string, unknown>,
  respond: (call: Call, view: Record<string, unknown>) => unknown = () =>
    undefined,
) {
  const calls: Call[] = [];
  let view = initialView;
  let attempt: unknown = null;
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify({ success: status < 400, data }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  setClientCredentialResolver(() => ({
    origin: scope?.apiBase ?? initialScope.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const u = new URL(String(url));
      const call = {
        path: u.pathname,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
      };
      calls.push(call);
      const custom = (await respond(call, view)) as
        | {
            view?: Record<string, unknown>;
            attempt?: unknown;
            data?: unknown;
            answer?: Response;
          }
        | undefined;
      if (custom?.answer) return custom.answer;
      if (custom?.view) view = custom.view;
      if (custom && 'data' in custom) return reply(custom.data);
      if (custom && 'attempt' in custom) attempt = custom.attempt;
      if (u.pathname.endsWith('/sign-in/attempt')) return reply(attempt);
      if (u.pathname.endsWith('/sign-in/start')) return reply(attempt);
      return reply(view);
    },
  }));
  return calls;
}

function renderPanel(
  props: { engineOn?: boolean; onSignedIn?: () => void } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <EngineSignInPanel connectionId="pi" {...props} />
    </QueryClientProvider>,
  );
}

const baseView = {
  connectionId: 'pi',
  engineName: 'pi',
  status: { state: 'unknown', source: 'none', checkable: false },
  methods: [
    {
      id: 'pi_terminal_login',
      name: 'Launch pi in the terminal',
      kind: 'terminal',
      termsNotice: {
        provider: 'Anthropic',
        termsUrl: 'https://code.claude.com/docs/en/legal-and-compliance',
      },
    },
  ],
  methodsObservedAt: '2026-10-21T10:00:00.000Z',
  credentials: [],
  allowed: { signIn: true, terminal: true },
};

test('sign-out requires confirmation and the result remains visible when Google sign-in becomes available', async () => {
  const status = {
    state: 'authenticated',
    source: 'status-command',
    checkable: true,
  };
  const calls = serve(
    {
      ...baseView,
      engineName: 'Kiro',
      status,
      methods: [
        {
          id: 'station:cli-sign-out',
          name: 'Sign out',
          kind: 'terminal',
          operation: 'sign-out',
          accountName: 'Kiro CLI',
        },
        {
          id: 'station:google-sign-in',
          name: 'Sign in with Google',
          kind: 'terminal',
        },
      ],
    },
    (call, view) => {
      if (call.path.endsWith('/sign-in/start')) {
        return {
          view: { ...view, status: { ...status, state: 'unauthenticated' } },
          attempt: {
            id: 'switch-1',
            methodId: 'station:cli-sign-out',
            kind: 'terminal',
            operation: 'sign-out',
            state: 'succeeded',
            startedAt: '2026-10-21T10:00:01.000Z',
          },
        };
      }
    },
  );
  const onSignedIn = vi.fn();
  renderPanel({ onSignedIn });
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  expect(calls.some((call) => call.path.endsWith('/sign-in/start'))).toBe(
    false,
  );
  expect(
    await screen.findByText(
      /Other programs that use Kiro CLI’s sign-in are signed out, too/,
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(calls.some((call) => call.path.endsWith('/sign-in/start'))).toBe(
    false,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Sign out of Kiro CLI on studio?',
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByText('Signed out of Kiro.')).toBeTruthy();
  expect(await screen.findByText('Sign in with Google')).toBeTruthy();
  expect(screen.getByText('Signed out')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  const checks = () =>
    calls.filter((call) => call.path.endsWith('/sign-in/check')).length;
  const beforeRefresh = checks();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(checks()).toBe(beforeRefresh + 1));
  expect(onSignedIn).not.toHaveBeenCalled();
  expect(
    calls.filter((call) => call.path.endsWith('/sign-in/start')),
  ).toHaveLength(1);
  expect(calls.find((call) => call.path.endsWith('/sign-in/start'))?.body).toBe(
    JSON.stringify({
      methodId: 'station:cli-sign-out',
      confirmedSignOut: true,
    }),
  );
});

test.each([
  ['Kiro CLI', 'sign-out'],
  ['Kiro CLI', 'sign-in'],
  ['Grok Build', 'sign-out'],
  ['Grok Build', 'sign-in'],
])(
  '%s shows one state during %s and a slow follow-up check',
  async (engineName, operation) => {
    const out = operation === 'sign-out';
    const connectionId = engineName === 'Kiro CLI' ? 'kiro' : 'grok';
    const status = (signedIn: boolean) => ({
      state: signedIn ? 'authenticated' : 'unauthenticated',
      source: 'status-command',
      checkable: true,
    });
    const engine = {
      ...baseView,
      connectionId,
      engineName,
      status: status(out),
      methods: [
        { id: 'login', name: 'Sign in here', kind: 'terminal' },
        {
          id: 'logout',
          name: 'Sign out',
          kind: 'terminal',
          operation: 'sign-out',
          accountName: engineName,
        },
      ],
    };
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let started = false;
    const calls = serve(engine, async (call) => {
      if (call.path.endsWith('/sign-in/check')) {
        await slow;
        return { view: { ...engine, status: status(!out) } };
      }
      if (call.path.endsWith('/sign-in/start')) started = true;
      if (started)
        return {
          attempt: {
            id: 'switch',
            methodId: out ? 'logout' : 'login',
            kind: 'terminal',
            ...(out ? { operation: 'sign-out' } : {}),
            state: call.method === 'POST' ? 'running' : 'succeeded',
            startedAt: '2026-10-21T10:00:01.000Z',
          },
        };
    });
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <EngineSignInPanel
          connectionId={connectionId}
          variant={out ? 'section' : 'card'}
        />
      </QueryClientProvider>,
    );
    const action = out ? 'Sign out' : 'Sign in';
    const expectConfirmed = () => {
      const announcement = screen.getByText(
        out
          ? `Signed out of ${engineName}.`
          : `${engineName} finished signing in.`,
      );
      expect(announcement.getAttribute('role')).toBe('status');
      expect(announcement.classList.contains('sr-only')).toBe(true);
      expect(
        screen.queryByText(/own status check said so|reported the sign-in/),
      ).toBeNull();
      const location = screen.queryByText(
        'The engine keeps its own sign-in on this computer.',
      );
      const terminal = screen.queryByText(
        /Opens the engine's own sign-in in a terminal/,
      );
      expect(Boolean(location)).toBe(!out);
      expect(Boolean(terminal)).toBe(out);
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
      expect(screen.getByText(out ? 'Signed out' : 'Signed in')).toBeTruthy();
      expect(screen.queryByText(out ? 'Signed in' : 'Signed out')).toBeNull();
      expect(screen.queryByRole('button', { name: action })).toBeNull();
      expect(
        screen.getByRole('button', { name: out ? 'Sign in' : 'Sign out' }),
      ).toBeTruthy();
    };
    try {
      fireEvent.click(await screen.findByRole('button', { name: action }));
      if (out) {
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: action }));
      }
      await screen.findByRole('button', { name: `Cancel ${operation}` });
      expect(screen.getByText('Checking…')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(screen.getByText('Refresh').closest('button')?.disabled).toBe(
        true,
      );
      expect(
        screen.queryByRole('button', { name: /^Sign (in|out)$/ }),
      ).toBeNull();
      await act(async () =>
        client.refetchQueries({
          queryKey: [
            'engine-sign-in',
            initialScope.apiBase,
            initialScope.authorityKey,
            connectionId,
            'attempt',
          ],
        }),
      );
      await waitFor(() =>
        expect(calls.some((call) => call.path.endsWith('/sign-in/check'))).toBe(
          true,
        ),
      );
      expectConfirmed();
      finish();
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expectConfirmed();
    } finally {
      finish();
    }
  },
);

test('a paired device explains the shared terminal once above the sign-in choices', async () => {
  presentation = { deviceClass: 'paired', hostName: 'Studio Mac' };
  serve({
    ...baseView,
    methods: ['Device code', 'Google', 'GitHub'].map((name) => ({
      id: name,
      name,
      kind: 'terminal',
    })),
  });
  renderPanel();
  const list = await screen.findByRole('list');
  expect(within(list).getAllByRole('button', { name: 'Sign in' })).toHaveLength(
    3,
  );
  expect(screen.getByText(/terminal on Studio Mac/)).toBe(
    list.previousElementSibling,
  );
});

test('shows Not checked, the terms note, and starts a terminal sign-in by method id only', async () => {
  const calls = serve(baseView, (call) =>
    call.path.endsWith('/sign-in/start')
      ? {
          attempt: {
            id: 'a1',
            methodId: 'pi_terminal_login',
            kind: 'terminal',
            state: 'running',
            startedAt: '2026-10-21T10:00:01.000Z',
            terminal: {
              projectSlug: '.engine-sign-in',
              projectId: '.engine-sign-in',
              bindingKey: 'engine-sign-in',
              terminalId: '62b97fa1-b690-4d77-82b1-747dc86d3c11',
            },
          },
        }
      : undefined,
  );
  renderPanel();
  expect(await screen.findByText('Not checked')).toBeTruthy();
  expect(screen.getByText(/has no sign-in check Station can run/)).toBeTruthy();
  expect(
    screen.getByText(
      /can use a subscription from Anthropic\. Anthropic's terms may restrict/,
    ),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: "Read Anthropic's terms" }),
  );
  expect(openLink).toHaveBeenCalledWith(
    'https://code.claude.com/docs/en/legal-and-compliance',
  );

  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  const terminal = await screen.findByTestId('terminal');
  expect(JSON.parse(terminal.getAttribute('data-props') ?? '{}')).toMatchObject(
    {
      projectSlug: '.engine-sign-in',
      // Attached by the server's session id, under the sign-in scope.
      target: { projectId: '.engine-sign-in', bindingKey: 'engine-sign-in' },
      terminalId: '62b97fa1-b690-4d77-82b1-747dc86d3c11',
      attachOnly: true,
    },
  );
  const start = calls.find((call) => call.path.endsWith('/sign-in/start'));
  expect(JSON.parse(start?.body ?? '{}')).toEqual({
    methodId: 'pi_terminal_login',
  });
});

test('a paired device that may not run commands gets the host instruction, not the button', async () => {
  presentation = { deviceClass: 'paired', hostName: 'studio' };
  serve({ ...baseView, allowed: { signIn: true, terminal: false } });
  renderPanel();
  await screen.findByText('Not checked');
  expect(
    (screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(screen.getByText(/Sign in on studio\./)).toBeTruthy();
  expect(screen.getByText(/signs the engine in on studio/)).toBeTruthy();
});

test('an engine sign-in shows the link the engine printed, opened only on request', async () => {
  serve(
    {
      ...baseView,
      engineName: 'Droid',
      status: {
        state: 'unauthenticated',
        source: 'refusal',
        observedAt: '2026-10-21T10:00:00.000Z',
        checkable: false,
      },
      methods: [
        { id: 'device-pairing', name: 'Pair this device', kind: 'agent' },
      ],
    },
    (call) =>
      call.path.endsWith('/sign-in/attempt') && call.method === 'GET'
        ? {
            attempt: {
              id: 'a2',
              methodId: 'device-pairing',
              kind: 'agent',
              state: 'running',
              startedAt: '2026-10-21T10:00:01.000Z',
              links: ['https://app.factory.ai/device?code=ABCD'],
            },
          }
        : undefined,
  );
  renderPanel();
  await screen.findByText('https://app.factory.ai/device?code=ABCD');
  expect(screen.getByText('Checking…')).toBeTruthy();
  expect(screen.queryByText(/Droid refused a chat/)).toBeNull();
  expect(openLink).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open link' }));
  expect(openLink).toHaveBeenCalledWith(
    'https://app.factory.ai/device?code=ABCD',
  );
});

const startRefused = (error: string, data?: unknown) => ({
  answer: new Response(
    JSON.stringify({
      success: false,
      code: 'engine-sign-in-refused',
      error,
      ...(data ? { data } : {}),
    }),
    { status: 409, headers: { 'Content-Type': 'application/json' } },
  ),
});
const agentMethod = { id: 'device-pairing', name: 'Pair', kind: 'agent' };

test('a sign-in that another window has running is shown, not the refusal, and can be cancelled here', async () => {
  const running = {
    id: 'a1',
    methodId: 'device-pairing',
    kind: 'agent',
    state: 'running',
    startedAt: '2026-10-21T10:00:00.000Z',
    links: ['https://sign-in.example.test/device'],
  };
  let live: unknown = null;
  const calls = serve({ ...baseView, methods: [agentMethod] }, (call) => {
    if (call.path.endsWith('/sign-in/start')) {
      live = running;
      return startRefused('A sign-in for this engine is already running.');
    }
    if (call.method === 'DELETE') live = { ...running, state: 'cancelled' };
    return call.path.endsWith('/sign-in/attempt') ? { data: live } : undefined;
  });
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  expect(
    await screen.findByText('https://sign-in.example.test/device'),
  ).toBeTruthy();
  expect(screen.queryByText(/already running/)).toBeNull();
  // Nothing was stopped or started a second time to get here.
  expect(
    calls.filter(({ method }) => method !== 'GET').map(({ path }) => path),
  ).toEqual(['/acp/connections/pi/sign-in/start']);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
  expect(await screen.findByText('The sign-in was cancelled.')).toBeTruthy();
  expect(screen.queryByText(/already running/)).toBeNull();
});

test('a sign-in running at another engine with the same account is named, with the way there', async () => {
  serve({ ...baseView, methods: [agentMethod] }, (call) =>
    call.path.endsWith('/sign-in/start')
      ? startRefused(
          'A sign-in for this account is already running at Kiro (ACP).',
          { runningAt: { connectionId: 'kiro/acp', engineName: 'Kiro (ACP)' } },
        )
      : undefined,
  );
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  // At the method that was pressed, not somewhere below.
  const method = (
    await screen.findByText(/already running at Kiro \(ACP\)\./)
  ).closest('li') as HTMLElement;
  expect(within(method).getByRole('button', { name: 'Sign in' })).toBeTruthy();
  fireEvent.click(within(method).getByRole('button', { name: 'Show it' }));
  expect(navigate).toHaveBeenCalledWith('/customize/engines/kiro%2Facp');
});

test('a sign-out this device may not see says what to do, with no button to it', async () => {
  serve({ ...baseView, methods: [agentMethod] }, (call) =>
    call.path.endsWith('/sign-in/start')
      ? startRefused(
          "Somebody is signing out of pi right now. Try again when that's finished.",
        )
      : undefined,
  );
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  // At the pressed method, whose only button is the one that was pressed.
  const method = (
    await screen.findByText(/signing out of pi right now/)
  ).closest('li') as HTMLElement;
  expect(within(method).getAllByRole('button')).toEqual([
    within(method).getByRole('button', { name: 'Sign in' }),
  ]);
});

test('the end of an earlier try goes with the next press, refused or not', async () => {
  serve({ ...baseView, methods: [agentMethod] }, (call) => {
    if (call.path.endsWith('/sign-in/start'))
      return startRefused('Terminals are not available on this Station.');
    return call.path.endsWith('/sign-in/attempt')
      ? {
          data: {
            id: 'old',
            methodId: 'device-pairing',
            kind: 'agent',
            state: 'cancelled',
            startedAt: '2026-10-21T10:00:00.000Z',
          },
        }
      : undefined;
  });
  renderPanel();
  expect(await screen.findByText('The sign-in was cancelled.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByText(/Terminals are not available/)).toBeTruthy();
  expect(screen.queryByText('The sign-in was cancelled.')).toBeNull();
});

test('a key is sent once and never shown back', async () => {
  const calls = serve(
    {
      ...baseView,
      methods: [],
      credentials: [{ name: 'FACTORY_API_KEY', configured: false }],
    },
    (call, view) =>
      call.method === 'PUT'
        ? {
            view: {
              ...view,
              credentials: [{ name: 'FACTORY_API_KEY', configured: true }],
            },
          }
        : undefined,
  );
  renderPanel();
  const input = (await screen.findByLabelText(
    'FACTORY_API_KEY',
  )) as HTMLInputElement;
  expect(input.type).toBe('password');
  fireEvent.change(input, { target: { value: 'fk-ui-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
  await screen.findByText(/is saved/);
  const put = calls.find((call) => call.method === 'PUT');
  expect(put?.path).toBe('/acp/connections/pi/credentials/FACTORY_API_KEY');
  expect(JSON.parse(put?.body ?? '{}')).toEqual({ value: 'fk-ui-secret' });
  expect(document.body.innerHTML).not.toContain('fk-ui-secret');
});

test('an unread engine is checked once, and a signed-in status says where it came from', async () => {
  const calls = serve(
    { ...baseView, methods: undefined, methodsObservedAt: undefined },
    (call) =>
      call.path.endsWith('/sign-in/check')
        ? {
            view: {
              ...baseView,
              status: {
                state: 'authenticated',
                source: 'status-command',
                observedAt: '2026-10-21T10:00:00.000Z',
                checkable: true,
              },
            },
          }
        : undefined,
  );
  renderPanel();
  expect(await screen.findByText('Signed in')).toBeTruthy();
  expect(screen.getByText(/pi's own status check said so/)).toBeTruthy();
  await waitFor(() =>
    expect(
      calls.filter((call) => call.path.endsWith('/sign-in/check')),
    ).toHaveLength(1),
  );
});

test('an engine that is turned off or not added is never checked on mount, and "Check sign-in" still checks it', async () => {
  const calls = serve(
    {
      ...baseView,
      methods: undefined,
      methodsObservedAt: undefined,
      status: { state: 'unknown', source: 'none', checkable: true },
    },
    (call) =>
      call.path.endsWith('/sign-in/check')
        ? {
            view: {
              ...baseView,
              status: {
                state: 'authenticated',
                source: 'status-command',
                observedAt: '2026-10-21T10:00:00.000Z',
                checkable: true,
              },
            },
          }
        : undefined,
  );
  renderPanel({ engineOn: false });
  expect(await screen.findByText('Sign-in')).toBeTruthy();
  // The mount effect has had its chance: nothing was posted.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls.some((call) => call.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Check sign-in' }));
  await waitFor(() =>
    expect(
      calls.filter((call) => call.path.endsWith('/sign-in/check')),
    ).toHaveLength(1),
  );
});

test('a device without sign-in access gets the one refusal sentence, the way to allow it, and no enabled Sign in', async () => {
  serve({ ...baseView, allowed: { signIn: false, terminal: false } });
  renderPanel();
  await screen.findByText('Not checked');
  expect(
    screen.getByText(
      /^Sign-in access is disabled for this device\. The Station's operator can allow it from this device's access settings\./,
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/not allowed to sign engines in/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Device access' })).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

test('a turned-off engine with cached sign-in methods and a key field starts nothing', async () => {
  const calls = serve({
    ...baseView,
    credentials: [{ name: 'FACTORY_API_KEY', configured: false }],
  });
  renderPanel({ engineOn: false });
  expect(await screen.findByText('Not checked')).toBeTruthy();
  const signIn = screen.getByRole('button', {
    name: 'Sign in',
  }) as HTMLButtonElement;
  expect(signIn.disabled).toBe(true);
  expect(
    (screen.getByLabelText('FACTORY_API_KEY') as HTMLInputElement).disabled,
  ).toBe(true);
  expect(
    screen.getByText('Turn this engine on to sign in or save a key.'),
  ).toBeTruthy();
  fireEvent.click(signIn);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls.some((call) => call.method !== 'GET')).toBe(false);
});

test('a sign-in that finished earlier runs no check and no reconnect while the engine is off, and runs both once it is turned on', async () => {
  const calls = serve(baseView, (call) =>
    call.path.endsWith('/sign-in/attempt') && call.method === 'GET'
      ? {
          attempt: {
            id: 'earlier',
            methodId: 'pi_terminal_login',
            kind: 'terminal',
            state: 'succeeded',
            startedAt: '2026-10-21T10:00:01.000Z',
          },
        }
      : undefined,
  );
  const onSignedIn = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = (engineOn: boolean) => (
    <QueryClientProvider client={client}>
      <EngineSignInPanel
        connectionId="pi"
        engineOn={engineOn}
        onSignedIn={onSignedIn}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(tree(false));
  // The earlier attempt is on screen, so the effect has had its chance.
  expect(await screen.findByText('pi finished signing in.')).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls.some((call) => call.path.endsWith('/sign-in/check'))).toBe(
    false,
  );
  expect(onSignedIn).not.toHaveBeenCalled();

  rerender(tree(true));
  await waitFor(() =>
    expect(
      calls.filter((call) => call.path.endsWith('/sign-in/check')),
    ).toHaveLength(1),
  );
  expect(onSignedIn).toHaveBeenCalledTimes(1);
});

test('an off engine with a running sign-in attempt reads it once and never polls it; turning it on polls', async () => {
  const running = {
    id: 'live',
    methodId: 'pi_terminal_login',
    kind: 'agent',
    state: 'running',
    startedAt: '2026-10-21T10:00:01.000Z',
  };
  const calls = serve(baseView, (call) =>
    call.path.endsWith('/sign-in/attempt') && call.method === 'GET'
      ? { attempt: running }
      : undefined,
  );
  const attemptReads = () =>
    calls.filter(
      (call) => call.path.endsWith('/sign-in/attempt') && call.method === 'GET',
    ).length;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = (engineOn: boolean) => (
    <QueryClientProvider client={client}>
      <EngineSignInPanel connectionId="pi" engineOn={engineOn} />
    </QueryClientProvider>
  );
  const { rerender } = render(tree(false));
  // The running attempt is on screen from its one read.
  expect(await screen.findByText(/Waiting for pi to finish/)).toBeTruthy();
  expect(attemptReads()).toBe(1);
  // Longer than the two-second poll: an off engine asks no more.
  await new Promise((resolve) => setTimeout(resolve, 2_400));
  expect(attemptReads()).toBe(1);
  // The explicit status action still works by hand.
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() =>
    expect(calls.some((call) => call.path.endsWith('/sign-in/check'))).toBe(
      true,
    ),
  );
  expect(attemptReads()).toBe(1);

  // Turned on, the same attempt is followed.
  rerender(tree(true));
  await waitFor(() => expect(attemptReads()).toBeGreaterThan(1), {
    timeout: 5_000,
  });
}, 15_000);

test('on a page the panel is a titled section: the state is a pill in its header, and it draws no card or h3 of its own', async () => {
  serve(recorded('2026-10-21T10:00:00.000Z'));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const { container } = render(
    <QueryClientProvider client={client}>
      <EngineSignInPanel connectionId="pi" variant="section" />
    </QueryClientProvider>,
  );
  const heading = await screen.findByRole('heading', {
    level: 2,
    name: 'Sign-in',
  });
  expect(heading.closest('section.page-section')).toBeTruthy();
  // The state is a pill in the section's header, beside Check sign-in.
  const header = heading.closest('.page-section__header') as HTMLElement;
  await within(header).findByText('Signed in');
  expect(header.querySelector('.status-pill--positive')?.textContent).toBe(
    'Signed in',
  );
  expect(
    header.querySelector('.page-section__actions button')?.textContent,
  ).toBe('Check sign-in');
  expect(container.querySelector('h3')).toBeNull();
  expect(container.querySelector('.engine-sign-in--section')).toBeTruthy();
  // Its other callers keep the card.
  cleanup();
  serve(baseView);
  const card = renderPanel();
  expect(
    await card.findByRole('heading', { level: 3, name: 'Sign-in' }),
  ).toBeTruthy();
});

const recorded = (observedAt: string) => ({
  ...baseView,
  status: {
    state: 'authenticated',
    source: 'status-command',
    observedAt,
    checkable: true,
  },
});

test('an engine without a sign-in check offers Refresh for its sign-in options, and never a check', async () => {
  const calls = serve(baseView);
  renderPanel();
  const refresh = await screen.findByRole('button', { name: 'Refresh' });
  expect(screen.queryByRole('button', { name: 'Check sign-in' })).toBeNull();
  expect(
    screen.getByText(
      'pi has no sign-in check Station can run. A chat will say if it needs a sign-in. Refresh updates its sign-in options.',
    ),
  ).toBeTruthy();
  expect(calls.some((call) => call.path.endsWith('/sign-in/check'))).toBe(
    false,
  );
  // It asks the engine for its options again.
  fireEvent.click(refresh);
  await waitFor(() =>
    expect(
      calls.filter((call) => call.path.endsWith('/sign-in/check')),
    ).toHaveLength(1),
  );
});

test.each([
  {
    when: 'it has reported a finished sign-in',
    view: () => ({
      ...baseView,
      status: { state: 'authenticated', source: 'sign-in', checkable: false },
    }),
  },
  {
    when: 'Station signs it in itself',
    view: () => bundleView,
  },
])(
  'an engine without a sign-in check offers no button when $when',
  async ({ view }) => {
    serve(view());
    renderPanel();
    await screen.findByText(/^(Signed in|Not signed in|Not checked)$/);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check sign-in' })).toBeNull();
    expect(screen.queryByText(/Refresh updates/)).toBeNull();
  },
);

test('an off engine with no recorded status says it is off and that Station has not checked', async () => {
  serve({
    ...baseView,
    engineName: 'Review engine',
    status: { state: 'unknown', source: 'none', checkable: true },
  });
  renderPanel({ engineOn: false });
  expect(await screen.findByText('Not checked')).toBeTruthy();
  expect(
    screen.getByText(
      'Review engine is off, so Station has not checked its sign-in. Check sign-in checks it now.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/could not tell/)).toBeNull();
});

test('an engine that is on and unread still says Station could not tell', async () => {
  serve(
    {
      ...baseView,
      status: { state: 'unknown', source: 'none', checkable: true },
    },
    // The mount check answers with the same unread status.
    () => ({
      view: {
        ...baseView,
        status: { state: 'unknown', source: 'none', checkable: true },
      },
    }),
  );
  renderPanel();
  expect(
    await screen.findByText('Station could not tell whether pi is signed in.'),
  ).toBeTruthy();
});

test('a recorded status keeps the last known state when the engine is off, with a date when it is not from today', async () => {
  const old = new Date(Date.now() - 3 * 86_400_000);
  serve(recorded(old.toISOString()));
  renderPanel({ engineOn: false });
  const day = old.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });
  expect(
    await screen.findByText(
      new RegExp(`own status check said so on ${day} at `),
    ),
  ).toBeTruthy();
});

test('a recorded status from today carries the time and no date', async () => {
  serve(recorded(new Date().toISOString()));
  renderPanel({ engineOn: false });
  const text = (await screen.findByText(/own status check said so at /))
    .textContent;
  expect(text).not.toMatch(/said so on /);
});

test('"Setup required" offers the sign-in, and reads nothing until it is opened', async () => {
  const { ACPConnectionSetupStatus } = await import(
    '../components/acp-connections/ACPConnectionSetupStages'
  );
  const calls = serve(baseView);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ACPConnectionSetupStatus
        stage="result"
        label="Setup required"
        error={null}
        reason={{
          message: 'Authentication required: Sign in to pi first',
          phase: 'session creation',
        }}
        pending={false}
        engineName="pi"
        connectionId="pi"
      />
    </QueryClientProvider>,
  );
  const open = screen.getByRole('button', { name: 'Sign in to pi' });
  expect(calls).toEqual([]);
  fireEvent.click(open);
  expect(await screen.findByText('Not checked')).toBeTruthy();
  expect(calls[0]?.path).toBe('/acp/connections/pi/sign-in');
});

test.each(['connection', 'authority', 'host', 'disconnect'] as const)(
  'switching %s resets discovery and unsaved key drafts',
  async (change) => {
    const checks: string[] = [];
    const writes: { identity: string; body: unknown }[] = [];
    const discovered = new Set<string>();
    setClientCredentialResolver(() => ({
      origin: scope?.apiBase ?? initialScope.apiBase,
      requestAuthority: scope,
      transport: async (url, init) => {
        const path = new URL(String(url)).pathname;
        const connectionId = path.split('/')[3];
        const identity = JSON.stringify([
          scope?.apiBase,
          scope?.authorityKey,
          connectionId,
        ]);
        if (path.endsWith('/sign-in/check')) {
          checks.push(identity);
          discovered.add(identity);
        }
        if (init?.method === 'PUT')
          writes.push({ identity, body: JSON.parse(String(init.body)) });
        const view = {
          ...baseView,
          connectionId,
          engineName: connectionId,
          methods: discovered.has(identity) ? [] : undefined,
          credentials: [{ name: 'SHARED_API_KEY', configured: false }],
        };
        return new Response(
          JSON.stringify({
            success: true,
            data: path.endsWith('/sign-in/attempt') ? null : view,
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      },
    }));
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const panel = (connectionId: string) => (
      <QueryClientProvider client={client}>
        <EngineSignInPanel connectionId={connectionId} />
      </QueryClientProvider>
    );
    const mounted = render(panel('pi'));
    const input = (await screen.findByLabelText(
      'SHARED_API_KEY',
    )) as HTMLInputElement;
    await waitFor(() => expect(checks).toHaveLength(1));
    fireEvent.change(input, { target: { value: 'unsaved-fixture-draft' } });
    let nextConnection = 'pi';
    if (change === 'connection') nextConnection = 'goose';
    else if (change === 'authority')
      scope = { ...initialScope, authorityKey: 'different-operator' };
    else if (change === 'host')
      scope = {
        ...initialScope,
        apiBase: 'https://other-sign-in.example.test',
      };
    else {
      scope = undefined;
      mounted.rerender(panel('pi'));
      expect(screen.queryByLabelText('SHARED_API_KEY')).toBeNull();
      scope = initialScope;
    }
    if (change !== 'disconnect')
      client.setQueryData(
        [
          'engine-sign-in',
          scope?.apiBase,
          scope?.authorityKey,
          nextConnection,
          'view',
        ],
        {
          ...baseView,
          connectionId: nextConnection,
          engineName: nextConnection,
          methods: undefined,
          credentials: [{ name: 'SHARED_API_KEY', configured: false }],
        },
      );
    mounted.rerender(panel(nextConnection));
    const nextInput = (await screen.findByLabelText(
      'SHARED_API_KEY',
    )) as HTMLInputElement;
    expect(nextInput.value).toBe('');
    if (change !== 'disconnect')
      await waitFor(() => expect(checks).toHaveLength(2));
    expect(writes).toEqual([]);
    fireEvent.change(nextInput, { target: { value: 'new-fixture-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() =>
      expect(writes).toEqual([
        {
          identity: JSON.stringify([
            scope?.apiBase,
            scope?.authorityKey,
            nextConnection,
          ]),
          body: { value: 'new-fixture-key' },
        },
      ]),
    );
  },
);

const bundleView = {
  connectionId: 'kiro-kas-bundle',
  engineName: 'Kiro (KAS, no CLI)',
  status: {
    state: 'unauthenticated',
    source: 'station-vault',
    observedAt: '2026-11-13T10:00:00.000Z',
    checkable: false,
  },
  credentials: [],
  allowed: { signIn: true, terminal: false },
  hostAuth: {
    status: { owner: 'station', state: 'signed-out', issueCount24h: 0 },
    identities: ['builder-id', 'identity-center'],
    policy: 'allowed',
    install: {
      installId: 'kiro-kas',
      version: '0.66.104',
      state: { kind: 'not-installed' },
      number: 'fixture.1',
    },
    allowed: { install: true },
  },
};

test('an engine Station signs in: install with consent, then a Builder ID sign-in shows the code and opens the link only on request', async () => {
  let login: unknown = null;
  const calls = serve(bundleView, (call) => {
    if (call.path.endsWith('/managed-install'))
      return {
        data: {
          kind: 'installing',
          startedAt: '2026-11-13T10:00:01.000Z',
          receivedBytes: 0,
          totalBytes: 54_000_000,
        },
      };
    if (call.path.endsWith('/host-auth/login')) {
      if (call.method === 'POST')
        login = {
          kind: 'kiro.oidc-access-token',
          phase: 'awaiting-approval',
          startedAt: '2026-11-13T10:00:02.000Z',
          expiresAt: '2026-11-13T10:10:02.000Z',
          verificationUri:
            'https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH',
          userCode: 'ABCD-EFGH',
        };
      return { data: login };
    }
    return undefined;
  });
  renderPanel();
  expect(
    await screen.findByText(/Station keeps .*sign-in itself/),
  ).toBeTruthy();
  // No engine handshake for an engine Station signs in.
  expect(calls.some((call) => call.path.endsWith('/sign-in/check'))).toBe(
    false,
  );
  expect(
    screen.getByText(
      /checked against pinned checksums and installed read-only/,
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  await waitFor(() =>
    expect(
      calls.find((call) => call.path.endsWith('/managed-install'))?.body,
    ).toBe(JSON.stringify({ consent: true, number: 'fixture.1' })),
  );

  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByText('ABCD-EFGH')).toBeTruthy();
  const start = calls.find(
    (call) => call.path.endsWith('/host-auth/login') && call.method === 'POST',
  );
  expect(JSON.parse(start?.body ?? '{}')).toEqual({ identity: 'builder-id' });
  expect(openLink).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open link' }));
  expect(openLink).toHaveBeenCalledWith(
    'https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH',
  );
});

test('an engine Station downloads waits for another installation: said at the press, and free again by itself', async () => {
  const { install } = bundleView.hostAuth;
  const says = 'Goose is being installed. Wait for it to finish.';
  let other: string | undefined = 'Goose';
  const view = () => ({
    ...bundleView,
    hostAuth: {
      ...bundleView.hostAuth,
      install: { ...install, number: 'fixture.2', ...(other ? { other } : {}) },
    },
  });
  const calls = serve(bundleView, (call) => {
    if (call.path.endsWith('/managed-install'))
      return refusal(409, { success: false, error: says });
    if (call.path.endsWith('/sign-in')) return { data: view() };
    return undefined;
  });
  renderPanel();
  const button = await screen.findByRole('button', { name: 'Install' });
  expect(screen.queryByText(says)).toBeNull();
  fireEvent.click(button);
  expect(await screen.findByText(says)).toBeTruthy();
  other = undefined;
  await waitFor(() => expect(screen.queryByText(says)).toBeNull(), {
    timeout: 5_000,
  });
  expect(
    calls.filter((call) => call.path.endsWith('/managed-install')),
  ).toHaveLength(1);
});

test('a download this device may not start says what Station answered', async () => {
  const says = 'This device is not allowed to install engines.';
  serve(bundleView, (call) =>
    call.path.endsWith('/managed-install')
      ? refusal(403, {
          success: false,
          code: 'engine-install-not-granted',
          error: says,
        })
      : undefined,
  );
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
  expect(await screen.findByText(says)).toBeTruthy();
});

test('a download shows how far it is, also after leaving the page and coming back', async () => {
  const { install } = bundleView.hostAuth;
  const at = (receivedBytes: number, totalBytes?: number) => ({
    ...bundleView,
    hostAuth: {
      ...bundleView.hostAuth,
      install: {
        ...install,
        state: {
          kind: 'installing',
          startedAt: '2026-11-13T10:00:01.000Z',
          receivedBytes,
          ...(totalBytes ? { totalBytes } : {}),
        },
      },
    },
  });
  // Its size isn't known yet: a bar without a number.
  let now = at(0);
  const calls = serve(bundleView, (call) =>
    call.path.endsWith('/sign-in') ? { data: now } : undefined,
  );
  const page = renderPanel();
  const bar = () =>
    screen.findByRole<HTMLProgressElement>('progressbar', {
      name: 'Download of Kiro (KAS, no CLI)',
    });
  expect((await bar()).hasAttribute('value')).toBe(false);
  expect(screen.queryByText(/ MB$/)).toBeNull();
  expect(screen.getByText('This finishes by itself.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^(Install|Stop)/ })).toBeNull();
  now = at(3_400_000, 54_000_000);
  expect(
    await screen.findByText('3 of 54 MB', undefined, { timeout: 5_000 }),
  ).toBeTruthy();
  page.unmount();
  now = at(20_000_000, 54_000_000);
  renderPanel();
  expect(await screen.findByText('20 of 54 MB')).toBeTruthy();
  expect((await bar()).value).toBe(20_000_000);
  expect(screen.getByText('This finishes by itself.')).toBeTruthy();
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
});

test('Identity Center needs a start URL and region before it can start', async () => {
  const calls = serve(bundleView, (call) =>
    call.path.endsWith('/host-auth/login') ? { data: null } : undefined,
  );
  renderPanel();
  await screen.findByText(/Station keeps .*sign-in itself/);
  fireEvent.change(screen.getByLabelText('Sign in with'), {
    target: { value: 'identity-center' },
  });
  const submit = screen.getByRole('button', {
    name: 'Sign in',
  }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Start URL'), {
    target: { value: 'https://acme.awsapps.com/start' },
  });
  fireEvent.change(screen.getByLabelText('Region'), {
    target: { value: 'eu-central-1' },
  });
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await waitFor(() =>
    expect(
      JSON.parse(
        calls.find(
          (call) =>
            call.path.endsWith('/host-auth/login') && call.method === 'POST',
        )?.body ?? '{}',
      ),
    ).toEqual({
      identity: 'identity-center',
      startUrl: 'https://acme.awsapps.com/start',
      region: 'eu-central-1',
    }),
  );
});

test('a signed-in engine offers sign-out; an installed one shows its version', async () => {
  const calls = serve(
    {
      ...bundleView,
      status: { ...bundleView.status, state: 'authenticated' },
      hostAuth: {
        ...bundleView.hostAuth,
        status: {
          owner: 'station',
          state: 'signed-in',
          identity: { kind: 'builder-id', region: 'us-east-1' },
          accessExpiresAt: '2026-11-13T11:00:00.000Z',
          issueCount24h: 2,
        },
        install: {
          ...bundleView.hostAuth.install,
          state: { kind: 'installed', version: '0.66.104' },
        },
      },
    },
    (call) =>
      call.path.endsWith('/host-auth/login') ? { data: null } : undefined,
  );
  renderPanel();
  expect(
    await screen.findByText('Kiro (KAS, no CLI) 0.66.104 is installed.'),
  ).toBeTruthy();
  expect(screen.getByText('Signed in with AWS Builder ID.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.path.endsWith('/host-auth/sign-out') && call.method === 'POST',
      ),
    ).toBe(true),
  );
});

test('where the engine keeps its sign-in is said only when the engine keeps it', async () => {
  serve(bundleView);
  const { unmount } = renderPanel();
  await screen.findByText(/Station keeps .*sign-in itself/);
  expect(
    screen.queryByText('The engine keeps its own sign-in on this computer.'),
  ).toBeNull();
  unmount();

  serve(baseView);
  renderPanel();
  expect(
    await screen.findByText(
      'The engine keeps its own sign-in on this computer.',
    ),
  ).toBeTruthy();
});

test('on the Station computer, Google or GitHub starts a social sign-in and opens the Kiro page only on request', async () => {
  let login: unknown = null;
  const portal =
    'https://app.kiro.dev/signin?state=s&code_challenge=c&code_challenge_method=S256&redirect_uri=http%3A%2F%2Flocalhost%3A3128&redirect_from=kirocli';
  const calls = serve(
    {
      ...bundleView,
      hostAuth: {
        ...bundleView.hostAuth,
        identities: ['builder-id', 'identity-center', 'social'],
      },
    },
    (call) => {
      if (!call.path.endsWith('/host-auth/login')) return undefined;
      if (call.method === 'POST')
        login = {
          kind: 'kiro.oidc-access-token',
          phase: 'awaiting-approval',
          startedAt: '2026-11-13T10:00:02.000Z',
          expiresAt: '2026-11-13T10:05:02.000Z',
          authorizationUrl: portal,
        };
      return { data: login };
    },
  );
  renderPanel();
  await screen.findByText(/Station keeps .*sign-in itself/);
  expect(
    screen.queryByText(/needs a browser on the computer Station runs on/),
  ).toBeNull();
  fireEvent.change(screen.getByLabelText('Sign in with'), {
    target: { value: 'social' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(
    await screen.findByText(
      'Finish signing in to Kiro in the browser on this computer.',
    ),
  ).toBeTruthy();
  expect(
    JSON.parse(
      calls.find(
        (call) =>
          call.path.endsWith('/host-auth/login') && call.method === 'POST',
      )?.body ?? '{}',
    ),
  ).toEqual({ identity: 'social' });
  expect(openLink).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open sign-in page' }));
  expect(openLink).toHaveBeenCalledWith(portal);
});

test('from another device, Google or GitHub is not offered and the panel says why', async () => {
  serve(
    {
      ...bundleView,
      hostAuth: {
        ...bundleView.hostAuth,
        socialSignIn: 'needs-browser-on-host',
      },
    },
    (call) =>
      call.path.endsWith('/host-auth/login') ? { data: null } : undefined,
  );
  renderPanel();
  await screen.findByText(/Station keeps .*sign-in itself/);
  expect(
    screen.getByText(
      'Google and GitHub sign-in needs a browser on the computer Station runs on.',
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('option', { name: 'Google or GitHub' })).toBeNull();
  expect(screen.getByRole('option', { name: 'AWS Builder ID' })).toBeTruthy();
});

test('a social sign-in is named by its provider', async () => {
  serve(
    {
      ...bundleView,
      status: { ...bundleView.status, state: 'authenticated' },
      hostAuth: {
        ...bundleView.hostAuth,
        status: {
          owner: 'station',
          state: 'signed-in',
          identity: { kind: 'social', provider: 'github' },
          issueCount24h: 0,
        },
      },
    },
    (call) =>
      call.path.endsWith('/host-auth/login') ? { data: null } : undefined,
  );
  renderPanel();
  expect(await screen.findByText('Signed in with GitHub.')).toBeTruthy();
});

test('a social sign-in that timed out says what to do instead', async () => {
  serve(
    {
      ...bundleView,
      hostAuth: {
        ...bundleView.hostAuth,
        identities: ['builder-id', 'identity-center', 'social'],
      },
    },
    (call) =>
      call.path.endsWith('/host-auth/login')
        ? {
            data: {
              kind: 'kiro.oidc-access-token',
              phase: 'failed',
              startedAt: '2026-11-13T10:00:02.000Z',
              expiresAt: '2026-11-13T10:05:02.000Z',
              failure: 'expired',
              reason:
                'No answer came back from the browser in time. If the browser is not on the computer Station runs on, use AWS Builder ID or IAM Identity Center.',
            },
          }
        : undefined,
  );
  renderPanel();
  expect(
    await screen.findByText(/did not finish\. No answer came back/),
  ).toBeTruthy();
});

test('reads the sign-in once on the first return, so a Keychain question cannot ask in a circle', async () => {
  const calls = serve({
    ...baseView,
    status: {
      state: 'unauthenticated',
      source: 'status-command',
      checkable: true,
    },
    methods: [],
    signInHint: 'Run pi login on the computer Station runs on.',
  });
  renderPanel();
  await screen.findByText('Run pi login on the computer Station runs on.');
  const reads = () =>
    calls.filter(
      (call) => call.method === 'GET' && call.path.endsWith('/sign-in'),
    ).length;
  await waitFor(() => expect(reads()).toBeGreaterThan(0));
  const before = reads();

  vi.useFakeTimers();
  try {
    for (let i = 0; i < 4; i += 1) {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(5_000);
    }
  } finally {
    vi.useRealTimers();
  }
  expect(reads()).toBe(before + 1);
});

const refusal = (status: number, body: unknown) => ({
  answer: new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }),
});

test.each([
  [
    'a turned-down sign-in',
    409,
    {
      success: false,
      code: 'engine-sign-in-refused',
      error: 'A sign-in for this engine is already running.',
    },
    'A sign-in for this engine is already running.',
  ],
  [
    'a device without the right',
    403,
    {
      success: false,
      code: 'engine-login-not-granted',
      error: 'Sign-in access is disabled for this device.',
    },
    'Sign-in access is disabled for this device.',
  ],
  [
    'a guard in front of the routes',
    403,
    { success: false, error: 'insufficient_scope' },
    'Station refused this change.',
  ],
  [
    'a proxy in between',
    502,
    '<html>Bad gateway</html>',
    'Try again in a moment.',
  ],
])(
  '%s says why, and never shows a machine word',
  async (_, status, body, sentence) => {
    serve(
      {
        ...baseView,
        methods: [],
        credentials: [{ name: 'PI_KEY', configured: false }],
      },
      (call) => (call.method === 'PUT' ? refusal(status, body) : undefined),
    );
    renderPanel();
    const field = await screen.findByLabelText('PI_KEY');
    fireEvent.change(field, { target: { value: 'typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    expect((await screen.findByRole('alert')).textContent).toBe(sentence);
  },
);
