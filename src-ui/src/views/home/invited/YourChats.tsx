import { useState } from 'react';
import { InlineLink } from '../../../components/InlineLink';
import { InboxRowStatusGlyph } from '../../../components/inbox-row/InboxRowStatus';
import { workPlace } from '../../../components/needs/needs-model';
import { WorkDraft } from '../../../components/needs/WorkDraft';
import { WorkEntry } from '../../../components/needs/WorkEntry';
import type { NavigationView } from '../../../types';
import { relativeTime } from '../../../utils/relativeTime';
import { WORK_STATUS_WORDS } from '../../../utils/work-status-words';
import type { HomeLaneItem } from '../home-lane-model';
import { useHomeViewModel } from '../useHomeViewModel';
import { type HomeWorkLanes, useHomeWorkLanes } from '../useHomeWorkLanes';
import { useObservedWorkStatus } from '../useObservedWorkStatus';
import type { WorkFacts, WorkFactsById } from '../work-facts';
import { shortWorkWord } from '../work-status';
import '../../../components/needs/FinishedLine.css';

/** The newest; the page of all chats has the others. */
const SHOWN = 3;

/** Their chats as their list has them, newest first; no Tasks or automations. */
export const newestChats = (
  lanes: Pick<
    HomeWorkLanes,
    'needsYou' | 'running' | 'idle' | 'recentlyFinished' | 'settled'
  >,
  facts: WorkFactsById | undefined,
): HomeLaneItem[] =>
  [
    ...lanes.needsYou,
    ...lanes.running,
    ...lanes.idle,
    ...lanes.recentlyFinished,
    ...lanes.settled,
  ]
    .filter(
      (item) =>
        item.kind !== 'task' && !facts?.get(item.id)?.startedByAutomation,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);

/**
 * A few of the person's own chats, from the list every page already reads:
 * Station answers them with theirs alone. Without any there is nothing here.
 * It stands last, so its answer moves nothing, and its rows keep their places
 * for as long as one look at the page lasts.
 */
export function YourChats({
  look,
  onNavigate,
}: {
  look: number | undefined;
  onNavigate: (view: NavigationView) => void;
}) {
  const model = useHomeViewModel(onNavigate);
  const lanes = useHomeWorkLanes(model.workItems, model.workFacts);
  const chats = newestChats(lanes, model.workFacts);
  const [stands, setStands] = useState<{
    look: number | undefined;
    ids: readonly string[];
  }>();
  if (chats.length > 0 && (!stands || stands.look !== look))
    setStands({
      look,
      ids: chats.slice(0, SHOWN).map(({ stableId }) => stableId),
    });
  const rows = (stands?.ids ?? []).flatMap(
    (id) => chats.find(({ stableId }) => stableId === id) ?? [],
  );
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="home-your-chats">
      <div className="invited-home__heading">
        <h2 id="home-your-chats">Your chats</h2>
        {chats.length > rows.length && (
          <InlineLink
            to="/chats"
            className="invited-home__link"
            label="Show all chats"
          >
            Show all
          </InlineLink>
        )}
      </div>
      <ul className="invited-home__card">
        {rows.map((item) => (
          <ChatRow
            key={item.stableId}
            item={item}
            now={lanes.now}
            facts={model.workFacts?.get(item.id)}
            onOpen={() => model.continueWork(item)}
          />
        ))}
      </ul>
    </section>
  );
}

/** What it is about, where, and how it stands: the chat list's sign and word. */
function ChatRow({
  item,
  now,
  facts,
  onOpen,
}: {
  item: HomeLaneItem;
  now: number;
  facts?: WorkFacts;
  onOpen: () => void;
}) {
  const status = useObservedWorkStatus(item, now, facts);
  const idle = status.word === WORK_STATUS_WORDS.idle;
  return (
    <li className="finished-row">
      <WorkEntry
        item={item}
        facts={facts}
        now={now}
        className="finished-row__open"
        onOpen={onOpen}
      >
        <span
          className="finished-row__mark"
          data-tone={status.tone}
          aria-hidden="true"
        >
          <InboxRowStatusGlyph
            status={status}
            animate={status.tone === 'active'}
          />
        </span>
        <span className="need-row__text">
          <span className="need-row__title">{item.title}</span>{' '}
          <span className="need-row__detail">
            {workPlace(item)}
            <WorkDraft item={item} /> ·{' '}
            {idle ? item.agentLabel : shortWorkWord(item, status)}
          </span>
        </span>
        <span className="need-row__time">
          {relativeTime(item.updatedAt, now)}
        </span>
      </WorkEntry>
    </li>
  );
}
