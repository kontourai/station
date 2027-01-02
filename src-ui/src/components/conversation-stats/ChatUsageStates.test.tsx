/** @vitest-environment jsdom */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { ConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import {
  SESSION_INVENTORY_V1,
  type SessionInventoryGroupPage,
} from '@kontourai/station-contracts/session-inventory';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  conversationCapabilitiesFromAuthority,
  type StationConnection,
} from '../../connections/station-connection';
import { conversationConnection } from '../conversation/__tests__/fixtures';
import { ChatDetailsUsage } from './ChatDetailsUsage';
import { SharedChatUsage } from './ContextPercentage';
import { canShowContextCache } from './canShowContextCache';
import { chatUsageSource } from './chatUsageSource';

const scope = {
  apiBase: 'https://usage-station.example.test',
  authorityKey: 'chat-usage-operator',
  isCurrent: () => true,
};
const fixture = vi.hoisted(() => ({
  stats: null as ConversationStatsResponse | null,
  models: [] as { id: string; name: string; type: string; config: object }[],
  compactionPreview: false,
}));
vi.mock('@kontourai/station-sdk', async (load) => {
  const sdk = await load<typeof import('@kontourai/station-sdk')>();
  return {
    ...sdk,
    useModelConnectionsQuery: () => ({ data: fixture.models }),
    useConversationUsageTreeQuery: (
      ...[conversationId, apiBase, options]: Parameters<
        typeof sdk.useConversationUsageTreeQuery
      >
    ) =>
      sdk.useConversationUsageTreeQuery(conversationId, apiBase, {
        ...options,
        enabled: Boolean(options?.readTarget),
      }),
  };
});
vi.mock('../../contexts/StatsContext', async (load) => {
  const { useStats } =
    await load<typeof import('../../contexts/StatsContext')>();
  return {
    useStats: (
      ...[
        agent,
        conversationId,
        apiBase,
        enabled,
        interval,
        station,
      ]: Parameters<typeof useStats>
    ) => {
      const relay = station?.routeKind === 'relay';
      const actual = useStats(
        agent,
        conversationId,
        apiBase,
        relay && enabled,
        interval,
        station,
      );
      return relay
        ? actual
        : { stats: fixture.stats, loading: false, refetch: vi.fn() };
    },
  };
});
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(fixture.compactionPreview ? ['context-compaction'] : []),
}));

beforeEach(() => {
  fixture.stats = null;
  fixture.models = [];
  fixture.compactionPreview = false;
});
afterEach(() => setClientCredentialResolver(undefined));

function mount(
  source: Partial<NonNullable<Parameters<typeof SharedChatUsage>[0]['source']>>,
  readTarget: StationConnection | null = null,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SharedChatUsage
        source={{
          apiBase: scope.apiBase,
          agentSlug: 'agent',
          conversationId: 'chat',
          scope,
          ...source,
        }}
        readTarget={readTarget}
      >
        <ChatDetailsUsage />
      </SharedChatUsage>
    </QueryClientProvider>,
  );
}

function serve(transport: (url: URL, method?: string) => Response) {
  const read = vi.fn(async (url: RequestInfo | URL, options?: RequestInit) =>
    transport(new URL(String(url)), options?.method),
  );
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: read,
  }));
  return read;
}

test('context inspection honors the current execution, host and replay boundaries', () => {
  const chat = { orchestrationProvider: 'station-agent' };
  const relay = { routeKind: 'relay' } as const;
  const replay = { sourceThreadId: 'previous', tapeEventCount: 2 };
  expect(canShowContextCache(chat, { provider: 'claude' }, null, true)).toBe(
    false,
  );
  expect(canShowContextCache(chat, null, relay, true)).toBe(false);
  expect(canShowContextCache({ ...chat, replay }, null, null, true)).toBe(
    false,
  );
  expect(
    canShowContextCache(
      {},
      { provider: 'station-agent' },
      { routeKind: 'host' },
      true,
    ),
  ).toBe(true);
});

