import { useActiveStationName } from '../../hooks/useActiveStationName';
import { HOME_CHARTS, type HomeChart } from './home-chart-sizes';

const TITLES: Record<HomeChart, string> = {
  tokens: 'Tokens by engine',
  tasks: 'Open Tasks by Project',
  automations: 'Automation runs',
};

/**
 * The board's cards before the code that fills them has loaded: their names,
 * in the places and at the heights `HomeView.css` gives the real ones. They
 * need no data, so a slow phone sees Home's shape at the first paint. Hidden
 * from assistive tech, which would hear every name twice.
 */
export function HomeBoardFrame({
  part,
  needsYou,
  full,
  projects,
}: {
  part: 'lead' | 'rest';
  /** The name of the Needs you list, when it has work on it. */
  needsYou?: string;
  /** The charts that had figures last time; the others take one row. */
  full: readonly HomeChart[];
  /** How many Projects have work in the last two days: a bar for each. */
  projects: number;
}) {
  const station = useActiveStationName();
  return (
    <div className="home-frame" aria-hidden="true">
      {part === 'lead' ? (
        <>
          <div className="home-dash__top">
            <div className="home-view__section-heading">
              <h2 id="home-dash-heading">
                At a glance{station ? ` on ${station}` : ''}
              </h2>
              {/* The switch's room, so a long name wraps where it will. */}
              <span className="home-frame__switch">Show tables</span>
            </div>
            <div className="home-dash__figures">
              {['Needs you', 'Working', 'Tokens', 'Reported cost'].map(
                (name) => (
                  <div key={name} className="home-frame__card">
                    {name}
                  </div>
                ),
              )}
            </div>
          </div>
          {needsYou && <div className="home-dash__needs">{needsYou}</div>}
        </>
      ) : (
        <>
          <div className="home-dash__charts">
            {HOME_CHARTS.map((chart) => (
              <div
                key={chart}
                className="home-frame__card"
                data-chart={chart}
                data-full={full.includes(chart) || undefined}
              >
                {TITLES[chart]}
              </div>
            ))}
          </div>
          {projects > 1 && (
            <div
              className="home-frame__card home-dash__activity"
              style={{ blockSize: `${5.4375 + projects * 1.875}rem` }}
            >
              Where the work has been
            </div>
          )}
        </>
      )}
    </div>
  );
}
