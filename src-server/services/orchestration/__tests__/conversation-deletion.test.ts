import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ConversationDeletionFlow,
  type ConversationDeletionPorts,
  ConversationDeletionRefusedError,
  chatIsNotTheirs,
  type EngineCopyOutcome,
  mayDeleteConversationOf,
} from '../conversation-deletion.js';
import {
  type ConversationDeletion,
  ConversationDeletionStore,
} from '../conversation-deletion-store.js';

const makeTempDir = trackTempDirs();
const CHAT = 'claude:1';
const PART = 'claude:1:session:2';

let db: DatabaseSync;
let notes: ConversationDeletionStore;
/** Everything that happened, in order. */
let log: string[];
let ports: ConversationDeletionPorts;
let removeRows: (note: ConversationDeletion) => void;
let walIsEmpty: boolean;
let flows: ConversationDeletionFlow[];
let deleteEngineCopy: (sessionId: string) => Promise<EngineCopyOutcome>;

beforeEach(() => {
  db = new DatabaseSync(join(makeTempDir('deletion-flow-'), 'x.sqlite'));
  // The two tables of the event store that the note reads and writes.
  db.exec(`CREATE TABLE orchestration_events (id TEXT, thread_id TEXT, method TEXT, payload TEXT);
    CREATE TABLE orchestration_conversation_fork_context (
      target_conversation_id TEXT, state TEXT, snapshot_json TEXT)`);
  notes = new ConversationDeletionStore(db);
  log = [];
  walIsEmpty = true;
  flows = [];
  deleteEngineCopy = async (sessionId) => {
    log.push(`copy ${sessionId}`);
    return 'deleted';
  };
  ports = {
    refusal: async () => {
      log.push('ask');
      return undefined;
    },
    workElsewhere: async () => [],
    pauseAutomations: async (_ids, remember) => {
      remember(['daily-digest']);
      log.push('pause');
    },
    resumeAutomations: async (ids) => {
      log.push(`resume ${ids.join()}`);
    },
    clearRecords: async () => {
      log.push('records');
    },
    clearMonitoringLog: async (ids) => {
      log.push(`monitoring ${ids.join()}`);
    },
    keptAsFile: async () => false,
    touched: async () => ({ automations: [], closedTasks: [] }),
  };
  removeRows = (note) => {
    log.push('rows');
    notes.finishRemoving(note.conversationId, '2026-12-23T10:00:01.000Z');
  };
});
afterEach(() => {
  for (const one of flows) one.stop();
  vi.useRealTimers();
  db.close();
});

const flow = () => {
  const made = new ConversationDeletionFlow({
    notes,
    ports,
    removeInSlices: async () => {
      log.push('slices');
    },
    removeRows: (note) => removeRows(note),
    waitingFiles: () => [],
    clearAttachments: () => {
      log.push('attachments');
      return true;
    },
    clearArchive: async () => {
      log.push('archive');
    },
    deleteEngineCopy: ({ sessionId }) => deleteEngineCopy(sessionId),
    emptyWriteAhead: () => {
      log.push('write-ahead');
      return walIsEmpty;
    },
    logger: { warn: vi.fn() },
    now: () => new Date('2026-12-23T10:00:00.000Z'),
  });
  flows.push(made);
  return made;
};
const remove = (
  underLocks: Parameters<ConversationDeletionFlow['delete']>[0]['underLocks'],
  through = flow(),
) =>
  through.delete({
    conversationId: CHAT,
    sessions: [
      { sessionId: PART, conversationId: CHAT },
      { sessionId: CHAT, conversationId: CHAT },
    ],
    underLocks,
  });
const state = () => notes.read(CHAT)?.state;

test('asks twice, pauses before it removes, and empties the file last', async () => {
  const answer = await remove(async ({ askAgain, remove: go }) => {
    log.push('locked');
    await askAgain();
    expect(notes.isDeleted(CHAT)).toBe(false);
    go(false);
    expect(notes.isDeleted(CHAT)).toBe(true);
  });
  expect(answer).toBe('deleted');
  expect(log).toEqual([
    'ask',
    'pause',
    'locked',
    'ask',
    'slices',
    'rows',
    'records',
    'attachments',
    'archive',
    `copy ${PART}`,
    `copy ${CHAT}`,
    'write-ahead',
    `monitoring ${PART},${CHAT}`,
  ]);
  expect(state()).toBe('complete');
});

