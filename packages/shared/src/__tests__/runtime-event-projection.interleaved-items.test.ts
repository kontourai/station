import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, it } from 'vitest';
import { projectRuntimeEventsToMessages } from '../runtime-event-projection.js';

let n = 0;
const ev = (e: Record<string, unknown>): CanonicalRuntimeEvent =>
  ({
    eventId: `e${n++}`,
    provider: 'opencode',
    threadId: 'opencode:t',
    createdAt: '2026-12-07T04:44:00.000Z',
    turnId: 'turn',
    ...e,
  }) as unknown as CanonicalRuntimeEvent;
const text = (itemId: string, delta: string) =>
  ev({ method: 'content.text-delta', itemId, delta });
const reasoning = (itemId: string, delta: string) =>
  ev({ method: 'content.reasoning-delta', itemId, delta });
const start = () => ev({ method: 'turn.started', prompt: 'go' });
const done = (outputText: string) =>
  ev({ method: 'turn.completed', outputText });
const assistantParts = (events: CanonicalRuntimeEvent[]) =>
  projectRuntimeEventsToMessages(events).find((m) => m.role === 'assistant')
    ?.parts;

describe('text and reasoning from items streaming at once', () => {
  it('keeps a reply whole while the next step reasons beside it (OpenCode)', () => {
    const parts = assistantParts([
      start(),
      text('msg_a', 'Orca is '),
      reasoning('msg_b:reasoning:0', 'Let me '),
      text('msg_a', 'open source, '),
      reasoning('msg_b:reasoning:0', 'check '),
      text('msg_a', 'MIT.'),
      reasoning('msg_b:reasoning:0', 'the docs.'),
      done('Orca is open source, MIT.'),
    ]);
    expect(parts).toEqual([
      { type: 'text', text: 'Orca is open source, MIT.' },
      { type: 'reasoning', text: 'Let me check the docs.' },
    ]);
  });

  it('rejoins reasoning when the reply started first and reasoning resumes', () => {
    const parts = assistantParts([
      start(),
      reasoning('r1', 'one '),
      text('m1', 'Hello '),
      reasoning('r1', 'two'),
      text('m1', 'there'),
      done('Hello there'),
    ]);
    expect(parts).toEqual([
      { type: 'reasoning', text: 'one two' },
      { type: 'text', text: 'Hello there' },
    ]);
  });

  it('keeps reading order when one item id spans text and reasoning', () => {
    const parts = assistantParts([
      start(),
      text('m', 'Before. '),
      reasoning('m', 'thinking'),
      text('m', 'After.'),
      done('Before. After.'),
    ]);
    expect(parts).toEqual([
      { type: 'text', text: 'Before. ' },
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: 'After.' },
    ]);
  });

  it('does not move text from after a tool call back before it', () => {
    const parts = assistantParts([
      start(),
      text('m1', 'Before.'),
      reasoning('r1', 'x'),
      ev({
        method: 'tool.started',
        toolCallId: 'c1',
        itemId: 'tool:c1',
        toolName: 'shell',
      }),
      text('m1', 'After.'),
      done('Before.After.'),
    ]);
    expect(parts?.map((p) => p.type)).toEqual([
      'text',
      'reasoning',
      'tool-invocation',
      'text',
    ]);
    expect(parts?.[3]).toMatchObject({ text: 'After.' });
  });
});

describe('#6860 text the engine took back', () => {
  const discard = (itemId: string, length: number) =>
    ev({ method: 'content.text-discarded', itemId, length });

  it('drops the abandoned text around reasoning written since', () => {
    expect(
      assistantParts([
        start(),
        text('m1', 'Kept. '),
        text('m2', 'HALF'),
        reasoning('r1', 'Again.'),
        discard('m2', 4),
        text('m3', 'Whole.'),
        done('Kept. Whole.'),
      ]),
    ).toEqual([
      { type: 'text', text: 'Kept. ' },
      { type: 'reasoning', text: 'Again.' },
      { type: 'text', text: 'Whole.' },
    ]);
  });

  it('never reaches text before a tool row', () => {
    const parts = assistantParts([
      start(),
      text('m1', 'Before.'),
      ev({ method: 'tool.started', toolCallId: 't', toolName: 'Bash' }),
      text('m2', 'HALF'),
      discard('m2', 400),
      done('Before.'),
    ]);
    expect(parts?.filter((part) => part.type === 'text')).toEqual([
      { type: 'text', text: 'Before.' },
    ]);
  });
});
