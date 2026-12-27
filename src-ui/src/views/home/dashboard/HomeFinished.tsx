import { useNotificationsQuery } from '@kontourai/station-sdk';
import { InlineLink } from '../../../components/InlineLink';
import { CheckGlyph, WarningGlyph } from '../../../components/icons/Glyph';
import { FinishedLine } from '../../../components/needs/FinishedLine';
import {
  finishedAt,
  finishedResult,
  finishedThread,
} from '../../../components/needs/finished-result';
import { workPlace } from '../../../components/needs/needs-model';
import { WorkDraft } from '../../../components/needs/WorkDraft';
import { WorkEntry } from '../../../components/needs/WorkEntry';
import { SkeletonBlock } from '../../../components/state';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { useScopedAttention } from '../../../hooks/useScopedAttention';
import { listRead } from '../../../lib/list-read';
import { explainSessionFailure } from '../../../utils/attention';
import { type RowLimit, roomFor } from '../home-card-sizes';
import { finishedAtOf, type HomeLaneItem } from '../home-lane-model';
import { workStatus } from '../work-status';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading } from './HomeListCard';

const idsOf = (item: HomeLaneItem) => [
  item.orchestrationThreadId,
  item.conversationId,
  item.id,
];

/** What finished and has not been opened yet, with what came of it. */
export function HomeFinished({
  chats,
  lanes,
  model,
  expected,
  room,
  limit,
  shown,
  failed,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  chats: readonly HomeLaneItem[];
  /** Rows to draw a place for until it is known what has been opened. */
  expected: number;
  /** Rows it has room for. */
  room: number;
  limit: RowLimit;
  /** Rows of that at this width; a narrow page may have only the heading. */
  shown: number;
  /** That could not be read. */
  failed: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  // Only the few words of the result come from here, so a read that fails
  // costs those words and nothing else.
  const { data: notices = [] } = listRead(
    useNotificationsQuery(
      { inbox: true },
      { enabled: Boolean(scope?.isCurrent()) },
      scope ?? undefined,
    ),
  );
  const { attention } = useScopedAttention(scope);
  /** Why it failed, in plain words. */
  const failureOf = (item: HomeLaneItem) => {
    const known = (Array.isArray(attention?.items) ? attention.items : []).find(
      (one) =>
        one.kind === 'session-failed' &&
        idsOf(item).includes(one.source.threadId),
    );
    return known?.kind === 'session-failed'
      ? explainSessionFailure(known)
      : undefined;
  };
  const resultOf = (item: HomeLaneItem) => {
    const ids = idsOf(item);
    const [latest] = notices
      .filter((notice) => {
        const thread = finishedThread(notice);
        return (
          thread !== undefined &&
          ids.includes(thread) &&
          (notice.category === 'turn-completed' ||
            notice.category === 'turn-stopped')
        );
      })
      .sort((a, b) => Date.parse(finishedAt(b)) - Date.parse(finishedAt(a)));
    return latest && finishedResult(latest);
  };
  return (
    <section
      className="home-board__finished"
      data-empty={room === 0 || undefined}
      aria-labelledby="home-finished-heading"
    >
      <HomeHeading
        id="home-finished-heading"
        title="Finished"
        count={chats.length}
        notice={
          shown === 0 && chats.length === 0 && !model.unreadPending ? (
            <p>{failed ? 'Chats not loaded' : 'Nothing new'}</p>
          ) : undefined
        }
      >
        {chats.length > shown && (
          <InlineLink to="/inbox" className="home-board__link">
            Show all
          </InlineLink>
        )}
      </HomeHeading>
      {shown > 0 && (
        <div
          className="home-board__room"
          data-list="finished"
          style={roomFor(room, limit, false)}
        >
          <div
            className="home-board__card"
            data-pending={expected > chats.length || undefined}
          >
            {chats.length === 0 &&
              (failed ? (
                <p className="home-board__calm">Chats not loaded</p>
              ) : !model.unreadPending ? (
                // It had a place, and what is below it stays where it is.
                <p className="home-board__calm">Nothing new</p>
              ) : (
                <SkeletonBlock count={1} label="Checking what finished" />
              ))}
            <ul>
              {chats.slice(0, shown).map((item) => {
                const status = workStatus(
                  item,
                  lanes.now,
                  model.workFacts?.get(item.id),
                );
                const failed = status.rung === 'failed';
                const failure = failed ? failureOf(item) : undefined;
                const cause = failure?.cause.replace(/\.$/, '');
                const result = failed ? undefined : resultOf(item);
                return (
                  <li key={item.stableId} className="finished-row">
                    <WorkEntry
                      item={item}
                      facts={model.workFacts?.get(item.id)}
                      now={lanes.now}
                      className="finished-row__open"
                      onOpen={() => model.continueWork(item)}
                    >
                      <FinishedLine
                        mark={
                          <span
                            className="need-row__mark"
                            data-kind={failed ? 'failed' : 'calm'}
                          >
                            {failed ? <WarningGlyph /> : <CheckGlyph />}
                          </span>
                        }
                        title={item.title}
                        detail={
                          <>
                            {/* Why it failed comes first: a narrow row ends in
                            an ellipsis. */}
                            {failed && (
                              <>
                                <span className={cause && 'sr-only'}>
                                  {status.word}
                                </span>
                                {cause && <span className="sr-only">: </span>}
                                {cause ??
                                  (status.detail && `: ${status.detail}`)}
                                {' · '}
                              </>
                            )}
                            {workPlace(item)}
                            <WorkDraft item={item} />
                            {result && ` · ${result}`}
                          </>
                        }
                        at={new Date(finishedAtOf(item)).toISOString()}
                        unread
                      />
                    </WorkEntry>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
