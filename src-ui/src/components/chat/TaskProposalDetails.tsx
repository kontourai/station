import type { TaskProposal } from '@kontourai/station-contracts/task-graph';

import { LazyTaskMarkdown } from '../LazyTaskMarkdown';

export function TaskProposalDetails({ proposal }: { proposal: TaskProposal }) {
  return (
    <>
      <h3>{proposal.title}</h3>
      <h4>Goal</h4>
      <LazyTaskMarkdown>{proposal.goal}</LazyTaskMarkdown>
      <h4>Done when</h4>
      <ul>
        {proposal.doneWhen.map((item, index) => (
          <li key={index}>
            <LazyTaskMarkdown>{item}</LazyTaskMarkdown>
          </li>
        ))}
      </ul>
      <h4>Suggested first step</h4>
      <LazyTaskMarkdown>{proposal.firstStep}</LazyTaskMarkdown>
    </>
  );
}