test('cache numbers show only with Developer tools on', () => {
  const session = { provider: 'station-agent' } as const;
  const host = { routeKind: 'host' } as const;
  // One person with Developer tools off sees none.
  expect(canShowContextCache({}, session, host, false)).toBe(false);
  expect(canShowContextCache({}, session, host, true)).toBe(true);
  const source = (developerTools: boolean) =>
    chatUsageSource({
      apiBase: scope.apiBase,
      scope,
      poll: false,
      developerTools,
      session: {
        provider: 'station-agent',
      } as unknown as Parameters<typeof chatUsageSource>[0]['session'],
      chat: {
        id: 'chat',
        conversationId: 'chat/a',
        orchestrationProvider: 'station-agent',
        messages: [],
      } as unknown as Parameters<typeof chatUsageSource>[0]['chat'],
    });
  expect(source(false)?.showContextCache).toBe(false);
  expect(source(true)?.showContextCache).toBe(true);
});

test('Usage loads the memory breakdown for the selected chat and retries a failed read', async () => {
  let available = false;
  const read = serve((url, method) => {
    expect(method).toBe('GET');
    expect(url.href).toBe(
      `${scope.apiBase}/api/orchestration/conversations/chat%2Fa/context-cache`,
    );
    if (!available) return new Response(null, { status: 503 });
    return Response.json({
      success: true,
      data: {
        sessionId: 'chat/a',
        prompt: {
          turnId: 'turn-1',
          modelId: 'sonnet',
          inputTokens: 100,
          estimatedTokens: {
            systemAndTools: 10,
            memoryAndBrief: 25,
            messages: 65,
            toolWork: 0,
            delegated: 0,
          },
          cache: { state: 'unknown' },
        },
        compaction: { mode: 'full-history' },
      },
    });
  });
  const source = chatUsageSource({
    apiBase: scope.apiBase,
    scope,
    poll: false,
    developerTools: true,
    chat: {
      id: 'chat',
      conversationId: 'chat/a',
      agentSlug: agentId('writer'),
      agentName: 'Writer',
      title: 'Draft',
      status: 'idle',
      source: 'manual',
      messages: [],
      input: '',
      inputHistory: [],
      attachments: [],
      queuedMessages: [],
      createdAt: 0,
      updatedAt: 0,
      providerId: 'local-model',
      orchestrationProvider: 'station-agent',
    },
  });
  if (!source) throw new Error('Expected usage for the selected conversation');
  mount(source);
  await screen.findByText('Could not read context and cache');
  available = true;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  const memory = await screen.findByText('Memory and briefs');
  expect(memory.nextElementSibling?.textContent).toBe('25');
  expect(read).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
  'subscription selects the chat profile and honors account access (restricted = %s)',
  async (restricted) => {
    fixture.stats = {
      modelId: 'sonnet',
      turns: 6,
      toolCalls: 22,
      estimatedCost: 0.96,
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      measurement: { source: 'engine-events', provider: 'claude' },
    };
    const read = serve((url) => {
      expect(url.origin).toBe(scope.apiBase);
      if (url.pathname === '/api/auth/authority') {
        return Response.json({
          schemaVersion: 'station.authority-observation/v1',
          environmentId: 'usage-station',
          principal: { kind: 'human', id: 'human:local:operator' },
          grant: restricted
            ? {
                kind: 'device',
                deviceId: 'reader',
                grantedScopes: ['orchestration:read'],
              }
            : { kind: 'operator' },
        });
      }
      if (
        url.pathname === '/api/connections/agent/claude-work/account-usage' &&
        url.searchParams.get('profileRef') === 'work'
      ) {
        return Response.json({
          success: true,
          data: {
            status: 'ok',
            fetchedAt: new Date().toISOString(),
            exhausted: false,
            planLabel: 'Team Max',
            windows: [
              {
                id: 'short',
                label: '5-hour limit',
                usedPercent: 24,
                resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
              },
              { id: 'week', label: '7-day limit', usedPercent: 63 },
            ],
          },
        });
      }
      throw new Error(`Unexpected allowance request ${url.href}`);
    });
    mount({
      account: {
        kind: 'subscription',
        id: 'claude-work',
        name: 'Claude subscription',
        profileRef: 'work',
      },
      engineName: 'Claude Code',
      liveUsage: { contextTokens: 118_000, contextWindowTokens: 200_000 },
    });
    expect(
      screen.getByText('59% full · 118,000 of 200,000 tokens'),
    ).toBeTruthy();
    expect(
      screen.getByText('Claude Code compacts it on its own.'),
    ).toBeTruthy();
    expect(
      (await screen.findByText(/\$0\.9600 est\./)).closest('details')?.open,
    ).toBe(false);
    const account = within(
      screen.getByRole('region', { name: 'Account limits' }),
    );
    if (restricted) {
      expect(
        await account.findByText('Visible to the Station admin'),
      ).toBeTruthy();
      expect(account.queryByRole('meter')).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
    } else {
      expect(
        await account.findByRole('meter', { name: '5-hour limit: 76% left' }),
      ).toBeTruthy();
      expect(
        account.getByRole('meter', { name: '7-day limit: 37% left' }),
      ).toBeTruthy();
      expect(
        account.getByText('Shared by every chat on this account.'),
      ).toBeTruthy();
      expect(account.getByText('Team Max')).toBeTruthy();
      expect(
        read.mock.calls.map(([url]) => new URL(String(url)).pathname),
      ).toEqual([
        '/api/auth/authority',
        '/api/connections/agent/claude-work/account-usage',
      ]);
      expect(account.getByText(/Resets /)).toBeTruthy();
      expect(screen.getByText('More').closest('details')?.open).toBe(false);
      expect(screen.getByText('Tokens per turn')).toBeTruthy();
    }
  },
);

test.each([false, true])(
  'pay-per-use groups context and gates compaction (preview = %s)',
  async (enabled) => {
    fixture.compactionPreview = enabled;
    fixture.models = [
      {
        id: 'bedrock-work',
        name: 'Amazon Bedrock · Work',
        type: 'bedrock',
        config: {},
      },
    ];
    fixture.stats = {
      modelId: 'sonnet',
      turns: 2,
      toolCalls: 3,
      inputTokens: 80,
      outputTokens: 20,
      totalTokens: 100,
      contextWindowPercentage: 23,
      systemPromptTokens: 35,
      mcpServerTokens: 25,
      userMessageTokens: 55,
      assistantMessageTokens: 30,
      contextFilesTokens: 5,
      modelStats: {
        sonnet: {
          turns: 2,
          toolCalls: 3,
          inputTokens: 80,
          outputTokens: 20,
          totalTokens: 100,
        },
      },
      estimatedCost: 0.96,
      measurement: { source: 'station-memory' },
    };
    const read = serve((url, method) => {
      expect(url.pathname).toBe(
        '/api/orchestration/conversations/chat/compaction',
      );
      if (method === 'POST')
        return Response.json(
          { success: false, error: 'Provider diagnostic 1234' },
          { status: 500 },
        );
      return Response.json({
        success: true,
        data: {
          threshold: 80,
          autoEnabled: true,
          state: 'ready',
          currentSessionId: 'child',
        },
      });
    });
    mount({
      account: { kind: 'model', id: 'bedrock-work' },
      modelLabel: { id: 'sonnet', name: 'Claude Sonnet' },
    });
    expect(screen.getByText('23% full')).toBeTruthy();
    expect(
      screen
        .getByRole('meter', { name: 'Instructions and tools' })
        .getAttribute('value'),
    ).toBe('60');
    expect(screen.getByText('Amazon Bedrock · Work')).toBeTruthy();
    expect(screen.getByText('Pay per use. No allowance to show.')).toBeTruthy();
    expect(await screen.findByText('$0.9600 est.')).toBeTruthy();
    expect(
      screen.getByText('Reused from cache').nextElementSibling?.textContent,
    ).toBe('Not reported');
    const model = screen
      .getByText('Claude Sonnet', { selector: 'summary span' })
      .closest('summary')!;
    expect(model.closest('details')?.open).toBe(false);
    fireEvent.click(model);
    expect(screen.getByRole('textbox', { name: 'Model ID' })).toHaveProperty(
      'value',
      'sonnet',
    );
    expect(screen.queryByRole('button', { name: 'This chat' })).toBeNull();
    if (enabled) {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Compact now…' }),
      );
      expect(screen.getByText('Auto-compact at 80% · Settings')).toBeTruthy();
      const dialog = within(
        screen.getByRole('dialog', { name: 'Compact context now?' }),
      );
      fireEvent.click(dialog.getByRole('button', { name: 'Compact context' }));
      expect(await dialog.findByText('Try again in a moment.')).toBeTruthy();
      expect(dialog.queryByText('Provider diagnostic 1234')).toBeNull();
    } else {
      expect(screen.queryByText('Compact now…')).toBeNull();
      expect(read).not.toHaveBeenCalled();
    }
  },
);

