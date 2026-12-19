import type { TaskProposal } from '@kontourai/station-contracts/task-graph';
import type { SemanticTone } from '@kontourai/ui/react';
import type { ComponentType, ReactNode } from 'react';
import { ProposalCard } from './ProposalCard';

/**
 * A Task proposal in the proposal frame: its title, its status, and its Goal,
 * Done when and Suggested first step as facts, in that order. The card that
 * can create the Task adds its choices and its action; a read-only or loading
 * card shows the proposal alone.
 */
export function TaskProposalDetails({
  proposal,
  Text = 'p',
  badge,
  children,
  actions,
}: {
  proposal: TaskProposal;
  Text?: 'p' | ComponentType<{ children: string }>;
  badge?: { label: string; tone: SemanticTone };
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <ProposalCard
      className="task-proposal"
      label="Task proposal"
      title={proposal.title}
      badge={badge}
      facts={[
        { label: 'Goal', value: <Text>{proposal.goal}</Text> },
        {
          label: 'Done when',
          value: (
            <ul>
              {proposal.doneWhen.map((item, index) => (
                <li key={index}>
                  <Text>{item}</Text>
                </li>
              ))}
            </ul>
          ),
        },
        {
          label: 'Suggested first step',
          value: <Text>{proposal.firstStep}</Text>,
        },
      ]}
      actions={actions}
    >
      {children}
    </ProposalCard>
  );
}
