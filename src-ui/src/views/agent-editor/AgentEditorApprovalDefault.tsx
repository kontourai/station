import type { ApprovalMode } from '@kontourai/station-contracts/provider';
import { Select } from '@kontourai/ui/react';
import { InfoTip } from '../../components/InfoTip';
import { ManagedApprovalCeilingNote } from '../../components/managed/ManagedApprovalCeilingNote';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { useACPConnections } from '../../hooks/useACPConnections';
import { useUiMessages } from '../../i18n/UiMessages';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import {
  APPROVAL_MODE_OPTIONS,
  acpApprovalFor,
  approvalModeKnobSupported,
  nonAcpApprovalEngine,
} from '../../utils/approvalMode';
import type { AgentEditorFormProps } from './types';

export function agentApprovalModeLabel(
  value: ApprovalMode | undefined,
  settingsMode?: ApprovalMode,
): string | undefined {
  const option = APPROVAL_MODE_OPTIONS.find(
    (item) => item.value === (value ?? settingsMode ?? 'ask'),
  );
  return value
    ? option?.label
    : `Settings default (${option?.label ?? 'Ask first'})`;
}

/**
 * #2436 (owner request): the approval posture this Agent's sessions start
 * in, and what a Default pick in a chat returns to. The server applies it
 * after a chat's own pick and before this Station's default
 * (`approval-posture.ts`), so it only means something on an engine with an
 * approval knob; on any other engine the control renders nothing, as the
 * composer chip does.
 *
 * Full access here is the same authority as full access on a chat: saving it
 * needs the operator in person or a device granted "Skip approval prompts". The
 * server refuses otherwise, and the save error says so.
 */
export function AgentEditorApprovalDefault({
  form,
  setForm,
  locked,
  settingsMode,
}: Pick<AgentEditorFormProps, 'form' | 'setForm' | 'locked'> & {
  settingsMode?: ApprovalMode;
}) {
  useDecisionSurface('agent-approval-default');
  const text = useUiMessages();
  const { data: acpConnections = [] } = useACPConnections();
  const { aboveCeiling, ceiling } = useManagedApprovalCeiling();
  const connectionId = form.execution.agentConnectionId;
  // #3290: an ACP connection has the knob only when Station sets its
  // engine's approval rules, read from its command, never its id.
  const acpApproval = acpApprovalFor(
    acpConnections.find((connection) => connection.id === connectionId),
  );
  if (
    !approvalModeKnobSupported(
      acpApproval ? acpApproval.engineId : nonAcpApprovalEngine(connectionId),
      acpApproval?.control,
    )
  ) {
    return null;
  }
  const value = form.execution.approvalMode ?? '';
  return (
    <div className="editor-field">
      <div className="editor-label-row">
        <label className="editor-label" htmlFor="ae-approval-default">
          Approval mode
        </label>
        <InfoTip label="Approval mode">
          The approval mode a chat with this agent starts in, and what picking
          Default in a chat returns to. A chat can still pick its own.
        </InfoTip>
      </div>
      <Select
        id="ae-approval-default"
        value={value}
        disabled={locked}
        aria-describedby={
          [
            value === 'never' ? 'ae-approval-default-hint' : undefined,
            ceiling ? 'ae-approval-default-managed' : undefined,
          ]
            .filter(Boolean)
            .join(' ') || undefined
        }
        onChange={(event) =>
          setForm((current) => ({
            ...current,
            execution: {
              ...current.execution,
              approvalMode: (event.target.value || undefined) as
                | ApprovalMode
                | undefined,
            },
          }))
        }
      >
        <option value="">
          {`Settings default (${text(agentApprovalModeLabel(settingsMode ?? 'ask') ?? 'Ask first')})`}
        </option>
        {APPROVAL_MODE_OPTIONS.filter(
          (option) => option.value !== 'connection-default',
        ).map((option) => {
          // #4518: a mode above the managed ceiling is refused on save; one
          // already saved stays selectable so an unrelated edit can resend it.
          const managed = aboveCeiling(option.value) && option.value !== value;
          return (
            <option key={option.value} value={option.value} disabled={managed}>
              {managed ? `${text(option.label)} (Managed)` : text(option.label)}
            </option>
          );
        })}
      </Select>
      <ManagedApprovalCeilingNote
        className="editor-hint"
        id="ae-approval-default-managed"
      />
      {value === 'never' && (
        <span className="editor-hint" id="ae-approval-default-hint">
          Every chat with this agent starts at full access: approval prompts are
          off where the engine allows it. A start without a full-access grant,
          such as a webhook, gets a narrower setting, so some actions may still
          ask. Anyone using it can still tighten a chat.
        </span>
      )}
    </div>
  );
}
