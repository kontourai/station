import { TASK_LANE_LABELS } from '@kontourai/station-contracts/task-lane';
import type { useTasksQuery } from '@kontourai/station-sdk';
import { useApiQuery } from '@kontourai/station-sdk';
import { fetchUsageRollup } from '@kontourai/station-sdk/usage-rollup-query';
import { Button } from '../../../components/Button';
import { InlineLink } from '../../../components/InlineLink';
import { ArrowDownGlyph } from '../../../components/icons/Glyph';
import { ProjectIcon } from '../../../components/icons/ProjectIcon';
import { WorkEntry } from '../../../components/needs/WorkEntry';
import {
  HeldReadNote,
  useRetainedReadFailure,
} from '../../../components/state';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { useProjectAccents } from '../../../hooks/useProjectAccents';
import { relativeTime } from '../../../utils/relativeTime';
import { HOME_LIST_ROWS } from '../home-card-sizes';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRows } from './HomeListCard';
import { CardNotice, USAGE_READ } from './HomeStats';
import type { HomeProject } from './home-board-model';
import { DASHBOARD_DAYS } from './home-dashboard-model';

const DAY_MS = 86_400_000;
const COLUMNS = [
  'Project',
  `Last ${DASHBOARD_DAYS} days`,
  'Tasks open',
  'Last worked on',
];
const lastDays = (now: number) =>
  Array.from({ length: DASHBOARD_DAYS }, (_, index) =>
    new Date(now - (DASHBOARD_DAYS - 1 - index) * DAY_MS)
      .toISOString()
      .slice(0, 10),
  );

/** Turns on each of the last days, by Project: one local read for each. */
function useProjectTurns(slugs: readonly string[]) {
  const scope = useHostRequestAuthorityScope();
  return useApiQuery(
    [
      'home-project-turns',
      scope?.apiBase ?? '',
      scope?.authorityKey ?? '',
      slugs,
    ],
    (signal) =>
      Promise.all(
        slugs.map(async (projectSlug) => {
          const { rows } = await fetchUsageRollup(
            {
              days: DASHBOARD_DAYS,
              groupBy: 'day',
              localOnly: true,
              pageSize: 1,
              projectSlug,
            },
            { requestScope: scope ?? undefined, signal },
          );
          const turns = new Map<string, number>();
          for (const { day, receiptCount } of rows)
            if (day) turns.set(day, (turns.get(day) ?? 0) + receiptCount);
          return [projectSlug, turns] as const;
        }),
      ).then((read) => new Map(read)),
    { ...USAGE_READ, enabled: Boolean(scope?.isCurrent() && slugs.length) },
  );
}

