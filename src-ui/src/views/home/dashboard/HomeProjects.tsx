import type { useTasksQuery } from '@kontourai/station-sdk';
import { useApiQuery } from '@kontourai/station-sdk';
import { fetchUsageRollup } from '@kontourai/station-sdk/usage-rollup-query';
import { useRef } from 'react';
import { Button } from '../../../components/Button';
import { InlineLink } from '../../../components/InlineLink';
import {
  ArrowDownGlyph,
  PlusGlyph,
  WarningGlyph,
} from '../../../components/icons/Glyph';
import { ProjectIcon } from '../../../components/icons/ProjectIcon';
import { WorkDraft } from '../../../components/needs/WorkDraft';
import { WorkEntry } from '../../../components/needs/WorkEntry';
import { HeldReadNote, SkeletonBlock } from '../../../components/state';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { useOwnFailure } from '../../../hooks/useOwnFailure';
import { useProjectAccents } from '../../../hooks/useProjectAccents';
import { relativeTime } from '../../../utils/relativeTime';
import {
  HOME_LIST_ROWS,
  HOME_PROJECT_ROWS,
  roomFor,
  rowsShown,
} from '../home-card-sizes';
import type { HomeBoardProps } from './HomeBoard';
import { HomeHeading, HomeRest, HomeRows } from './HomeListCard';
import { CardNotice, USAGE_READ } from './HomeStats';
import type { HomeProject } from './home-board-model';
import { DASHBOARD_DAYS } from './home-dashboard-model';
import { useBarDays } from './useBarDays';
import { useOwnReadFailure } from './useOwnReadFailure';
import { useShortLabel } from './useShortLabel';
import type { Fit } from './useStanding';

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

/** Without a number: chats of no Project have a row here too. */
const showAll = () => 'Show all';

/** Where to pick up: each Project's days, open Tasks and last work. */
export function HomeProjects({
  rows,
  room,
  expected,
  fit,
  opened,
  onToggle,
  tasks,
  model,
  now,
  onNewProject,
}: Pick<HomeBoardProps, 'model' | 'onNewProject'> & {
  rows: readonly HomeProject[];
  /** Rows it has room for. */
  room: number;
  /** Rows to draw a place for until the Projects have answered. */
  expected: number;
  /** What fits in the room the list had when it could first be read. */
  fit: Fit;
  opened: boolean;
  onToggle: () => void;
  tasks: ReturnType<typeof useTasksQuery>;
  now: number;
}) {
  const accents = useProjectAccents();
  const icons = new Map(
    model.projects.map((project) => [project.slug, project]),
  );
  const slugs = rows
    .slice(0, rowsShown(rows.length, HOME_LIST_ROWS))
    .flatMap(({ slug }) => (slug ? [slug] : []));
  const turns = useProjectTurns(slugs);
  /** Its chats can be gone while the days still show their turns. */
  const worked = (slug = '') =>
    [...(turns.data?.get(slug)?.values() ?? [])].some((count) => count > 0);
  const part = useRef<HTMLElement>(null);
  const short = useShortLabel(part, `${model.projects.length > 0} ${fit.rest}`);
  const card = useRef<HTMLDivElement>(null);
  const daysOf = useBarDays(card, rows.map(({ slug }) => slug).join());
  const tasksFailure = useOwnReadFailure(tasks, { held: true });
  const turnsFailed = useOwnFailure(turns.isError);
  useKeepTrying(tasksFailure?.retryable === true, () => void tasks.refetch());
  useKeepTrying(turnsFailed, () => void turns.refetch());
  useKeepTrying(model.projectsFailed, model.retryProjects);
  return (
    <section
      ref={part}
      className="home-board__projects"
      aria-labelledby="home-projects-heading"
    >
      <HomeHeading
        id="home-projects-heading"
        title="Your projects"
        notice={
          model.projectsFailed ? (
            <CardNotice text="Couldn't load projects" inRows />
          ) : tasksFailure ? (
            tasks.data ? (
              <HeldReadNote since={tasks.dataUpdatedAt} failed />
            ) : (
              <CardNotice text="Couldn't load Tasks" inRows />
            )
          ) : turnsFailed ? (
            <CardNotice text="Couldn't load activity" inRows />
          ) : (
            <p>Pick up where you left off</p>
          )
        }
      >
        <HomeRest fit={fit} opened={opened} onToggle={onToggle} all={showAll} />
        {model.projects.length > 0 && (
          <InlineLink to="/tasks" className="home-board__link">
            All Tasks
          </InlineLink>
        )}
        {model.projects.length > 0 && (
          <Button
            variant="ghost"
            tone="link"
            className="home-board__link"
            data-return-key="home-new-project"
            data-short={short || undefined}
            onClick={onNewProject}
          >
            <span data-may-shorten>New project</span>
            {short && <PlusGlyph />}
          </Button>
        )}
      </HomeHeading>
      <div
        className="home-board__room"
        data-list="projects"
        data-none={
          (model.projects.length === 0 && rows.length > 0) || undefined
        }
        style={roomFor(room, HOME_PROJECT_ROWS)}
      >
        <div
          ref={card}
          className="home-board__card home-projects"
          data-pending={expected > rows.length || undefined}
        >
          {model.projects.length > 0 && (
            <div className="home-projects__names" aria-hidden="true">
              {COLUMNS.map((name) => (
                <span key={name}>{name}</span>
              ))}
            </div>
          )}
          {model.projects.length > 0 ? null : model.projectsPending &&
            !model.projectsFailed ? (
            <SkeletonBlock count={1} label="Loading your projects" />
          ) : (
            <div className="home-board__calm">
              {model.projectsFailed ? 'Projects not loaded' : 'No projects yet'}
              {!model.projectsFailed && (
                <Button size="sm" onClick={onNewProject}>
                  New project
                </Button>
              )}
            </div>
          )}
          <HomeRows rows={rows} fit={fit} all={showAll}>
            {(row) => (
              <li key={row.slug ?? ''} className="home-projects__row">
                <div className="home-projects__name">
                  {row.slug ? (
                    <InlineLink
                      to={`/projects/${encodeURIComponent(row.slug)}`}
                    >
                      <span className="home-projects__icon">
                        <ProjectIcon
                          project={icons.get(row.slug) ?? { name: row.name }}
                          size={24}
                          accent={accents.get(row.slug)}
                          fallback="initials"
                        />
                      </span>
                      <span
                        className="home-projects__title"
                        data-project-name={row.slug}
                      >
                        {row.name}
                      </span>
                    </InlineLink>
                  ) : (
                    <span>
                      <span className="home-projects__icon" />
                      <span className="home-projects__title">{row.name}</span>
                    </span>
                  )}
                </div>
                {row.slug ? (
                  turnsFailed && !turns.data ? (
                    <span className="home-projects__days">
                      Activity not loaded
                    </span>
                  ) : (
                    <Turns
                      byDay={turns.data?.get(row.slug)}
                      now={now}
                      count={daysOf(row.slug)}
                    />
                  )
                ) : (
                  <span className="home-projects__days" />
                )}
                <OpenTasks
                  row={row}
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
                      <span>{row.last.title}</span>
                      <WorkDraft item={row.last} />{' '}
                      {row.last.updatedAt > 0 && (
                        <span className="need-row__time">
                          {relativeTime(row.last.updatedAt, now)}
                        </span>
                      )}
                    </span>
                    <span className="home-projects__go">
                      Continue
                      <ArrowDownGlyph aria-hidden="true" />
                    </span>
                  </WorkEntry>
                ) : (
                  <span className="home-projects__none">
                    {row.at === undefined && turns.data && !worked(row.slug)
                      ? 'Nothing yet'
                      : 'Nothing to continue'}
                  </span>
                )}
              </li>
            )}
          </HomeRows>
        </div>
      </div>
    </section>
  );
}

