/**
 * #6883: a turn's response is stored once per step under one message id, and
 * the file store appends every write. The prompt view reads each message once,
 * as its last stored version, and its history limit counts messages.
 */
import type { UIMessage } from 'ai';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../memory-adapter.js';
import {
  createPromptOnlyMemoryView,
  latestMessageVersions,
  mergeStepRecords,
  storedMessageCount,
} from '../memory-adapter-prompt-view.js';

const makeTempDir = trackTempDirs();
const text = (
  id: string,
  role: UIMessage['role'],
  value: string,
): UIMessage => ({ id, role, parts: [{ type: 'text', text: value }] });

describe('latestMessageVersions', () => {
  test('a consecutive run of one id keeps its last record', () => {
    expect(
      latestMessageVersions([
        text('question', 'user', 'Q'),
        text('answer', 'assistant', 'step 1'),
        text('answer', 'assistant', 'step 1, final'),
      ]),
    ).toEqual([
      text('question', 'user', 'Q'),
      text('answer', 'assistant', 'step 1, final'),
    ]);
  });

  test('a steer between two step records keeps its place between the steps', () => {
    const toolPart = (id: string) => ({
      type: 'tool-probe' as const,
      toolCallId: id,
      state: 'output-available' as const,
      input: {},
      output: { type: 'json', value: id },
    });
    // Each step record is the whole response so far.
    const step1: UIMessage = {
      id: 'answer',
      role: 'assistant',
      parts: [toolPart('tool-0')],
    };
    const final: UIMessage = {
      id: 'answer',
      role: 'assistant',
      parts: [
        toolPart('tool-0'),
        toolPart('tool-1'),
        { type: 'text', text: 'done' },
      ],
    };
    const steer = text('inbox-steer:s:k', 'user', 'S');
    expect(
      latestMessageVersions([
        text('question', 'user', 'Q'),
        step1,
        steer,
        final,
      ]),
    ).toEqual([
      text('question', 'user', 'Q'),
      step1,
      steer,
      { ...final, parts: [toolPart('tool-1'), { type: 'text', text: 'done' }] },
    ]);
  });

  test('a later record that adds nothing is dropped', () => {
    const answer = text('answer', 'assistant', 'same');
    expect(
      latestMessageVersions([answer, text('steer', 'user', 'S'), answer]),
    ).toEqual([answer, text('steer', 'user', 'S')]);
  });

  test('a record the next one does not carry is kept, even under the same id', () => {
    const records = [
      text('reused', 'user', 'first thing the person wrote'),
      text('reused', 'user', 'something else entirely'),
      text('reused', 'assistant', 'something else entirely, answered'),
    ];
    expect(latestMessageVersions(records)).toEqual(records);
  });

  test('a person’s message is replaced only by an exact repeat', () => {
    const extended = [
      text('reused', 'user', 'yes'),
      text('reused', 'user', 'yes, and also this'),
    ];
    expect(latestMessageVersions(extended)).toEqual(extended);
    const again = [
      text('reused', 'user', 'continue'),
      text('answer', 'assistant', 'done'),
      text('reused', 'user', 'continue'),
    ];
    expect(latestMessageVersions(again)).toEqual(again);
    // A durable turn's authored message can be written twice.
    expect(
      latestMessageVersions([
        text('question', 'user', 'Q'),
        text('question', 'user', 'Q'),
      ]),
    ).toEqual([text('question', 'user', 'Q')]);
  });

  test('a settled tool result is never replaced by a different one', () => {
    const call = (
      output: unknown,
      ...before: UIMessage['parts']
    ): UIMessage => ({
      id: 'answer',
      role: 'assistant',
      parts: [
        ...before,
        {
          type: 'tool-probe',
          toolCallId: 'call',
          state: 'output-available',
          input: {},
          output,
        },
      ],
    });
    const pending: UIMessage = {
      id: 'answer',
      role: 'assistant',
      parts: [
        {
          type: 'tool-probe',
          toolCallId: 'call',
          state: 'input-available',
          input: {},
        },
      ],
    };
    expect(latestMessageVersions([pending, call('A')])).toEqual([call('A')]);
    expect(latestMessageVersions([call('A'), call('B')])).toEqual([
      call('A'),
      call('B'),
    ]);

    // Extended reasoning and an inserted part may precede the same result.
    // Even a change in the result's key order prevents an exact match.
    const thought = { type: 'reasoning' as const, text: 'check both' };
    const first = call({ a: 1, b: 2 }, { type: 'reasoning', text: 'check' });
    const next = call({ a: 1, b: 2 }, thought, {
      type: 'text',
      text: 'checking',
    });
    expect(latestMessageVersions([first, next])).toEqual([next]);
    const reordered = call({ b: 2, a: 1 }, thought);
    expect(latestMessageVersions([first, reordered])).toEqual([
      first,
      reordered,
    ]);
  });

  test('a record is not carried by another role, another kind of part, or another order', () => {
    const parts = (...values: UIMessage['parts']): UIMessage => ({
      id: 'shared',
      role: 'assistant',
      parts: values,
    });
    const said = { type: 'text' as const, text: 'one' };
    const thought = { type: 'reasoning' as const, text: 'one' };
    const other = { type: 'text' as const, text: 'two' };
    for (const records of [
      [text('shared', 'user', 'one'), text('shared', 'assistant', 'one')],
      [text('shared', 'assistant', 'one'), text('shared', 'user', 'one')],
      [parts(said), parts(thought)],
      [parts(thought), parts(said)],
      [parts(said, other), parts(other, said)],
    ])
      expect(mergeStepRecords(records)).toEqual(records);
  });

  test('an unreadable part is compared, not dereferenced', () => {
    const damaged = {
      id: 'answer',
      role: 'assistant',
      parts: [null],
    } as unknown as UIMessage;
    expect(latestMessageVersions([damaged, damaged])).toEqual([damaged]);
    const completed = {
      ...damaged,
      parts: [null, { type: 'text', text: 'one' }],
    } as unknown as UIMessage;
    expect(
      latestMessageVersions([text('answer', 'assistant', 'one'), completed]),
    ).toEqual([completed]);
  });

  test('a replayed durable turn is read once, answered', () => {
    const ask = text('agent-runtime-user:1', 'user', 'DEPLOY IT');
    const reply = text('r', 'assistant', 'Deployed.');
    const thanks = text('t', 'user', 'thanks');
    const steer = text('inbox-steer:s:k', 'user', 'and log it');
    expect(
      latestMessageVersions([ask, ask, reply, ask, ask, reply, thanks]),
    ).toEqual([ask, reply, thanks]);
    expect(
      latestMessageVersions([ask, steer, reply, ask, steer, reply]),
    ).toEqual([ask, steer, reply]);
    // Something else was stored in between: the order stays, repeats go.
    expect(latestMessageVersions([ask, reply, thanks, ask, reply])).toEqual([
      ask,
      reply,
      thanks,
    ]);
    // A replay that answered differently loses neither answer.
    const changed = text('r', 'assistant', 'Refused.');
    const both = latestMessageVersions([ask, reply, ask, changed]);
    expect(JSON.stringify(both)).toContain('Deployed.');
    expect(JSON.stringify(both)).toContain('Refused.');
  });

  test('only an exact repeat under an id Station gave is dropped', () => {
    const steer = text('inbox-steer:s:k', 'user', 'and log it');
    const other = text('t', 'user', 'thanks');
    expect(latestMessageVersions([steer, other, steer])).toEqual([
      steer,
      other,
    ]);
    const changed = [steer, other, text('inbox-steer:s:k', 'user', 'no')];
    expect(latestMessageVersions(changed)).toEqual(changed);
    // A client may reuse its id to ask the same thing again.
    const ask = text('client', 'user', 'continue');
    const reply = text('r', 'assistant', 'done');
    expect(latestMessageVersions([ask, reply, ask, reply])).toEqual([
      ask,
      reply,
      ask,
    ]);
    const bothRoles = [
      text('agent-runtime-user:1', 'user', 'ok'),
      text('agent-runtime-user:1', 'assistant', 'ok'),
    ];
    expect(latestMessageVersions(bothRoles)).toEqual(bothRoles);
  });

  test('never merges records with no id or an empty id', () => {
    const anonymous = { role: 'user', parts: [] } as unknown as UIMessage;
    const records = [
      anonymous,
      anonymous,
      text('', 'user', 'one'),
      text('', 'user', 'two'),
    ];
    expect(latestMessageVersions(records)).toEqual(records);
  });
});