test('sparse usage keeps measured counts and derives lower-bound tool outcomes from inventory rows', async () => {
  fixture.stats = {
    modelId: 'default',
    turns: 6,
    toolCalls: 22,
    measurement: { source: 'engine-events', provider: 'acp' },
  };
  const inventory: SessionInventoryGroupPage = {
    version: SESSION_INVENTORY_V1,
    scope: { kind: 'whole-session', sessionId: 'child' },
    group: {
      id: 'execution',
      owner: { owner: 'station.inventory', id: 'v1' },
      state: 'available',
      count: { kind: 'at-least', value: 5 },
      continuation: 'next-cursor',
      gaps: [],
      items: (['succeeded', 'failed', 'cancelled', 'unresolved'] as const).map(
        (terminalStatus, index) => ({
          kind: 'thread-tool-result',
          key: `tool:event-${index}`,
          owner: { owner: 'thread.canonical-events', id: 'v1' },
          relations: ['observed-during'],
          sessionId: 'child',
          eventId: `event-${index}`,
          turnId: 'turn-1',
          toolCallId: `tool-${index}`,
          name: 'Report',
          terminalStatus,
        }),
      ),
    },
  };
  serve((url) => {
    expect(url.pathname).toBe(
      '/api/orchestration/sessions/child/inventory/groups/execution',
    );
    expect(url.searchParams.get('scope')).toBe('whole-session');
    return Response.json({ success: true, data: inventory });
  });
  mount({ engineName: 'Goose', threadId: 'child' });
  expect(
    (await screen.findByText('Turns')).nextElementSibling?.textContent,
  ).toBe('6');
  expect(screen.getByText('Tool calls').nextElementSibling?.textContent).toBe(
    '22',
  );
  expect(screen.getByText('Not reported by Goose')).toBeTruthy();
  expect(screen.getByText('Context size')).toBeTruthy();
  expect(screen.queryByRole('meter')).toBeNull();
  const strip = within(
    await screen.findByRole('region', { name: 'Tool call outcomes' }),
  );
  expect(
    strip.getByRole('heading', { name: 'Tool calls · at least 4' }),
  ).toBeTruthy();
  for (const label of ['Succeeded', 'Failed', 'Cancelled', 'No result'])
    expect(strip.getByText(label).textContent).toContain('at least 1');
});

