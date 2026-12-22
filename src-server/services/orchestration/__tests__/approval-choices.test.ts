import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test } from 'vitest';
import { computeAllowedApprovalDecisions } from '../approval-choices.js';

function opened(
  provider: string,
  payload: Record<string, unknown>,
): RequestOpenedEvent {
  return {
    eventId: 'opened-1',
    threadId: 'thread-1',
    provider,
    requestId: 'request-1',
    method: 'request.opened',
    requestType: 'approval',
    title: 'Allow shell',
    createdAt: '2026-12-19T00:00:00.000Z',
    payload,
  };
}

const choices = (event: RequestOpenedEvent) =>
  computeAllowedApprovalDecisions(event)?.map((choice) =>
    choice.decision === 'cancel'
      ? 'cancel'
      : `${choice.label}${choice.sessionGrantScope ? ` [${choice.sessionGrantScope}]` : ''}`,
  );

describe('OpenCode approval choices', () => {
  test('a native shell ask offers allow once, the tool grant, the session-wide grant and deny', () => {
    expect(
      choices(
        opened('opencode', {
          toolName: 'shell',
          rawInput: { action: 'shell', resources: ['ls'], command: 'ls' },
          sessionGrantAll: true,
        }),
      ),
    ).toEqual([
      'Allow once',
      'Allow all shell calls for this session',
      'Allow everything for this session [all]',
      'Deny',
      'cancel',
    ]);
  });

  test('OpenCode over ACP under Station approval control offers the same grants', () => {
    expect(
      choices(
        opened('acp', {
          approvalDecisionEngine: 'opencode',
          toolName: 'bash',
          rawInput: { command: 'ls' },
          toolKind: 'execute',
          sessionGrantAll: true,
        }),
      ),
    ).toEqual([
      'Allow once',
      'Allow all bash calls for this session',
      'Allow everything for this session [all]',
      'Deny',
      'cancel',
    ]);
  });

  test('an ask addressed to a person still offers only a single answer', () => {
    expect(
      choices(
        opened('opencode', {
          toolName: 'question',
          rawInput: { action: 'question', resources: [] },
          singleCallApproval: true,
        }),
      ),
    ).toEqual(['Allow once', 'Deny', 'cancel']);
  });
});
