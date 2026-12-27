import type { CSSProperties, ReactNode } from 'react';
import {
  finishedLimit,
  HOME_CHARTS,
  HOME_NEEDS_ROWS,
  HOME_PROJECT_ROWS,
  HOME_WORKING_ROWS,
  type HomeChart,
  roomFor,
} from './home-card-sizes';
import type { Rooms } from './useHomeRooms';

/**
 * Home's parts before the code that fills them has loaded: their names, in
 * the places and at the heights `HomeView.css` gives the real ones. They need
 * no answer from the Station, so a slow phone sees Home's shape at the first
 * paint. Hidden from assistive tech, which would hear every name twice.
 */
export function HomeBoardFrame({
  rooms: { needs, elsewhere, working, finished, projects },
  none,
  charts,
}: {
  /** How many rows each part will have. */
  rooms: Rooms;
  /** No Project, but chats of none: "No projects yet" stands over them. */
  none: boolean;
  /** The charts that had figures last time; the others take one row. */
  charts: readonly HomeChart[];
}) {
  return (
    <div className="home-board home-frame" aria-hidden="true">
      <Part
        name="needs"
        title="Needs you"
        room={roomFor(needs, HOME_NEEDS_ROWS)}
      >
        <ElsewhereRoom lines={elsewhere} />
      </Part>
      <Part
        name="working"
        title="Working now"
        room={roomFor(working, HOME_WORKING_ROWS)}
      />
      <Part
        name="finished"
        title="Finished"
        empty={finished === 0}
        room={roomFor(
          finished,
          finishedLimit({ needs, elsewhere, working }),
          false,
        )}
      />
      <Part
        name="projects"
        title="Your projects"
        room={roomFor(projects ?? 0, HOME_PROJECT_ROWS)}
        none={none}
      />
      <section
        className="home-board__stats"
        data-wait={projects === undefined || undefined}
      >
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

/** The place of lines about other Stations, which answer last. */
export function ElsewhereRoom({ lines }: { lines: number }) {
  return Array.from({ length: lines }, (_, index) => (
    <p key={index} className="home-board__elsewhere" aria-hidden="true" />
  ));
}

function Part({
  name,
  title,
  room,
  empty,
  none,
  children,
}: {
  name: 'needs' | 'working' | 'finished' | 'projects';
  title: string;
  room: CSSProperties;
  /** A narrow page has only its heading then. */
  empty?: boolean;
  none?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className={`home-board__${name}`} data-empty={empty || undefined}>
      <div className="home-board__heading">
        <h2>{title}</h2>
      </div>
      <div
        className="home-board__room"
        data-list={name}
        data-none={none || undefined}
        style={room}
      >
        <div className="home-board__card" data-pending />
      </div>
      {children}
    </section>
  );
}