describe('the monitoring log, which is read as a whole', () => {
  const COPIES = ['copy:1', 'copy:2', 'copy:3'];
  const removeCopies = async (through: ConversationDeletionFlow) => {
    for (const id of COPIES)
      expect(
        await through.delete({
          conversationId: id,
          sessions: [{ sessionId: id, conversationId: id }],
          mayReturn: true,
          underLocks: async ({ remove: go }) => go(false),
        }),
      ).toBe('finishing');
  };
  const passes = () => log.filter((entry) => entry.startsWith('monitoring'));

  test('is cleared once for many copied chats, and only then may they return', async () => {
    vi.useFakeTimers();
    const one = flow();
    await removeCopies(one);
    // Nothing of its own tries meanwhile: that would be a pass for each.
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(passes()).toEqual([]);
    expect(COPIES.every((id) => notes.isDeleted(id))).toBe(true);
    await one.clearMonitoringLog();
    expect(passes()).toEqual([`monitoring ${COPIES.join()}`]);
    expect(COPIES.map((id) => notes.read(id))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    // Nothing waits for it any more.
    await one.clearMonitoringLog();
    expect(passes()).toHaveLength(1);
  });

  test('is cleared once at the next start for all that a stop left', async () => {
    const one = flow();
    await removeCopies(one);
    one.stop();
    await flow().resume();
    expect(passes()).toEqual([`monitoring ${COPIES.join()}`]);
    expect(notes.unfinished()).toEqual([]);
  });

  test('that cannot be written keeps all of them, and one retry does it for all', async () => {
    vi.useFakeTimers();
    const clear = ports.clearMonitoringLog;
    ports.clearMonitoringLog = async () => {
      throw new Error('The disk is full.');
    };
    const one = flow();
    await removeCopies(one);
    one.stop();
    await flow().resume();
    expect(notes.unfinished()).toHaveLength(3);
    ports.clearMonitoringLog = clear;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(passes()).toEqual([`monitoring ${COPIES.join()}`]);
    expect(notes.unfinished()).toEqual([]);
  });
});

test('a chat something depends on stays, and nothing was written or paused', async () => {
  ports.refusal = async () =>
    new ConversationDeletionRefusedError('chat_leads_task', 'It leads a Task.');
  await expect(remove(async () => {})).rejects.toMatchObject({
    code: 'chat_leads_task',
  });
  expect(log).toEqual([]);
  expect(state()).toBeUndefined();
});

test('a chat stays while another Station works for it, and one that does not answer cannot keep it', async () => {
  ports.workElsewhere = async () => [
    { station: 'Studio', state: 'unknown' },
    { station: 'Office', state: 'working' },
  ];
  await expect(remove(async () => {})).rejects.toMatchObject({
    code: 'chat_remote_work',
    message:
      'Office is still working for this chat. Stop that work first, then delete the chat.',
  });
  expect(log).toEqual(['ask']);
  expect(state()).toBeUndefined();
  ports.workElsewhere = async () => [
    { station: 'Studio', state: 'unknown' },
    { station: 'Office', state: 'ended' },
  ];
  await expect(remove(async ({ remove: go }) => go(false))).resolves.toBe(
    'deleted',
  );
});

test('a chat stays when what must be known cannot be read', async () => {
  ports.refusal = async () => {
    throw new Error('Task records could not be read.');
  };
  await expect(remove(async () => {})).rejects.toMatchObject({
    code: 'chat_unreadable',
  });
  expect(state()).toBeUndefined();
});

test('refused under the locks, its automations run again and no note is left', async () => {
  await expect(
    remove(async () => {
      throw new ConversationDeletionRefusedError('chat_working', 'Working.');
    }),
  ).rejects.toMatchObject({ code: 'chat_working' });
  expect(log).toEqual(['ask', 'pause', 'resume daily-digest']);
  expect(state()).toBeUndefined();
});

test('a chat that became a Task’s lead while its delete was prepared stays', async () => {
  let leads = false;
  ports.refusal = async () =>
    leads
      ? new ConversationDeletionRefusedError('chat_leads_task', 'It leads one.')
      : undefined;
  await expect(
    remove(async ({ askAgain, remove: go }) => {
      // The other side writes its lead first and then reads this mark.
      expect(notes.isBeingDeleted(CHAT)).toBe(true);
      leads = true;
      await askAgain();
      go(false);
    }),
  ).rejects.toMatchObject({ code: 'chat_leads_task' });
  expect(log).not.toContain('rows');
  expect(notes.isBeingDeleted(CHAT)).toBe(false);
});

test('an automation that cannot be turned on again is asked for at the next start', async () => {
  const resume = ports.resumeAutomations;
  ports.resumeAutomations = async () => {
    throw new Error('The scheduler is busy.');
  };
  await expect(
    remove(async () => {
      throw new Error('stopped');
    }),
    // The person hears why the chat stays, not what came after it.
  ).rejects.toThrow('stopped');
  expect(state()).toBe('prepared');
  ports.resumeAutomations = resume;
  await flow().resume();
  expect(log.at(-1)).toBe('resume daily-digest');
  expect(state()).toBeUndefined();
});

test('stopped after the note and before the rows: given up, nothing removed', async () => {
  notes.prepare({
    conversationId: CHAT,
    requestedAt: '2026-12-23T10:00:00.000Z',
    engineMayRun: false,
    sessions: [{ sessionId: CHAT, conversationId: CHAT }],
  });
  notes.rememberPaused(CHAT, ['daily-digest']);
  await flow().resume();
  expect(log).toEqual(['resume daily-digest']);
  expect(state()).toBeUndefined();
});

test('stopped among the rows: finished at the next start, never turned back', async () => {
  const complete = removeRows;
  removeRows = () => {
    throw new Error('Station stopped');
  };
  // For the person the chat is gone; the rest is Station's to finish.
  expect(await remove(async ({ remove: go }) => go(true))).toBe('finishing');
  expect(state()).toBe('removing');
  expect(notes.read(CHAT)?.engineMayRun).toBe(true);
  expect(log).not.toContain('resume daily-digest');
  removeRows = complete;
  await flow().resume();
  expect(state()).toBe('complete');
});

test('a step that fails is the only one done again', async () => {
  const clear = ports.clearRecords;
  ports.clearRecords = async () => {
    throw new Error('The file is locked.');
  };
  walIsEmpty = false;
  expect(await remove(async ({ remove: go }) => go(false))).toBe('finishing');
  expect(notes.read(CHAT)).toMatchObject({
    state: 'removed',
    stepsLeft: ['records', 'write-ahead'],
  });
  ports.clearRecords = clear;
  walIsEmpty = true;
  log = [];
  await flow().resume();
  expect(log).toEqual(['records', 'write-ahead']);
  expect(state()).toBe('complete');
});

test('what is left goes on by itself, without a restart', async () => {
  vi.useFakeTimers();
  walIsEmpty = false;
  expect(await remove(async ({ remove: go }) => go(false))).toBe('finishing');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state()).toBe('removed');
  walIsEmpty = true;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(state()).toBe('complete');
  const tries = () => log.filter((entry) => entry === 'write-ahead').length;
  expect(tries()).toBe(3);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(tries()).toBe(3);
});

