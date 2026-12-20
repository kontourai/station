import type { TaskProposal } from '@kontourai/station-contracts/task-graph';
import type { ComponentType } from 'react';

export function TaskProposalDetails({
  proposal,
  Text = 'p',
}: {
  proposal: TaskProposal;
  Text?: 'p' | ComponentType<{ children: string }>;
}) {
  return (
    <>
      <h3>{proposal.title}</h3>
      <h4>Goal</h4>
      <Text>{proposal.goal}</Text>
      <h4>Done when</h4>
      <ul>
        {proposal.doneWhen.map((item, index) => (
          <li key={index}>
            <Text>{item}</Text>
          </li>
        ))}
      </ul>
      <h4>Suggested first step</h4>
      <Text>{proposal.firstStep}</Text>
    </>
  );
}