/** A bar for each day; said in one sentence for a screen reader. */
function Turns({
  byDay,
  now,
  count,
}: {
  byDay?: ReadonlyMap<string, number>;
  now: number;
  /** The newest days there is room for. */
  count: number;
}) {
  if (count === 0) return <div className="home-projects__days" data-days={0} />;
  const days = lastDays(now)
    .slice(-count)
    .map((day) => [day, byDay?.get(day) ?? 0] as const);
  const peak = Math.max(1, ...days.map(([, turns]) => turns));
  const total = days.reduce((sum, [, turns]) => sum + turns, 0);
  return (
    <div className="home-projects__days" data-days={count}>
      {byDay && (
        <span className="sr-only">
          {total.toLocaleString()} {total === 1 ? 'turn' : 'turns'} in the last{' '}
          {count} days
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

/** The column's title says what is open; a phone has no such title. */
function OpenCount({ open, waiting }: { open: number; waiting: number }) {
  const count = open.toLocaleString();
  return (
    <>
      <span data-titled>{open ? `${count} open` : 'None open'}</span>
      <span data-untitled>
        {open
          ? `${count} ${open === 1 ? 'Task' : 'Tasks'} open`
          : 'No Tasks open'}
      </span>
      {waiting > 0 && (
        <>
          {' · '}
          <span className="home-projects__waiting">
            <WarningGlyph />
            {waiting.toLocaleString()} waiting
          </span>
        </>
      )}
    </>
  );
}

function OpenTasks({
  row,
  read,
  failed,
}: {
  row: HomeProject;
  read: boolean;
  failed: boolean;
}) {
  if (!row.slug) return <span className="home-projects__tasks" />;
  const open = row.tasks?.open ?? 0;
  return (
    <div className="home-projects__tasks">
      <InlineLink
        to={`/projects/${encodeURIComponent(row.slug)}/layouts/tasks`}
      >
        {!read ? (
          failed ? (
            'Tasks not loaded'
          ) : (
            'Tasks'
          )
        ) : (
          <OpenCount open={open} waiting={row.tasks?.waiting ?? 0} />
        )}
      </InlineLink>
    </div>
  );
}