test('nothing is tried after this Station’s run ended', async () => {
  vi.useFakeTimers();
  walIsEmpty = false;
  const one = flow();
  await remove(async ({ remove: go }) => go(false), one);
  one.stop();
  log = [];
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(log).toEqual([]);
});

test('a second attempt first turns on what the one before still owed', async () => {
  const resume = ports.resumeAutomations;
  ports.resumeAutomations = async () => {
    throw new Error('The scheduler is busy.');
  };
  const refuse = async () => {
    throw new Error('stopped');
  };
  await expect(remove(refuse)).rejects.toThrow('stopped');
  ports.resumeAutomations = resume;
  // Paused already, so this attempt finds nothing of its own to pause.
  ports.pauseAutomations = async () => {};
  await expect(remove(refuse)).rejects.toThrow('stopped');
  expect(log).toContain('resume daily-digest');
  expect(state()).toBeUndefined();
});

test('two deletes of one chat at once: the second is refused and changes nothing', async () => {
  const one = flow();
  const first = remove(async ({ remove: go }) => {
    await expect(remove(async () => {}, one)).rejects.toMatchObject({
      code: 'chat_busy',
    });
    expect(notes.read(CHAT)?.pausedAutomationIds).toEqual(['daily-digest']);
    go(false);
  }, one);
  expect(await first).toBe('deleted');
});

