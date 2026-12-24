import type { TaskProposal } from '@kontourai/station-contracts/task-graph';
import type { ComponentType } from 'react';

/** What a person agrees to: the goal and when it is reached. */
export function TaskProposalDetails({
  proposal,
  Text = 'p',
}: {
  proposal: TaskProposal;
  Text?: 'p' | ComponentType<{ children: string }>;
}) {
  return (
    <>
      <div>
        <h3>{proposal.title}</h3>
        <Text>{proposal.goal}</Text>
      </div>
      <div>
        <h4>Done when</h4>
        <ul>
          {proposal.doneWhen.map((item, index) => (
            <li key={index}>
              <Text>{item}</Text>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
