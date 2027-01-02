/** @vitest-environment jsdom */

import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import {
  flowGateProofCheck,
  VerificationCodeProvenance,
  VerificationProofStrip,
} from '../components/verification/VerificationProofStrip';
import type { FlowGateVerdictInfo } from '../contexts/active-chats-state';

test.each<{
  observation: Omit<FlowGateVerdictInfo, 'runId'>;
  title: string;
  detail: string;
}>([
  {
    observation: {
      verdict: 'pass',
      gateId: 'verify',
      summary: 'Checks satisfied.',
    },
    title: 'Flow gate passed',
    detail: 'Checks satisfied.',
  },
  {
    observation: {
      verdict: 'block',
      gateId: 'verify',
      exceptionRequired: true,
    },
    title: 'Flow gate blocked completion',
    detail: 'A human-accepted exception is required to proceed.',
  },
  {
    observation: {
      verdict: 'route-back',
      gateId: 'verify',
      routeBackTo: 'implement',
    },
    title: 'Flow gate routed work back',
    detail: 'implement',
  },
  {
    observation: {
      verdict: 'wait',
      gateId: 'verify',
      missing: ['integration'],
    },
    title: 'Flow gate waiting on expectations',
    detail: 'integration',
  },
  {
    observation: { verdict: 'not-evaluated', summary: 'No check ran.' },
    title: 'No gate evaluation',
    detail: 'No check ran.',
  },
  {
    observation: { verdict: 'pass', summary: 'all gates passed' },
    title: 'No gate evaluation',
    detail: 'No gate outcome was recorded.',
  },
])('shows $title and the recorded reason', ({ observation, title, detail }) => {
  render(
    <VerificationProofStrip
      checks={[
        flowGateProofCheck({
          id: 'run-a',
          verdict: { runId: 'run-a', ...observation },
        }),
      ]}
    />,
  );
  const label = observation.gateId ? `${observation.gateId} · ${title}` : title;
  const trigger = screen.getByRole('button', { name: label });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(trigger);
  const drawer = screen.getByRole('region', { name: label });
  expect(within(drawer).getByText(detail)).toBeTruthy();
  if (title !== 'Flow gate passed') {
    expect(screen.queryByText('Flow gate passed')).toBeNull();
  }
});

test('keyboard switches between exact check details and invokes the matching actions', async () => {
  const user = userEvent.setup();
  const headSha = 'a'.repeat(40);
  const workspaceDigest = 'b'.repeat(64);
  const onCopy = vi.fn();
  const onInspect = vi.fn();
  render(
    <VerificationProofStrip
      checks={[
        flowGateProofCheck({
          id: 'first',
          verdict: {
            runId: 'first-run',
            gateId: 'verify',
            verdict: 'pass',
            reportPaths: { json: 'verify.json', markdown: 'verify.md' },
          },
          code: (
            <VerificationCodeProvenance
              headSha={headSha}
              workspaceDigest={workspaceDigest}
            />
          ),
          onCopy,
        }),
        flowGateProofCheck({
          id: 'second',
          verdict: {
            runId: 'second-run',
            verdict: 'route-back',
            routeBackTo: 'fix',
          },
          onInspect,
        }),
      ]}
    />,
  );
  const first = screen.getByRole('button', {
    name: 'verify · Flow gate passed',
  });
  const second = screen.getByRole('button', {
    name: 'Flow gate routed work back',
  });
  await user.tab();
  expect(document.activeElement).toBe(first);
  await user.keyboard('{Enter}');
  const firstDrawer = screen.getByRole('region', {
    name: 'verify · Flow gate passed',
  });
  expect(first.getAttribute('aria-controls')).toBe(firstDrawer.id);
  expect(within(firstDrawer).getByText(headSha)).toBeTruthy();
  expect(within(firstDrawer).getByText(workspaceDigest)).toBeTruthy();
  expect(within(firstDrawer).getByText(/requires a fresh check/)).toBeTruthy();
  await user.tab();
  await user.keyboard('{Enter}');
  expect(onCopy).toHaveBeenCalledWith('verify.md');
  await user.tab();
  await user.tab();
  expect(document.activeElement).toBe(second);
  await user.keyboard(' ');
  expect(second.getAttribute('aria-expanded')).toBe('true');
  expect(first.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText(headSha)).toBeNull();
  expect(screen.getByText('Code revision was not recorded.')).toBeTruthy();
  await user.tab();
  await user.keyboard('{Enter}');
  expect(onInspect).toHaveBeenCalledOnce();
});

test.each([undefined, 'exception-a'])(
  'an original block with exception %s makes no current demand',
  (recordedExceptionId) => {
    render(
      <VerificationProofStrip
        checks={[
          flowGateProofCheck({
            id: 'gate',
            verdict: {
              runId: 'run',
              verdict: 'block',
              exceptionRequired: true,
            },
            historical: true,
            recordedExceptionId,
          }),
        ]}
      />,
    );
    const name = /Original verdict.*Flow gate blocked completion/;
    fireEvent.click(screen.getByRole('button', { name }));
    const drawer = screen.getByRole('region', { name });
    if (recordedExceptionId)
      expect(within(drawer).getByText(recordedExceptionId)).toBeTruthy();
    else expect(within(drawer).queryByText(/Recorded exception/)).toBeNull();
    expect(within(drawer).queryByText(/exception is required/)).toBeNull();
  },
);