test('a copied chat may come back only after the last step, and then nothing holds it off', async () => {
  walIsEmpty = false;
  const one = flow();
  const gone = one.delete({
    conversationId: CHAT,
    sessions: [{ sessionId: CHAT, conversationId: CHAT }],
    mayReturn: true,
    underLocks: async ({ remove: go }) => go(false),
  });
  expect(await gone).toBe('finishing');
  expect(notes.isDeleted(CHAT)).toBe(true);
  // A restart in between changes neither.
  await flow().resume();
  expect(notes.isDeleted(CHAT)).toBe(true);
  walIsEmpty = true;
  expect(await flow().finish(CHAT)).toBe('deleted');
  expect(notes.isDeleted(CHAT)).toBe(false);
  expect(notes.read(CHAT)).toBeUndefined();
});

test('one that was still looking while another finished says "deleted" too, and changes nothing', async () => {
  const through = flow();
  await remove(async ({ remove: go }) => go(false), through);
  const before = notes.read(CHAT);
  log.length = 0;
  const underLocks = vi.fn();
  expect(await remove(underLocks, through)).toBe('deleted');
  expect(underLocks).not.toHaveBeenCalled();
  expect(log).toEqual([]);
  expect(notes.read(CHAT)).toEqual(before);
});

test('two finishes at once do each step once', async () => {
  notes.prepare({
    conversationId: CHAT,
    requestedAt: '2026-12-23T10:00:00.000Z',
    engineMayRun: false,
    sessions: [{ sessionId: CHAT, conversationId: CHAT }],
  });
  notes.startRemoving(CHAT);
  const one = flow();
  expect(await Promise.all([one.finish(CHAT), one.goOn(CHAT)])).toEqual([
    'deleted',
    'deleted',
  ]);
  expect(log.filter((entry) => entry === 'records')).toHaveLength(1);
  // Asked again later, it is still deleted, and nothing runs a second time.
  expect(await one.goOn(CHAT)).toBe('deleted');
  expect(log.filter((entry) => entry === 'records')).toHaveLength(1);
  expect(await one.goOn('claude:unknown')).toBeUndefined();
});

test('a chat goes for its own person, not for everyone who may read it', () => {
  const OPERATOR = 'human:local:operator';
  const OWN_PHONE = 'human:device:phone';
  const COLLEAGUE = 'human:github:colleague';
  const ASKED = 'human:device:asked';
  const owners = {
    operators: (id: string) => id === OPERATOR || id === OWN_PHONE,
    asked: (id: string) => id === ASKED,
  };
  const may = (
    owner: string | undefined,
    userId?: string,
    asOperator = false,
  ) => mayDeleteConversationOf(owner, { userId, asOperator }, owners);
  // One person: the computer and their own phone, both ways.
  expect(may(OWN_PHONE, OPERATOR, true)).toBe(true);
  expect(may(OPERATOR, OWN_PHONE, true)).toBe(true);
  // A second person, on their own paired device.
  expect(may(COLLEAGUE, COLLEAGUE)).toBe(true);
  expect(may(OPERATOR, COLLEAGUE)).toBe(false);
  expect(may(OWN_PHONE, COLLEAGUE)).toBe(false);
  expect(may(COLLEAGUE, OPERATOR, true)).toBe(false);
  // While nobody has said whose a device is, its chats go for nobody.
  expect(may(ASKED, ASKED)).toBe(false);
  expect(may(ASKED, OPERATOR, true)).toBe(false);
  expect(may(OPERATOR, ASKED)).toBe(false);
  // A device of the operator's that was paired for less has the operator's
  // name, and deletes none of their chats.
  expect(may(OPERATOR, OPERATOR)).toBe(false);
  expect(may(OWN_PHONE, OPERATOR)).toBe(false);
  expect(may(OPERATOR, OPERATOR, true)).toBe(true);
  // Nobody asked, or nobody is recorded.
  expect(may(OPERATOR)).toBe(false);
  expect(may(undefined, OPERATOR, true)).toBe(false);

  const said = (owner: string, userId: string, asOperator = false) =>
    chatIsNotTheirs([owner], { userId, asOperator }, owners).message;
  expect(said(OPERATOR, OPERATOR)).toBe(
    'This device can’t delete chats. Use one with full access.',
  );
  const first =
    'First this Station’s owner has to say whose device this chat was started on.';
  expect(said(ASKED, ASKED)).toBe(first);
  expect(said(ASKED, OPERATOR, true)).toBe(first);
  // Somebody it doesn't concern learns none of that.
  const theirs = 'Only the person this chat belongs to can delete it.';
  expect(said(ASKED, COLLEAGUE)).toBe(theirs);
  expect(said(OPERATOR, COLLEAGUE)).toBe(theirs);
  expect(said(COLLEAGUE, OPERATOR, true)).toBe(theirs);
  expect(said(COLLEAGUE, OPERATOR)).toBe(theirs);
});

