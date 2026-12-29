// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({ isCurrent: () => true }),
}));

let integrations: unknown[] = [];
let integrationsError: Error | null = null;
const refetchIntegrations = vi.fn();
let pathname = '/customize/tools';
let detail: any;
const refetchDetail = vi.fn(async () => ({ data: detail }));
// true: offered and on; false: not offered; 'off': offered and off;
// 'loading': no preview data yet.
let trustPreview: boolean | 'off' | 'loading' = false;

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  // The REAL save and trust-review hooks, so requests travel the real
  // integrations fetcher (#2708); every other hook is a stub.
  useSaveIntegrationMutation: (
    await importOriginal<typeof import('@kontourai/station-sdk')>()
  ).useSaveIntegrationMutation,
  useDecideIntegrationTrustReviewMutation: (
    await importOriginal<typeof import('@kontourai/station-sdk')>()
  ).useDecideIntegrationTrustReviewMutation,
  useIntegrationsQuery: () => ({
    data: integrations,
    isLoading: false,
    error: integrationsError,
    refetch: refetchIntegrations,
  }),
  useAgentsQuery: () => ({ data: [] }),
  useIntegrationQuery: () => ({ data: detail, refetch: refetchDetail }),
  useSaveToolServerEnvironmentMutation: () => ({ reset: vi.fn() }),
  useFeaturePreviewsQuery: () => ({
    data:
      trustPreview === 'loading'
        ? undefined
        : trustPreview === false
          ? []
          : [
              {
                id: 'integration-content-trust',
                enabled: trustPreview === true,
              },
            ],
  }),
  useDeleteIntegrationMutation: () => ({ mutate: vi.fn() }),
  useReconnectIntegrationMutation: () => ({ mutate: vi.fn() }),
  useSetIntegrationRenderPermissionMutation: () => ({ mutate: vi.fn() }),
  useSetIntegrationEnabledMutation: () => ({ mutate: vi.fn() }),
  useApplyIntegrationToolsMutation: (
    await importOriginal<typeof import('@kontourai/station-sdk')>()
  ).useApplyIntegrationToolsMutation,
}));

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({
    pathname,
    navigate: navigateMock,
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

// These sections have their own tests and need a connected Station.
vi.mock('../views/integrations/IntegrationAccountSection', () => ({
  IntegrationAccountSection: () => null,
}));
vi.mock('../views/integrations/IntegrationEventsSection', () => ({
  IntegrationEventsSection: () => null,
}));
vi.mock('../components/LazyBoundary', () => ({
  LazyBoundary: () => null,
}));

import { IntegrationsView } from '../views/IntegrationsView';

function renderView() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <IntegrationsView />
    </QueryClientProvider>,
  );
}

