// @vitest-environment jsdom

/**
 * With Chat workspace on, the Switch agent dialog's Account row reads the
 * account-usage route for the chosen target alone, once it is chosen, and
 * only for a person the host grants access:manage (lane O, O-SQ1 items 3
 * and 5). Opening the dialog over several Agents starts no read per row.
 */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  type Mock,
  test,
  vi,
} from 'vitest';
import { ChatWorkspacePreviewContext } from '../app-shell/chat-workspace-preview';
import { ConversationHandoffDialog } from '../components/chat-dock/ConversationHandoffDialog';

const station = 'http://station.test';
const host = vi.hoisted(() => ({
  grant: 'operator' as 'operator' | 'reader',
  // How the account-usage route answers: a plan, a server failure, or a 403.
  usage: 'ok' as 'ok' | 'fail' | 'forbidden',
  // The Feature Previews on: Chat workspace unless a test turns it off.
  flags: ['chat-workspace'] as string[],
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: host.grant,
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  sendExecutionMessage: vi.fn(),
  handoffExecutionMessage: vi.fn(),
  getConversationHandoffStatus: vi.fn(),
}));
vi.mock('../lib/outboundQueue', () => ({
  outboundDispatch: { fenceConversationHandoff: vi.fn() },
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(host.flags),
}));
vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: () => ({
    agentConnections: ['claude', 'codex', 'gemini', 'kiro', 'opencode'].map(
      (id) => ({
        id,
        kind: 'agent',
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
      }),
    ),
    selectedProjectConfig: {
      agents: ['claude', 'codex', 'gemini', 'kiro', 'opencode'],
    },
    modelsForAgent: () => [{ id: 'model', name: 'Model' }],
    executionModelsForAgent: () => [{ id: 'model', name: 'Model' }],
    defaultEffectiveModelForAgent: () => ({
      id: 'model',
      source: 'agent default',
    }),
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useConversationContextBoundaryStatusQuery: () => ({ data: undefined }),
}));
vi.mock('../hooks/useOutboundQueueSnapshot', () => ({
  useOutboundQueueSnapshot: () => ({ status: 'ready', turns: [] }),
}));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});

const agents = ['claude', 'codex', 'gemini', 'kiro', 'opencode'].map(
  (slug) => ({
    slug,
    name: `${slug[0]!.toUpperCase()}${slug.slice(1)} agent`,
    available: true,
    engineDisplayName: slug,
    engineId: slug,
    execution: { agentConnectionId: slug },
  }),
);

let transport: Mock<
  (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>
>;
beforeEach(() => {
  host.grant = 'operator';
  host.usage = 'ok';
  host.flags = ['chat-workspace'];
  sessionStorage.clear();
  transport = vi.fn(async (input: URL | RequestInfo) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/auth/authority')
      return Response.json({
        schemaVersion: 'station.authority-observation/v1',
        environmentId: 'test',
        principal: { kind: 'human', id: 'human:local:operator' },
        grant:
          host.grant === 'operator'
            ? { kind: 'operator' }
            : {
                kind: 'device',
                deviceId: 'reader',
                grantedScopes: ['orchestration:read'],
              },
      });
    const usage = /^\/api\/connections\/agent\/([^/]+)\/account-usage$/.exec(
      path,
    );
    if (usage && host.usage === 'fail')
      return Response.json(
        { error: { code: 'internal_error', message: 'boom' } },
        { status: 500 },
      );
    if (usage && host.usage === 'forbidden')
      return Response.json(
        { error: { code: 'insufficient_scope' } },
        { status: 403 },
      );
    if (usage)
      return Response.json({
        success: true,
        data: {
          status: 'ok',
          fetchedAt: '2026-12-20T12:00:00Z',
          planLabel: `${usage[1]} plan`,
          windows: [
            {
              id: 'weekly',
              label: '7-day limit',
              usedPercent: 40,
              resetsAt: '2026-12-24T09:00:00Z',
            },
          ],
          exhausted: false,
        },
      });
    throw new Error(`Unexpected request: ${path}`);
  });
  setClientCredentialResolver(() => ({
    origin: station,
    requestAuthority: {
      apiBase: station,
      authorityKey: host.grant,
      isCurrent: () => true,
    },
    transport,
  }));
});
afterEach(() => setClientCredentialResolver(undefined));

const accountReads = () =>
  transport.mock.calls
    .map(([url]) => new URL(String(url)).pathname)
    .filter((path) =>
      /\/(account-usage|accounts|quota|credential-usage)$/.test(path),
    );

