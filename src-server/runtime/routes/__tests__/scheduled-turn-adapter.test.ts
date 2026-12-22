/** What a run says when its agent cannot start, in the person's terms. */
import { expect, test } from 'vitest';
import { createScheduledTurnAdapter } from '../runtime-route-support.js';

const invoke = (agentSlug: string) =>
  createScheduledTurnAdapter(new Map()).invoke({
    agentSlug,
    prompt: 'x',
    principal: { kind: 'scheduled-job', jobId: 'j', runId: 'r' },
    signal: new AbortController().signal,
    receipt: { job: {} },
  } as never);

test('the Station agent without a model connection says so, and where to fix it', async () => {
  const result = await invoke('station');
  expect(result).toEqual({
    kind: 'definitely-not-invoked',
    error:
      'Station Assistant has no model connection it can use. Check Customize → Providers, then run this again.',
  });
});

test('any other agent is named as the job names it', async () => {
  expect(await invoke('release-helper')).toEqual({
    kind: 'definitely-not-invoked',
    error:
      "Agent 'release-helper' isn't ready on this Station. Open it in Customize → Agents to see what it needs.",
  });
});
