import { expect, test } from 'vitest';
import {
  standingAgentIdForRoutine,
  standingAgentIdForRoutineTurn,
  standingAgentStarterDraft,
} from '../standing-agents.js';

test('prepares a local PR watcher proposal with the template and augmented intent', () => {
  expect(
    standingAgentStarterDraft(
      'pr-watcher',
      '  Watch the release branch.  ',
      'reviewer',
    ),
  ).toEqual({
    name: 'PR watcher',
    instructions: expect.stringMatching(
      /pull request checks[\s\S]+Watch the release branch\.$/,
    ),
    agentSlug: 'reviewer',
    host: { kind: 'local' },
  });
});

test('keeps long custom intent in the instructions and bounds the proposed name', () => {
  const intent = 'Summarize incoming work. '.repeat(10).trim();
  expect(standingAgentStarterDraft(undefined, intent, 'station')).toEqual({
    name: intent.slice(0, 100),
    instructions: intent,
    agentSlug: 'station',
    host: { kind: 'local' },
  });
});

test('names a custom agent from the first line of its intent', () => {
  const intent = '  Release brief  \r\nInclude open decisions.';
  expect(standingAgentStarterDraft(undefined, intent, 'station')).toMatchObject(
    {
      name: 'Release brief',
      instructions: intent.trim(),
    },
  );
});

test('keeps Wave 1 routine names routable without treating other job slugs as Standing Agent routines', () => {
  const agent = 'fbe69825-3181-402a-b3bd-1d8a00db5288';
  const routine = 'c7b39887-8ed3-427b-a359-cc3ae606cbc2';
  expect(standingAgentIdForRoutine(`standing-agent-${agent}-${routine}`)).toBe(
    agent,
  );
  expect(
    standingAgentIdForRoutine(`standing-agent-${agent}-daily-digest`),
  ).toBeUndefined();
  expect(
    standingAgentIdForRoutineTurn(`standing-agent:${agent}:scheduler:attempt`),
  ).toBe(agent);
  expect(
    standingAgentIdForRoutineTurn(`standing-agent:${agent}:manual`),
  ).toBeUndefined();
});
