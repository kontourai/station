import type { ProjectWorkTask } from '@kontourai/station-contracts/work-follow-up';
import {
  compareWorkReview,
  type WorkReviewDraft,
} from '@kontourai/station-contracts/work-review';
import { useId, useState } from 'react';
import { ChoiceMenu } from '../../components/ChoiceMenu';

const observedAt = '2026-04-10T12:00:00Z';
function sample(
  ref: string,
  title: string,
  at: string,
  chats: string[],
): ProjectWorkTask {
  const pullRequest = {
    provider: 'github',
    host: 'example.invalid',
    repository: { owner: 'example', name: 'sample' },
    ref,
  };
  return {
    taskId: ref,
    title,
    taskCreatedAt: '2026-04-01T00:00:00Z',
    status: 'blocked',
    evidence: ref,
    blocker: { kind: 'pull-request-checks', at, pullRequest },
    pulls: [
      {
        ...pullRequest,
        origin: 'task-declared',
        observedAt,
        head: 'sample',
        availability: 'observed',
        state: 'OPEN',
        waits: chats.map((chat) => ({ chat, since: at, until: 'merged' })),
      },
    ],
  };
}

const examples = [
  sample('1', 'Release notes', '2026-04-03T12:00:00Z', ['a']),
  sample('2', 'Mobile release', '2026-04-09T12:00:00Z', ['b', 'c']),
];

export function ReviewExample({ draft }: { draft: WorkReviewDraft }) {
  const id = useId();
  const [scenario, setScenario] = useState('work');
  const { order } = draft;
  function preview() {
    if (scenario === 'empty') return 'No blocked Tasks. Nothing to follow up.';
    if (scenario === 'blocked')
      return 'Project access missing. Choose a Project you can read.';
    if (order === 'customer-impact')
      return 'Release notes and Mobile release both have unknown customer impact. Neither is ranked.';
    if (order === 'undecided')
      return 'Choose a ranking to compare two example releases.';
    const { selected } = compareWorkReview(
      {
        audience: 'private',
        projectId: 'example',
        projectSlug: 'example',
        revision: 'sample',
        observedAt,
        coverage: 'complete',
        tasks: examples,
        claims: null,
        coordinatorSlots: null,
        taskDependencies: 'unknown',
      },
      { order, packageDigest: '' },
    );
    return (
      <ol>
        {selected.ranked.map((row, index) => (
          <li key={row.taskId}>
            {draft.presentation === 'grouped' && (
              <strong>
                {index === 0 ? 'First choice' : 'Also waiting'} ·{' '}
              </strong>
            )}
            {row.title} ·{' '}
            {order === 'oldest-first' ? (
              <>
                Blocked since{' '}
                <time dateTime={row.waitSince ?? undefined}>
                  {row.waitSince?.slice(0, 10)}
                </time>
              </>
            ) : (
              `Waiting chats · ${row.linkedPullWaits?.count}`
            )}
          </li>
        ))}
      </ol>
    );
  }
  return (
    <section className="work-note">
      <label htmlFor={id}>Example</label>
      <ChoiceMenu
        label="Example"
        fieldId={id}
        value={scenario}
        onChange={setScenario}
        options={[
          { id: 'work', label: 'Two releases' },
          { id: 'blocked', label: 'Blocked access' },
          { id: 'empty', label: 'Nothing to do' },
        ]}
      />
      <div aria-live="polite">{preview()}</div>
      <small>
        Sample data only. A live review needs permission to read Tasks in your
        Project.
      </small>
    </section>
  );
}
