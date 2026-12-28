import {
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { waitsElsewhere } from '../../../components/needs/needs-model';
import { useNeeds } from '../../../components/needs/useNeeds';
import { useOwnFailure } from '../../../hooks/useOwnFailure';
import { listRead } from '../../../lib/list-read';
import { canContinue } from '../can-continue';
import { finishedChats, finishedRoom } from '../finished-chats';
import {
  finishedLimit,
  HOME_NEEDS_ROWS,
  HOME_PROJECT_ROWS,
  HOME_WORKING_ROWS,
  type HomeCardSizes,
  needsBeside,
  rowsShown,
  writeCardSizes,
} from '../home-card-sizes';
import { hasOwnChat } from '../own-chat';
import type { HomeRooms } from '../useHomeRooms';
import type { useHomeViewModel } from '../useHomeViewModel';
import type { HomeWorkLanes } from '../useHomeWorkLanes';
import { HomeFinished } from './HomeFinished';
import { HomeElsewhere, HomeNeeds } from './HomeNeeds';
import { HomeProjects } from './HomeProjects';
import { HomeStats } from './HomeStats';
import { HomeWorking } from './HomeWorking';
import { homeProjects } from './home-board-model';
import { DASHBOARD_DAYS, projectTaskRows } from './home-dashboard-model';
import { KeepPlace } from './KeepPlace';
import { PartBoundary } from './PartBoundary';
import { useOwnReadFailure } from './useOwnReadFailure';
import { fitIn, useBoardLayout, useStanding } from './useStanding';
import './HomeBoard.css';

export interface HomeBoardProps {
  lanes: HomeWorkLanes;
  model: ReturnType<typeof useHomeViewModel>;
  /** What the page held last time (`HomeBoardFrame` drew its heights). */
  held: HomeCardSizes;
  /** The room each part has for as long as this look lasts. */
  standing: HomeRooms;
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
  standing,
  onNewProject,
}: HomeBoardProps) {
  const { apiBase, projects, workFacts } = model;
  const {
    needs,
    count,
    answered: needsAnswered,
    incomplete: missed,
    stoppedBySignIn,
    asked,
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
  const chatsMissing =
    sessionsFailure?.retryable === true || inventoryFailure?.retryable === true;
  const taskRows = useMemo(
    () => projectTaskRows(tasks.data ?? [], sessions.data, asked, projects),
    [tasks.data, sessions.data, asked, projects],
  );
  const finished = finishedChats(lanes, workFacts, stoppedBySignIn);
  const latest = homeProjects({
    projects,
    known: !model.projectsPending,
    lanes,
    tasks: taskRows,
    canContinue: (item) => canContinue(item, workFacts?.get(item.id)),
  });
  const { sessionsPending, projectsPending, unreadPending } = model;
  const answered =
    needsAnswered &&
    (!missed || incomplete) &&
    (!sessionsPending || sessionsFailure !== null);
  const waiting = needs.length;
  const elsewhere = waitsElsewhere(lanes.needsYou);
  const working = lanes.running.length;
  const loose = latest.length - projects.length;
  const done = finished.length;
  // Each is kept from an answer only: a read that failed says nothing about
  // how many there are, and the next start needs the room of the last answer.
  const sizesKnown = answered && !incomplete;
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
    if (!unreadPending)
      writeCardSizes(apiBase, { finished: done, seenAt: Date.now() });
  }, [apiBase, unreadPending, done]);
  // From then on this device keeps no room for a first job in the message box.
  const ownChat = hasOwnChat(model.workItems, inventory.data, workFacts);
  useEffect(() => {
    if (ownChat) writeCardSizes(apiBase, { chats: 1 });
  }, [apiBase, ownChat]);
  const elsewhereKnown = model.remoteRead?.answered;
  useEffect(() => {
    if (elsewhereKnown)
      writeCardSizes(apiBase, { elsewhere: elsewhere.length });
  }, [apiBase, elsewhereKnown, elsewhere.length]);
  const [full, setFull] = useState('');
  // The rows the list has room for until every read has answered.
  // A bell that could not be read says nothing about how many there are.
  const expected = sizesKnown ? 0 : Math.max(waiting, held.needs);
  const expectedWorking = sessionsPending ? held.working : 0;
  const expectedFinished = unreadPending
    ? finishedRoom(held, lanes, workFacts, stoppedBySignIn)
    : 0;
  // The chats of no Project have a row once the chats are known.
  const expectedProjects = projectsPending
    ? held.projects + held.loose
    : sessionsPending
      ? projects.length + held.loose
      : 0;
  const live = {
    needs: Math.max(waiting, expected),
    elsewhere: Math.max(elsewhere.length, elsewhereKnown ? 0 : held.elsewhere),
    working: Math.max(working, expectedWorking),
    finished: Math.max(done, expectedFinished),
    projects: projectsPending
      ? held.projects > 0
        ? expectedProjects
        : undefined
      : Math.max(latest.length, expectedProjects),
  };
  const settled =
    answered &&
    (!projectsPending || model.projectsFailed) &&
    (!unreadPending || sessionsFailure !== null || inventoryFailure !== null);
  const { settle } = standing;
  const drawn = standing.rooms !== undefined;
  const latestRooms = useRef(live);
  useLayoutEffect(() => {
    latestRooms.current = live;
    if (settled && !drawn) settle(live);
  });
  useEffect(() => {
    // Coming back to the window is a new look at everything.
    const look = () => {
      if (document.visibilityState === 'visible')
        settle(latestRooms.current, true);
    };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [settle]);
  const stands = useStanding(
    standing.look,
    drawn && !projectsPending
      ? latest.map(({ slug }) => slug ?? '')
      : undefined,
  );
  const board = useRef<HTMLDivElement>(null);
  const at = useBoardLayout(board);
  const rooms = standing.rooms ?? live;
  const finishedRows = finishedLimit(rooms);
  const order = stands.order ?? [];
  const placeOf = (slug: string | undefined) => {
    const at = order.indexOf(slug ?? '');
    return at < 0 ? (slug ? order.length : order.length + 1) : at;
  };
  const rows = [...latest].sort((a, b) => placeOf(a.slug) - placeOf(b.slug));
  const limited = {
    needs: fitIn(
      waiting,
      standing.rooms &&
        (at === 'wide'
          ? Math.max(standing.rooms.needs, needsBeside(standing.rooms))
          : standing.rooms.needs),
      stands.opened('needs'),
      HOME_NEEDS_ROWS[at],
    ),
    working: fitIn(
      working,
      standing.rooms?.working,
      stands.opened('working'),
      HOME_WORKING_ROWS[at],
    ),
    projects: fitIn(
      rows.length,
      standing.rooms?.projects,
      stands.opened('projects'),
      HOME_PROJECT_ROWS[at],
    ),
  };
  const sizes = [
    standing.look,
    limited.needs.limit,
    limited.working.limit,
    limited.projects.limit,
    full,
  ].join('|');
  return (
    <KeepPlace within=".home-view" sizes={sizes}>
      <div
        ref={board}
        className="home-board"
        data-wait={rooms.projects === undefined ? 'figures' : undefined}
      >
        <PartBoundary name="needs" title="Needs you">
          <HomeNeeds
            needs={needs}
            count={count}
            elsewhere={elsewhere}
            elsewhereRoom={rooms.elsewhere}
            room={rooms.needs}
            expected={expected}
            fit={limited.needs}
            opened={stands.opened('needs')}
            onToggle={() => stands.toggle('needs')}
            lanes={lanes}
            model={model}
            incomplete={incomplete}
            missing={chatsMissing}
            answered={answered}
          />
        </PartBoundary>
        <PartBoundary name="working" title="Working now">
          <HomeWorking
            lanes={lanes}
            model={model}
            expected={expectedWorking}
            room={rooms.working}
            fit={limited.working}
            opened={stands.opened('working')}
            onToggle={() => stands.toggle('working')}
            failed={sessionsFailure !== null}
          />
        </PartBoundary>
        <PartBoundary name="finished" title="Finished">
          <HomeFinished
            chats={finished}
            lanes={lanes}
            model={model}
            expected={expectedFinished}
            room={rooms.finished}
            limit={finishedRows}
            shown={
              rooms.finished === 0 && at === 'narrow'
                ? 0
                : rowsShown(Math.max(rooms.finished, 1), finishedRows[at])
            }
            failed={sessionsFailure !== null || inventoryFailure !== null}
          />
        </PartBoundary>
        <PartBoundary name="projects" title="Your projects">
          <HomeProjects
            rows={rows}
            expected={expectedProjects}
            room={rooms.projects ?? 0}
            fit={limited.projects}
            opened={stands.opened('projects')}
            onToggle={() => stands.toggle('projects')}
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
        {elsewhere.length > rooms.elsewhere && (
          <div className="home-board__late">
            <HomeElsewhere
              stations={elsewhere.slice(rooms.elsewhere)}
              more={waiting > 0}
              onOpen={model.continueWork}
            />
          </div>
        )}
      </div>
    </KeepPlace>
  );
}
