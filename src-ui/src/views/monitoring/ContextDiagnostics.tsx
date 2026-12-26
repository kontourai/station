import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { Field } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { SearchableChoice } from '../../components/SearchableChoice';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useStats } from '../../contexts/StatsContext';
import { sessionTitle } from '../../utils/sessionDisplay';
import './ContextDiagnostics.css';

function ContextFacts({
  session,
  stats,
}: {
  session: OrchestrationSessionSummary;
  stats: ReturnType<typeof useStats>['stats'];
}) {
  const source = stats?.measurement?.source;
  const value =
    stats?.notFound || !source ? undefined : stats?.contextWindowPercentage;
  const percentage =
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value
      : undefined;
  return (
    <dl className="context-diagnostics__facts">
      <div>
        <dt>
          {source === 'station-memory'
            ? 'Estimated context occupancy'
            : 'Reported context occupancy'}
        </dt>
        {percentage === undefined ? (
          <dd>Not reported</dd>
        ) : (
          <dd className="context-diagnostics__figure">
            {percentage.toFixed(1)}%
          </dd>
        )}
      </div>
      <div>
        <dt>Engine</dt>
        <dd>{session.provider}</dd>
      </div>
      <div>
        <dt>Reported model</dt>
        <dd>{session.reportedModel ?? 'Not reported'}</dd>
      </div>
    </dl>
  );
}

export function ContextDiagnostics({
  sessions,
  readStatus,
}: {
  sessions: OrchestrationSessionSummary[] | undefined;
  readStatus: 'pending' | 'error' | 'success';
}) {
  const candidates =
    readStatus === 'success'
      ? (sessions ?? []).filter(
          (session) => session.assignedAgentSlug && session.conversationId,
        )
      : [];
  const conversationFieldId = useId();
  const [selected, setSelected] = useState('');
  const session =
    candidates.find((candidate) => candidate.threadId === selected) ??
    candidates[0];
  const { stats, error, loading, refetch } = useStats(
    session?.assignedAgentSlug ?? '',
    session?.conversationId ?? '',
    undefined,
    !!session,
    5_000,
  );
  return (
    <div className="monitoring-page__scroll">
      <PageSection
        region
        className="page-section--embedded"
        bodyClassName="content-stack"
        title="Context usage"
        description="Latest share of the context window in use, separate from total tokens used."
      >
        {readStatus === 'error' ? (
          <ErrorState variant="compact" title="Session inventory unavailable" />
        ) : readStatus === 'pending' ? (
          <SkeletonBlock count={1} label="Reading sessions" />
        ) : !session ? (
          <Empty
            variant="compact"
            label="Conversation statistics binding unavailable"
            description="Open a conversation with a configured Agent to inspect its reported context."
          />
        ) : (
          <>
            <Field label="Conversation" htmlFor={conversationFieldId}>
              <SearchableChoice
                id={conversationFieldId}
                label="Conversation"
                noun="conversations"
                value={session.threadId}
                options={candidates.map((candidate) => ({
                  id: candidate.threadId,
                  label: sessionTitle(candidate),
                }))}
                onChange={setSelected}
              />
            </Field>
            {loading ? (
              <SkeletonBlock count={1} label="Reading context" />
            ) : error ? (
              <ErrorState
                variant="compact"
                title="Context could not be read"
                action={
                  <Button size="sm" onClick={() => void refetch()}>
                    Retry
                  </Button>
                }
              />
            ) : (
              <ContextFacts session={session} stats={stats} />
            )}
          </>
        )}
      </PageSection>
    </div>
  );
}