describe('the prompt-only view', () => {
  async function storeLongToolTurn(calls: number) {
    const adapter = new FileMemoryAdapter({
      projectHomeDir: makeTempDir('station-step-records-'),
    });
    await adapter.addMessage(
      text('question', 'user', 'THE_QUESTION'),
      'owner',
      'conversation',
    );
    // One record per step, each the whole response so far.
    for (let step = 1; step <= calls; step++)
      await adapter.addMessage(
        {
          id: 'answer',
          role: 'assistant',
          parts: Array.from({ length: step }, (_, index) => ({
            type: 'tool-probe' as const,
            toolCallId: `call-${index}`,
            state: 'output-available' as const,
            input: {},
            output: { type: 'json', value: index },
          })),
        },
        'owner',
        'conversation',
      );
    return adapter;
  }

  test('reads a 12-step turn as one message and keeps the question inside a 10-message window', async () => {
    const adapter = await storeLongToolTurn(12);
    expect(await adapter.getMessages('owner', 'conversation')).toHaveLength(13);
    const view = createPromptOnlyMemoryView(adapter, 'assistant');
    const read = await view.getMessages('owner', 'conversation', {
      limit: 10,
    });
    expect(read.map((message) => message.id)).toEqual(['question', 'answer']);
    expect(read[1]?.parts).toHaveLength(12);
  });

  test('the limit counts messages after records are merged', async () => {
    const adapter = await storeLongToolTurn(3);
    await adapter.addMessage(
      text('next', 'user', 'NEXT'),
      'owner',
      'conversation',
    );
    const view = createPromptOnlyMemoryView(adapter, 'assistant');
    // Unmerged, the last three records are all one message's steps or the
    // next turn: ['answer', 'answer', 'next'], with the question gone.
    const read = await view.getMessages('owner', 'conversation', { limit: 3 });
    expect(read.map((message) => message.id)).toEqual([
      'question',
      'answer',
      'next',
    ]);
  });

  test('a limit cutting through a replayed turn still reads it answered', async () => {
    const adapter = new FileMemoryAdapter({
      projectHomeDir: makeTempDir('station-replay-limit-'),
    });
    const ask = text('agent-runtime-user:1', 'user', 'DEPLOY IT');
    const reply = text('r', 'assistant', 'Deployed.');
    for (const record of [
      text('t', 'user', 'thanks'),
      ...[ask, ask, reply],
      ...[ask, ask, reply],
    ])
      await adapter.addMessage(record, 'owner', 'conversation');
    const read = await createPromptOnlyMemoryView(
      adapter,
      'assistant',
    ).getMessages('owner', 'conversation', { limit: 3 });
    expect(read.map((message) => message.id)).toEqual(['t', ask.id, 'r']);
  });

  test('stored files are not rewritten', async () => {
    const adapter = await storeLongToolTurn(3);
    const view = createPromptOnlyMemoryView(adapter, 'assistant');
    await view.getMessages('owner', 'conversation');
    expect(await adapter.getMessages('owner', 'conversation')).toHaveLength(4);
  });
});

