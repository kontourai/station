import { expect, test } from 'vitest';
import type { ChatMessage } from '../../../types';
import { childTranscriptMessages } from '../../../workspace-panes/agents/childTranscriptMessages';
import { recordedDeliveryPort } from '../../conversation/DeliveryPort';
import {
  type ChildTranscriptInstruction,
  instructionAttribution,
  withChildInstructions,
} from '../childInstructionTimeline';

function sent(
  clientInputId: string,
  text: string,
  createdAt: string | undefined,
  extra: Partial<ChildTranscriptInstruction> = {},
): ChildTranscriptInstruction {
  return {
    clientInputId,
    text,
    images: [],
    createdAt,
    delivery: { state: 'delivered', port: recordedDeliveryPort },
    reachedEngine: true,
    ...extra,
  };
}

/** Each row as role and text, the way a reader scans the transcript. */
function rows(messages: ChatMessage[]) {
  return messages.map((message) =>
    message.clientId
      ? `you: ${message.content}`
      : `${message.role}: ${message.content}`,
  );
}

const transcript = childTranscriptMessages([
  { message: 0, kind: 'text', role: 'user', text: 'Inspect the files' },
  { message: 1, kind: 'text', role: 'assistant', text: 'Reading.' },
  { message: 2, kind: 'text', role: 'user', text: 'Check the tests too' },
  { message: 3, kind: 'text', role: 'assistant', text: 'Tests pass.' },
]);

test('an instruction the engine recorded is drawn once, at the engine prompt, as the operator’s message', () => {
  const merged = withChildInstructions(
    transcript,
    [sent('a', 'Check the tests too', '2026-11-28T10:00:00Z')],
    { fromStart: true },
  );
  expect(rows(merged)).toEqual([
    'user: Inspect the files',
    'assistant: Reading.',
    'you: Check the tests too',
    'assistant: Tests pass.',
  ]);
  expect(merged[2]).toMatchObject({ clientId: 'a', steer: true });
});

test('instructions the transcript has not recorded follow, in recorded order, before the next one it has', () => {
  const merged = withChildInstructions(
    transcript,
    [
      // Out of order on purpose: the recorded time decides.
      sent('late', 'Then format', '2026-11-28T10:05:00Z'),
      sent('refused', 'Check the tests too', '2026-11-28T09:00:00Z', {
        delivery: { state: 'not-sent', port: recordedDeliveryPort },
        reachedEngine: false,
      }),
      sent('echoed', 'Check the tests too', '2026-11-28T10:00:00Z'),
      sent('sending', 'And lint', undefined),
    ],
    { fromStart: true },
  );
  expect(rows(merged)).toEqual([
    'user: Inspect the files',
    'assistant: Reading.',
    // Refused, so not the engine's prompt even with the same text: it goes
    // just before the instruction the engine did record.
    'you: Check the tests too',
    'you: Check the tests too',
    'assistant: Tests pass.',
    'you: Then format',
    'you: And lint',
  ]);
  expect(merged.map((message) => message.clientId).filter(Boolean)).toEqual([
    'refused',
    'echoed',
    'late',
    'sending',
  ]);
});

test('the subagent’s task is never taken for an instruction, but an earlier page may hold one', () => {
  const instruction = [sent('a', 'Inspect the files', '2026-11-28T10:00:00Z')];
  expect(
    rows(withChildInstructions(transcript, instruction, { fromStart: true })),
  ).toEqual([
    'user: Inspect the files',
    'assistant: Reading.',
    'user: Check the tests too',
    'assistant: Tests pass.',
    'you: Inspect the files',
  ]);
  expect(
    rows(
      withChildInstructions(transcript, instruction, { fromStart: false }),
    )[0],
  ).toBe('you: Inspect the files');
});

test('a prompt the engine reader cut still matches the full instruction', () => {
  const long = `Review ${'x'.repeat(5000)}`;
  const cut = childTranscriptMessages([
    { message: 0, kind: 'text', role: 'user', text: 'Task' },
    {
      message: 1,
      kind: 'text',
      role: 'user',
      text: long.slice(0, 4000),
      truncated: true,
    },
  ]);
  const merged = withChildInstructions(
    cut,
    [sent('a', long, '2026-11-28T10:00:00Z', { images: ['screen.png'] })],
    { fromStart: true },
  );
  expect(merged).toHaveLength(2);
  expect(merged[1]).toMatchObject({
    clientId: 'a',
    content: long,
    contentParts: [
      { type: 'text', content: long },
      { type: 'file', name: 'screen.png' },
    ],
  });
});

test('attribution names only the sender and source that are not this viewer', () => {
  const viewer = {
    principalId: 'human:local:me',
    grant: { kind: 'operator' as const },
    surface: 'web' as const,
  };
  const origin = (surface: 'web' | 'cli', actor: { kind: 'operator' }) => ({
    version: 1 as const,
    actor,
    reported: { version: 1 as const, surface, build: null },
  });
  const me = { id: 'human:local:me', kind: 'human' as const, display: 'Me' };
  const alex = {
    id: 'human:local:alex',
    kind: 'human' as const,
    display: 'Alex',
  };
  expect(
    instructionAttribution(
      { principal: me, clientOrigin: origin('web', { kind: 'operator' }) },
      viewer,
    ),
  ).toBeUndefined();
  expect(
    instructionAttribution(
      { principal: me, clientOrigin: origin('cli', { kind: 'operator' }) },
      viewer,
    ),
  ).toBe('Sent from CLI (reported)');
  expect(
    instructionAttribution(
      { principal: alex, clientOrigin: origin('web', { kind: 'operator' }) },
      viewer,
    ),
  ).toBe('Sent by Alex');
  expect(
    instructionAttribution(
      {
        principal: me,
        clientOrigin: {
          ...origin('web', { kind: 'operator' }),
          actor: { kind: 'device', deviceId: 'phone' },
        },
      },
      viewer,
    ),
  ).toBe('Sent from a paired device on Web browser (reported)');
  // Another Station's reader cannot prove who is reading.
  expect(instructionAttribution({ principal: me }, null)).toBe('Sent by Me');
  expect(instructionAttribution({}, viewer)).toBeUndefined();
});
