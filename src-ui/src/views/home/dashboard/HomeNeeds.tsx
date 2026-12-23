import type { CSSProperties } from 'react';
import { CheckGlyph } from '../../../components/icons/Glyph';
import { NeedRow } from '../../../components/needs/NeedRow';
import type { Need } from '../../../components/needs/needs-model';
import { useOpenNeed } from '../../../components/needs/useOpenNeed';
import { HeldReadNote, SkeletonBlock } from '../../../components/state';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { HOME_LIST_ROWS } from '../home-card-sizes';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRows } from './HomeListCard';
import { CardNotice } from './HomeStats';

/** Everything that waits for the person, one row each, whatever it is. */
export function HomeNeeds({
  needs,
  expected,
  answered,
  incomplete,
  lanes,
  model,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  needs: readonly Need[];
  /** Rows to keep room for until every read has answered. */
  expected: number;
  answered: boolean;
  /** Something could not be read, so more may be waiting. */
  incomplete: boolean;
}) {
  const open = useOpenNeed(model.continueWork);
  const failed = model.workError || model.workDegraded;
  // A Station that is away is asked again too, so its work comes back.
  useKeepTrying(
    Boolean(
      failed || model.workHeld?.failed || model.remoteUnavailable.length > 0,
    ),
    model.retryWork,
  );
  useKeepTrying(Boolean(model.remoteReadError?.retry), () =>
    model.remoteReadError?.retry?.(),
  );
  // "Nothing needs you" is an answer, so it waits for every read.
  const calm =
    needs.length === 0 &&
    answered &&
    !incomplete &&
    !model.workLoading &&
    !failed;
  const rows = Math.min(expected, HOME_LIST_ROWS);
  return (
    <section
      className="home-board__needs"
      aria-labelledby="home-needs-you-heading"
    >
      <HomeHeading
        id="home-needs-you-heading"
        title="Needs you"
        count={needs.length}
        notice={
          failed ? (
            <CardNotice
              text={
                model.workError
                  ? "Couldn't load your work"
                  : 'Your work is taking longer than expected'
              }
            />
          ) : incomplete ? (
            <CardNotice text="Couldn't check everything" />
          ) : (
            <WorkNotice model={model} />
          )
        }
      />
      <div
        className="home-board__card"
        data-list="needs"
        data-waiting={needs.length > 0 || undefined}
        style={
          {
            '--home-rows': rows,
            '--home-more': expected > HOME_LIST_ROWS ? 1 : 0,
          } as CSSProperties
        }
      >
        {needs.length > 0 ? (
          <HomeRows rows={needs} all={(total) => `Show all ${total}`}>
            {(need) => (
              <NeedRow
                key={need.key}
                need={need}
                now={lanes.now}
                facts={
                  'work' in need.target
                    ? model.workFacts?.get(need.target.work.id)
                    : undefined
                }
                onOpen={open}
                onSnooze={lanes.snooze}
              />
            )}
          </HomeRows>
        ) : calm ? (
          <p className="home-board__calm">
            <span className="need-row__mark" data-kind="calm">
              <CheckGlyph />
            </span>
            Nothing needs you
          </p>
        ) : incomplete || failed ? (
          <p className="home-board__calm">Nothing else is known to need you</p>
        ) : (
          <SkeletonBlock count={1} label="Checking what needs you" />
        )}
      </div>
    </section>
  );
}

/** How far the work here can be trusted: its age, or a Station left out. */
function WorkNotice({ model }: Pick<HomeBoardProps, 'model'>) {
  if (model.workHeld)
    return (
      <HeldReadNote
        since={model.workHeld.since}
        failed={model.workHeld.failed}
      />
    );
  if (model.remoteReadError)
    return model.remoteReadError.retry ? (
      <CardNotice text="Work elsewhere didn’t load" />
    ) : (
      <CardNotice text="No access to work elsewhere" trying={false} />
    );
  const refused = model.remoteAuthenticationRequired;
  const away = model.remoteUnavailable;
  const names = refused.length ? refused : away;
  if (names.length === 0) return null;
  const who =
    names.length === 1 ? names[0].environmentName : `${names.length} Stations`;
  return (
    <CardNotice
      text={
        refused.length
          ? `${who} must be paired again`
          : `${who} can’t be reached`
      }
      trying={refused.length === 0}
    />
  );
}
