import { expect, test } from 'vitest';
import { whyGitHubToolFails } from '../github-tool-check.js';

const tool = (...ends: (number | null)[]) => {
  const state = { tries: 0 };
  return Object.assign(state, {
    version: '2.108.0',
    failure: 'unreachable' as const,
    fetch: async () => ({ exitCode: ends[state.tries++] ?? null }),
  });
};
const answers = () => 'gh version 2.108.0 (2026-12-16)\nhttps://…\n';

test('fetched and answering with the pinned version', async () => {
  expect(await whyGitHubToolFails(tool(0), answers)).toBeUndefined();
});

test('GitHub away once doesn’t count, twice does', async () => {
  expect(await whyGitHubToolFails(tool(null, 0), answers)).toBeUndefined();
  const away = tool(null, null, 0);
  expect(await whyGitHubToolFails(away, answers)).toContain('unreachable');
  expect(away.tries).toBe(2);
});

test('there, but it doesn’t start, or is another one', async () => {
  expect(
    await whyGitHubToolFails(tool(0), () => {
      throw new Error('bad CPU type');
    }),
  ).toContain('does not start');
  expect(
    await whyGitHubToolFails(tool(0), () => 'gh version 2.108.01 (x)'),
  ).toContain('another version');
});
