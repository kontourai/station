import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, test, vi } from 'vitest';
import { compareEngine } from '../engine-compatibility.mjs';
import { modelReply } from '../lib/engine-smoke.mjs';

test('separates upgrade failures, setup errors and a release identical to the control', async () => {
  const run = async (version: string) => {
    if (version === '2.0.0') throw new Error('codex failed at resume');
  };
  const compare = (version: string) =>
    compareEngine('codex', '1.0.0', async () => version, run);
  expect(await compare('2.0.0')).toMatchObject([
    { status: 'passed' },
    { status: 'codex failed at resume' },
  ]);
  expect(await compare('1.0.0')).toMatchObject([
    { status: 'passed' },
    { status: 'same version' },
  ]);
  expect(await compare('unstable')).toMatchObject([
    { status: 'passed' },
    { status: 'setup failed', version: null },
  ]);
  const failed = await compareEngine(
    'claude',
    '1.0.0',
    async () => {
      throw new Error('private detail');
    },
    async () => {
      throw new Error('private detail');
    },
  );
  expect(failed.map((row) => row.status)).toEqual([
    'setup failed',
    'setup failed',
  ]);
  expect(JSON.stringify(failed)).not.toContain('private detail');
});

test.each(['claude', 'codex'])(
  '%s requires a denial delivered to the model and prior history after resume',
  async (engine) => {
    const state = {
      stage: 'tool',
      declined: false,
      waiting: { resolve: vi.fn() },
    };
    const claude = engine === 'claude';
    const request = (content: unknown) => ({
      model: 'fixture',
      tools: [{ name: claude ? 'Bash' : 'exec_command' }],
      [claude ? 'messages' : 'input']: [{ role: 'user', content }],
    });
    const reply = (body: object) => modelReply(engine, body, state);
    const call = await reply(request('station-compatibility-first'))?.text();
    expect(call).toContain('touch station-probe');
    const result = claude
      ? request([
          {
            type: 'tool_result',
            tool_use_id: 'call_station_probe',
            is_error: true,
            content: 'denied by probe',
          },
        ])
      : {
          input: [
            {
              type: 'function_call_output',
              call_id: 'call_station_probe',
              output: 'rejected',
            },
          ],
        };
    expect(() => reply(result)).toThrow();
    state.declined = true;
    expect(() => reply(request('ok'))).toThrow();
    expect(await reply(result)?.text()).toContain('station-probe-denied');
    expect(() => reply(request('station-compatibility-resume'))).toThrow();
    const key = claude ? 'messages' : 'input';
    const resumed = request('station-compatibility-resume');
    const body = {
      ...resumed,
      [key]: [
        { role: 'assistant', content: [{ text: 'station-probe-denied' }] },
        { role: 'user', content: 'station-compatibility-resume' },
      ],
    };
    expect(await reply(body)?.text()).toContain('station-probe-restored');
    expect(reply(request('station-compatibility-cancel'))).toBeNull();
    expect(state.waiting.resolve).toHaveBeenCalledOnce();
  },
);

test('the weekly job runs both versions without write permission and retains failures', () => {
  const workflow = load(
    readFileSync('.github/workflows/engine-compatibility.yml', 'utf8'),
  ) as { jobs: { smoke: { steps: { run?: string }[] } } };
  expect(workflow).toMatchObject({
    on: { schedule: [{ cron: '27 9 * * 1' }] },
    permissions: { contents: 'read' },
  });
  const steps = workflow.jobs.smoke.steps;
  expect(
    steps.some((step) =>
      step.run?.startsWith('node scripts/engine-compatibility.mjs '),
    ),
  ).toBe(true);
  expect(steps.at(-1)).toMatchObject({
    if: `\${{ !cancelled() }}`,
    with: { 'if-no-files-found': 'error' },
  });
});
