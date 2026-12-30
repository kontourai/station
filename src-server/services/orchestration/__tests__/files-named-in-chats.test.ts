import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { filesNamedInChats } from '../files-named-in-chats.js';

const AT = '2026-12-28T10:00:00.000Z';
const makeTempDir = trackTempDirs();
let folder: string;
let store: EventStore;
let count = 0;

beforeEach(() => {
  const parent = realpathSync(makeTempDir('station-named-files-'));
  folder = join(parent, 'copy');
  mkdirSync(join(folder, 'app'), { recursive: true });
  store = new EventStore(join(parent, 'events.sqlite'));
});
afterEach(() => {
  store.close();
});

function chat(threadId: string, cwd: string) {
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'ready',
    cwd,
    createdAt: AT,
    updatedAt: AT,
  });
  const append = (
    event: Record<string, unknown>,
    outputs?: Parameters<EventStore['appendEvent']>[1],
  ) => {
    count += 1;
    const eventId = `event-${count}`;
    store.appendEvent(
      {
        eventId,
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: AT,
        ...event,
      } as CanonicalRuntimeEvent,
      outputs,
    );
    return eventId;
  };
  return {
    append,
    says: (delta: string, itemId = 'text-1') =>
      append({ method: 'content.text-delta', itemId, delta }),
    delivers: (relativePath: string) => {
      const eventId = `delivered-${threadId}`;
      append({ eventId, method: 'turn.completed', finishReason: 'stop' }, [
        {
          handle: `handle-${threadId}`,
          declaration: {
            version: 'declared-output/v1',
            declarationId: `declaration-${threadId}`,
            sessionId: threadId,
            eventId,
            turnId: 'turn-1',
            toolCallId: 'call-1',
            declaredAt: AT,
            descriptor: {
              kind: 'workspace-file',
              relativePath,
              digest: 'a'.repeat(64),
              length: 2,
            },
          },
        },
      ]);
    },
  };
}

const named = () => [...filesNamedInChats(store, folder).names];

test.each([
  ['The report is in out/report.html.', 'out/report.html'],
  ['See `out/Q3 report (final).html`', 'out/Q3 report (final).html'],
  ['[the report](out/my%20report.html)', 'out/my report.html'],
  ['[line](out/report.html:12:3)', 'out/report.html'],
  ['[part](./out/report.html#costs)', 'out/report.html'],
  ['**out/report.html**', 'out/report.html'],
  ['report.html', 'report.html'],
])('%s', (text, file) => {
  chat('a', folder).says(text);
  expect(named()).toContain(file);
});

test('an absolute path or link into the folder is a file in it, one elsewhere is not', () => {
  const link = join(folder, 'out', 'a.html').replaceAll('\\', '/');
  chat('a', folder).says(
    `\`${join(folder, 'out', 'b.html')}\` [a](file://${link.startsWith('/') ? '' : '/'}${link}) ${join(folder, '..', 'c.html')}`,
  );
  const files = named();
  expect(files).toContain('out/a.html');
  expect(files).toContain('out/b.html');
  expect(files.some((file) => file.includes('c.html'))).toBe(false);
});

test('a name split over the parts of an answer is whole, two answers stay apart', () => {
  const { says } = chat('a', folder);
  says('out/rep');
  says('out/other.html', 'text-2');
  says('ort.html');
  expect(named().sort()).toEqual(['out/other.html', 'out/report.html']);
});

test('a long final text that is stored by itself is read', () => {
  chat('a', folder).append({
    method: 'turn.completed',
    finishReason: 'stop',
    outputText: `${'long '.repeat(60_000)}\nout/report.html`,
  });
  expect(named()).toContain('out/report.html');
});

test('all chats of the folder count, from the place each works in, and no others', () => {
  chat('a', join(folder, 'app')).says('out/one.html');
  chat('b', folder).delivers('node_modules/pkg/two.js');
  chat('c', `${folder}-other`).says('out/three.html');
  // What an answer says about an installed package is no result.
  chat('d', folder).says('fixed in node_modules/pkg/index.js');
  chat('e', folder).append({
    method: 'content.reasoning-delta',
    itemId: 'thought',
    delta: 'out/four.html',
  });
  expect(named().sort()).toEqual([
    'app/out/one.html',
    'node_modules/pkg/two.js',
    'out/one.html',
  ]);
});

test('more names than anybody can look at are refused, not cut', () => {
  chat('a', folder).append({
    method: 'turn.completed',
    finishReason: 'stop',
    outputText: Array.from({ length: 50_001 }, (_, at) => `o/${at}.js`).join(
      ' ',
    ),
  });
  expect(named).toThrow('too many files');
});
