import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { InfoTip } from '../../../components/InfoTip';
import { CheckGlyph } from '../../../components/icons/Glyph';
import { NeedGroup } from '../../../components/needs/NeedGroup';
import { NeedRow } from '../../../components/needs/NeedRow';
import type { Need } from '../../../components/needs/needs-model';
import { useOpenNeed } from '../../../components/needs/useOpenNeed';
import { HeldReadNote, SkeletonBlock } from '../../../components/state';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { isLoopbackOrigin } from '../../../lib/accountSharingOrigin';
import { usePlatformProfile } from '../../../platform/PlatformProfileContext';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRows, roomFor } from './HomeListCard';
import { CardNotice } from './HomeStats';

/** Everything that waits for the person, one row each, whatever it is. */
export function HomeNeeds({
  needs,
  waiting,
  expected,
  answered,
  incomplete,
  missing,
  lanes,
  model,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  /** The rows; one may stand for several things. */
  needs: readonly Need[];
  /** How many things wait. */
  waiting: number;
  /** Rows to keep room for until every read has answered. */
  expected: number;
  answered: boolean;
  /** Something could not be read, so more may be waiting. */
  incomplete: boolean;
  /** The chats could not be read at all, so they are asked for again. */
  missing: boolean;
}) {
  const open = useOpenNeed(model.continueWork);
  const failed = model.workError || model.workDegraded;
  // A Station that is away is asked again too, so its work comes back.
  useKeepTrying(
    Boolean(
      failed ||
        missing ||
        model.workHeld?.failed ||
        model.remoteUnavailable.length > 0,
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
  const factsOf = ({ target }: Need) =>
    'work' in target ? model.workFacts?.get(target.work.id) : undefined;
  return (
    <section
      className="home-board__needs"
      aria-labelledby="home-needs-you-heading"
    >
      <HomeHeading
        id="home-needs-you-heading"
        title="Needs you"
        count={waiting}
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
        style={roomFor(expected)}
      >
        {needs.length > 0 ? (
          <HomeRows rows={needs} all={() => `Show all ${waiting}`}>
            {(need) => {
              const row = {
                need,
                now: lanes.now,
                onOpen: open,
                onSnooze: lanes.snooze,
              };
              return 'group' in need.target ? (
                <NeedGroup
                  key={need.key}
                  {...row}
                  members={need.target.group}
                  factsOf={factsOf}
                />
              ) : (
                <NeedRow key={need.key} {...row} facts={factsOf(need)} />
              );
            }}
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

/**
 * Advice the reader can follow: a browser on the Station's own computer. A
 * phone, or a browser reaching it over the network, is on another one.
 */
function RefusedHelp({ apiBase }: { apiBase: string }) {
  const { isMobile } = usePlatformProfile();
  if (
    isMobile ||
    !isLoopbackOrigin(new URL(apiBase, window.location.href).origin)
  )
    return null;
  return (
    <InfoTip label="work elsewhere">
      Run “station open” on {currentDeviceNoun().stationComputer} to see work on
      your other Stations.
    </InfoTip>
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
      <CardNotice
        text={
          model.remoteReadError.refused === 'signed-out'
            ? 'Sign in to see work elsewhere'
            : 'No access to work elsewhere'
        }
        trying={false}
        help={
          model.remoteReadError.refused === 'scope' && (
            <RefusedHelp apiBase={model.apiBase} />
          )
        }
      />
    );
  const named = (stations: readonly { environmentName: string }[]) =>
    stations.length === 1
      ? stations[0].environmentName
      : `${stations.length} Stations`;
  const refused = model.remoteAuthenticationRequired;
  if (refused.length > 0)
    return (
      <CardNotice
        text={`${named(refused)} must be paired again`}
        trying={false}
      />
    );
  const away = model.remoteUnavailable;
  if (away.length === 0) return null;
  // A computer that is asleep is no fault: one quiet line, which goes by
  // itself once the Station answers again.
  return (
    <p className="home-board__aside" role="status">
      {named(away)} can’t be reached
    </p>
  );
}
