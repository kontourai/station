import type { ReactNode } from 'react';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import { useObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import type { WorkFacts } from '../../views/home/work-facts';
import { WorkRunDuration } from '../inbox-row/WorkRunDuration';
import { LiveStatusGlyph } from '../status/LiveStatusGlyph';
import { workPlace } from './needs-model';
import { WorkDraft } from './WorkDraft';
import { WorkEntry } from './WorkEntry';
import './row-words.css';
import './needs.css';

/** One thing that is running: what it is, what it is doing, for how long. */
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
  return (
    <li className="need-row">
      <LiveStatusGlyph kind="working" animate={status.tone === 'active'} />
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
      {since !== undefined && (
        <WorkRunDuration startedAt={since} className="need-row__time" />
      )}
      {children}
    </li>
  );
}
