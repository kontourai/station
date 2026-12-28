import type { ProjectTaskRoomRecord } from '@kontourai/station-contracts/project-task-room';
import { expect, test } from 'vitest';
import { whatMembersRead } from '../project-task-room-runtime.js';

const owner = { kind: 'operator', operatorId: 'owner', deviceId: 'mac' };
const record = (
  text: string,
  principal: object = owner,
  extra: object = {},
  body: object = {},
) =>
  ({
    principal,
    body: { kind: 'human-message', text, ...body },
    ...extra,
  }) as unknown as ProjectTaskRoomRecord;
const run = (deviceId: string) => ({
  kind: 'agent',
  agentId: 'scout',
  ownerOperatorId: 'owner',
  deviceId,
});

test('members read what people wrote, and nothing of the owner’s runs or the threads that follow them', () => {
  const read = whatMembersRead([
    record('owner writes'),
    record('member writes', {
      kind: 'member',
      principalId: 'maya',
      deviceId: 'phone',
    }),
    record('owner’s run', run('agent-session:1')),
    record('shared answer', run('shared-agent:1')),
    record('reply in the run’s thread', owner, {
      correlationId: 'room-thread:1',
    }),
    record('quotes the run’s answer in that thread', owner, {
      correlationId: 'room-thread:1',
    }),
    record('Status → Done', owner, { correlationId: 'room-status' }),
    record('made from a chat', owner, { correlationId: 'room-system' }),
    record(
      'with a file, for @Maya',
      owner,
      {},
      {
        attachments: [{ name: 'plan.pdf' }],
        mentions: [{ kind: 'person', principalId: 'human:mail:maya' }],
      },
    ),
  ]);
  expect(read.map(({ body }) => body)).toEqual([
    { kind: 'human-message', text: 'owner writes' },
    { kind: 'human-message', text: 'member writes' },
    { kind: 'human-message', text: 'with a file, for @Maya' },
  ]);
});
