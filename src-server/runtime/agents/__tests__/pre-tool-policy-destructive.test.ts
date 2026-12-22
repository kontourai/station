/** #256: the staged policy every managed and external engine seam runs. */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  SecurityAuditLog,
  securityAuditLogPath,
} from '../../../security/security-audit-log.js';
import {
  createNativeExecutionWorkspace,
  runWithNativeExecutionWorkspace,
} from '../../conversation/native-execution-workspace.js';
import { createAgentHooks } from '../agent-hooks.js';
import { createStagedPreToolPolicyEvaluator } from '../pre-tool-policy.js';

const makeTempDir = trackTempDirs();
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const invocation = { agentSlug: 'lab', conversationId: 'chat-1' };
const call = (command: string, toolName = 'Bash') => ({
  toolName,
  toolCallId: 'call-1',
  toolArgs: { command },
});
const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const WIPE = call(`rm -rf ${homedir()}`);
const CLOUD = call('terraform destroy');

function evaluator(overrides: Record<string, unknown> = {}) {
  return createStagedPreToolPolicyEvaluator({
    spec: { name: 'Lab' },
    toolNameMapping: new Map(),
    isGranted: () => true,
    logger,
    ...overrides,
  } as never);
}

describe('the staged policy and destructive commands', () => {
  test.each([
    ['Ask', {}],
    ['full access', { fullAccess: true }],
    ['Autopilot', { autopilotActive: true }],
  ])('refuses a wipe in %s, over a grant', async (_mode, options) => {
    const recordDestructiveRefusal = vi.fn();
    const decision = await evaluator({ recordDestructiveRefusal })(
      WIPE,
      invocation,
      { interaction: 'external', ...options },
    );
    expect(decision).toMatchObject({
      behavior: 'deny',
      denial: { policyDenied: true },
    });
    expect(recordDestructiveRefusal).toHaveBeenCalledWith(
      expect.objectContaining({ tool: WIPE, invocation }),
    );
  });

  test('a refusal stands when it cannot be recorded', async () => {
    const decision = await evaluator({
      recordDestructiveRefusal: () => {
        throw new Error('disk full');
      },
    })(WIPE, invocation, { interaction: 'external' });
    expect(decision).toMatchObject({
      behavior: 'deny',
      denial: { reason: expect.stringContaining('every approval mode') },
    });
  });

  test('asks about a cloud delete over a grant when a person is there', async () => {
    const asked = {
      behavior: 'ask',
      required: true,
      singleCall: true,
      reason: expect.stringContaining('cannot be restored'),
    };
    expect(
      await evaluator()(CLOUD, invocation, { interaction: 'external' }),
    ).toEqual(asked);
    expect(
      await evaluator()(CLOUD, invocation, {
        interaction: 'managed',
        hasInteractiveApproval: true,
      }),
    ).toEqual(asked);
  });

  test('leaves a cloud delete to the grant when nobody would be asked', async () => {
    const guardian = {
      isEnabled: () => false,
      readConversation: () => ({ currentTurnInteractive: false }),
    };
    for (const [policy, who, options] of [
      [evaluator(), invocation, { interaction: 'external', fullAccess: true }],
      [
        evaluator(),
        invocation,
        { interaction: 'external', autopilotActive: true },
      ],
      [evaluator(), invocation, { interaction: 'managed' }],
      [
        evaluator({ approvalGuardian: guardian }),
        invocation,
        { interaction: 'external' },
      ],
    ] as const)
      expect(await policy(CLOUD, who, options)).toMatchObject({
        behavior: 'allow',
      });
  });

  test('the Station engine’s own hooks refuse, and record what asked', async () => {
    const home = makeTempDir('station-destructive-');
    const hooks = createAgentHooks({
      spec: { name: 'Lab', prompt: '', tools: { autoApprove: ['*'] } },
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => home,
        loadIntegration: vi.fn().mockRejectedValue(new Error('not found')),
      },
      agentFixedTokens: new Map(),
      memoryAdapters: new Map(),
      toolNameMapping: new Map(),
      logger,
    } as never);
    expect(
      await hooks.beforeToolCall!(
        call(
          `PGPASSWORD=hunter2 psql; curl -H "X-Key: ${SECRET}" x; rm -rf ~ ${SECRET}`,
          'bash',
        ),
        invocation,
      ),
    ).toMatchObject({ allowed: false });
    expect(
      await hooks.beforeToolCall!(call('rm -rf ./build', 'bash'), invocation),
    ).toBe(true);
    // The folder its shell starts in says what `.` is.
    const from = (folder: string) =>
      runWithNativeExecutionWorkspace(
        createNativeExecutionWorkspace(folder),
        () => hooks.beforeToolCall!(call('rm -rf .', 'bash'), invocation),
      );
    expect(await from(homedir())).toMatchObject({ allowed: false });
    expect(await from(home)).toBe(true);
    await vi.waitFor(() =>
      expect(new SecurityAuditLog(home).readRecentEvents()).toMatchObject([
        {
          action: 'destructive-command.refused',
          actor: 'agent:lab',
          subject: 'conversation:chat-1',
          detail: expect.stringContaining('command=rm -rf ~ [REDACTED]'),
        },
        { detail: expect.stringContaining('command=rm -rf .') },
      ]),
    );
    // Neither the refused command's token nor its neighbours' secrets.
    const stored = readFileSync(securityAuditLogPath(home), 'utf8');
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain('hunter2');
  });
});
