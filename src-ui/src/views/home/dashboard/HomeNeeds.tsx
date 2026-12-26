import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { Button } from '../../../components/Button';
import { InfoTip } from '../../../components/InfoTip';
import { CheckGlyph } from '../../../components/icons/Glyph';
import { NeedRow } from '../../../components/needs/NeedRow';
import type {
  Need,
  waitsElsewhere,
} from '../../../components/needs/needs-model';
import { useOpenNeed } from '../../../components/needs/useOpenNeed';
import { useInboxSnooze } from '../../../components/notifications/snooze';
import { HeldReadNote, SkeletonBlock } from '../../../components/state';
import { useNavigationActions } from '../../../contexts/NavigationContext';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { isLoopbackOrigin } from '../../../lib/accountSharingOrigin';
import { usePlatformProfile } from '../../../platform/PlatformProfileContext';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRows, roomFor } from './HomeListCard';
import { CardNotice } from './HomeStats';

/** What asks something of the person: the bell's things, one row each. */
export function HomeNeeds({
  needs,
  elsewhere,
  expected,
  answered,
  incomplete,
  missing,
  lanes,
  model,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  /** One row for each thing the bell counts. */
  needs: readonly Need[];
  elsewhere: ReturnType<typeof waitsElsewhere>;
  /** Rows to keep room for until every read has answered. */
  expected: number;
  answered: boolean;
  /** Something could not be read, so more may be waiting. */
  incomplete: boolean;
  /** The chats could not be read at all, so they are asked for again. */
  missing: boolean;
}) {
  const open = useOpenNeed(model.continueWork);
  const { navigate } = useNavigationActions();
  const snooze = useInboxSnooze();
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
        style={roomFor(expected)}
      >
        {needs.length > 0 ? (
          <HomeRows rows={needs} all={(total) => `Show all ${total}`}>
            {(need) => (
              <NeedRow
                key={need.key}
                need={need}
                now={lanes.now}
                onOpen={open}
                onSnooze={
                  snooze.enabled
                    ? ({ attention, target }, wakeAt) => {
                        if ('work' in target)
                          lanes.snooze(target.work.id, wakeAt);
                        // The bell's own, or its number would stay.
                        if (attention)
                          void snooze.attention(attention, new Date(wakeAt));
                      }
                    : undefined
                }
                facts={factsOf(need)}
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
      {elsewhere.map(({ id, name, chats }) => (
        <p key={id} className="home-board__elsewhere">
          {chats.length === 1 ? '1 waits' : `${chats.length} wait`} on{' '}
          <Button
            variant="ghost"
            tone="link"
            className="home-board__link"
            onClick={() =>
              chats.length === 1
                ? model.continueWork(chats[0])
                : navigate('/chats')
            }
          >
            {name}
          </Button>
        </p>
      ))}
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
