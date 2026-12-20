import { flowRunDisplayIdentity } from '@kontourai/station-contracts';
import type { FlowRunBinding } from '../../contexts/active-chats-state';
import { describeFlowRunFreshness } from '../../utils/flowRunFreshness';
import { StatusChip } from '../StatusChip';

interface FlowGatedChipProps {
  binding: FlowRunBinding;
}

const labels = {
  gated: 'Flow-gated',
  ungated: 'Flow-attached, ungated',
  unknown: 'Flow-attached, evaluation unknown',
};

export function FlowGatedChip({ binding }: FlowGatedChipProps) {
  const { status, detail } = describeFlowRunFreshness(binding);
  const title = [
    `${flowRunDisplayIdentity(binding.definitionId, binding.runId)}${binding.resumed ? ', resumed' : ''}`,
    detail,
  ]
    .filter(Boolean)
    .join(' — ');
  return (
    <span title={title}>
      <StatusChip tone={status === 'gated' ? 'active' : 'neutral'}>
        {labels[status]}
      </StatusChip>
    </span>
  );
}
