import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ChatsOfNumber } from '../../../domain/conversation-memory-storage.js';
import { FileMemoryAdapter } from '../memory-adapter.js';
import {
  ConversationNumberInUseError,
  createMemoryConversationStore,
} from '../memory-adapter-conversations.js';
import {
  ConversationPathEscapeError,
  MemoryAdapterPaths,
} from '../memory-adapter-paths.js';

const makeTempDir = trackTempDirs();
const MAYA = 'human:tailscale-serve:maya@example.test';
const BOB = 'human:tailscale-serve:bob@example.test';
let home: string;
let store: FileMemoryAdapter;
beforeEach(() => {
  home = makeTempDir('station-chat-number-');
  store = new FileMemoryAdapter({ projectHomeDir: home });
});

const memoryOf = (agent: string) => join(home, 'agents', agent, 'memory');
const recordOf = (id: string, agent = 'writer') =>
  join(memoryOf(agent), 'conversations', `${id}.json`);
const chat = (id: string, userId: string, resourceId = 'writer') => ({
  id,
  resourceId,
  userId,
  title: `${id} of ${userId}`,
  metadata: {},
});
async function mayasChat(id = 'mayas-chat', agent = 'writer') {
  await store.createConversation(chat(id, MAYA, agent));
  await store.addMessage(
    { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Maya’s words' }] },
    MAYA,
    id,
  );
}
/** Every file under the home with its bytes. */
function everything(): Record<string, string> {
  return Object.fromEntries(
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path, readFileSync(path, 'utf8')]),
  );
}
/** The store remembers records; after a start it has only the files. */
const restart = () => {
  store = new FileMemoryAdapter({ projectHomeDir: home });
};

describe('what goes by a chat’s number', () => {
  test('nothing, before anybody has a chat', async () => {
    expect(await store.chatsOfNumber('new')).toEqual({
      owners: [],
      damaged: false,
      files: [],
    });
  });

  test('its record, under whichever Agent, and among chats put aside', async () => {
    await mayasChat('one', 'writer');
    await store.createConversation(chat('two', BOB, 'reader'));
    mkdirSync(join(home, 'agents', '.set-aside', 'gone', 'memory'), {
      recursive: true,
    });
    mkdirSync(join(memoryOf(join('.set-aside', 'gone')), 'sessions'));
    writeFileSync(
      join(memoryOf(join('.set-aside', 'gone')), 'sessions', 'three.ndjson'),
      '{}\n',
    );
    restart();
    expect(await store.chatsOfNumber('one')).toEqual({
      owners: [MAYA],
      damaged: false,
      files: [],
    });
    expect(await store.chatsOfNumber('two')).toEqual({
      owners: [BOB],
      damaged: false,
      files: [],
    });
    expect(await store.chatsOfNumber('three')).toEqual({
      owners: [],
      damaged: true,
      files: [
        join(
          'agents',
          '.set-aside',
          'gone',
          'memory',
          'conversations',
          'three.json',
        ),
      ],
    });
  });

  test('messages without a record, and a record that can’t be made out', async () => {
    await mayasChat('missing');
    await mayasChat('cut-off');
    await mayasChat('still-named');
    rmSync(recordOf('missing'));
    writeFileSync(recordOf('cut-off'), '{"id":"cut-o');
    writeFileSync(
      recordOf('still-named'),
      readFileSync(recordOf('still-named'), 'utf8').slice(0, -20),
    );
    restart();
    expect(await store.chatsOfNumber('missing')).toEqual({
      owners: [],
      damaged: true,
      files: [
        join('agents', 'writer', 'memory', 'conversations', 'missing.json'),
      ],
    });
    expect(await store.chatsOfNumber('cut-off')).toEqual({
      owners: [],
      damaged: true,
      files: [
        join('agents', 'writer', 'memory', 'conversations', 'cut-off.json'),
      ],
    });
    expect(await store.chatsOfNumber('still-named')).toEqual({
      owners: [MAYA],
      damaged: true,
      files: [
        join('agents', 'writer', 'memory', 'conversations', 'still-named.json'),
      ],
    });
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a folder that can’t be looked into is not "nothing", and says nothing about the others',
    async () => {
      await mayasChat();
      restart();
      const closed = {
        owners: [],
        damaged: false,
        files: [],
        closed: true,
      };
      const folder = join(home, 'agents', 'writer');
      chmodSync(folder, 0o000);
      try {
        for (const number of ['mayas-chat', 'a-new-one'])
          expect(await store.chatsOfNumber(number)).toEqual(closed);
        await expect(
          store.createConversation(chat('a-new-one', BOB, 'reader')),
        ).rejects.toBeInstanceOf(ConversationNumberInUseError);
        // The owner's, as the rule answers for them.
        await store.createConversation({
          ...chat('owners-new-one', 'human:local:operator', 'reader'),
          mayGoOn: (left) => left.closed === true,
        });
        expect((await store.chatsOfNumber('owners-new-one')).owners).toEqual([
          'human:local:operator',
        ]);
      } finally {
        chmodSync(folder, 0o700);
      }
      expect(await store.chatsOfNumber('mayas-chat')).toEqual({
        owners: [MAYA],
        damaged: false,
        files: [],
      });
    },
  );

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a record that is there but can’t be opened is named, and never replaced',
    async () => {
      await mayasChat();
      restart();
      chmodSync(recordOf('mayas-chat'), 0o000);
      try {
        expect(await store.chatsOfNumber('mayas-chat')).toEqual({
          owners: [],
          damaged: false,
          files: [],
          unopened: [
            join(
              'agents',
              'writer',
              'memory',
              'conversations',
              'mayas-chat.json',
            ),
          ],
        });
        await expect(
          store.createConversation(chat('mayas-chat', BOB)),
        ).rejects.toBeInstanceOf(ConversationNumberInUseError);
      } finally {
        chmodSync(recordOf('mayas-chat'), 0o600);
      }
    },
  );
});

