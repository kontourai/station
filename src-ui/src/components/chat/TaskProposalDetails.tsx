import type { TaskProposal } from '@kontourai/station-contracts/task-graph';
import { type ComponentType, useId, useRef, useState } from 'react';
import { useOverflows } from '../../hooks/useOverflows';
import { Button } from '../Button';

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
      <FirstStep step={proposal.firstStep} Text={Text} />
    </>
  );
}

/** Two lines of it are always there, so nobody agrees to a hidden instruction. */
function FirstStep({
  step,
  Text,
}: {
  step: string;
  Text: 'p' | ComponentType<{ children: string }>;
}) {
  const [whole, setWhole] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const cut = useOverflows(body);
  const id = useId();
  return (
    <div className="task-proposal__first">
      <span>Starts with:</span>
      <div>
        <div
          id={id}
          ref={body}
          data-folded={!whole || undefined}
          // A link in the hidden part would take the focus out of sight.
          onFocusCapture={() => cut && setWhole(true)}
        >
          <Text>{step}</Text>
        </div>
        {(cut || whole) && (
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            aria-controls={id}
            aria-expanded={whole}
            onClick={() => setWhole(!whole)}
          >
            {whole ? 'Show less' : 'Show all'}
          </Button>
        )}
      </div>
    </div>
  );
}
