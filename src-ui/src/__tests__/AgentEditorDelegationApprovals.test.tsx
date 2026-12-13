/**
 * @vitest-environment jsdom
 *
 * An Agent can stop the tasks it delegates from asking for approval
 * (`delegation.denyApprovals`). The toggle edits only that field and the
 * save payload carries it, alongside any other delegation limit the record
 * already holds.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { AgentEditorDelegationApprovals } from '../views/agent-editor/AgentEditorDelegationApprovals';
import {
  buildAgentPayload,
  formFromAgent,
} from '../views/agent-editor/agentsViewUtils';
import type { AgentFormData } from '../views/agent-editor/types';

function Harness({
  initial,
  onForm,
  locked = false,
}: {
  initial: AgentFormData;
  onForm: (form: AgentFormData) => void;
  locked?: boolean;
}) {
  const [form, setForm] = useState(initial);
  onForm(form);
  return (
    <AgentEditorDelegationApprovals
      form={form}
      setForm={setForm}
      locked={locked}
    />
  );
}

const agent = (delegation?: Record<string, unknown>) =>
  formFromAgent({
    slug: 'lead',
    name: 'Lead',
    prompt: 'Coordinate.',
    ...(delegation ? { delegation } : {}),
  } as never);

const toggle = () =>
  screen.getByRole('switch', { name: 'Delegated tasks can ask for approval' });

describe('AgentEditorDelegationApprovals', () => {
  test('by default delegated tasks ask; turning it off saves denyApprovals', () => {
    let latest: AgentFormData | undefined;
    render(<Harness initial={agent()} onForm={(form) => (latest = form)} />);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(buildAgentPayload(latest!)).not.toHaveProperty('delegation');

    fireEvent.click(toggle());

    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(
      screen.getByText(
        'Tools that need approval are refused in tasks this agent delegates.',
      ),
    ).toBeTruthy();
    expect(buildAgentPayload(latest!).delegation).toEqual({
      denyApprovals: true,
    });
  });

  test('turning it back on clears only denyApprovals and keeps the other limits', () => {
    let latest: AgentFormData | undefined;
    render(
      <Harness
        initial={agent({
          denyApprovals: true,
          maxDepth: 1,
          blockedTools: ['shell_*'],
        })}
        onForm={(form) => (latest = form)}
      />,
    );
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle());

    // Sent whole, so the server's merge replaces the stored block.
    expect(buildAgentPayload(latest!).delegation).toEqual({
      maxDepth: 1,
      blockedTools: ['shell_*'],
    });
  });

  test('a locked editor cannot change it', () => {
    render(<Harness initial={agent()} onForm={() => {}} locked />);
    expect((toggle() as HTMLButtonElement).disabled).toBe(true);
  });
});