describe('IntegrationsView (#771)', () => {
  beforeEach(() => {
    integrations = [];
    integrationsError = null;
    pathname = '/customize/tools';
    detail = undefined;
    trustPreview = false;
    refetchIntegrations.mockReset();
    navigateMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('refused edits leave the settings available without claiming they were saved', async () => {
    const { _setApiBase } = await vi.importActual<
      typeof import('@kontourai/station-sdk')
    >('@kontourai/station-sdk');
    _setApiBase('http://localhost');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          error: 'Validation failed',
          details: {
            formErrors: [],
            fieldErrors: {
              command: ['Command is required for stdio integrations'],
            },
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    pathname = '/customize/tools/mail';
    detail = { id: 'mail', kind: 'mcp', transport: 'stdio', command: 'node' };
    integrations = [detail];
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Reads mail' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));

    expect(await screen.findByText(/Could not confirm the save/)).toBeTruthy();
    expect(screen.getByLabelText('Description')).toHaveProperty(
      'value',
      'Reads mail',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost/integrations/mail',
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  describe('a tool server saved elsewhere while its page is open', () => {
    const opened = {
      id: 'mail',
      kind: 'mcp',
      displayName: 'Shared mailbox',
      description: 'Reads the team inbox.',
      transport: 'streamable-http',
      endpoint: 'https://mail.example.test/mcp',
      contentTrust: 'trusted',
      revision: 'first',
    };

    const outOfDate = {
      status: 409,
      body: {
        success: false,
        code: 'tool-server-changed',
        error: 'Nothing was saved.',
      },
    };

    async function openPage(
      answer: { status: number; body: object } = {
        status: 200,
        body: { success: true },
      },
    ) {
      const { _setApiBase } = await vi.importActual<
        typeof import('@kontourai/station-sdk')
      >('@kontourai/station-sdk');
      _setApiBase('http://localhost');
      const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
        Response.json(answer.body, { status: answer.status }),
      );
      vi.stubGlobal('fetch', fetchMock);
      pathname = '/customize/tools/mail';
      detail = opened;
      integrations = [detail];
      const client = new QueryClient();
      const page = () => (
        <QueryClientProvider client={client}>
          <IntegrationsView />
        </QueryClientProvider>
      );
      const view = render(page());
      fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
      return {
        saveElsewhere: (changes: Record<string, unknown>) => {
          detail = { ...detail, ...changes, revision: 'second' };
          view.rerender(page());
        },
        save: () =>
          fireEvent.click(screen.getByRole('button', { name: 'Save' })),
        sent: async () => {
          await waitFor(() => expect(fetchMock).toHaveBeenCalled());
          return JSON.parse(String(fetchMock.mock.calls[0][1].body));
        },
        fetchMock,
      };
    }
    const describeAs = (value: string) =>
      fireEvent.change(screen.getByLabelText('Description'), {
        target: { value },
      });

    test('a description saved here does not bring back trust, a command or an address', async () => {
      const page = await openPage();
      describeAs('Reads the inbox and the archive.');
      page.saveElsewhere({
        contentTrust: 'untrusted',
        endpoint: 'https://moved.example.test/mcp',
      });
      expect(screen.getByLabelText('Endpoint URL')).toHaveProperty(
        'value',
        'https://moved.example.test/mcp',
      );
      page.save();
      expect(await page.sent()).toEqual({
        kind: 'mcp',
        description: 'Reads the inbox and the archive.',
        expectedRevision: 'second',
      });
    });

    test('nor a command or its arguments', async () => {
      const page = await openPage();
      page.saveElsewhere({
        transport: 'stdio',
        endpoint: undefined,
        command: 'mail-reader',
        args: ['--inbox', 'team'],
      });
      describeAs('Reads the inbox.');
      page.saveElsewhere({ command: 'mail-reader-2', args: ['--safe'] });
      page.save();
      expect(await page.sent()).toEqual({
        kind: 'mcp',
        description: 'Reads the inbox.',
        expectedRevision: 'second',
      });
    });

    test('a running server is neither switched off nor given back its old command', async () => {
      const page = await openPage();
      page.saveElsewhere({
        enabled: true,
        transport: 'stdio',
        endpoint: undefined,
        command: 'mail-reader',
        args: ['--inbox', 'team'],
      });
      describeAs('Reads the inbox.');
      page.saveElsewhere({ command: 'mail-reader-2' });
      page.save();
      const sent = await page.sent();
      for (const field of ['enabled', 'transport', 'command', 'args'])
        expect(sent).not.toHaveProperty(field);
    });

    test('the same field changed on both sides is shown before it is saved', async () => {
      const page = await openPage();
      describeAs('Mine.');
      page.saveElsewhere({ description: 'Theirs.' });
      expect(screen.getByRole('button', { name: 'Compare' })).toBeTruthy();
      page.save();
      expect(page.fetchMock).not.toHaveBeenCalled();
      expect(screen.getByRole('alertdialog').textContent).toContain('Theirs.');
      fireEvent.click(
        screen.getByRole('button', { name: 'Replace with mine' }),
      );
      expect(await page.sent()).toMatchObject({
        description: 'Mine.',
        expectedRevision: 'second',
      });
    });

    test('raw JSON opened before the other save restores nothing either', async () => {
      const page = await openPage();
      fireEvent.click(screen.getByRole('button', { name: 'Raw JSON' }));
      const raw = screen.getByRole('textbox', {
        name: 'Raw MCP configuration',
      }) as HTMLTextAreaElement;
      fireEvent.change(raw, {
        target: {
          value: raw.value.replace('mail.example.test', 'mine.example.test'),
        },
      });
      page.saveElsewhere({ endpoint: 'https://moved.example.test/mcp' });
      page.save();
      expect(page.fetchMock).not.toHaveBeenCalled();
      expect(screen.getByRole('alertdialog').textContent).toContain(
        'moved.example.test',
      );
    });

    test('a refusal over the same field opens the comparison', async () => {
      const page = await openPage(outOfDate);
      const theirs = { ...opened, description: 'Theirs.', revision: 'second' };
      refetchDetail.mockImplementationOnce(async () => {
        page.saveElsewhere(theirs);
        return { data: theirs };
      });
      describeAs('Mine.');
      page.save();
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('Theirs.');
      expect(dialog.textContent).toContain('Mine.');
    });

    test('keeps a tool turned off elsewhere when another tool is switched off here', async () => {
      const page = await openPage({
        status: 200,
        body: { success: true, data: { restartRequired: false } },
      });
      page.saveElsewhere({
        probe: { ok: true, toolNames: ['read', 'archive'] },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Choose tools' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'archive' }));
      page.saveElsewhere({ disabledTools: ['read'] });
      page.save();
      expect(await page.sent()).toEqual({ disabledTools: ['read', 'archive'] });
    });

    test('a newer permission is compared before replacing it', async () => {
      trustPreview = true;
      const page = await openPage(outOfDate);
      const theirs = {
        ...opened,
        untrustedContentPermissions: { default: 'deny' },
        revision: 'second',
      };
      refetchDetail.mockImplementationOnce(async () => {
        page.saveElsewhere(theirs);
        return { data: theirs };
      });
      fireEvent.change(
        screen.getByLabelText('Default after untrusted content'),
        { target: { value: 'ask' } },
      );
      page.save();
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('deny');
      expect(dialog.textContent).toContain('ask');
      fireEvent.click(
        screen.getByRole('button', { name: 'Use the newer one' }),
      );
      expect(
        screen.getByLabelText('Default after untrusted content'),
      ).toHaveProperty('value', 'deny');
      expect(page.fetchMock).toHaveBeenCalledTimes(1);
    });

    test('a refused save over an unrelated edit applies only our change to the latest version', async () => {
      const page = await openPage();
      page.fetchMock.mockResolvedValueOnce(
        Response.json(outOfDate.body, { status: 409 }),
      );
      const theirs = {
        ...opened,
        endpoint: 'https://moved.example.test/mcp',
        revision: 'second',
      };
      refetchDetail.mockImplementationOnce(async () => {
        page.saveElsewhere(theirs);
        return { data: theirs };
      });
      describeAs('Mine.');
      page.save();
      await waitFor(() => expect(page.fetchMock).toHaveBeenCalledTimes(2));
      expect(JSON.parse(String(page.fetchMock.mock.calls[1][1].body))).toEqual({
        kind: 'mcp',
        description: 'Mine.',
        expectedRevision: 'second',
      });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByLabelText('Endpoint URL')).toHaveProperty(
        'value',
        'https://moved.example.test/mcp',
      );
    });
  });

  test('renders the list error state with retry when the integrations query fails', () => {
    integrationsError = new Error('tool servers unavailable');

    renderView();

    expect(screen.getByText("Couldn't load tool servers")).toBeTruthy();
    expect(screen.queryByText('No tool servers yet')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchIntegrations).toHaveBeenCalledTimes(1);
  });

  test('still shows the genuine empty state when nothing errored', () => {
    renderView();

    expect(screen.getByText('No tool servers yet')).toBeTruthy();
  });

  test('saves the edited trust policy through the integration API', async () => {
    const { _setApiBase } = await vi.importActual<
      typeof import('@kontourai/station-sdk')
    >('@kontourai/station-sdk');
    _setApiBase('http://localhost');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    pathname = '/customize/tools/mail';
    trustPreview = true;
    detail = {
      id: 'mail',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      contentTrust: 'untrusted',
      probe: {
        ok: true,
        toolCount: 1,
        checkedAt: '2026-01-01T00:00:00Z',
        tools: [{ name: 'send_reply' }],
      },
    };
    integrations = [detail];
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.change(
      await screen.findByLabelText('send_reply after untrusted content'),
      { target: { value: 'deny' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost/integrations/mail');
    expect(JSON.parse(request.body)).toMatchObject({
      untrustedContentPermissions: { tools: { send_reply: 'deny' } },
    });
    expect(JSON.parse(request.body)).not.toHaveProperty('contentTrust');
  });

  test.each([
    { preview: false, state: 'not offered' },
    { preview: 'off', state: 'offered and off' },
    { preview: 'loading', state: 'still loading' },
  ] as const)(
    'hides trust controls and omits trust fields on save when the preview is $state',
    async ({ preview }) => {
      const { _setApiBase } = await vi.importActual<
        typeof import('@kontourai/station-sdk')
      >('@kontourai/station-sdk');
      _setApiBase('http://localhost');
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      pathname = '/customize/tools/mail';
      trustPreview = preview;
      detail = {
        id: 'mail',
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        contentTrust: 'untrusted',
        untrustedContentPermissions: { default: 'deny' },
        trustReadOnlyHints: true,
      };
      integrations = [detail];
      renderView();
      fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
      // The rest of Advanced renders, so the absence below is the gate.
      fireEvent.change(screen.getByLabelText('Description'), {
        target: { value: 'Reads mail' },
      });
      expect(
        screen.queryByRole('heading', { name: 'Content and tool permissions' }),
      ).toBeNull();
      expect(screen.queryByLabelText('Content classification')).toBeNull();
      expect(
        screen.queryByLabelText('Default after untrusted content'),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const [url, request] = fetchMock.mock.calls[0];
      expect(url).toBe('http://localhost/integrations/mail');
      const body = JSON.parse(request.body);
      expect(body).toMatchObject({ description: 'Reads mail' });
      expect(body).not.toHaveProperty('contentTrust');
      expect(body).not.toHaveProperty('untrustedContentPermissions');
      expect(body).not.toHaveProperty('trustReadOnlyHints');
    },
  );

  test('shows the saved trust policy in its controls once the preview is on', () => {
    pathname = '/customize/tools/mail';
    trustPreview = true;
    detail = {
      id: 'mail',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      contentTrust: 'untrusted',
      untrustedContentPermissions: { default: 'deny' },
      trustReadOnlyHints: true,
    };
    integrations = [detail];
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(
      screen.getByRole('heading', { name: 'Content and tool permissions' }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Content classification')).toHaveProperty(
      'value',
      'untrusted',
    );
    expect(
      screen.getByLabelText('Default after untrusted content'),
    ).toHaveProperty('value', 'deny');
    expect(screen.getByLabelText('Trust read-only hints')).toHaveProperty(
      'checked',
      true,
    );
  });

  test.each([false, true])(
    'legacy trust settings ask for review (preview %s), are not editable, and keeping them posts the decision',
    async (preview) => {
      trustPreview = preview;
      const { _setApiBase } = await vi.importActual<
        typeof import('@kontourai/station-sdk')
      >('@kontourai/station-sdk');
      _setApiBase('http://localhost');
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      pathname = '/customize/tools/mail';
      detail = {
        id: 'mail',
        kind: 'mcp',
        transport: 'stdio',
        command: 'node',
        enabled: false,
        trustReview: {
          fields: [
            {
              field: 'permissions',
              value: { default: 'allow', tools: { send_reply: 'deny' } },
            },
            { field: 'trustReadOnlyHints', value: true },
          ],
        },
      };
      integrations = [detail];
      renderView();
      fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
      expect(await screen.findByText('Needs your review')).toBeTruthy();
      expect(screen.getByText('default allow, send_reply deny')).toBeTruthy();
      expect(screen.getByText('Trusted')).toBeTruthy();
      // Settings that are not loaded are not editable, preview or not.
      expect(
        screen.queryByLabelText('Default after untrusted content'),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'Keep these settings' }),
      );
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const [url, request] = fetchMock.mock.calls[0];
      expect(url).toBe('http://localhost/integrations/mail/trust-review');
      expect(request.method).toBe('POST');
      expect(JSON.parse(request.body)).toEqual({ decision: 'keep' });
    },
  );

  test('opens the unchecked tool server from its list row', () => {
    integrations = [
      {
        id: 'mail',
        kind: 'mcp',
        displayName: 'Mail',
        enabled: true,
      },
    ];

    renderView();

    expect(screen.getByText('Not checked yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Mail$/ }));
    expect(navigateMock).toHaveBeenCalledWith('/customize/tools/mail');
  });
});
