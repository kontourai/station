import {
  formatLearningCitation,
  type LearningReviewRevisionRef,
  type PublishedLessonSummary,
} from '@kontourai/station-contracts/learning-review';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  type LearningReviewRequestScope,
  usePublishedLessonsQuery,
} from '@kontourai/station-sdk/learning-review-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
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

function matchesLesson({ ref, title }: PublishedLessonSummary, input: string) {
  if (!input) return true;
  const text = input.replace(/^> /, '');
  if (/^Source:/i.test(text)) return text === formatLearningCitation(ref);
  const query = text.toLowerCase();
  const name = title.trim().toLowerCase();
  return name.includes(query) || (name.length > 0 && query.includes(name));
}

function LessonReader({
  slug,
  projectId,
  authority,
  member,
}: Props & { member?: boolean }) {
  const [search, setSearch] = useState('');
  const [showDetails, setShowDetails] = useState(false);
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
  const { lessons, selected: opened } = query.data;
  const matches = lessons.filter((item) => matchesLesson(item, search.trim()));
  const lesson =
    opened && matchesLesson(opened, search.trim()) ? opened : undefined;
  const citations = new Set(
    lesson?.body.split(/\r?\n/).map((line) => line.trim().replace(/^> /, '')),
  );
  const linked = lessons.filter(
    ({ ref }) =>
      ref.id !== lesson?.ref.id && citations.has(formatLearningCitation(ref)),
  );
  return (
    <section
      className="learning-review published-lessons"
      aria-label="Available lessons"
    >
      {member && <h4>Project lessons</h4>}
      {lessons.length > 0 && (
        <label>
          Find a lesson
          <input
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="Title or Task brief citation"
            value={search}
            maxLength={1024}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      )}
      {matches.length === 0 ? (
        <Empty
          variant="compact"
          label={lessons.length ? 'No matching lesson' : 'Nothing here yet'}
        />
      ) : (
        <ul>
          {matches.map(({ ref, title }) => (
            <li key={ref.id}>
              <Button
                variant="secondary"
                aria-pressed={lesson?.ref.id === ref.id}
                onClick={() => select(ref)}
              >
                {title}
              </Button>
              <div>{ref.id}</div>
            </li>
          ))}
        </ul>
      )}
      {selected && !opened && (
        <p role="status">
          This revision is unavailable. Earlier copies may remain.
        </p>
      )}
      {lesson && (
        <article className="content-stack">
          <h4>{lesson.title}</h4>
          <p>{lesson.body}</p>
          {linked.length > 0 && (
            <section aria-label="Cited lessons" className="content-stack">
              <h4>Cited lessons</h4>
              {linked.map(({ ref, title }) => (
                <Button
                  key={ref.id}
                  variant="secondary"
                  onClick={() => {
                    setSearch('');
                    select(ref);
                  }}
                >
                  {title}
                </Button>
              ))}
            </section>
          )}
          <dl className="learning-review__facts">
            <div>
              <dt>Source Task</dt>
              <dd>
                {lesson.source.taskId} · {lesson.source.recordKind} · v
                {lesson.source.version}
              </dd>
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
          </dl>
          <DisclosureToggle
            expanded={showDetails}
            onToggle={() => setShowDetails(!showDetails)}
          >
            Citation and revisions
          </DisclosureToggle>
          {showDetails && (
            <dl className="learning-review__facts">
              <div>
                <dt>Task brief citation</dt>
                <dd>{formatLearningCitation(lesson.ref)}</dd>
              </div>
              <div>
                <dt>Source revision</dt>
                <dd>{lesson.source.revision}</dd>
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
          )}
        </article>
      )}
    </section>
  );
}
