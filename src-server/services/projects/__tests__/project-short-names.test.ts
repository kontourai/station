import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  describeShortNameRemains,
  ProjectShortNames,
  type ShortNameSources,
} from '../project-short-names.js';

const temp = trackTempDirs();

function names(given: Partial<ShortNameSources> = {}) {
  const homeDir = temp('project-short-names-');
  const put = (path: string, text = '{}') => {
    mkdirSync(join(homeDir, path, '..'), { recursive: true });
    writeFileSync(join(homeDir, path), text);
    return () => rmSync(join(homeDir, path));
  };
  return {
    put,
    names: new ProjectShortNames({
      homeDir,
      taskProjects: () => [],
      chatProjects: () => [],
      agentProjects: async () => [undefined],
      automations: () => ({ sources: [], rules: [] }) as never,
      webhooks: () => ({ schemaVersion: 1 }),
      deleting: async () => [],
      ...given,
    }),
  };
}

test('a name nobody ever used is free', async () => {
  const f = names();
  expect(await f.names.free('pier')).toBe('pier');
  await expect(f.names.assertFree('pier')).resolves.toBeUndefined();
});

test.each<[string, Partial<ShortNameSources>]>([
  ['a Task', { taskProjects: () => ['pier'] }],
  ['a chat', { chatProjects: () => [{ chatId: 'c1', projectSlug: 'pier' }] }],
  ['an agent', { agentProjects: async () => ['pier'] }],
  [
    'an automation, also a paused one',
    {
      automations: () =>
        ({
          sources: [],
          rules: [{ enabled: false, action: { projectId: 'pier' } }],
        }) as never,
    },
  ],
  [
    'what may start an automation',
    {
      automations: () =>
        ({
          sources: [{ grants: [{ projectId: 'pier' }] }],
          rules: [],
        }) as never,
    },
  ],
  [
    'a webhook',
    {
      webhooks: () =>
        ({
          schemaVersion: 1,
          tokens: [{ starts: [{ agentId: 'scout', projectSlug: 'pier' }] }],
        }) as never,
    },
  ],
  ['a deletion that isn’t finished', { deleting: async () => ['pier'] }],
  ['a Task that spells it differently', { taskProjects: () => ['Pier'] }],
])('while %s names it, a short name isn’t given out', async (_, given) => {
  const f = names(given);
  expect(await f.names.free('pier')).toBe('pier-2');
  await expect(f.names.assertFree('pier')).rejects.toMatchObject({
    takenSlug: 'pier',
  });
});

test('says that a short name is used and what is free, and not by what', async () => {
  const f = names({ taskProjects: () => ['pier', 'pier-2'] });
  await expect(f.names.assertFree('pier')).rejects.toThrow(
    /^The short name “pier” is already used\. “pier-3” is free\.$/,
  );
});

test('a Project that is there keeps its name, in any spelling', async () => {
  const f = names();
  f.put('projects/Pier/project.json');
  expect(await f.names.free('pier')).toBe('pier-2');
});

test.each([
  ['one of its chats', '{"id":"c1","metadata":{"projectSlug":"pier"}}', true],
  [
    'a damaged one that names it',
    '{"id":"c1","metadata":{"projectSlug":"pier"',
    true,
  ],
  [
    'a chat of another Project',
    '{"id":"c1","metadata":{"projectSlug":"pie"}}',
    false,
  ],
])('a stored chat counts: %s', async (_, text, used) => {
  const f = names();
  const remove = f.put('agents/scout/memory/conversations/c1.json', text);
  expect(await f.names.free('pier')).toBe(used ? 'pier-2' : 'pier');
  // The last thing goes, and the name is free again.
  remove();
  expect(await f.names.free('pier')).toBe('pier');
});

test('the work folder counts while something lies in it', async () => {
  const f = names();
  f.put('workspaces/pier/.DS_Store');
  expect(await f.names.free('pier')).toBe('pier');
  const remove = f.put('workspaces/pier/notes.md');
  expect(await f.names.free('pier')).toBe('pier-2');
  remove();
  expect(await f.names.free('pier')).toBe('pier');
});

test('while something can’t be read, a name counts as used, and a Project can still be made', async () => {
  const f = names({
    webhooks: () => {
      throw new Error('Damaged');
    },
  });
  expect(await f.names.free('pier')).toMatch(/^pier-[0-9a-f]{6}$/);
  await expect(f.names.assertFree('pier')).rejects.toThrow(
    /^The short name “pier” is already used\. “pier-[0-9a-f]{6}” is free\.$/,
  );
});

test('names only what an earlier Project left', () => {
  const nothing = {
    tasks: 0,
    chats: 0,
    agents: 0,
    automations: 0,
    files: false,
    deleting: false,
  };
  const say = (some: Partial<typeof nothing>) =>
    describeShortNameRemains('Pier', { ...nothing, ...some });
  expect(say({})).toBeUndefined();
  expect(say({ tasks: 3, chats: 5, files: true })).toBe(
    '“Pier” was here before. Its 3 Tasks, 5 chats and files in its folder will belong to it again.',
  );
  expect(say({ chats: 1 })).toBe(
    '“Pier” was here before. Its 1 chat will belong to it again.',
  );
});

test('reads everything once, however many names are taken', async () => {
  const chatProjects = vi.fn(() => [{ chatId: 'c1', projectSlug: 'pier' }]);
  const f = names({
    chatProjects,
    taskProjects: () => ['pier-2', 'pier-3', 'pier-4', 'PIER-5'],
  });
  await expect(f.names.assertFree('pier')).rejects.toMatchObject({
    suggestedSlug: 'pier-6',
  });
  expect(chatProjects).toHaveBeenCalledOnce();
});

test('a chat that is kept twice is one chat', async () => {
  const f = names({
    chatProjects: () => [{ chatId: 'c1', projectSlug: 'pier' }],
  });
  f.put(
    'agents/scout/memory/conversations/c1.json',
    '{"id":"c1","metadata":{"projectSlug":"pier"}}',
  );
  expect((await f.names.remains('pier')).chats).toBe(1);
});
