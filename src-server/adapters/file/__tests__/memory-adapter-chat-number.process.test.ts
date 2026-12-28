import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../memory-adapter.js';

const makeTempDir = trackTempDirs();
const CHILDREN = 4;
const ROUNDS = 5;

/** Makes a chat per round as soon as that round's sign appears, and says how it went. */
const child = `
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const [home, me, adapter] = process.argv.slice(1);
const { FileMemoryAdapter } = await import(adapter);
const store = new FileMemoryAdapter({ projectHomeDir: home });
console.log('ready');
for (let round = 0; round < ${ROUNDS}; round += 1) {
  while (!existsSync(home + '/go-' + round)) await sleep(1);
  const made = await store
    .createConversation({
      id: 'number-' + round,
      resourceId: Number(me) % 2 ? 'writer' : 'reader',
      userId: 'human:test:' + me,
      title: 'new',
      metadata: {},
    })
    .then(() => 'made', (error) => error.name);
  console.log(JSON.stringify({ round, me, made }));
}`;

test('a process that dies while making a chat holds nobody up', async () => {
  const home = makeTempDir('station-chat-number-died-');
  const agents = join(home, 'agents');
  mkdirSync(agents);
  const store = new FileMemoryAdapter({ projectHomeDir: home });
  const chat = {
    id: 'left-behind',
    resourceId: 'writer',
    userId: 'human:test:next',
    title: 'new',
    metadata: {},
  };
  // Where the store takes turns for this number; held here by a real process.
  const lock = join(
    agents,
    `.chat-${createHash('sha256').update(chat.id).digest('hex')}`,
  );
  const holder = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `const { acquireFileMutationLockAsync } = await import('@kontourai/station-shared/lifecycle-events');
await acquireFileMutationLockAsync(process.argv[1]);
console.log('held');
setInterval(() => {}, 1000);`,
      lock,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
  );
  const ended = new Promise((done) => holder.on('close', done));
  try {
    await new Promise<void>((held) =>
      holder.stdout.on(
        'data',
        (chunk) => String(chunk).includes('held') && held(),
      ),
    );
    let made = false;
    const making = store.createConversation(chat).then(() => {
      made = true;
    });
    // It is really held: nobody gets past a living holder.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(made).toBe(false);
    holder.kill('SIGKILL');
    await ended;
    await making;
    expect((await store.getConversation(chat.id))?.userId).toBe(chat.userId);
    // And the next one doesn't find it still held.
    await store.createConversation({ ...chat, id: 'the-next' });
  } finally {
    holder.kill('SIGKILL');
    await ended;
  }
}, 60_000);

test('of several Station processes on one home, one makes the chat of a number', async () => {
  const home = makeTempDir('station-chat-number-processes-');
  mkdirSync(join(home, 'agents'));
  const adapter = pathToFileURL(
    resolve('src-server/adapters/file/memory-adapter.ts'),
  ).href;
  const answers: { round: number; me: string; made: string }[] = [];
  let ready = 0;
  const children = Array.from({ length: CHILDREN }, (_, me) => {
    const started = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        child,
        home,
        String(me),
        adapter,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let rest = '';
    let errors = '';
    started.stderr.on('data', (chunk) => (errors += chunk));
    started.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines)
        if (line === 'ready') ready += 1;
        else if (line.startsWith('{"round"')) answers.push(JSON.parse(line));
    });
    const ended = new Promise<void>((done, fail) =>
      started.on('close', (code) =>
        code === 0 ? done() : fail(new Error(`child ${me}: ${errors}`)),
      ),
    );
    return { started, ended };
  });
  try {
    await expect.poll(() => ready, { timeout: 60_000 }).toBe(CHILDREN);
    for (let round = 0; round < ROUNDS; round += 1) {
      writeFileSync(join(home, `go-${round}`), '');
      await expect
        .poll(() => answers.filter((each) => each.round === round).length, {
          timeout: 30_000,
        })
        .toBe(CHILDREN);
      const made = answers.filter((each) => each.round === round);
      expect(made.map((each) => each.made).sort()).toEqual([
        ...Array(CHILDREN - 1).fill('ConversationNumberInUseError'),
        'made',
      ]);
      // And the chat is the one's who was told so.
      const { me } = made.find((each) => each.made === 'made')!;
      const store = new FileMemoryAdapter({ projectHomeDir: home });
      expect(await store.chatsOfNumber(`number-${round}`)).toEqual({
        owners: [`human:test:${me}`],
        damaged: false,
        files: [],
      });
    }
    await Promise.all(children.map(({ ended }) => ended));
    expect(
      readdirSync(join(home, 'agents')).filter((name) => name.startsWith('.')),
    ).toEqual([]);
  } finally {
    for (const { started, ended } of children) {
      started.kill();
      await ended.catch(() => undefined);
    }
  }
}, 120_000);
