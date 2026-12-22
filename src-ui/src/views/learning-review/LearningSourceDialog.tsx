import { useLearningSourceObservationQuery } from '@kontourai/station-sdk';
import type { LearningSourceReference } from '@kontourai/station-sdk/client';
import { Fragment } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  ErrorState,
  ReadFailure,
  SkeletonList,
  useRetainedReadFailure,
} from '../../components/state';
import { Tag } from '../../components/Tag';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useLocale } from '../../i18n/LocaleContext';
import './LearningSourceDialog.css';

type Authority = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
const gaps: Record<string, string> = {
  unsupported: "This store can't show sources.",
  missing: 'The selected source record is no longer available.',
  busy: 'The store is changing. Retry after its current operation finishes.',
  corrupt: "The source couldn't be verified.",
  unavailable: 'The source is unavailable.',
  'invalid-input': 'The source reference is invalid.',
  'over-budget': 'The source is too large to show here.',
};
export function LearningSourceDialog({
  reference,
  authority,
  onClose,
}: {
  reference: LearningSourceReference;
  authority: Authority;
  onClose: () => void;
}) {
  const { formatDate } = useLocale();
  const current = authority.isCurrent();
  const query = useLearningSourceObservationQuery(
    reference,
    authority,
    current,
  );
  const failure = useRetainedReadFailure(query);
  const observed =
    current && query.data?.state === 'observed' ? query.data : undefined;
  const timestamps = observed
    ? Object.entries({
        Created: observed.source.created_at,
        Updated: observed.source.updated_at,
        Observed: observed.observation.observedAt,
      })
    : [];
  return (
    <Dialog
      title="Learning source"
      closeLabel="Close learning source"
      onClose={onClose}
      size="lg"
      footer={
        <>
          {current ? (
            <Button
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Refresh source
            </Button>
          ) : null}
          {/* A dismiss is never the primary. */}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="content-stack learning-source-body">
        {!current ? (
          <ErrorState
            variant="compact"
            title="Station authorization changed. Close and inspect the source again."
          />
        ) : failure ? (
          <ReadFailure
            thing="the source"
            failure={failure}
            onRetry={() => void query.refetch()}
          />
        ) : query.isLoading ? (
          <SkeletonList count={3} label="Checking the exact learning source" />
        ) : observed ? (
          <>
            <header className="learning-source-heading">
              <h3>{observed.source.title}</h3>
              <Tag>Source only</Tag>
            </header>
            <p className="learning-source-disclosure">
              Learning status is unverified.
            </p>
            <details className="editor-disclosure" open>
              <summary>Source content</summary>
              <pre className="learning-source-content">
                {observed.source.body}
              </pre>
            </details>
            <details className="editor-disclosure">
              <summary>Exact source and provenance</summary>
              <dl className="learning-source-facts">
                <dt>Record type</dt>
                <dd>{observed.source.type}</dd>
                <dt>Record status</dt>
                <dd>{observed.source.status ?? 'Not supplied'}</dd>
                <dt>Category</dt>
                <dd>{observed.source.category}</dd>
                <dt>Source freshness</dt>
                <dd>Unknown</dd>
                <dt>Owner revision</dt>
                <dd>Unknown</dd>
                {timestamps.map(([label, value]) => (
                  <Fragment key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {Number.isFinite(Date.parse(value)) ? (
                        <time dateTime={value} title={value}>
                          {formatDate(value, {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </time>
                      ) : (
                        'Unknown'
                      )}
                    </dd>
                  </Fragment>
                ))}
                <dt>Store</dt>
                <dd>{observed.source.rootId}</dd>
                <dt>Record</dt>
                <dd>{observed.source.recordId}</dd>
                <dt>Agent</dt>
                <dd>{observed.source.provenance.agent}</dd>
                {observed.source.provenance.session_id ? (
                  <>
                    <dt>Source session</dt>
                    <dd>{observed.source.provenance.session_id}</dd>
                  </>
                ) : null}
                {observed.source.provenance.note ? (
                  <>
                    <dt>Source note</dt>
                    <dd>{observed.source.provenance.note}</dd>
                  </>
                ) : null}
                {observed.source.provenance.source_ids?.length ? (
                  <>
                    <dt>Declared source IDs</dt>
                    <dd>{observed.source.provenance.source_ids.join(', ')}</dd>
                  </>
                ) : null}
              </dl>
              <details className="editor-disclosure">
                <summary>Exact timestamps and digest</summary>
                <dl className="learning-source-facts">
                  {timestamps.map(([label, value]) => (
                    <Fragment key={label}>
                      <dt>{label}</dt>
                      <dd>
                        <code>{value}</code>
                      </dd>
                    </Fragment>
                  ))}
                  <dt>Observed content digest</dt>
                  <dd>
                    <code>{observed.observation.contentDigest}</code>
                  </dd>
                </dl>
              </details>
              <p className="learning-source-disclosure">
                A snapshot of the record when it was read. It may have changed
                since.
              </p>
            </details>
          </>
        ) : query.data?.state === 'restricted' ? (
          <ErrorState
            variant="compact"
            title="Source inspection is restricted"
            description="Open Station from its local launch link on the computer that holds this store, then select the record again. Hosted Stations aren't supported."
          />
        ) : query.data ? (
          <p role="status">{gaps[query.data.state]}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
