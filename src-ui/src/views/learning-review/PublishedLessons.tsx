import type { LearningReviewRevisionRef } from '@kontourai/station-contracts/learning-review';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  type LearningReviewRequestScope,
  usePublishedLessonsQuery,
} from '@kontourai/station-sdk/learning-review-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { errorText } from '../../utils/errorText';
import './LearningReviewPanel.css';

interface Props {
  slug: string;
  projectId: string;
  authority: LearningReviewRequestScope;
}

export function PublishedLessons(props: Props) {
  const enabled = useSurfaceVisibilityFlags().has('learning-lifecycle-review');
  const [open, setOpen] = useState(false);
  if (!enabled || !props.authority.isCurrent()) return null;
  return (
    <section className="learning-review" aria-label="Published Project lessons">
      <Button aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide Project lessons' : 'Read Project lessons'}
      </Button>
      {open && (
        <LessonReader
          {...props}
          key={JSON.stringify([
            props.authority.apiBase,
            props.authority.authorityKey,
            props.projectId,
            props.slug,
          ])}
        />
      )}
    </section>
  );
}

// Account-bound members cannot enumerate Station previews. Discover the
// preview through its authorized read only after opening a shared Task.
export function MemberProjectLessons(props: Props) {
  return <LessonReader {...props} member />;
}

function LessonReader({
  slug,
  projectId,
  authority,
  member,
}: Props & { member?: boolean }) {
  const [selected, select] = useState<LearningReviewRevisionRef>();
  const query = usePublishedLessonsQuery(slug, projectId, authority, selected);
  if (!authority.isCurrent()) return null;
  if (
    member &&
    !selected &&
    (!query.data ||
      (query.error instanceof StationHttpError && query.error.status === 404))
  )
    return null;
  if (query.error)
    return (
      <ErrorState
        variant="compact"
        title="Project lessons unavailable"
        description={errorText(query.error)}
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    );
  if (!query.data || query.isFetching)
    return <SkeletonBlock label="Checking Project lessons" />;
  const { lessons, selected: lesson } = query.data;
  return (
    <section
      className="learning-review published-lessons"
      aria-label="Available lessons"
    >
      {member && <h4>Project lessons</h4>}
      {lessons.length === 0 ? (
        <Empty variant="compact" label="Nothing here yet" />
      ) : (
        <ul>
          {lessons.map(({ ref, title }) => (
            <li key={ref.id}>
              <Button
                aria-pressed={lesson?.ref.id === ref.id}
                onClick={() => select(ref)}
              >
                {title}
              </Button>
              <div>
                {ref.id} · {ref.revision}
              </div>
            </li>
          ))}
        </ul>
      )}
      {selected && !lesson && <p>This revision is no longer available.</p>}
      {lesson && (
        <article className="content-stack">
          <h4>{lesson.title}</h4>
          <p>{lesson.body}</p>
          <dl className="learning-review__facts">
            <div>
              <dt>Source Task</dt>
              <dd>
                {lesson.source.taskId} · {lesson.source.recordKind} · v
                {lesson.source.version}
              </dd>
              <dd>{lesson.source.revision}</dd>
            </div>
            <div>
              <dt>Written by</dt>
              <dd>{lesson.author}</dd>
              <dt>Published by</dt>
              <dd>
                {lesson.curator} ·{' '}
                {new Date(lesson.publishedAt).toLocaleString()}
              </dd>
            </div>
            {lesson.replaces.map((prior) => (
              <div key={prior.id}>
                <dt>Replaces</dt>
                <dd>
                  {prior.id} · {prior.revision}
                </dd>
              </div>
            ))}
          </dl>
        </article>
      )}
    </section>
  );
}
