import {
  useOrchestrationSessionsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';
import { needRows } from '../../../components/needs/needs-model';
import { useNeeds } from '../../../components/needs/useNeeds';
import { listRead } from '../../../lib/list-read';
import { canContinue } from '../can-continue';
import { finishedChats } from '../finished-chats';
import { type HomeCardSizes, writeCardSizes } from '../home-card-sizes';
import type { useHomeViewModel } from '../useHomeViewModel';
import type { HomeWorkLanes } from '../useHomeWorkLanes';
import { HomeFinished } from './HomeFinished';
import { HomeNeeds } from './HomeNeeds';
import { HomeProjects } from './HomeProjects';
import { HomeStats } from './HomeStats';
import { HomeWorking } from './HomeWorking';
import { homeProjects } from './home-board-model';
import { DASHBOARD_DAYS, projectTaskRows } from './home-dashboard-model';
import { KeepPlace } from './KeepPlace';
import { PartBoundary } from './PartBoundary';
import './HomeBoard.css';

export interface HomeBoardProps {
  lanes: HomeWorkLanes;
  model: ReturnType<typeof useHomeViewModel>;
  /** What the page held last time (`HomeBoardFrame` drew its heights). */
  held: HomeCardSizes;
  onNewProject: () => void;
}

/**
 * Home under its message box, in the order a person needs it: what waits for
 * them and what is running, what finished and has not been opened, where to
 * pick up in each Project, then how the last days went.
 *
 * Loaded after the first view with its own reads. `HomeBoardFrame` draws the
 * same sections at the same heights from the first paint.
 */
export function HomeBoard({
  lanes,
  model,
  held,
  onNewProject,
}: HomeBoardProps) {
  const { apiBase, projects, workFacts } = model;
  const {
    needs,
    answered: needsAnswered,
    incomplete,
  } = useNeeds({
    lanes,
    workFacts,
    projects,
  });
  // The reads Home already holds, by the same keys: no request of their own.
  const tasks = listRead(useTasksQuery());
  const sessions = listRead(useOrchestrationSessionsQuery());
  const taskRows = useMemo(
    () => projectTaskRows(tasks.data ?? [], sessions.data ?? [], projects),
    [tasks.data, sessions.data, projects],
  );
  const finished = finishedChats(lanes, workFacts);
  const rows = homeProjects({
    projects,
    known: !model.projectsPending && !model.projectsFailed,
    lanes,
    tasks: taskRows,
    canContinue: (item) => canContinue(item, workFacts?.get(item.id)),
  });
  const answered = needsAnswered && !model.tasksPending;
  const lines = needRows({ needs, lanes, workFacts });
  const waiting = lines.length;
  const working = lanes.running.length;
  const loose = rows.length - projects.length;
  const done = finished.length;
  const { unreadPending } = model;
  useEffect(() => {
    if (answered)
      writeCardSizes(apiBase, {
        needs: waiting,
        working,
        projects: projects.length,
        loose,
      });
  }, [apiBase, answered, waiting, working, projects.length, loose]);
  useEffect(() => {
    if (!unreadPending) writeCardSizes(apiBase, { finished: done });
  }, [apiBase, unreadPending, done]);
  const [full, setFull] = useState('');
  // The rows the list has room for until every read has answered.
  const expected = answered ? 0 : Math.max(waiting, held.needs);
  const sizes = [
    Math.max(waiting, expected),
    lanes.running.length,
    done,
    rows.length,
    full,
  ].join('|');
  return (
    <KeepPlace within=".home-view" sizes={sizes}>
      <div className="home-board" data-finished={done > 0 || undefined}>
        <PartBoundary name="needs" title="Needs you">
          <HomeNeeds
            needs={lines}
            waiting={needs.length}
            expected={expected}
            lanes={lanes}
            model={model}
            incomplete={incomplete}
            answered={answered}
          />
        </PartBoundary>
        <PartBoundary name="working" title="Working now">
          <HomeWorking lanes={lanes} model={model} />
        </PartBoundary>
        {done > 0 && (
          <PartBoundary name="finished" title="Finished">
            <HomeFinished chats={finished} lanes={lanes} model={model} />
          </PartBoundary>
        )}
        <PartBoundary name="projects" title="Your projects">
          <HomeProjects
            rows={rows}
            tasks={tasks}
            model={model}
            now={lanes.now}
            onNewProject={onNewProject}
          />
        </PartBoundary>
        <PartBoundary
          key={apiBase}
          name="stats"
          title={`The last ${DASHBOARD_DAYS} days`}
        >
          <HomeStats
            apiBase={apiBase}
            fullCharts={held.charts}
            onFull={setFull}
          />
        </PartBoundary>
      </div>
    </KeepPlace>
  );
}