function renderDialog(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  dialogAgents: typeof agents = agents,
) {
  render(
    <QueryClientProvider client={client}>
      <ChatWorkspacePreviewContext.Provider
        value={{
          enabled: true,
          foldLeft: false,
          foldRight: false,
          foldSidebar: false,
          spanDock: false,
          workspaceWidth: 1000,
        }}
      >
        <ConversationHandoffDialog
          apiBase={station}
          conversationId="conversation-a"
          sessionId="session-a"
          currentAgentId="claude"
          projectSlug="project-a"
          agents={dialogAgents as never}
          projects={[{ slug: 'project-a', name: 'Project A' }] as never}
          initialMessage=""
          attachments={[]}
          onAccepted={vi.fn()}
          onDispatchStarted={vi.fn()}
          onDefiniteFailure={vi.fn()}
          onClose={vi.fn()}
        />
      </ChatWorkspacePreviewContext.Provider>
    </QueryClientProvider>,
  );
  return client;
}

test('the account row reads only the chosen target, once, and none on open', async () => {
  // The host's operator grant is already known, so a read on open would start
  // at mount; opening over five Agents still reads no account until one is
  // chosen.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(['engine-account-authority', station, 'operator'], {
    schemaVersion: 'station.authority-observation/v1',
    environmentId: 'test',
    principal: { kind: 'human', id: 'human:local:operator' },
    grant: { kind: 'operator' },
  });
  renderDialog(client);
  const account = () =>
    within(screen.getByRole('region', { name: 'Account limits' }));
  await act(async () => {});
  // No target is chosen yet: no account section, and no admin-only line.
  expect(screen.queryByRole('region', { name: 'Account limits' })).toBeNull();
  expect(screen.queryByText('Visible to the Station admin')).toBeNull();
  expect(
    client.getQueryCache().findAll({ queryKey: ['engine-accounts'] }),
  ).toEqual([]);
  expect(accountReads()).toEqual([]);
  fireEvent.click(screen.getByRole('radio', { name: /Kiro agent/ }));
  expect(await account().findByText('kiro plan · 60% left')).toBeTruthy();
  expect(accountReads()).toEqual(['/api/connections/agent/kiro/account-usage']);
});

test('with Chat workspace off, choosing a target draws no Account row and reads neither authority nor account usage', async () => {
  host.flags = [];
  const client = renderDialog();
  fireEvent.click(screen.getByRole('radio', { name: /Kiro agent/ }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(screen.queryByRole('region', { name: 'Account limits' })).toBeNull();
  expect(
    client.getQueryCache().findAll({ queryKey: ['engine-accounts'] }),
  ).toEqual([]);
  expect(transport).not.toHaveBeenCalled();
});

test('a person without access:manage sees the admin line and causes no account read', async () => {
  host.grant = 'reader';
  const client = renderDialog();
  fireEvent.click(screen.getByRole('radio', { name: /Kiro agent/ }));
  // The host's answer has arrived and been rendered: an admin would now read.
  await vi.waitFor(() =>
    expect(
      client.getQueryState(['engine-account-authority', station, 'reader'])
        ?.status,
    ).toBe('success'),
  );
  await act(async () => {});
  const account = within(
    screen.getByRole('region', { name: 'Account limits' }),
  );
  expect(account.getByText('Visible to the Station admin')).toBeTruthy();
  expect(
    client.getQueryCache().findAll({ queryKey: ['engine-accounts'] }),
  ).toEqual([]);
  expect(accountReads()).toEqual([]);
});

test('an admin choosing a target with no bound account is told so, not that limits are admin-only', async () => {
  renderDialog(
    undefined,
    agents.map((agent) =>
      agent.slug === 'kiro'
        ? { ...agent, execution: {} as { agentConnectionId: string } }
        : agent,
    ),
  );
  fireEvent.click(screen.getByRole('radio', { name: /Kiro agent/ }));
  const account = within(
    await screen.findByRole('region', { name: 'Account limits' }),
  );
  expect(account.getByText('No account for this chat')).toBeTruthy();
  expect(account.queryByText('Visible to the Station admin')).toBeNull();
  expect(accountReads()).toEqual([]);
});

test('a failed account read says so and retries, rather than claiming the limits are admin-only', async () => {
  host.usage = 'fail';
  renderDialog();
  fireEvent.click(screen.getByRole('radio', { name: /Kiro agent/ }));
  const account = within(
    await screen.findByRole('region', { name: 'Account limits' }),
  );
  await account.findByText(/Couldn’t read account limits/);
  expect(account.queryByText('Visible to the Station admin')).toBeNull();
  host.usage = 'ok';
  fireEvent.click(account.getByRole('button', { name: 'Retry' }));
  expect(await account.findByText('kiro plan · 60% left')).toBeTruthy();
});

test('a 403 from the account route reads as admin-only, not as a failure', async () => {
  host.usage = 'forbidden';
  renderDialog();
  fireEvent.click(screen.getByRole('radio', { name: /Kiro agent/ }));
  const account = within(
    await screen.findByRole('region', { name: 'Account limits' }),
  );
  await account.findByText('Visible to the Station admin');
  expect(account.queryByRole('button', { name: 'Retry' })).toBeNull();
});