/** Where to pick up: each Project's days, open Tasks and last work. */
export function HomeProjects({
  rows,
  tasks,
  model,
  now,
  onNewProject,
}: Pick<HomeBoardProps, 'model' | 'onNewProject'> & {
  rows: readonly HomeProject[];
  tasks: ReturnType<typeof useTasksQuery>;
  now: number;
}) {
  const accents = useProjectAccents();
  const icons = new Map(
    model.projects.map((project) => [project.slug, project]),
  );
  const slugs = rows
    .slice(0, HOME_LIST_ROWS)
    .flatMap(({ slug }) => (slug ? [slug] : []));
  const turns = useProjectTurns(slugs);
  const tasksFailure = useRetainedReadFailure(tasks, { held: true });
  useKeepTrying(tasksFailure?.retryable === true, () => void tasks.refetch());
  useKeepTrying(turns.isError, () => void turns.refetch());
  const mostOpen = Math.max(1, ...rows.map((row) => row.tasks?.open ?? 0));
  return (
    <section
      className="home-board__projects"
      aria-labelledby="home-projects-heading"
    >
      <HomeHeading
        id="home-projects-heading"
        title="Your projects"
        notice={
          tasksFailure ? (
            tasks.data ? (
              <HeldReadNote since={tasks.dataUpdatedAt} failed />
            ) : (
              <CardNotice text="Couldn't load Tasks" inRows />
            )
          ) : turns.isError ? (
            <CardNotice text="Couldn't load activity" inRows />
          ) : (
            <p>Pick up where you left off</p>
          )
        }
      >
        {model.projects.length > 0 && (
          <Button
            variant="ghost"
            tone="link"
            className="home-board__link"
            data-return-key="home-new-project"
            onClick={onNewProject}
          >
            New project
          </Button>
        )}
      </HomeHeading>
      <div className="home-board__card home-projects">
        {model.projects.length > 0 && (
          <div className="home-projects__names" aria-hidden="true">
            {COLUMNS.map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>
        )}
        {model.projects.length === 0 && (
          <div className="home-board__calm">
            No projects yet
            <Button size="sm" onClick={onNewProject}>
              New project
            </Button>
          </div>
        )}
        <HomeRows rows={rows} all={(total) => `Show all ${total}`}>
          {(row) => (
            <li key={row.slug ?? ''} className="home-projects__row">
              <div className="home-projects__name">
                {row.slug ? (
                  <InlineLink to={`/projects/${encodeURIComponent(row.slug)}`}>
                    <span className="home-projects__icon">
                      <ProjectIcon
                        project={icons.get(row.slug) ?? { name: row.name }}
                        size={24}
                        accent={accents.get(row.slug)}
                        fallback="initials"
                      />
                    </span>
                    {row.name}
                  </InlineLink>
                ) : (
                  <span>
                    <span className="home-projects__icon" />
                    {row.name}
                  </span>
                )}
              </div>
              {row.slug ? (
                turns.isError && !turns.data ? (
                  <span className="home-projects__days">
                    Activity not loaded
                  </span>
                ) : (
                  <Turns byDay={turns.data?.get(row.slug)} now={now} />
                )
              ) : (
                <span className="home-projects__days" />
              )}
              <OpenTasks
                row={row}
                most={mostOpen}
                read={Boolean(tasks.data)}
                failed={Boolean(tasksFailure)}
              />
              {row.last ? (
                <WorkEntry
                  item={row.last}
                  facts={model.workFacts?.get(row.last.id)}
                  now={now}
                  className="home-projects__last"
                  onOpen={() => row.last && model.continueWork(row.last)}
                >
                  <span className="home-projects__work">
                    <span>{row.last.title}</span>{' '}
                    <span className="need-row__time">
                      {relativeTime(row.last.updatedAt, now)}
                    </span>
                  </span>
                  <span className="home-projects__go">
                    Continue
                    <ArrowDownGlyph aria-hidden="true" />
                  </span>
                </WorkEntry>
              ) : (
                <span className="home-projects__none">
                  {row.above
                    ? 'Listed above'
                    : row.at > 0
                      ? null
                      : 'Nothing yet'}
                </span>
              )}
            </li>
          )}
        </HomeRows>
      </div>
    </section>
  );
}

/** A bar for each day; said in one sentence for a screen reader. */
function Turns({
  byDay,
  now,
}: {
  byDay?: ReadonlyMap<string, number>;
  now: number;
}) {
  const days = lastDays(now).map((day) => [day, byDay?.get(day) ?? 0] as const);
  const peak = Math.max(1, ...days.map(([, turns]) => turns));
  const total = days.reduce((sum, [, turns]) => sum + turns, 0);
  return (
    <div className="home-projects__days">
      {byDay && (
        <span className="sr-only">
          {total.toLocaleString()} {total === 1 ? 'turn' : 'turns'} in the last{' '}
          {DASHBOARD_DAYS} days
        </span>
      )}
      {days.map(([day, turns]) => (
        <span
          key={day}
          aria-hidden="true"
          title={byDay && turns ? `${turns.toLocaleString()}` : undefined}
          data-none={turns === 0 || undefined}
          style={{ blockSize: `${(turns / peak) * 100}%` }}
        />
      ))}
    </div>
  );
}

function OpenTasks({
  row,
  most,
  read,
  failed,
}: {
  row: HomeProject;
  most: number;
  read: boolean;
  failed: boolean;
}) {
  if (!row.slug) return <span className="home-projects__tasks" />;
  const open = row.tasks?.open ?? 0;
  const waiting = row.tasks?.states.needs_you ?? 0;
  const width = (value: number) => ({ inlineSize: `${(value / most) * 100}%` });
  return (
    <div className="home-projects__tasks">
      {(read || !failed) && (
        <span className="home-projects__bar" aria-hidden="true">
          <span data-state="needs_you" style={width(waiting)} />
          <span style={width(open - waiting)} />
        </span>
      )}
      <InlineLink
        to={`/projects/${encodeURIComponent(row.slug)}/layouts/tasks`}
      >
        {!read
          ? failed
            ? 'Tasks not loaded'
            : 'Tasks'
          : open
            ? `${open.toLocaleString()} open`
            : 'None open'}
        {waiting > 0 && (
          <span className="sr-only">
            , {waiting} {TASK_LANE_LABELS.needs_you}
          </span>
        )}
      </InlineLink>
    </div>
  );
}
