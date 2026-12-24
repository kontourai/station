import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  describeShortNameRemains,
  type ShortNameRemains,
  stationShortNames,
} from '../project-short-names.js';

const temp = trackTempDirs();

/** Station's real sources; only Tasks and chats come from the test. */
function station(
  given: {
    tasks?: string[];
    chats?: { chatId: string; projectSlug: string }[];
  } = {},
) {
  const homeDir = temp('project-short-names-');
  const report = vi.fn();
  const chatProjects = vi.fn(async () => given.chats ?? []);
  const put = (path: string, content: unknown) => {
    mkdirSync(join(homeDir, path, '..'), { recursive: true });
    writeFileSync(
      join(homeDir, path),
      typeof content === 'string' ? content : JSON.stringify(content),
      { mode: 0o600 },
    );
    return () => rmSync(join(homeDir, path));
  };
  return {
    put,
    report,
    chatProjects,
    names: stationShortNames({
      homeDir,
      events: { chatProjects },
      tasks: () => (given.tasks ?? []).map((projectId) => ({ projectId })),
      report,
    }),
  };
}
const CHAT = 'agents/scout/memory/conversations/c1.json';

test('a name nobody ever used is free', async () => {
  const f = station();
  expect(await f.names.free('pier')).toBe('pier');
  await expect(f.names.assertFree('pier')).resolves.toBeUndefined();
  expect(f.report).not.toHaveBeenCalled();
});

test('says that a short name is used and what is free, and not by what', async () => {
  const f = station({ tasks: ['pier', 'PIER-2'] });
  await expect(f.names.assertFree('Pier')).rejects.toThrow(
    /^The short name “Pier” is already used\. “Pier-3” is free\.$/,
  );
});

test('a Project that is there keeps its name, in any spelling, also a damaged one', async () => {
  const f = station();
  f.put('projects/Pier/project.json', '{"id"');
  expect(await f.names.free('pier')).toBe('pier-2');
});

test.each([
  ['one of its chats', { id: 'c1', metadata: { projectSlug: 'pier' } }, true],
  ['a chat of another Project', { metadata: { projectSlug: 'pie' } }, false],
  [
    'a damaged one that still says it',
    '{"metadata":{"projectSlug":"pier"',
    true,
  ],
])('a stored chat counts: %s', async (_, content, used) => {
  const f = station();
  const remove = f.put(CHAT, content);
  expect(await f.names.free('pier')).toBe(used ? 'pier-2' : 'pier');
  // The last thing goes, and the name is free again.
  remove();
  expect(await f.names.free('pier')).toBe('pier');
});

test.each([
  [{ name: 'Scout', project: 'pier' }, 'pier-2'],
  [{ name: 'Scout' }, 'pier'],
  ['{"name":"Scout","project":"pier"', 'pier-2'],
])('an agent counts by its own file: %j', async (content, free) => {
  const f = station();
  f.put('agents/scout/agent.json', content);
  expect(await f.names.free('pier')).toBe(free);
});

test('the work folder counts while something lies in it', async () => {
  const f = station();
  f.put('workspaces/pier/.DS_Store', '');
  expect(await f.names.free('pier')).toBe('pier');
  f.put('workspaces/pier/notes.md', 'Only here');
  expect(await f.names.free('pier')).toBe('pier-2');
});

test.each([
  ['agents/scout/agent.json', 'agents'],
  [CHAT, 'chats'],
  ['security/inbound-webhooks.json', 'webhooks'],
  ['config/delegation-grants.json', 'rules for delegated work'],
])(
  'while %s can’t be read, no name is known to be free, and the log says why',
  async (path, what) => {
    const f = station();
    f.put(path, '{"cut off');
    // A Project can still be made, with an ending nobody takes for a number.
    expect(await f.names.free('pier')).toMatch(/^pier-[a-z]{6}$/);
    expect(f.report).toHaveBeenCalledOnce();
    expect(f.report.mock.calls[0]![1]).toMatchObject({ what });
    await expect(f.names.assertFree('pier')).rejects.toThrow(
      /^Station can’t tell now whether the short name “pier” is free\. “pier-[a-z]{6}” is\.$/,
    );
  },
);

test('a damaged list of deletions isn’t lost in silence', async () => {
  const f = station();
  f.put('config/project-deletions.json', '[{"id":');
  await f.names.free('pier');
  expect(f.report).toHaveBeenCalled();
});

test('reads everything once, however many names are taken', async () => {
  const f = station({
    chats: [{ chatId: 'c1', projectSlug: 'pier' }],
    tasks: ['pier-2', 'pier-3', 'pier-4', 'PIER-5'],
  });
  await expect(f.names.assertFree('pier')).rejects.toMatchObject({
    suggestedSlug: 'pier-6',
  });
  expect(f.chatProjects).toHaveBeenCalledOnce();
});

test('a chat that is kept twice is one chat, and one of two Projects keeps both names', async () => {
  const f = station({
    chats: [
      { chatId: 'c1', projectSlug: 'pier' },
      { chatId: 'c1', projectSlug: 'ferry' },
    ],
  });
  f.put(CHAT, { id: 'c1', metadata: { projectSlug: 'pier' } });
  expect((await f.names.remains('pier')).chats).toBe(1);
  expect(await f.names.free('pier')).toBe('pier-2');
  expect(await f.names.free('ferry')).toBe('ferry-2');
});

test('names only what an earlier Project left', () => {
  const nothing: ShortNameRemains = {
    tasks: 0,
    chats: 0,
    agents: 0,
    automations: 0,
    schedules: 0,
    rules: 0,
    changes: 0,
    reviews: 0,
    folders: 0,
    deleting: 0,
  };
  const say = (some: Partial<ShortNameRemains>) =>
    describeShortNameRemains('Pier', { ...nothing, ...some });
  expect(say({})).toBeUndefined();
  expect(say({ tasks: 3, chats: 5, folders: 1 })).toBe(
    '“Pier” was here before. Its 3 Tasks, 5 chats and files in its folder will belong to it again.',
  );
  expect(say({ schedules: 1 })).toBe(
    '“Pier” was here before. Its 1 schedule will belong to it again.',
  );
});
