import type { CSSProperties } from 'react';
import {
  HOME_CHARTS,
  HOME_FINISHED_ROWS,
  HOME_LIST_ROWS,
  type HomeChart,
} from './home-card-sizes';

/**
 * Home's parts before the code that fills them has loaded: their names, in
 * the places and at the heights `HomeView.css` gives the real ones. They need
 * no answer from the Station, so a slow phone sees Home's shape at the first
 * paint. Hidden from assistive tech, which would hear every name twice.
 */
export function HomeBoardFrame({
  needs,
  working,
  finished,
  projects,
  loose,
  charts,
}: {
  /** How many rows each list will have. */
  needs: number;
  working: number;
  finished: number;
  projects: number;
  /** Whether chats of no Project have a row after them. */
  loose: boolean;
  /** The charts that had figures last time; the others take one row. */
  charts: readonly HomeChart[];
}) {
  return (
    <div
      className="home-board home-frame"
      data-finished={finished > 0 || undefined}
      aria-hidden="true"
    >
      <Part name="needs" title="Needs you" rows={needs} />
      <Part name="working" title="Working now" rows={working} />
      {finished > 0 && (
        <Part
          name="finished"
          title="Finished"
          rows={Math.min(finished, HOME_FINISHED_ROWS)}
        />
      )}
      <Part
        name="projects"
        title="Your projects"
        rows={projects + (loose ? 1 : 0)}
        // "No projects yet" stands where the columns' names would.
        none={projects === 0 && loose}
      />
      <section className="home-board__stats">
        <div className="home-board__heading">
          <h2>The last 14 days</h2>
        </div>
        <div className="home-board__card home-stats">
          {HOME_CHARTS.map((chart) => (
            <div
              key={chart}
              className="home-stats__pane"
              data-chart={chart}
              data-full={charts.includes(chart) || undefined}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function Part({
  name,
  title,
  rows,
  none,
}: {
  name: 'needs' | 'working' | 'finished' | 'projects';
  title: string;
  rows: number;
  none?: boolean;
}) {
  return (
    <section className={`home-board__${name}`}>
      <div className="home-board__heading">
        <h2>{title}</h2>
      </div>
      <div
        className="home-board__card"
        data-list={name}
        data-none={none || undefined}
        style={
          {
            '--home-rows': Math.min(rows, HOME_LIST_ROWS),
            '--home-more': rows > HOME_LIST_ROWS ? 1 : 0,
          } as CSSProperties
        }
      />
    </section>
  );
}
