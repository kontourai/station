import { WorkingRow } from '../../../components/needs/WorkingRow';
import { SkeletonBlock } from '../../../components/state';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRows, roomFor } from './HomeListCard';

/** What is running, each with what it is doing and for how long. */
export function HomeWorking({
  lanes,
  model,
  expected,
  failed,
}: Pick<HomeBoardProps, 'lanes' | 'model'> & {
  /** Rows to keep room for until the chats have answered. */
  expected: number;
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
      />
      <div className="home-board__card" style={roomFor(expected)}>
        {lanes.running.length > 0 ? (
          <HomeRows rows={lanes.running} all={(total) => `Show all ${total}`}>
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
            {failed ? 'Chats not loaded' : 'Nothing is running'}
          </p>
        )}
      </div>
    </section>
  );
}
