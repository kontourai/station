import { readFileSync } from 'node:fs';
import {
  PROJECT_SESSION_CONTEXT_METADATA_KEY,
  RESERVED_ORCHESTRATION_METADATA_KEYS,
  TASK_BRIEF_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { expect, test } from 'vitest';
import {
  eventWithoutFolder,
  frameWithoutFolder,
  sessionWithoutFolder,
  windowWithoutStartContext,
  withoutStartContext,
} from '../../../services/orchestration/start-context-cut.js';

const started = (metadata?: Record<string, unknown>) =>
  ({
    method: 'session.started',
    threadId: 'chat',
    metadata,
  }) as unknown as CanonicalRuntimeEvent;

test('takes out what a chat started from, and nothing else', () => {
  const stored = started({
    projectSlug: 'pier',
    userId: 'human:deployment:theo',
    [PROJECT_SESSION_CONTEXT_METADATA_KEY]: {
      version: 1,
      projectSlug: 'pier',
      text: 'Quokka lighthouse',
    },
    [TASK_BRIEF_METADATA_KEY]: { text: 'Paint the pier' },
  });
  const sent = withoutStartContext(stored);
  expect(sent).toEqual(
    started({ projectSlug: 'pier', userId: 'human:deployment:theo' }),
  );
  // The stored one is still whole: a later session of the chat reads it.
  expect(JSON.stringify(stored)).toContain('Quokka lighthouse');
  expect(JSON.stringify(stored)).toContain('Paint the pier');
});

test("of Station's own notes, only the ones somebody reads go out", () => {
  const every = Object.fromEntries(
    [...RESERVED_ORCHESTRATION_METADATA_KEYS, 'stationSomethingNew'].map(
      (key) => [key, true],
    ),
  );
  const sent = withoutStartContext(started(every)) as unknown as {
    metadata: Record<string, unknown>;
  };
  expect(
    Object.keys(sent.metadata).filter((key) => key.startsWith('station')),
  ).toEqual([
    'stationProjectContextComposed',
    'stationInstructionsTurn',
    'stationConfinementRecord',
  ]);
  // Notes with other names are not this cut's business.
  expect(
    Object.keys(every).filter(
      (key) => !key.startsWith('station') && !(key in sent.metadata),
    ),
  ).toEqual([]);
});

test('leaves every other event as it is', () => {
  for (const event of [started(), started({ projectSlug: 'pier' })])
    expect(withoutStartContext(event)).toBe(event);
});

test('a window of events goes out without it, the stored one stays whole', () => {
  const event = started({ [TASK_BRIEF_METADATA_KEY]: 'Paint the pier' });
  const window = { events: [{ globalSequence: 7, event }], hasMore: false };
  expect(windowWithoutStartContext(window)).toEqual({
    events: [{ globalSequence: 7, event: started({}) }],
    hasMore: false,
  });
  expect(JSON.stringify(window)).toContain('Paint the pier');
  expect(windowWithoutStartContext(null)).toBeNull();
});

const FOLDER = '/Users/mara/work/pier';
/** A chat as Station's own list holds it, folders in every shape they have. */
const chat = {
  threadId: 'chat',
  projectSlug: 'pier',
  displayTitle: '/compact, then paint',
  model: 'anthropic/claude',
  cwd: FOLDER,
  workspaceIsolation: { mode: 'worktree', path: FOLDER, branch: 'a/b' },
  resumeCursor: { session: '1', home: 'C:\\Users\\mara' },
  // No version of Station knows this one yet.
  inventedLater: { roots: [FOLDER, 'docs'], home: '~/pier' },
};

test('a chat goes to somebody else without its folder, and with the rest', () => {
  const sent = sessionWithoutFolder(chat);
  expect(sent).toEqual({
    threadId: 'chat',
    projectSlug: 'pier',
    displayTitle: '/compact, then paint',
    model: 'anthropic/claude',
    workspaceIsolation: { mode: 'worktree', branch: 'a/b' },
    resumeCursor: { session: '1' },
    inventedLater: { roots: ['docs'] },
  });
  expect(chat.cwd).toBe(FOLDER);
});

test('words stay, also when they are nothing but a path', () => {
  const path = '/Users/theo/notes/pier.md';
  const words = {
    displayTitle: path,
    lastRuntimeErrorMessage: path,
    childWork: { items: [{ title: path, name: path }] },
    attachments: [{ name: 'pier.md', text: path }],
  };
  expect(sessionWithoutFolder({ ...words, cwd: FOLDER })).toEqual(words);
  // A name that only ends in the same letters is no word field.
  expect(sessionWithoutFolder({ runContext: path })).toEqual({});
  // What somebody wrote is an event of its own, and none of those is cut.
  const message = { method: 'turn.started', prompt: path } as never;
  expect(eventWithoutFolder(message)).toBe(message);
});

test('of the events, only what Station says about the chat loses the folder', () => {
  const start = started({ worktree: { path: FOLDER, branch: 'a/b' } });
  expect(eventWithoutFolder(start)).toEqual(
    started({ worktree: { branch: 'a/b' } }),
  );
  const configured = {
    method: 'session.configured',
    threadId: 'chat',
    cwd: FOLDER,
    model: 'm',
  } as never;
  expect(eventWithoutFolder(configured)).toEqual({
    method: 'session.configured',
    threadId: 'chat',
    model: 'm',
  });
  // What an agent did stays as it was written.
  const tool = {
    method: 'tool.started',
    arguments: { cwd: FOLDER, path: FOLDER },
  } as never;
  expect(eventWithoutFolder(tool)).toBe(tool);
});

test('the live stream makes the same cut in both kinds of frame', () => {
  const snapshot = frameWithoutFolder(
    'orchestration:snapshot',
    JSON.stringify({ sessions: [chat], epoch: 'e' }),
  );
  expect(snapshot).not.toContain('mara');
  expect(JSON.parse(snapshot)).toMatchObject({
    epoch: 'e',
    sessions: [{ threadId: 'chat', projectSlug: 'pier' }],
  });
  const event = started({ worktree: { path: FOLDER } });
  const live = frameWithoutFolder(
    'orchestration:event',
    JSON.stringify({ event, conversation: { conversationId: 'c' } }),
  );
  expect(live).not.toContain('mara');
  expect(JSON.parse(live).conversation).toEqual({ conversationId: 'c' });
  const words = JSON.stringify({
    event: { method: 'content.delta', delta: `See ${FOLDER}` },
  });
  expect(frameWithoutFolder('orchestration:event', words)).toBe(words);
});

test('every way events leave through the orchestration routes makes the cut', () => {
  const source = readFileSync(
    new URL('../orchestration.ts', import.meta.url),
    'utf8',
  );
  // One for the stream and one for the reads. Both also hide approvals that
  // aren't the reader's: a new way out needs that, and this, in one place.
  expect(
    source.match(/approvalEventForViewer\((visible|event), false\)/g),
  ).toHaveLength(2);
  expect(source.match(/withoutStartContext\(/g)).toHaveLength(2);
  // Nobody hands out the events of a chat without going through them.
  expect(source).not.toMatch(
    /data: detail\.events\b(?!\.map\(projectEventsFor)/,
  );
  expect(source).not.toMatch(/events: data\.events\b(?!\.map\()/);
  // Both windows are read by other parts of Station too, which pass them on.
  const service = readFileSync(
    new URL(
      '../../../services/orchestration/orchestration-service.ts',
      import.meta.url,
    ),
    'utf8',
  );
  expect(service.match(/return windowWithoutStartContext\(/g)).toHaveLength(2);
  expect(
    service.match(
      /sessionEventReads\.read(Session|Conversation)EventWindow\(/g,
    ),
  ).toHaveLength(2);
  // The folder: once for the events, once at the stream's only writer, and
  // for every answer that holds a chat itself.
  expect(source.match(/eventWithoutFolder\(/g)).toHaveLength(1);
  expect(source.match(/heldPerson \? frameWithoutFolder\(/g)).toHaveLength(1);
  expect(source.match(/await stream\.writeSSE\(/g)).toHaveLength(1);
  expect(source.match(/sessionFor\(c, /g)).toHaveLength(5);
});
