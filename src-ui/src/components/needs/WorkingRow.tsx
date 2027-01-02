import type { ReactNode } from 'react';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import { useObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import type { WorkFacts } from '../../views/home/work-facts';
import { TimeGlyph } from '../icons/Glyph';
import { WorkRunDuration } from '../inbox-row/WorkRunDuration';
import { LazyBoundary, LazyBoundaryPlacementProvider } from '../LazyBoundary';
import { LiveStatusGlyph } from '../status/LiveStatusGlyph';
import { workPlace } from './needs-model';
import { WorkDraft } from './WorkDraft';
import { WorkEntry } from './WorkEntry';
import './row-words.css';
import './needs.css';

const loadSessionPlanProgress = () =>
  import('../TaskPlanProgress').then(({ SessionPlanProgress }) => ({
    default: SessionPlanProgress,
  }));

/**
 * One thing that is running: what it is, what it is doing, for how long, and
 * how far its agent says it is with its plan. Another Station's is not read.
 */
export function WorkingRow({
  item,
  now,
  facts,
  onOpen,
  children,
}: {
  item: HomeLaneItem;
  now: number;
  facts?: WorkFacts;
  onOpen: () => void;
  /** An action after it, such as Stop. */
  children?: ReactNode;
}) {
  const status = useObservedWorkStatus(item, now, facts);
  const since = status.turnStartedAt ?? status.since;
  const sessionId =
    item.kind === 'remote-session' ? undefined : item.orchestrationThreadId;
  return (
    <li className="need-row">
      <span
        className="need-row__state"
        data-tone={status.tone}
        aria-hidden="true"
      >
        {status.rung === 'quiet' ? (
          <TimeGlyph />
        ) : (
          <LiveStatusGlyph kind="working" animate={status.tone === 'active'} />
        )}
      </span>
      <WorkEntry
        item={item}
        facts={facts}
        now={now}
        className="need-row__text"
        onOpen={onOpen}
      >
        <span className="need-row__title">{item.title}</span>{' '}
        <span className="need-row__detail">
          {workPlace(item)}
          <WorkDraft item={item} /> · {status.detail ?? item.agentLabel}
        </span>
      </WorkEntry>
      <span className="need-row__aside">
        {since !== undefined && (
          <span className="need-row__time">
            <span aria-hidden="true">for </span>
            <WorkRunDuration startedAt={since} />
          </span>
        )}
        {sessionId && (
          <LazyBoundaryPlacementProvider value="row">
            <LazyBoundary
              load={loadSessionPlanProgress}
              shareAcrossMounts
              surface={{ id: 'session-plan', label: 'agent plan' }}
              pending={null}
              componentProps={{ sessionId, status, short: true }}
            />
          </LazyBoundaryPlacementProvider>
        )}
      </span>
      {children}
    </li>
  );
}