describe('a new chat', () => {
  test.each(['writer', 'reader'])(
    'never takes the place of a whole one, also under the Agent %s',
    async (agent) => {
      await mayasChat();
      const before = everything();
      for (const mayGoOn of [undefined, () => true])
        await expect(
          store.createConversation({
            ...chat('mayas-chat', BOB, agent),
            mayGoOn,
          }),
        ).rejects.toBeInstanceOf(ConversationNumberInUseError);
      expect(everything()).toEqual(before);
    },
  );

  test.runIf(process.platform === 'darwin' || process.platform === 'win32')(
    'nor under its number in other letters',
    async () => {
      await mayasChat();
      restart();
      const before = everything();
      await expect(
        store.createConversation(chat('MAYAS-Chat', BOB)),
      ).rejects.toBeInstanceOf(ConversationNumberInUseError);
      expect(everything()).toEqual(before);
    },
  );

  test('goes on from a damaged one only when told to, and keeps the broken record until the chat is deleted', async () => {
    await mayasChat();
    writeFileSync(recordOf('mayas-chat'), '{"id":"maya');
    restart();
    const before = everything();
    await expect(
      store.createConversation(chat('mayas-chat', BOB)),
    ).rejects.toBeInstanceOf(ConversationNumberInUseError);
    expect(everything()).toEqual(before);

    const asked: ChatsOfNumber[] = [];
    await store.createConversation({
      ...chat('mayas-chat', MAYA),
      mayGoOn: (left) => asked.push(left) > 0,
    });
    expect(asked).toEqual([
      {
        owners: [],
        damaged: true,
        files: [
          join(
            'agents',
            'writer',
            'memory',
            'conversations',
            'mayas-chat.json',
          ),
        ],
      },
    ]);
    expect(readFileSync(`${recordOf('mayas-chat')}.unreadable`, 'utf8')).toBe(
      '{"id":"maya',
    );
    expect(
      JSON.stringify(await store.getMessages(MAYA, 'mayas-chat')),
    ).toContain('Maya’s words');
    expect(
      JSON.parse(readFileSync(recordOf('mayas-chat'), 'utf8')),
    ).not.toHaveProperty('mayGoOn');
    await store.deleteConversation('mayas-chat');
    expect(Object.keys(everything())).toEqual([]);
  });

  test('a broken record under one Agent doesn’t open a whole one under another', async () => {
    await mayasChat('shared-number', 'reader');
    mkdirSync(join(memoryOf('writer'), 'conversations'), { recursive: true });
    writeFileSync(recordOf('shared-number'), '{"id":"sha');
    restart();
    expect(await store.chatsOfNumber('shared-number')).toEqual({
      owners: [MAYA],
      damaged: true,
      files: [
        join(
          'agents',
          'writer',
          'memory',
          'conversations',
          'shared-number.json',
        ),
      ],
    });
    const before = everything();
    for (const agent of ['writer', 'reader'])
      await expect(
        store.createConversation({
          ...chat('shared-number', BOB, agent),
          mayGoOn: () => true,
        }),
      ).rejects.toBeInstanceOf(ConversationNumberInUseError);
    expect(everything()).toEqual(before);
  });

  test('one put aside is still somebody’s, but in nobody’s way', async () => {
    await mayasChat('aside');
    mkdirSync(join(home, 'agents', '.set-aside'));
    renameSync(
      join(home, 'agents', 'writer'),
      join(home, 'agents', '.set-aside', 'writer-1'),
    );
    restart();
    expect(await store.chatsOfNumber('aside')).toEqual({
      owners: [MAYA],
      damaged: false,
      files: [],
    });
    const before = everything();
    await expect(
      store.createConversation(chat('aside', BOB)),
    ).rejects.toBeInstanceOf(ConversationNumberInUseError);
    expect(everything()).toEqual(before);
    await store.createConversation({
      ...chat('aside', MAYA),
      mayGoOn: ({ owners }) => owners.every((owner) => owner === MAYA),
    });
    // Nothing of it was touched.
    expect(everything()).toMatchObject(before);
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'one put aside that can’t be opened is nobody’s to go on from, like any other',
    async () => {
      await mayasChat();
      const kept = `${recordOf('mayas-chat')}.unreadable`;
      renameSync(recordOf('mayas-chat'), kept);
      restart();
      chmodSync(kept, 0o000);
      try {
        expect(await store.chatsOfNumber('mayas-chat')).toMatchObject({
          owners: [],
          unopened: [
            join(
              'agents',
              'writer',
              'memory',
              'conversations',
              'mayas-chat.json.unreadable',
            ),
          ],
        });
      } finally {
        chmodSync(kept, 0o600);
      }
    },
  );

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a closed folder is told once, also when it is the one of all Agents',
    async () => {
      await mayasChat();
      const told: unknown[] = [];
      const files = createMemoryConversationStore({
        paths: new MemoryAdapterPaths(home),
        logger: { error: (_message, facts) => told.push(facts) },
      });
      const agents = join(home, 'agents');
      for (const folder of [join(agents, 'writer'), agents]) {
        chmodSync(folder, 0o000);
        try {
          for (const number of ['one', 'two'])
            expect((await files.chatsOfNumber(number)).closed).toBe(true);
        } finally {
          chmodSync(folder, 0o700);
        }
      }
      expect(told).toMatchObject([
        { folder: join('agents', 'writer') },
        { folder: 'agents' },
        { folder: join('agents', '.set-aside') },
      ]);
    },
  );

  test('a broken record that was put aside for a new one still says whose it was', async () => {
    await mayasChat();
    // Station stopped before it wrote the new one.
    renameSync(recordOf('mayas-chat'), `${recordOf('mayas-chat')}.unreadable`);
    restart();
    expect(await store.chatsOfNumber('mayas-chat')).toMatchObject({
      owners: [MAYA],
      damaged: true,
    });
  });

  test('nothing is kept under a number no file can have, nor in a file where a folder should be', async () => {
    mkdirSync(join(home, 'agents', 'old'), { recursive: true });
    writeFileSync(join(home, 'agents', 'old', 'memory'), 'not a folder');
    const nothing = { owners: [], damaged: false, files: [] };
    for (const number of ['a-new-one', 'n'.repeat(400), 'sub/x', '..', ''])
      expect(await store.chatsOfNumber(number), number).toEqual(nothing);
    await store.createConversation(chat('a-new-one', BOB));
  });

  test('two at once under one number: one makes it, whichever Agent and store they come from', async () => {
    const stores = [0, 1, 2, 3].map(
      () => new FileMemoryAdapter({ projectHomeDir: home }),
    );
    const made = await Promise.allSettled(
      stores.map((each, index) =>
        each.createConversation(
          chat('same', `human:t:${index}`, index % 2 ? 'writer' : 'reader'),
        ),
      ),
    );
    expect(made.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect((await store.chatsOfNumber('same')).owners).toHaveLength(1);
    // Nothing of the turn-taking stays behind.
    expect(
      readdirSync(join(home, 'agents')).filter((name) => name.startsWith('.')),
    ).toEqual([]);
  });
});

test('a number is one plain part, for whoever asks the store', async () => {
  mkdirSync(join(home, 'agents', 'writer'), { recursive: true });
  for (const number of [
    '',
    '.',
    '..',
    '../up',
    'sub/x',
    'sub\\x',
    '/tmp/x',
    'nul\0x',
  ]) {
    await expect(
      store.createConversation(chat(number, BOB)),
      number,
    ).rejects.toBeInstanceOf(ConversationPathEscapeError);
    await expect(
      store.addMessage({ id: 'm', role: 'user', parts: [] }, BOB, number),
      number,
    ).rejects.toBeInstanceOf(ConversationPathEscapeError);
    // Nothing is there, so there is nothing to read and nothing to delete.
    expect(await store.getConversation(number), number).toBeNull();
    expect(await store.getMessages(BOB, number), number).toEqual([]);
    await store.deleteConversation(number);
  }
  expect(Object.keys(everything())).toEqual([]);
  expect(existsSync(join(home, 'agents', 'up.json'))).toBe(false);
});