test('relay Usage reads the usage tree and live context without stats, inventory or account requests', async () => {
  const relay: StationConnection = {
    routeKind: 'relay',
    environmentId: 'build',
    stationName: 'Build Box',
    stationKey: 'build',
    targetApiBase: scope.apiBase,
    requestScope: scope,
    authorityNamespace: 'viewer',
    runtimeKey: 'build-runtime',
    binding: {
      version: 1,
      environmentId: 'build',
      stationName: 'Build Box',
      affinity: {
        kind: 'peer',
        sourceEnvironmentId: 'local',
        sourceConnectionId: 'local',
        principalNamespace: 'viewer',
      },
    },
    capabilities: conversationCapabilitiesFromAuthority(
      {
        schemaVersion: 'station.authority-observation/v1',
        environmentId: 'build',
        principal: { kind: 'human', id: 'human:local:operator' },
        grant: { kind: 'operator' },
      },
      { remote: true, mutationAllowed: false },
    ),
    isCurrent: () => true,
  };
  const read = serve((url) => {
    if (!url.pathname.endsWith('/usage-tree'))
      throw new Error(`Unexpected relay usage request ${url.pathname}`);
    return Response.json({
      success: true,
      data: {
        conversationId: 'chat',
        nodeCount: 1,
        root: {
          kind: 'conversation',
          id: 'chat',
          depth: 0,
          children: [],
          own: { totalTokens: 51, toolUses: 4 },
        },
        total: {
          tokens: { totalTokens: 51, complete: true },
          cost: { complete: false },
          partialReasons: [],
        },
      },
    });
  });
  mount(
    {
      threadId: 'relay-session',
      account: { kind: 'subscription', id: 'host-account', name: 'Host' },
      liveUsage: { contextPercent: 25 },
    },
    relay,
  );
  expect(
    await screen.findByText('Account limits stay on Build Box.'),
  ).toBeTruthy();
  expect(await screen.findAllByText('51', { exact: true })).not.toHaveLength(0);
  expect(screen.getByText('25%').parentElement?.textContent).toContain(
    'context used',
  );
  expect(
    screen.queryByRole('button', { name: 'Open on Build Box' }),
  ).toBeNull();
  expect(read.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(
    ['/api/orchestration/conversations/chat/usage-tree'],
  );
});

function subscriptionSource(station?: StationConnection, resolved = true) {
  const id = engineConnectionId('claude-work');
  const source = chatUsageSource({
    chat: {
      id: 'chat',
      conversationId: 'chat',
      currentSessionId: 'child',
      stationBinding: station?.binding,
      agentSlug: agentId('agent'),
      agentName: 'Agent',
      agentConnectionId: id,
      agentConnectionObservedFor: 'child',
      orchestrationProvider: 'claude',
      title: 'Review',
      source: 'manual',
      messages: [],
      input: '',
      inputHistory: [],
      attachments: [],
      queuedMessages: [],
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    },
    engine: resolved ? { name: 'Claude Code', config: {} } : undefined,
    execution: { agentConnectionId: id, credentialProfileRef: 'work' },
    station,
    scope,
    apiBase: scope.apiBase,
    poll: false,
    developerTools: false,
  });
  if (!source) throw new Error('Expected a chat usage source');
  return source;
}

test('a handoff never labels a cached engine reading as the successor’s context', () => {
  fixture.stats = {
    modelId: 'sonnet',
    turns: 3,
    toolCalls: 2,
    measurement: { source: 'engine-events', provider: 'claude' },
    contextWindowPercentage: 94,
  };
  const first = mount({ provider: 'codex' });
  expect(screen.getByRole('heading', { name: 'Context · Codex' })).toBeTruthy();
  expect(screen.getByText('Context not reported')).toBeTruthy();
  expect(screen.queryByRole('meter')).toBeNull();
  first.unmount();
  mount({
    provider: 'codex',
    liveUsage: { contextTokens: 0, contextWindowTokens: 200000 },
  });
  expect(
    screen.getByRole('meter', { name: 'Context used' }).getAttribute('value'),
  ).toBe('0');
  expect(screen.getByText('0% full · 0 of 200,000 tokens')).toBeTruthy();
  expect(screen.queryByText(/compacts it/)).toBeNull();
});

test('a missing engine record cannot prove the chat uses a subscription', () => {
  expect(subscriptionSource(undefined, false).account).toBeUndefined();
});

test('matching connection IDs cannot carry a host subscription into another Station', () => {
  const remote = conversationConnection('direct');
  const source = subscriptionSource(remote);
  expect(source.apiBase).toBe(remote.targetApiBase);
  expect(source.account).toBeUndefined();
  mount(source, remote);
  expect(
    screen.getByRole('heading', { name: 'Context · Claude Code' }),
  ).toBeTruthy();
  expect(screen.queryByLabelText('Reading account limits')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Account limits' })).toBeNull();
});
