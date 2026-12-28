import { WorkingRow } from '../../../components/needs/WorkingRow';
import { SkeletonBlock } from '../../../components/state';
import { HOME_WORKING_ROWS, roomFor } from '../home-card-sizes';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRest, HomeRows } from './HomeListCard';
import type { Fit } from './useStanding';

/** What is running, each with what it is doing and for how long. */
export function HomeWorking({
  lanes,
  model,
  room,
  expected,
  fit,
  opened,
  onToggle,
  failed,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  /** Rows it has room for. */
  room: number;
  /** Rows to draw a place for until the chats have answered. */
  expected: number;
  /** What fits in the room the list had when it could first be read. */
  fit: Fit;
  opened: boolean;
  onToggle: () => void;
  /** They could not be read, which is not that nothing runs. */
  failed: boolean;
}) {
  return (
    <section
      className="home-board__working"
      aria-labelledby="home-running-heading"
    >
      <HomeHeading
        id="home-running-heading"
        title="Working now"
        count={lanes.running.length}
      >
        {fit.rest !== undefined && (
          <HomeRest fit={fit} opened={opened} onToggle={onToggle} />
        )}
      </HomeHeading>
      <div
        className="home-board__room"
        data-list="working"
        style={roomFor(room, HOME_WORKING_ROWS)}
      >
        <div
          className="home-board__card"
          data-pending={expected > lanes.running.length || undefined}
          data-tight={fit.tight || undefined}
        >
          {lanes.running.length > 0 ? (
            <HomeRows
              rows={lanes.running}
              fit={fit}
              all={(total) => `Show all ${total}`}
            >
              {(item) => (
                <WorkingRow
                  key={item.stableId}
                  item={item}
                  now={lanes.now}
                  facts={model.workFacts?.get(item.id)}
                  onOpen={() => model.continueWork(item)}
                />
              )}
            </HomeRows>
          ) : !failed && (model.sessionsPending || model.workLoading) ? (
            <SkeletonBlock count={1} label="Checking what is running" />
          ) : (
            <p className="home-board__calm">
              {failed ? 'Chats not loaded' : 'None of your chats is running'}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
