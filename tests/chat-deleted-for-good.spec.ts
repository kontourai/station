import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { CLIENT_ORIGIN_HEADER } from '@kontourai/station-contracts/client-origin';
import { expect, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import {
  apiJson,
  createProject,
  createRepository,
  stationRootForLiveHome,
} from './helpers/live-station-task';
import {
  type StandInStation,
  startStandInStation,
} from './helpers/stand-in-engine';

/**
 * "Deleted" means that nothing of the chat is left in the Station's folder: no
 * file and no table holds a word of it, its name, its files or its results. The
 * chat did a Task's work, and the Task was renamed and moved meanwhile, so its
 * history has rows about it. All stores are the real Station's; a list of them
 * in a test would miss the next one.
 */
const NAME = 'quokkaname';
const MESSAGE = 'wombatmessage';
const FILE_NAME = 'numbatfile';
const FILE_TEXT = 'potorootext in the file';
const WORDS = {
  'its name': [NAME],
  'its message': [MESSAGE],
  'its result': [`${MESSAGE}-result`],
  'its answer': [`${MESSAGE}-answer`],
  'the name of its file': [FILE_NAME],
  'the text of its file': [
    FILE_TEXT,
    Buffer.from(FILE_TEXT).toString('base64'),
  ],
};
/** Another chat's word, which stays: the search still finds what is there. */
const STAYS = 'kookaburrastays';

/** Where under `folder` a word stands: files by name and content, and tables. */
function findIn(folder: string, words: readonly string[]): string[] {
  const holds = (bytes: Buffer) => words.some((word) => bytes.includes(word));
  const places: string[] = [];
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(folder, path);
    if (words.some((word) => entry.name.includes(word)))
      places.push(`${name} (its name)`);
    if (!entry.isFile()) continue;
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch (error) {
      // A file that went since the folder was read has nothing left in it.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (holds(bytes)) places.push(name);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b && holds(gunzipSync(bytes)))
      places.push(`${name} (compressed)`);
    if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') continue;
    const db = new DatabaseSync(path, { readOnly: true, timeout: 10_000 });
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      for (const { name: table } of tables) {
        let rows: Iterable<Record<string, unknown>>;
        try {
          rows = db.prepare(`SELECT * FROM "${table}"`).iterate() as Iterable<
            Record<string, unknown>
          >;
          for (const row of rows)
            if (
              Object.values(row).some((value) =>
                typeof value === 'string'
                  ? words.some((word) => value.includes(word))
                  : value instanceof Uint8Array && holds(Buffer.from(value)),
              )
            ) {
              places.push(`${name}: ${table}`);
              break;
            }
        } catch (error) {
          // A virtual table whose module only Station loads. Its own tables,
          // beside it, are read like any other.
          if (!/no such module/.test(String(error))) throw error;
        }
      }
    } finally {
      db.close();
    }
  }
  return places.sort();
}

