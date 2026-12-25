import type { TaskProposal } from '@kontourai/station-contracts/task-graph';
import type { ComponentType } from 'react';

/** About two lines on a phone. */
const SHORT_STEP = 120;

/**
 * Everything a person agrees to: the goal, when it is reached, and, quietly,
 * the step the agent would start with. All of it goes into the Task, where
 * agents read it, so none of it may be left out here.
 */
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
      {proposal.firstStep.length > SHORT_STEP ? (
        <details className="task-proposal__first">
          <summary>Starts with…</summary>
          <Text>{proposal.firstStep}</Text>
        </details>
      ) : (
        <div className="task-proposal__first">
          <span>Starts with:</span>
          <Text>{proposal.firstStep}</Text>
        </div>
      )}
    </>
  );
}
