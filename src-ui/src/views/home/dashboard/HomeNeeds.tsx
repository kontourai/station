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
import { ElsewhereRoom } from '../HomeBoardFrame';
import { HOME_NEEDS_ROWS, roomFor } from '../home-card-sizes';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRest, HomeRows } from './HomeListCard';
import { CardNotice } from './HomeStats';
import type { Fit } from './useStanding';

/** What asks something of the person: the bell's things, one row each. */
export function HomeNeeds({
  needs,
  count,
  elsewhere,
  elsewhereRoom,
  room,
  expected,
  fit,
  opened,
  onToggle,
  answered,
  incomplete,
  missing,
  lanes,
  model,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  /** One row for each chat, and each other thing, the bell counts. */
  needs: readonly Need[];
  /** The bell's number. */
  count: number;
  elsewhere: ReturnType<typeof waitsElsewhere>;
  /** Lines of them that have a place here; the others stand at the end. */
  elsewhereRoom: number;
  /** Rows it has room for. */
  room: number;
  /** Rows to draw a place for until every read has answered. */
  expected: number;
  /** What fits in the room the list had when it could first be read. */
  fit: Fit;
  opened: boolean;
  onToggle: () => void;
  answered: boolean;
  /** Something could not be read, so more may be waiting. */
  incomplete: boolean;
  /** The chats could not be read at all, so they are asked for again. */
  missing: boolean;
}) {
  const open = useOpenNeed(model.continueWork);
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
    count === 0 &&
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
      data-calm={calm || undefined}
      aria-labelledby="home-needs-you-heading"
    >
      <HomeHeading
        id="home-needs-you-heading"
        title="Needs you"
        count={count}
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
      >
        {fit.more && <HomeRest opened={opened} onToggle={onToggle} />}
      </HomeHeading>
      <div
        className="home-board__room"
        data-list="needs"
        style={roomFor(room, HOME_NEEDS_ROWS)}
      >
        <div
          className="home-board__card"
          data-pending={expected > needs.length || undefined}
          data-waiting={needs.length > 0 || undefined}
          data-tight={fit.tight || undefined}
        >
          {needs.length > 0 ? (
            <HomeRows rows={needs} fit={fit}>
              {(need) => (
                <NeedRow
                  key={need.key}
                  need={need}
                  now={lanes.now}
                  onOpen={open}
                  onSnooze={
                    snooze.enabled && !need.several
                      ? ({ attention, target }, wakeAt) => {
                          // One snooze for the chat: the bell's quiets it here
                          // too. Work the bell has no item for has its own.
                          if (attention)
                            void snooze.attention(attention, new Date(wakeAt));
                          else if ('work' in target)
                            lanes.snooze(target.work.id, wakeAt);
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
            <p className="home-board__calm">
              Nothing else is known to need you
            </p>
          ) : (
            <SkeletonBlock count={1} label="Checking what needs you" />
          )}
        </div>
      </div>
      <HomeElsewhere
        stations={elsewhere.slice(0, elsewhereRoom)}
        more={needs.length > 0}
        onOpen={model.continueWork}
      />
      <ElsewhereRoom lines={Math.max(0, elsewhereRoom - elsewhere.length)} />
    </section>
  );
}

/** Chats that wait on other Stations: how many, and the way there. */
export function HomeElsewhere({
  stations,
  more,
  onOpen,
}: {
  stations: ReturnType<typeof waitsElsewhere>;
  /** Some wait here too, and these are not among them. */
  more: boolean;
  onOpen: HomeBoardProps['model']['continueWork'];
}) {
  const { navigate } = useNavigationActions();
  return stations.map(({ id, name, chats }) => (
    <p key={id} className="home-board__elsewhere">
      {more
        ? `${chats.length} more`
        : chats.length === 1
          ? '1 waits'
          : `${chats.length} wait`}{' '}
      on{' '}
      <Button
        variant="ghost"
        tone="link"
        className="home-board__link"
        onClick={() =>
          chats.length === 1 ? onOpen(chats[0]) : navigate('/chats')
        }
      >
        {name}
      </Button>
    </p>
  ));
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
