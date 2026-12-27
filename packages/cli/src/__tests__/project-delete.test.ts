import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { runCoreCommand } from '../commands/core.js';

const base = '--api-base=http://127.0.0.1:3999';
const requests: string[] = [];
let preview: () => Response;
let cleaned = true;
const printed: string[] = [];

beforeEach(() => {
  requests.length = 0;
  printed.length = 0;
  cleaned = true;
  preview = () =>
    Response.json({
      success: true,
      data: {
        removes: {
          layouts: 0,
          knowledgeDocuments: 10,
          memoryNotes: 3,
          libraryFiles: null,
          schedules: 0,
        },
        stops: { runningSessions: 1 },
        keeps: { tasks: 14, sessions: 0, knowledgeLibraries: ['Pier library'] },
      },
    });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation((line) => {
    printed.push(String(line));
  });
  vi.stubGlobal(
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${url.pathname}`);
      return url.pathname.endsWith('/deletion-preview')
        ? preview()
        : Response.json({ success: true, data: { cleaned } });
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const remove = (
  confirm: ((question: string) => Promise<boolean>) | null,
  ...flags: string[]
) => runCoreCommand('projects', ['delete', 'pier', base, ...flags], confirm);
const asked = 'GET /api/projects/pier/deletion-preview';
const deleted = 'DELETE /api/projects/pier';

test('shows the same facts as the app and deletes only after a yes', async () => {
  const confirm = vi.fn(async () => false);
  await expect(remove(confirm)).rejects.toThrow('Nothing was changed');
  expect(requests).toEqual([asked]);
  expect(confirm).toHaveBeenCalledWith(
    'Delete Project "pier"? This can’t be undone.',
  );
  expect(printed).toEqual([
    'Gone for good',
    '  10 knowledge documents',
    '   3 memory notes',
    '     Library files (Station couldn’t count these)',
    '     Project settings (Such as tools, agent teams and invitations)',
    '',
    'Stays',
    '  14 Tasks (Find them with Search. Only title and status can still be opened)',
    '     Library “Pier library” (Disconnect it under Customize > Knowledge)',
    '     Repository, branches and pull requests',
    '',
    'Stops',
    '  1 running chat',
    '',
  ]);
  await remove(async () => true);
  expect(requests).toEqual([asked, asked, deleted]);
});

test('without a terminal it refuses, and --yes answers for a script', async () => {
  await expect(remove(null)).rejects.toThrow('Add --yes');
  expect(requests).toEqual([]);
  await remove(null, '--yes');
  expect(requests).toEqual([deleted]);
});

test('says when some of its data is still there', async () => {
  await remove(null, '--yes');
  expect(printed).toEqual([]);
  cleaned = false;
  await remove(null, '--yes');
  expect(printed.join()).toContain('keeps trying by itself');
});

test('an older Station that cannot list the facts still gets the question', async () => {
  preview = () =>
    Response.json({ success: false, error: 'Not found' }, { status: 404 });
  const confirm = vi.fn(async () => false);
  await expect(remove(confirm)).rejects.toThrow('Nothing was changed');
  expect(printed.join()).toContain('can’t list what goes');
  expect(confirm).toHaveBeenCalledOnce();
  expect(requests).toEqual([asked]);
});

test('a failed count deletes nothing', async () => {
  preview = () =>
    Response.json({ success: false, error: 'Busy' }, { status: 503 });
  const confirm = vi.fn(async () => true);
  await expect(remove(confirm)).rejects.toThrow();
  expect(confirm).not.toHaveBeenCalled();
  expect(requests).toEqual([asked]);
});

test('says why it is refused instead of asking', async () => {
  const answer = (await preview().json()) as { data: object };
  preview = () =>
    Response.json({
      ...answer,
      data: {
        ...answer.data,
        channels: {
          messages: 2,
          byOtherPeople: 1,
          agentChats: 0,
          copies: [{ station: 'Studio', goesOn: true }],
          blocked: 'moving',
          losingAccess: 0,
        },
      },
    });
  const confirm = vi.fn(async () => true);
  await expect(remove(confirm)).rejects.toThrow('being moved');
  expect(confirm).not.toHaveBeenCalled();
  expect(requests).toEqual([asked]);
});
