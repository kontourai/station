/** What a scheduled run says when it stops at a tool nobody could allow. */
import { SCHEDULER_TOOL_NOT_ALLOWED_CODE } from '@kontourai/station-contracts/scheduler';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, test, vi } from 'vitest';
import { unallowedToolMessage } from '../../../services/scheduling/unallowed-tool-words.js';
import { createAgentHooks } from '../../agents/agent-hooks.js';
import { VoltAgentFramework } from '../../frameworks/voltagent-adapter.js';
import { createScheduledTurnAdapter } from '../runtime-route-support.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** A real Agent whose model calls `toolName` first, run as a schedule does. */
async function scheduledRun(
  toolName: string,
  options: { autoApprove?: string[]; modelFails?: boolean } = {},
) {
  const execute = vi.fn(async () => 'done');
  const model = new MockLanguageModelV3({
    doGenerate: async () => {
      if (options.modelFails) throw new Error('The model is overloaded.');
      const first = model.doGenerateCalls.length === 1;
      return {
        content: first
          ? [
              {
                type: 'tool-call' as const,
                toolCallId: 'one',
                toolName,
                input: '{"command":"ls"}',
              },
            ]
          : [{ type: 'text' as const, text: 'Written.' }],
        finishReason: {
          unified: first ? ('tool-calls' as const) : ('stop' as const),
          raw: undefined,
        },
        usage,
        warnings: [],
      };
    },
  });
  const agent = await new VoltAgentFramework().createTempAgent({
    purpose: 'agent-run',
    name: 'helper',
    instructions: 'Work.',
    model,
    tools: [
      {
        name: toolName,
        description: 'Work',
        parameters: { type: 'object', properties: {} },
        execute,
      } as never,
    ],
    hooks: createAgentHooks({
      spec: {
        name: 'Helper',
        prompt: 'Work.',
        tools: {
          mcpServers: [],
          unattendedAutoApprove: options.autoApprove ?? [],
        },
      },
      appConfig: {} as never,
      configLoader: { getProjectHomeDir: () => '/nowhere' } as never,
      agentFixedTokens: new Map(),
      memoryAdapters: new Map(),
      toolNameMapping: new Map(),
      logger: { info() {}, warn() {}, debug() {} },
    }),
  });
  const outcome = await createScheduledTurnAdapter(
    new Map([['helper', agent as never]]),
    () => {},
  ).invoke({
    agentSlug: 'helper',
    prompt: 'Write the opening hours down.',
    receipt: {
      id: 'run-1',
      jobId: 'job-1',
      job: { name: 'hours', prompt: 'Write the opening hours down.' },
      startedAt: '2026-12-23T08:00:00.000Z',
      manual: false,
      missedCount: 0,
    } as never,
    approval: 'unattended-deny',
    principal: { kind: 'scheduled-job', jobId: 'job-1', runId: 'run-1' },
    signal: new AbortController().signal,
  });
  return { outcome, execute };
}

describe('a scheduled run that wants a tool nobody allowed', () => {
  test.each([
    ['write_file', 'use “Write file”'],
    ['bash', 'run a command'],
  ])(
    'stopped at %s has failed, and says why in plain words',
    async (toolName, wanted) => {
      const { outcome, execute } = await scheduledRun(toolName);
      expect(outcome).toEqual({
        kind: 'failed',
        failureCode: SCHEDULER_TOOL_NOT_ALLOWED_CODE,
        error: `Stopped: it wanted to ${wanted}, and nobody was there to allow it.`,
      });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  test('runs a tool allowed without a person', async () => {
    const { outcome, execute } = await scheduledRun('write_file', {
      autoApprove: ['write_file'],
    });
    expect(outcome).toEqual({ kind: 'completed', output: 'Written.' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test('that ends in another way is still not known to have done nothing', async () => {
    const { outcome } = await scheduledRun('write_file', { modelFails: true });
    expect(outcome).toMatchObject({
      kind: 'indeterminate',
      error: expect.stringContaining('overloaded'),
    });
  });
});

test.each([
  [
    { toolName: 'create_issue', serverId: 'github' },
    'use “Create issue” from github',
  ],
  [
    { toolName: 'weather_forecast', serverId: 'sky' },
    'use “weather forecast” from sky',
  ],
  [{ toolName: 'run', serverId: 'terminal', command: true }, 'run a command'],
])('%o is said as %s', (call, wanted) => {
  expect(unallowedToolMessage({ reason: '', command: false, ...call })).toBe(
    `Stopped: it wanted to ${wanted}, and nobody was there to allow it.`,
  );
});
