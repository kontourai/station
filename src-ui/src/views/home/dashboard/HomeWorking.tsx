import { WorkingRow } from '../../../components/needs/WorkingRow';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRows } from './HomeListCard';

/** What is running, each with what it is doing and for how long. */
export function HomeWorking({
  lanes,
  model,
}: Pick<HomeBoardProps, 'lanes' | 'model'>) {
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
      <div className="home-board__card">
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
        ) : (
          <p className="home-board__calm">
            {model.workLoading ? 'Loading' : 'Nothing is running'}
          </p>
        )}
      </div>
    </section>
  );
}