/** Everything a person or an agent put in these messages, as comparable strings. */
function contentOf(messages: UIMessage[]): string[] {
  return messages.flatMap((message) =>
    message.parts.map((part) => `${message.role}:${JSON.stringify(part)}`),
  );
}

/** A small seeded generator, so a failing history can be reproduced. */
function seeded(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * below);
  };
}

/**
 * A stored chat as the engines write one: turns whose response is appended
 * at each step as the whole response so far, some with a steer between two
 * steps, an attachment, a turn that stopped early, or a side chat's copied
 * text messages.
 */
function storedChat(seed: number): UIMessage[] {
  const pick = seeded(seed);
  const records: UIMessage[] = [];
  for (let copied = 0; copied < pick(3); copied++)
    records.push(text(`fork-${copied}`, 'user', `copied ${copied}`));
  for (let turn = 0; turn < 1 + pick(6); turn++) {
    const question = text(`q-${turn}`, 'user', `question ${turn}`);
    if (pick(3) === 0)
      question.parts.push({
        type: 'file',
        mediaType: 'image/png',
        url: `data:image/png;base64,${turn}`,
      });
    records.push(question);
    const parts: UIMessage['parts'] = [];
    const steps = pick(6);
    for (let step = 0; step < steps; step++) {
      if (pick(2)) parts.push({ type: 'reasoning', text: `r ${turn}.${step}` });
      if (pick(2)) parts.push({ type: 'text', text: `note ${turn}.${step}` });
      parts.push({
        type: 'tool-probe',
        toolCallId: `call-${turn}-${step}`,
        state: 'output-available',
        input: {},
        output: `result ${turn}.${step}`,
      });
      records.push({ id: `a-${turn}`, role: 'assistant', parts: [...parts] });
      if (pick(4) === 0)
        records.push(
          text(`steer-${turn}-${step}`, 'user', `steer ${turn}.${step}`),
        );
    }
    if (pick(4) > 0)
      records.push({
        id: `a-${turn}`,
        role: 'assistant',
        parts: [...parts, { type: 'text', text: `answer ${turn}` }],
      });
  }
  return records;
}

