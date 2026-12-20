// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

let integrations: unknown[] = [];
let integrationsError: Error | null = null;
const refetchIntegrations = vi.fn();
let pathname = '/customize/tools';
let detail: any;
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
  useIntegrationQuery: () => ({ data: detail }),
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
  useApplyIntegrationToolsMutation: () => ({ mutate: vi.fn() }),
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
