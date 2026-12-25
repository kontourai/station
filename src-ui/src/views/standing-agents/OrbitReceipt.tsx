import type {
  StandingAgentRecord,
  StandingAgentRoutineLink,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { countPhrase } from '../../utils/phrases';
import { useOrbitReceipt } from './useStandingAgents';

const outcomes = {
  success: 'Succeeded',
  error: 'Failed',
  unresolved: 'No result',
  cancelled: 'Cancelled',
};

export function OrbitReceipt({
  scope,
  agent,
  job,
  logId,
  previous,
  running,
  openChat,
}: {
  scope: ApiRequestScope;
  agent: StandingAgentRecord;
  job: StandingAgentRoutineLink;
  logId: string;
  previous?: { logId: string; when: string };
  running: boolean;
  openChat: () => void;
}) {
  const receipt = useOrbitReceipt(scope, agent.id, job.id, logId, running);
  const [context, setContext] = useState(false);
  const [expanded, setExpanded] = useState(false);
  if (receipt.isPending) return <SkeletonBlock />;
  if (receipt.isError)
    return (
      <ErrorState
        variant="compact"
        title="Run report unavailable"
        action={<Button onClick={() => void receipt.refetch()}>Retry</Button>}
      />
    );
  const data = receipt.data;
  if (!data)
    return (
      <p>
        {running
          ? 'Waiting for the turn in the home chat.'
          : 'No matching turn available. Check the home chat for details.'}
      </p>
    );
  const exceptions = data.tools.filter((tool) => tool.status !== 'success');
  const successes = data.tools.filter((tool) => tool.status === 'success');
  return (
    <section aria-label="Run report" className="orbit-receipt content-stack">
      {data.openRequest ? (
        <div className="orbit-request">
          <StatusChip tone="caution">Needs you</StatusChip>
          <strong>{data.openRequest}</strong>
          <Button onClick={openChat}>Review in chat</Button>
        </div>
      ) : null}
      <div className="orbit-meta">
        <h3>{agent.name} wrote</h3>
        {exceptions.length ? (
          <StatusChip tone="caution">Check tool results</StatusChip>
        ) : null}
      </div>
      {data.reply ? (
        <blockquote>
          {data.reply}
          {data.replyTruncated ? '…' : null}
        </blockquote>
      ) : (
        <p>{running ? 'Waiting for a reply.' : 'No reply text recorded.'}</p>
      )}
      {data.replyTruncated ? (
        <p>Showing an excerpt. Open the home chat for more.</p>
      ) : null}
      <div className="orbit-facts content-stack">
        <h3>Station recorded</h3>
        <p>
          {data.tools.length === 0
            ? 'No tool results recorded for this turn.'
            : data.toolsTruncated
              ? countPhrase(data.tools.length, {
                  one: 'Showing the first tool result.',
                  other: 'Showing the first {count} tool results.',
                })
              : countPhrase(data.tools.length, {
                  one: '{count} tool result recorded for this turn.',
                  other: '{count} tool results recorded for this turn.',
                })}
          {data.tools.length > 0 && ` ${successes.length} succeeded.`}
        </p>
        {exceptions.map((tool, index) => (
          <div className="orbit-tool" key={`${index}-${tool.name}`}>
            <strong>{tool.name}</strong>
            <StatusChip tone={tool.status === 'error' ? 'negative' : 'neutral'}>
              {outcomes[tool.status]}
            </StatusChip>
          </div>
        ))}
        {successes.length ? (
          <DisclosureToggle
            expanded={expanded}
            onToggle={() => setExpanded(!expanded)}
          >
            Successful tool calls
          </DisclosureToggle>
        ) : null}
        {expanded
          ? successes.map((tool, index) => (
              <div className="orbit-tool" key={`ok-${index}-${tool.name}`}>
                <strong>{tool.name}</strong>
                <StatusChip tone="positive">{outcomes.success}</StatusChip>
              </div>
            ))
          : null}
        <DisclosureToggle
          expanded={context}
          onToggle={() => setContext(!context)}
        >
          Instructions and notes sent with this run
        </DisclosureToggle>
        {context ? (
          <>
            <div className="orbit-input">{data.message}</div>
            {previous ? (
              <MessageChanges
                scope={scope}
                agentId={agent.id}
                routineId={job.id}
                previous={previous}
                message={data.message}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

// The scheduler adds a new checkpoint to its first paragraph on each run.
// Keep it in the exact message above, but exclude it from the comparison.
function routineInput(message: string) {
  const boundary = message.indexOf('\n\n');
  return boundary >= 0 &&
    message.startsWith('[Station] This is a run of the automation "') &&
    message
      .slice(0, boundary)
      .includes('This message is from Station, not the person.')
    ? message.slice(boundary + 2)
    : message;
}

// Compare only messages Station actually delivered. Keep the whole changed
// section, including any unchanged lines between edits, in linear time.
function MessageChanges({
  scope,
  agentId,
  routineId,
  previous,
  message,
}: {
  scope: ApiRequestScope;
  agentId: string;
  routineId: string;
  previous: { logId: string; when: string };
  message: string;
}) {
  const prior = useOrbitReceipt(
    scope,
    agentId,
    routineId,
    previous.logId,
    false,
  );
  if (prior.isPending) return <SkeletonBlock />;
  if (prior.isError || !prior.data)
    return <p>Previous run unavailable for comparison.</p>;
  const earlier = routineInput(prior.data.message);
  const current = routineInput(message);
  if (earlier === current)
    return (
      <p>Same instructions and notes as the previous run on {previous.when}.</p>
    );
  const before = earlier.split('\n');
  const after = current.split('\n');
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before.at(-1 - end) === after.at(-1 - end)
  )
    end++;
  const removed = before.slice(start, before.length - end).join('\n');
  const added = after.slice(start, after.length - end).join('\n');
  return (
    <div className="content-stack">
      <h3>Changes since {previous.when}</h3>
      {removed ? (
        <>
          <strong>Previous run</strong>
          <div className="orbit-input">{removed}</div>
        </>
      ) : null}
      {added ? (
        <>
          <strong>This run</strong>
          <div className="orbit-input">{added}</div>
        </>
      ) : null}
      {!removed && !added ? <p>Line breaks changed.</p> : null}
    </div>
  );
}