describe('nothing the unmerged history sent is lost', () => {
  test('a limit that cuts a steered response in two still sends its first half', async () => {
    const adapter = new FileMemoryAdapter({
      projectHomeDir: makeTempDir('station-steered-limit-'),
    });
    const write = (message: UIMessage) =>
      adapter.addMessage(message, 'owner', 'conversation');
    await write(text('question', 'user', 'Q'));
    await write(text('answer', 'assistant', 'before the steer'));
    await write(text('steer', 'user', 'S'));
    await write({
      id: 'answer',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'before the steer' },
        { type: 'text', text: 'after the steer' },
      ],
    });
    await write(text('next', 'user', 'NEXT'));
    const view = createPromptOnlyMemoryView(adapter, 'assistant');
    // The window starts after the response's first version.
    const cut = await view.getMessages('owner', 'conversation', { limit: 3 });
    expect(JSON.stringify(cut)).toContain('before the steer');
    // With both versions in it, the shared part is sent once.
    const whole = JSON.stringify(
      await view.getMessages('owner', 'conversation', { limit: 10 }),
    );
    expect(whole.split('before the steer')).toHaveLength(2);
  });

  test('over generated chats, at every limit', async () => {
    let shorter = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const records = storedChat(seed);
      const view = createPromptOnlyMemoryView(
        { getMessages: async () => records } as unknown as FileMemoryAdapter,
        'assistant',
      );
      for (const limit of [undefined, 1, 2, 3, 5, 10]) {
        const before = limit ? records.slice(-limit) : records;
        const sent = contentOf(
          await view.getMessages('owner', 'conversation', { limit }),
        );
        const missing = contentOf(before).filter(
          (content) => !sent.includes(content),
        );
        expect({ seed, limit, missing }).toEqual({ seed, limit, missing: [] });
        // Each part is sent once: no generated part repeats across messages.
        expect(new Set(sent).size).toBe(sent.length);
        if (sent.length < contentOf(before).length) shorter++;
      }
    }
    // The generated chats do exercise the merge.
    expect(shorter).toBeGreaterThan(100);
  });
});

test('the message count counts step records of one message once', () => {
  expect(
    storedMessageCount([
      text('question', 'user', 'Q'),
      text('answer', 'assistant', 'step 1'),
      text('steer', 'user', 'S'),
      text('answer', 'assistant', 'final'),
      { role: 'user', parts: [] },
    ]),
  ).toBe(4);
});
