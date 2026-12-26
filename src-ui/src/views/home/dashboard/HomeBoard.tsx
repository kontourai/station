import {
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';
import { needRows } from '../../../components/needs/needs-model';
import { useNeeds } from '../../../components/needs/useNeeds';
import { useOwnFailure } from '../../../hooks/useOwnFailure';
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
import { useOwnReadFailure } from './useOwnReadFailure';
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
    incomplete: missed,
  } = useNeeds({
    lanes,
    workFacts,
    projects,
  });
  // Said once it is their own fault; until then they have not answered.
  const incomplete = useOwnFailure(missed);
  // The reads Home already holds, by the same keys: no request of their own.
  const tasks = listRead(useTasksQuery());
  const sessions = listRead(useOrchestrationSessionsQuery());
  const inventory = listRead(useConversationInventoryQuery());
  // Only a read with nothing to show: then its rows are not known. One that is
  // refused has no rows for this person, so nothing waits for it.
  const sessionsFailure = useOwnReadFailure(sessions);
  const inventoryFailure = useOwnReadFailure(inventory);
  const tasksFailure = useOwnReadFailure(tasks);
  const chatsMissing =
    sessionsFailure?.retryable === true || inventoryFailure?.retryable === true;
  const taskRows = useMemo(
    () => projectTaskRows(tasks.data ?? [], sessions.data ?? [], projects),
    [tasks.data, sessions.data, projects],
  );
  const finished = finishedChats(lanes, workFacts);
  const rows = homeProjects({
    projects,
    known: !model.projectsPending,
    lanes,
    tasks: taskRows,
    canContinue: (item) => canContinue(item, workFacts?.get(item.id)),
  });
  const { sessionsPending, projectsPending, tasksPending, unreadPending } =
    model;
  const answered =
    needsAnswered &&
    (!missed || incomplete) &&
    (!sessionsPending || sessionsFailure?.retryable === false) &&
    (!tasksPending || tasksFailure?.retryable === false);
  const unchecked =
    incomplete || chatsMissing || tasksFailure?.retryable === true;
  const lines = needRows({ needs, lanes, workFacts });
  const waiting = lines.length;
  const working = lanes.running.length;
  const loose = rows.length - projects.length;
  const done = finished.length;
  // Each is kept from an answer only: a read that failed says nothing about
  // how many there are, and the next start needs the room of the last answer.
  const sizesKnown = answered && !unchecked;
  useEffect(() => {
    if (sizesKnown) writeCardSizes(apiBase, { needs: waiting });
  }, [apiBase, sizesKnown, waiting]);
  useEffect(() => {
    if (!sessionsPending) writeCardSizes(apiBase, { working });
  }, [apiBase, sessionsPending, working]);
  useEffect(() => {
    if (!projectsPending)
      writeCardSizes(apiBase, { projects: projects.length });
  }, [apiBase, projectsPending, projects.length]);
  useEffect(() => {
    if (!sessionsPending && !projectsPending)
      writeCardSizes(apiBase, { loose });
  }, [apiBase, sessionsPending, projectsPending, loose]);
  useEffect(() => {
    if (!unreadPending) writeCardSizes(apiBase, { finished: done });
  }, [apiBase, unreadPending, done]);
  const [full, setFull] = useState('');
  // The rows the list has room for until every read has answered.
  const expected = answered ? 0 : Math.max(waiting, held.needs);
  const expectedWorking = sessionsPending ? held.working : 0;
  const expectedFinished = unreadPending ? held.finished : 0;
  const expectedProjects = projectsPending ? held.projects + held.loose : 0;
  const sizes = [
    Math.max(waiting, expected),
    Math.max(working, expectedWorking),
    Math.max(done, expectedFinished),
    Math.max(rows.length, expectedProjects),
    full,
  ].join('|');
  return (
    <KeepPlace within=".home-view" sizes={sizes}>
      <div
        className="home-board"
        data-finished={done > 0 || expectedFinished > 0 || undefined}
      >
        <PartBoundary name="needs" title="Needs you">
          <HomeNeeds
            needs={lines}
            waiting={needs.length}
            expected={expected}
            lanes={lanes}
            model={model}
            incomplete={unchecked}
            missing={chatsMissing}
            answered={answered}
          />
        </PartBoundary>
        <PartBoundary name="working" title="Working now">
          <HomeWorking
            lanes={lanes}
            model={model}
            expected={expectedWorking}
            failed={sessionsFailure !== null}
          />
        </PartBoundary>
        {(done > 0 || expectedFinished > 0) && (
          <PartBoundary name="finished" title="Finished">
            <HomeFinished
              chats={finished}
              lanes={lanes}
              model={model}
              expected={expectedFinished}
              failed={sessionsFailure !== null || inventoryFailure !== null}
            />
          </PartBoundary>
        )}
        <PartBoundary name="projects" title="Your projects">
          <HomeProjects
            rows={rows}
            expected={expectedProjects}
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
