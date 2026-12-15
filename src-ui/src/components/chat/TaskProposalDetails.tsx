import type { TaskProposal } from '@kontourai/station-contracts/task-graph';

export function TaskProposalDetails({ proposal }: { proposal: TaskProposal }) {
  return (
    <>
      <h3>{proposal.title}</h3>
      <h4>Goal</h4>
      <p>{proposal.goal}</p>
      <h4>Done when</h4>
      <ul>
        {proposal.doneWhen.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
      <h4>Suggested first step</h4>
      <p>{proposal.firstStep}</p>
    </>
  );
}
