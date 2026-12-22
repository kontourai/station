/** @vitest-environment jsdom */
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ToolApprovalControls from '../ToolApprovalControls';

afterEach(cleanup);

const keepAsking: AllowedApprovalDecision = {
  id: 'deny',
  label: 'Keep asking',
  effect: 'deny',
  scope: 'once',
  decision: 'decline',
};
const allowFile: AllowedApprovalDecision = {
  id: 'allow-once',
  label: 'Allow this file',
  effect: 'allow',
  scope: 'once',
  decision: 'accept',
  requiresOwnerChat: true,
};

function show(
  allowedDecisions: AllowedApprovalDecision[],
  toolName = 'Claude settings file',
  args: Record<string, unknown> = {},
) {
  render(
    <ToolApprovalControls
      summary="summary"
      details={null}
      request={{ requestId: 'file', threadId: 't', requestEventId: 'e' }}
      toolCall={{ id: 'file', name: toolName, toolName, args } as never}
      onApprove={vi.fn()}
      allowedDecisions={allowedDecisions}
    />,
  );
}

test('someone who is not the owner is told so, and can keep it asking', () => {
  show([keepAsking]);
  expect(screen.getByText(/Only this Station’s owner can allow/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Keep asking' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow this file' })).toBeNull();
});

test('the owner is told what allowing the file does', () => {
  show([allowFile, keepAsking]);
  expect(screen.getByText(/every chat in this project/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Allow this file' })).toBeTruthy();
});

test('the owner is told what is not checked when a hook can allow tools', () => {
  show([allowFile, keepAsking], undefined, { hooksThatCanAllow: 'PreToolUse' });
  expect(screen.getByText(/not files those scripts load/)).toBeTruthy();
  cleanup();
  show([allowFile, keepAsking]);
  expect(screen.queryByText(/hooks can allow tools/)).toBeNull();
});

test('an ordinary call says nothing about files', () => {
  show([keepAsking], 'Bash');
  expect(screen.queryByText(/owner can allow/)).toBeNull();
});