test('an engine’s copy that cannot be deleted does not keep the others', async () => {
  const kept = deleteEngineCopy;
  deleteEngineCopy = async (sessionId) => {
    if (sessionId === PART) throw new Error('The file is in use.');
    return kept(sessionId);
  };
  expect(await remove(async ({ remove: go }) => go(false))).toBe('finishing');
  expect(log).toContain(`copy ${CHAT}`);
  expect(notes.read(CHAT)?.stepsLeft).toEqual(['engine-copy']);
});

test('the copy of an engine that did not confirm its stop is deleted again, until a restart', async () => {
  vi.useFakeTimers();
  const one = flow();
  expect(await remove(async ({ remove: go }) => go(true), one)).toBe(
    'finishing',
  );
  await vi.advanceTimersByTimeAsync(5_000);
  const tries = () => log.filter((entry) => entry === `copy ${CHAT}`).length;
  expect(tries()).toBe(2);
  expect(notes.read(CHAT)?.stepsLeft).toEqual(['engine-copy']);
  one.stop();
  await flow().resume();
  expect(tries()).toBe(3);
  expect(state()).toBe('complete');
});

test('an engine without a copy Station may delete holds nothing up', async () => {
  deleteEngineCopy = async () => 'none';
  expect(await remove(async ({ remove: go }) => go(true))).toBe('deleted');
});

test('at a start the rows are gone before anything is waited for', async () => {
  notes.prepare({
    conversationId: CHAT,
    requestedAt: '2026-12-23T10:00:00.000Z',
    engineMayRun: false,
    sessions: [{ sessionId: CHAT, conversationId: CHAT }],
  });
  notes.startRemoving(CHAT);
  const resumed = flow().resume();
  // Not awaited yet: whoever brings chats back next finds none of it.
  expect(state()).toBe('removed');
  await resumed;
  expect(state()).toBe('complete');
});

describe('a note whose lists cannot be read', () => {
  const sessions = [
    {
      sessionId: CHAT,
      conversationId: CHAT,
      createdAt: '2026-12-23T09:00:00.000Z',
      provider: 'claude',
      nativeSessionId: 'native-1',
      stationStarted: true,
      sentMessageIds: ['message-1'],
    },
  ];
  const damaged = ['["rec', '', '{}', '[7]', '["no-such-step"]'];

  test.each(damaged)('starts again from the beginning: %j', async (text) => {
    notes.prepare({
      conversationId: CHAT,
      requestedAt: '2026-12-23T10:00:00.000Z',
      engineMayRun: false,
      sessions,
    });
    notes.startRemoving(CHAT);
    db.prepare(
      'UPDATE conversation_deletions SET steps_left = ?, paused_automations = ?, attachment_refs = ?',
    ).run(text, '{', '{');
    db.prepare(
      'UPDATE conversation_deletion_sessions SET sent_message_ids = ?',
    ).run('[1]');
    // Without the ids nothing proves that the engine's copy is Station's.
    expect(notes.read(CHAT)?.sessions[0]?.sentMessageIds).toEqual([]);
    await flow().resume();
    expect(state()).toBe('complete');
    expect(log).toEqual([
      'rows',
      'records',
      'attachments',
      'archive',
      `copy ${CHAT}`,
      'write-ahead',
      `monitoring ${CHAT}`,
    ]);
  });

  test('is given up like any other when nothing was removed yet', async () => {
    notes.prepare({
      conversationId: CHAT,
      requestedAt: '2026-12-23T10:00:00.000Z',
      engineMayRun: false,
      sessions,
    });
    db.prepare('UPDATE conversation_deletions SET paused_automations = ?').run(
      '["dai',
    );
    await flow().resume();
    expect(notes.read(CHAT)).toBeUndefined();
    expect(log).toEqual([]);
  });
});

test('a chat that overlaps another delete is refused with a reason', async () => {
  notes.prepare({
    conversationId: PART,
    requestedAt: '2026-12-23T10:00:00.000Z',
    engineMayRun: false,
    sessions: [{ sessionId: PART, conversationId: PART }],
  });
  await expect(remove(async () => {})).rejects.toMatchObject({
    code: 'chat_busy',
  });
  expect(log).toEqual(['ask']);
});
