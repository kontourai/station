import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { registerDiscovery } from '../commands/chat-discovery.js';
import { chatRegistry } from '../commands/chat-mcp-tools.js';
import { cliRequestScope } from '../commands/core-api.js';

const base = 'http://127.0.0.1:47197';
const registry = chatRegistry('read-only');
registerDiscovery(registry.register, base, 'read-only');
function call(name: string, args: Record<string, unknown> = {}) {
  const tool = registry.tools.get(name);
  if (!tool) throw new Error(`Missing ${name}`);
  return tool.run(args, new AbortController().signal);
}

const ok = (data: unknown) => Response.json({ success: true, data });
const row = {
  id: 'a',
  title: 'Fix billing',
  messageCount: 15,
  source: 'runtime',
  provider: 'codex',
  agentSlug: 'helper',
  projectSlug: 'main',
  model: 'fast',
  lifecycleState: 'running',
  observedWorkspace: { branch: 'fix/credits' },
  updatedAt: '2026-12-14T00:00:00Z',
  pullRequests: [
    {
      provider: 'github',
      host: 'github.com',
      ref: '24',
      repository: { owner: 'me', name: 'example' },
      status: { state: 'current', pullRequestState: 'open' },
    },
  ],
  private: 'omit',
};
const owner = { kind: 'station', stationId: 'station' };
const source = { providerId: 'station.messages', owner };
const calls: string[] = [];
let hidden = false;
beforeEach(() => {
  calls.length = 0;
  hidden = false;
  setClientCredentialResolver(() => ({
    credential: 'paired',
    origin: base,
    requestAuthority: { ...cliRequestScope(base), isCurrent: () => true },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer paired',
      );
      const { pathname, searchParams } = new URL(url);
      calls.push(pathname);
      if (pathname === '/api/conversations') {
        if (searchParams.get('source') === 'store') {
          expect(searchParams.get('excludeRuntime')).toBe('true');
          return ok({
            items: [{ id: 'f', title: 'saved', source: 'store' }],
            hasMore: false,
          });
        }
        expect(searchParams.get('source')).toBe('runtime');
        if (searchParams.get('cursor') === 'legacy') {
          return ok({ items: [row], hasMore: true });
        }
        if (searchParams.get('cursor') === 'next')
          return ok({
            items: [{ ...row, id: 'old', archived: true }],
            hasMore: false,
            fileHistoryAvailable: true,
          });
        return ok({
          items: [
            row,
            { ...row, id: 'b', delegated: true },
            {
              ...row,
              id: 'c',
              forkProvenance: {
                forkedFrom: { sourceConversationId: 'hidden' },
              },
            },
          ],
          hasMore: true,
          nextCursor: 'next',
          fileHistoryAvailable: true,
        });
      }
      if (pathname === '/api/conversations/hidden')
        return Response.json({ success: false }, { status: 403 });
      if (pathname === '/api/orchestration/delegations')
        return ok({
          tasks: [
            {
              taskId: 'b',
              conversationId: 'b',
              parentTaskId: 'a',
              environment: { kind: 'current' },
            },
          ],
          truncated: false,
        });
      if (pathname === '/api/agents')
        return ok([
          {
            name: 'Helper',
            slug: 'helper',
            prompt: 'omit',
            engineId: 'codex',
            available: true,
            skills: ['debug'],
          },
        ]);
      if (pathname === '/api/projects')
        return ok([
          {
            name: 'Main',
            slug: 'main',
            defaultAgent: 'helper',
            workingDirectory: '/project',
            private: 'omit',
          },
        ]);
      if (pathname === '/api/search') {
        expect(JSON.parse(String(init.body)).filters).toEqual({
          kinds: ['session', 'message'],
          projectId: 'main',
        });
        return ok({
          version: UNIFIED_SEARCH_V1,
          state: 'partial',
          results: ['m1', 'm2'].map((messageId) => ({
            ...source,
            version: UNIFIED_SEARCH_V1,
            kind: 'message',
            id: messageId,
            key: messageId,
            scope: { sessionId: 'child' },
            title: 'Billing',
            snippet: 'credit',
            matchedFields: ['snippet'],
            currentness: { state: 'current', observedAt: row.updatedAt },
            relevance: 0.8,
            openIntent: {
              kind: 'session-message',
              sessionId: 'child',
              messageId,
            },
          })),
          sources: [
            {
              ...source,
              state: 'partial',
              reason: 'result-window',
              continuation: 'more',
            },
          ],
        });
      }
      if (pathname === '/api/conversations/child/read') {
        if (hidden) return Response.json({ success: false }, { status: 403 });
        return ok({ conversationId: 'a', messages: [{ text: 'omit' }] });
      }
      throw new Error(`Unexpected URL ${url}`);
    }),
  );
});
afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('discovery filters recorded chats and continues past empty pages to file history', async () => {
  const filters = {
    projectSlug: 'main',
    agentSlug: 'helper',
    engine: 'codex',
    statuses: ['running'],
    branch: 'fix/credits',
    hasPullRequest: true,
    titleContains: 'BILL',
    model: 'fast',
    updatedAfter: '2026-12-13T00:00:00Z',
    includeSubagents: false,
    includeForks: false,
  };
  const page = await call('list_chats', filters);
  expect(page).toMatchObject({
    chats: [
      {
        chatId: 'a',
        status: 'running',
        engine: 'codex',
        messageCount: 15,
        messageCountSource: 'inventory',
      },
    ],
    nextCursor: 'runtime:next',
    coverage: 'complete',
  });
  expect(JSON.stringify(page)).not.toContain('omit');
  expect(
    await call('list_chats', {
      cursor: 'runtime:next',
      includeArchived: false,
    }),
  ).toMatchObject({ chats: [], nextCursor: 'store:' });
  expect(await call('list_chats', { cursor: 'store:' })).toMatchObject({
    chats: [{ chatId: 'f' }],
    nextCursor: null,
  });
  await expect(call('list_chats', { cursor: 'malformed' })).rejects.toThrow(
    /Invalid chat cursor/,
  );
});
test('a parent filter follows only authorized related chats', async () => {
  expect(await call('list_chats', { parentChatId: 'a' })).toMatchObject({
    chats: [{ chatId: 'b' }],
  });
  expect(await call('list_chats', { parentChatId: 'hidden' })).toMatchObject({
    chats: [],
  });
  expect(calls).toContain('/api/conversations/hidden');
});
test('search preserves partial sources and resolves multiple indexed hits to one canonical chat', async () => {
  const page = await call('search_chats', {
    query: 'credit',
    projectSlug: 'main',
  });
  expect(page).toMatchObject({
    coverage: 'partial',
    continuations: [{ providerId: 'station.messages', token: 'more' }],
    results: [{ chatId: 'a' }, { chatId: 'a' }],
    nextCursor: 'runtime:next',
  });
  expect(page).toHaveProperty('matches.0.matchedFields', ['branch']);
  expect(calls.filter((path) => path.endsWith('/read'))).toHaveLength(1);
  expect(JSON.stringify(page)).not.toContain('omit');
  await call('search_chats', { query: 'credit', cursor: 'runtime:next' });
  expect(calls.filter((path) => path === '/api/search')).toHaveLength(1);
});
test('catalog summaries and details omit unlisted settings and prompts', async () => {
  const projects = await call('list_projects');
  const agent = await call('read_agent', { agentSlug: 'helper' });
  const project = await call('read_project', { projectSlug: 'main' });
  const agents = await call('list_agents');
  expect(projects).toMatchObject([{ workingDirectory: '/project' }]);
  expect(agents).toMatchObject({
    agents: [{ engineId: 'codex', available: true }],
  });
  expect(project).toMatchObject({ project: { defaultAgent: 'helper' } });
  expect(agent).toMatchObject({ agent: { skills: ['debug'] } });
  expect(JSON.stringify({ projects, project, agents, agent })).not.toContain(
    'omit',
  );
  await expect(call('read_agent', { agentSlug: 'unknown' })).rejects.toThrow(
    /unavailable/,
  );
});

test('an older host with no cursor reports partial discovery', async () => {
  expect(await call('list_chats', { cursor: 'runtime:legacy' })).toMatchObject({
    coverage: 'partial',
    nextCursor: null,
  });
});

test('root selection includes the visible ancestor and its delegated chat only', async () => {
  expect(await call('list_chats', { rootChatId: 'a' })).toMatchObject({
    chats: [{ chatId: 'a' }, { chatId: 'b' }],
  });
});

test('no indexed excerpts survive revoked chat access', async () => {
  hidden = true;
  const page = await call('search_chats', {
    query: 'x',
    projectSlug: 'main',
    continuations: [{ providerId: source.providerId, token: 't'.repeat(4096) }],
  });
  expect(page).toMatchObject({ results: [], coverage: 'partial' });
  expect(calls).toEqual(['/api/search', '/api/conversations/child/read']);
});
