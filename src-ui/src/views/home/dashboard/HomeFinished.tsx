import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useNotificationsQuery } from '@kontourai/station-sdk';
import { Button } from '../../../components/Button';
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
import { useNavigationActions } from '../../../contexts/NavigationContext';
import { useEngineSignInHref } from '../../../hooks/useEngineSignInHref';
import { useScopedAttention } from '../../../hooks/useScopedAttention';
import { listRead } from '../../../lib/list-read';
import { explainSessionFailure } from '../../../utils/attention';
import { HOME_FINISHED_ROWS } from '../home-card-sizes';
import { finishedAtOf, type HomeLaneItem } from '../home-lane-model';
import { workStatus } from '../work-status';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, roomFor } from './HomeListCard';

const idsOf = (item: HomeLaneItem) => [
  item.orchestrationThreadId,
  item.conversationId,
  item.id,
];

/** The one step that repairs it, for a person who may take it. */
function SignIn({
  engine,
  authority,
}: {
  engine: string;
  authority: Parameters<typeof useEngineSignInHref>[1];
}) {
  const { navigate } = useNavigationActions();
  const href = useEngineSignInHref(engine, authority);
  return href ? (
    <Button
      size="sm"
      className="finished-row__do"
      aria-label={`Sign in to ${engineDisplayLabel(engine) ?? engine}`}
      onClick={() => navigate(href)}
    >
      Sign in
    </Button>
  ) : null;
}

/** What finished and has not been opened yet, with what came of it. */
export function HomeFinished({
  chats,
  lanes,
  model,
  expected,
  room = HOME_FINISHED_ROWS,
  late,
  failed,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  chats: readonly HomeLaneItem[];
  /** Rows to keep room for until it is known what has been opened. */
  expected: number;
  /** Rows it had a place for when what is below could first be read. */
  room?: number;
  /** It came without a place, so it stands at the end of the page. */
  late: boolean;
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
  /** Why it failed in plain words, and the engine whose sign-in ended. */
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
      data-late={late || undefined}
      aria-labelledby="home-finished-heading"
    >
      <HomeHeading
        id="home-finished-heading"
        title="Finished"
        count={chats.length}
      >
        {chats.length > room && (
          <InlineLink to="/inbox" className="home-board__link">
            Show all
          </InlineLink>
        )}
      </HomeHeading>
      <div
        className="home-board__card"
        data-list="finished"
        style={roomFor(Math.min(expected, HOME_FINISHED_ROWS))}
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
          {chats.slice(0, room).map((item) => {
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
                            {cause ?? (status.detail && `: ${status.detail}`)}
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
                {failure?.signInEngine && scope && (
                  <SignIn engine={failure.signInEngine} authority={scope} />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
