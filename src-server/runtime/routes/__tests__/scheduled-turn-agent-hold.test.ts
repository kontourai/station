/** #6397: a scheduled turn calls its Agent directly, so it checks the hold itself. */
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { AgentStewardshipStore } from '../../../services/agents/agent-stewardship-store.js';
import { createScheduledTurnAdapter } from '../runtime-route-support.js';

const temp = trackTempDirs();

test('a suspended Agent’s scheduled run never reaches its model, and runs again once resumed', async () => {
  const store = new AgentStewardshipStore(temp('scheduled-hold-'));
  const generateText = vi.fn(async () => ({ text: 'Done' }));
  let release!: () => void;
  const reload = new Promise<void>((resolve) => {
    release = resolve;
  });
  let loading = true;
  const adapter = createScheduledTurnAdapter(
    new Map([['reviewer', { generateText }]]),
    (slug) => store.assertMayWork(slug),
    {
      getAgentConfigurationRevision: () => (loading ? null : 2),
      buildRuntimeContext: () =>
        ({
          agentSpecs: new Map(),
          agentConfigurationReload: () => (loading ? reload : undefined),
        }) as unknown as import('../../types.js').RuntimeContext,
    },
  );
  const run = () =>
    adapter.invoke({
      agentSlug: 'reviewer',
      prompt: 'Check the queue',
      receipt: {
        id: 'run-1',
        jobId: 'job-1',
        job: { name: 'Queue', prompt: 'Check the queue' },
        startedAt: '2026-12-21T09:00:00.000Z',
        manual: false,
        missedCount: 0,
      } as never,
      approval: 'unattended-deny',
      principal: { kind: 'scheduled-job', jobId: 'job-1', runId: 'run-1' },
      signal: new AbortController().signal,
    });
  const change = (action: 'suspend' | 'resume', from: number) =>
    store.apply(
      {
        slug: 'reviewer',
        projectId: 'project-1',
        action,
        from,
        actor: { principalId: 'ada', display: 'Ada' },
      },
      async () => {},
    );

  const pending = run();
  await change('suspend', 0);
  loading = false;
  release();
  // Not invoked, rather than uncertain: the scheduler may safely run it later.
  expect(await pending).toEqual({
    kind: 'definitely-not-invoked',
    error: expect.stringContaining('suspended'),
  });
  expect(generateText).not.toHaveBeenCalled();
  await change('resume', 1);
  expect(await run()).toEqual({ kind: 'completed', output: 'Done' });
});
