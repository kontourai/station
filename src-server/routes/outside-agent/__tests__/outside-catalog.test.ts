import { expect, test, vi } from 'vitest';
import {
  outsideMcpFixture,
  outsideMcpPayload as payload,
} from '../../../__test-utils__/outside-agent-mcp-fixture.js';
import type { OutsidePublicCatalog } from '../../../services/outside-agent/catalog.js';

function catalog() {
  const rows = (id: string) => ({
    slug: id,
    id,
    name: id,
    modelId: id,
    modelName: id,
    prompt: 'private prompt',
    profile: 'private profile',
    path: 'private path',
    variables: ['private variable'],
    sessionId: 'foreign-session',
    conversationId: 'foreign-conversation',
  });
  const list = async () =>
    [
      {
        scope: { kind: 'project', projectId: 'id-foreign' },
        metadata: rows('foreign'),
      },
      {
        scope: { kind: 'project', projectId: 'id-alpha' },
        metadata: rows('visible'),
      },
      { scope: { kind: 'global' }, metadata: rows('global') },
    ] as const;
  return {
    list_agents: vi.fn(list),
    list_models: vi.fn(list),
    list_skills: vi.fn(list),
    list_registry_skills: vi.fn(list),
    list_registry_integrations: vi.fn(list),
  } satisfies OutsidePublicCatalog;
}

test.each([
  ['list_agents', [{ slug: 'visible', name: 'visible' }]],
  ['get_agent', { slug: 'visible', name: 'visible' }],
  ['list_models', [{ modelId: 'visible', modelName: 'visible' }]],
  ['list_skills', [{ name: 'visible' }]],
  ['list_registry_skills', [{ id: 'visible' }]],
  ['list_registry_integrations', [{ id: 'visible' }]],
] as const)(
  '%s refuses foreign selectors and exposes only approved public fields',
  async (name, expected) => {
    const source = catalog();
    const f = await outsideMcpFixture(undefined, undefined, source);
    const { accessToken } = f.grant();
    const { session } = await f.initialize(accessToken);
    const tools = (
      await payload(await f.rpc(accessToken, 'tools/list', {}, session))
    ).result.tools;
    expect(tools).toContainEqual(
      expect.objectContaining({ name, annotations: { readOnlyHint: true } }),
    );
    const call = async (args: object) =>
      payload(
        await f.rpc(
          accessToken,
          'tools/call',
          { name, arguments: args },
          session,
        ),
      );
    const args = name === 'get_agent' ? { slug: 'visible' } : {};
    const read = source[name === 'get_agent' ? 'list_agents' : name];
    for (const selector of [
      { sessionId: 'foreign-session' },
      { conversationId: 'foreign-conversation' },
      { projectSlug: 'foreign' },
    ]) {
      expect((await call({ ...args, ...selector })).error.code).toBe(-32602);
    }
    expect(read).not.toHaveBeenCalled();
    const result = await call(args);
    expect(read).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: 'outside-agent',
        assurance: 'bearer-exposed',
        delegatingPrincipalId: 'operator',
        projectScope: { kind: 'project', projectId: 'id-alpha' },
      }),
    );
    expect(JSON.parse(result.result.content[0].text)).toEqual({
      success: true,
      data: expected,
    });
    if (name === 'get_agent') {
      const foreign = (await call({ slug: 'foreign' })).result;
      expect(foreign.isError).toBe(true);
      expect(foreign).toEqual((await call({ slug: 'absent' })).result);
    }
    read.mockRejectedValueOnce(new Error('private source detail'));
    const failed = (await call(args)).result;
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toContain('private');
  },
);

test('global public catalog excludes Project entries and cannot dispatch installation tools', async () => {
  const f = await outsideMcpFixture(undefined, undefined, catalog());
  const { accessToken } = f.grant(true);
  const { session } = await f.initialize(accessToken);
  const call = async (name: string) =>
    payload(
      await f.rpc(accessToken, 'tools/call', { name, arguments: {} }, session),
    );
  const result = (await call('list_agents')).result;
  expect(JSON.parse(result.content[0].text)).toEqual({
    success: true,
    data: [{ slug: 'global', name: 'global' }],
  });
  expect((await call('install_skill')).error.code).toBe(-32602);
});
