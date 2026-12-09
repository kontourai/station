import { expect, test } from 'vitest';
import { standingAgentStarterDraft } from '../standing-agents.js';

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
