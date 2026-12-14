import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../../../knowledge-store/adapters/markdown-folder.js';
import { createProjectNativeToolLoader } from '../project-native-tools.js';
import { resolveProjectMcpServers } from '../project-tools.js';

const temp = trackTempDirs();

test('Project tool delivery follows identity across renames and live folder preview changes', async () => {
  const project: ProjectConfig = {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'new-name',
    name: 'Research',
    createdAt: '2026-10-22T00:00:00Z',
    updatedAt: '2026-10-22T00:00:00Z',
  };
  const root: KnowledgeStoreRoot = {
    id: 'root:project-old-name',
    projectId: project.id,
    scope: { kind: 'project', projectSlug: 'old-name' },
    adapterId: 'kit-default-store',
    storeRoot: '/managed/store',
    displayName: 'Research documents',
    createdAt: project.createdAt,
  };
  let roots: KnowledgeStoreRoot[] = [root];
  const spec: AgentSpec = {
    name: 'Reader',
    prompt: '',
    tools: { mcpServers: [] },
  };
  const load = vi.fn(async () => []);
  const home = temp('project-tools-');
  let enabled = false;
  const folder = createMarkdownFolderDescriptor(home, () => enabled);
  const knowledge = {
    listRoots: async () => roots,
    listAdapters: () => [folder],
  };
  const resolve = createProjectNativeToolLoader({
    agentSpecs: new Map([['reader', spec]]),
    getProject: () => project,
    ...knowledge,
    loadTools: load,
  });
  await resolve('reader', project.slug);
  expect(load).toHaveBeenCalledWith(
    'reader',
    expect.objectContaining({
      tools: expect.objectContaining({ mcpServers: ['station-knowledge'] }),
    }),
  );
  load.mockClear();
  roots = [
    {
      ...root,
      projectId: '22222222-2222-4222-8222-222222222222',
      scope: { kind: 'project', projectSlug: project.slug },
    },
    {
      ...root,
      id: 'legacy',
      projectId: undefined,
      scope: { kind: 'project', projectSlug: project.slug },
    },
  ];
  expect(await resolve('reader', project.slug)).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  roots = [
    { ...root, readPolicy: { kind: 'author-private', ownerId: 'human:owner' } },
  ];
  expect(await resolve('reader', project.slug)).toBeUndefined();
  expect(load).not.toHaveBeenCalled();

  const path = temp('project-docs-');
  roots = [
    {
      ...root,
      adapterId: folder.id,
      storeRoot: path,
      folderIdentity: await markdownFolderIdentity(path),
      registrationId: '33333333-3333-4333-8333-333333333333',
    },
  ];
  for (const on of [false, true, false]) {
    enabled = on;
    expect(await resolveProjectMcpServers(project, knowledge, home)).toEqual(
      on ? ['station-knowledge'] : [],
    );
    await resolve('reader', project.slug);
    expect(load).toHaveBeenCalledTimes(on ? 1 : 0);
    load.mockClear();
  }
});