test.use({ locale: 'en-US', timezoneId: 'UTC' });
test.describe
  .serial('a chat that did a Task’s work, deleted for good', () => {
    test.setTimeout(420_000);
    let station: StandInStation;

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(480_000);
      station = await startStandInStation(testInfo, {
        name: 'deleted-for-good',
        installed: true,
        mode: 'signed-in',
      });
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      await station?.stop(testInfo);
    });

    /** One request as Station's own window sends it, answered with success. */
    async function ask<T>(
      page: Page,
      path: string,
      method = 'GET',
      body?: unknown,
    ): Promise<T> {
      const answer = await apiJson<{ success: boolean; data: T }>(page, path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          [CLIENT_ORIGIN_HEADER]: '1;web;9.9.9+abcdef0',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      expect(
        answer.success,
        `${method} ${path}: ${JSON.stringify(answer).slice(0, 600)}`,
      ).toBe(true);
      return answer.data;
    }

    test('no file and no table of the Station has a word of it, and the Task keeps its history', async ({
      page,
    }) => {
      const root = stationRootForLiveHome(station.live.home);
      const everything = Object.values(WORDS).flat();
      await station.open(page);
      await page.goto(station.live.ui);
      const folder = join(root, 'work');
      await createRepository(folder, 'main');
      await createProject(page, 'harbour', folder);
      await expect
        .poll(
          async () =>
            (await ask<Array<{ slug: string }>>(page, '/api/agents')).map(
              ({ slug }) => slug,
            ),
          { timeout: 60_000 },
        )
        .toContain('claude');

      // The Task gets this chat as its agent's.
      const task = await ask<{ id: string; createdAt: string }>(
        page,
        '/api/tasks',
        'POST',
        { projectId: 'harbour', title: 'Berth plan', createdBy: 'user' },
      );
      await ask(page, `/api/tasks/${task.id}/dispatch`, 'POST', {
        agentId: 'claude',
      });
      const session = async () =>
        (await ask<{ sessionId?: string }>(page, `/api/tasks/${task.id}`))
          .sessionId;
      await expect.poll(session, { timeout: 45_000 }).toBeTruthy();
      const chat = (await session())!;
      type Event = { method: string; prompt?: string; turnId?: string };
      const events = () =>
        ask<Event[]>(
          page,
          `/api/orchestration/sessions/${encodeURIComponent(chat)}/events`,
        );
      const finished = async () =>
        (await events()).filter(({ method }) => method === 'turn.completed')
          .length;
      await expect.poll(finished, { timeout: 45_000 }).toBe(1);

      // Its message, a file with it, the tool's result and the answer.
      const target = {
        environment: { kind: 'current' },
        agent: 'claude',
        workspace: { kind: 'project', projectSlug: 'harbour' },
      };
      await ask(page, '/api/orchestration/chat', 'POST', {
        message: `Say ${MESSAGE}`,
        conversationId: chat,
        clientTurnId: 'deleted-for-good-1',
        target,
        attachments: [
          {
            kind: 'file',
            name: `${FILE_NAME}.txt`,
            mimeType: 'text/plain',
            size: Buffer.byteLength(FILE_TEXT),
            dataUrl: `data:text/plain;base64,${Buffer.from(FILE_TEXT).toString('base64')}`,
          },
        ],
      });
      await expect.poll(finished, { timeout: 45_000 }).toBe(2);
      await ask(
        page,
        `/agents/claude/conversations/${encodeURIComponent(chat)}`,
        'PATCH',
        { title: `The ${NAME}` },
      );
      // Another chat, which stays.
      await ask(page, '/api/orchestration/chat', 'POST', {
        message: `Say ${STAYS}`,
        clientTurnId: 'stays-1',
        target,
      });

      // The Task points at the message, and is renamed and moved meanwhile.
      const turnId = (await events()).find(
        ({ method, prompt }) =>
          method === 'turn.started' && prompt?.includes(MESSAGE),
      )?.turnId;
      await ask(page, `/api/tasks/${task.id}/references`, 'POST', {
        kind: 'turn',
        sessionId: chat,
        turnId,
      });
      for (const title of ['Berths', 'Berths for the summer'])
        await ask(page, `/api/tasks/${task.id}/title`, 'PATCH', {
          title,
          expectedCreatedAt: task.createdAt,
        });
      for (const status of ['in_progress', 'review', 'done'])
        await ask(page, `/api/tasks/${task.id}/status`, 'PATCH', { status });

      // The search sees each of them. Without this it could prove nothing.
      for (const [what, words] of Object.entries(WORDS))
        await expect
          .poll(() => findIn(root, words), { message: what, timeout: 30_000 })
          .not.toEqual([]);

      const { outcome } = await ask<{ outcome: string }>(
        page,
        '/api/orchestration/commands',
        'POST',
        { type: 'deleteConversation', threadId: chat },
      );
      expect(['deleted', 'finishing']).toContain(outcome);
      await expect
        .poll(() => findIn(root, everything), { timeout: 90_000 })
        .toEqual([]);
      expect(findIn(root, [STAYS])).not.toEqual([]);

      // The history was really written, and of the chat it has the id only.
      const db = new DatabaseSync(
        join(station.live.home, 'data', 'orchestration.sqlite'),
        { readOnly: true, timeout: 10_000 },
      );
      try {
        const texts = db
          .prepare(
            `SELECT t.field, t.before, t.after FROM recorded_change_texts t
               JOIN recorded_changes c ON c.change_id = t.change_id AND c.event = 'begun'
              WHERE c.task_id = ?`,
          )
          .all(task.id);
        expect(texts).toContainEqual({
          field: 'title',
          before: 'Berths',
          after: 'Berths for the summer',
        });
        expect(
          texts.filter(({ field }) => field === 'status').length,
        ).toBeGreaterThan(1);
        expect(JSON.stringify(texts)).toContain(chat);
      } finally {
        db.close();
      }

      // Nor does a new start bring any of it back.
      await station.restart();
      await page.goto(station.live.ui);
      expect(
        await ask<{ title: string }>(page, `/api/tasks/${task.id}`),
      ).toMatchObject({ title: 'Berths for the summer' });
      expect(findIn(root, everything)).toEqual([]);
    });
  });
