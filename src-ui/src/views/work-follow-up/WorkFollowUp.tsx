import type {
  WorkGrouping,
  WorkItem,
} from '@kontourai/station-contracts/work-follow-up';
import {
  useStartTaskFromWorkItemMutation,
  useWorkItemsQuery,
} from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { GraphToggle } from '../../components/ConnectionGraph';
import { SplitPaneCompanion } from '../../components/SplitPaneLayout';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { toastStore } from '../../contexts/ToastContext';
import { errorText } from '../../utils/errorText';
import { useWorkMap } from './useWorkFollowUp';
import { Tracker, WorkDetail } from './WorkDetail';
import { WorkPreferences } from './WorkEditor';
import type { WorkScope } from './WorkFollowUpEntry';
import {
  buildWorkGroups,
  groupings,
  labels,
  pullLabel,
  subtaskProgress,
  type WorkRow,
  type WorkView,
} from './work-follow-up-model';
import './WorkFollowUp.css';

const views: Record<WorkView, string> = {
  all: 'All work',
  attention: labels.attention,
  watching: labels.watching,
  pulls: 'Pull requests',
  done: labels.done,
};
const tones = {
  attention: 'caution',
  working: 'active',
  watching: 'active',
  done: 'positive',
} as const;
function initialGroup(key: string | null, fallback: WorkGrouping) {
  try {
    const saved = key && localStorage.getItem(key);
    if (saved && Object.hasOwn(groupings, saved)) return saved as WorkGrouping;
  } catch {
    /* Device storage is optional. */
  }
  return fallback;
}
export default function WorkFollowUp({ slug, task }: WorkScope) {
  const id = useId();
  const scope = useHostRequestAuthorityScope();
  const { namespace } = useAuthorityPersistence();
  const preference =
    namespace && !task
      ? `station.work-group.${JSON.stringify([namespace, slug ?? null])}`
      : null;
  const [group, setGroup] = useState(() =>
    task ? 'task' : initialGroup(preference, slug ? 'task' : 'status'),
  );
  const [view, setView] = useState<WorkView>(
    slug || task ? 'all' : 'attention',
  );
  const [query, search] = useState('');
  const [limit, more] = useState(40);
  const [graph, setGraph] = useState(false);
  const [selected, choose] = useState<string>();

  const [notice, setNotice] = useState('');
  const back = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const source = useRef<HTMLButtonElement | null>(null);
  const map = useWorkMap();
  const board =
    !!slug && group === 'tracker' && view === 'all' && !!map.data && !map.error;
  const issues = useWorkItemsQuery(slug, {
    enabled: board,
    refetchInterval: 0,
  });
  const start = useStartTaskFromWorkItemMutation();
  const { navigate } = useNavigation();
  const now = Date.parse(map.data?.asOf ?? '');
  const items = useMemo(
    () => map.data?.items.filter((i) => !slug || i.project === slug) ?? [],
    [map.data, slug],
  );
  const groups = useMemo(() => {
    const external =
      board && !issues.error
        ? (issues.data?.providers
            .filter((p) => p.available && p.identity.kind !== 'local')
            .flatMap((p) => p.items) ?? [])
        : [];
    return buildWorkGroups(items, external, group, view, query, now);
  }, [items, board, issues.data, issues.error, group, view, query, now]);
  const anchor =
    task &&
    items.find(
      (i) =>
        i.task?.taskId === task.taskId &&
        i.task.taskCreatedAt === task.taskCreatedAt,
    );
  const key = selected ?? anchor?.key;
  const row = useMemo(() => {
    if (!key) return;
    for (const group of groups) {
      const found = group.rows.find((r) => r.key === key);
      if (found) return found;
    }
  }, [key, groups]);
  const reset = () => {
    choose('');
    more(40);
    list.current?.scrollTo(0, 0);
  };
  const pivot = (next: WorkGrouping, q: string) => {
    reset();
    setView('all');
    setGroup(next);
    search(q);
  };
  const pendingFocus = useRef<'list' | 'detail' | null>(null);
  useLayoutEffect(() => {
    if (pendingFocus.current === 'detail' && row) {
      back.current?.focus({ preventScroll: true });
      back.current?.closest('.work-reader')?.scrollTo(0, 0);
    } else if (pendingFocus.current === 'list' && !row) {
      (source.current?.isConnected ? source.current : list.current)?.focus();
    }
    pendingFocus.current = null;
  }, [row]);
  function select(key: string) {
    pendingFocus.current = 'detail';
    choose(key);
  }
  function jump(i: WorkItem) {
    pivot('task', '');
    select(i.key);
  }
  function returnToList() {
    pendingFocus.current = 'list';
    choose('');
  }
  async function launch(workItemRef: string) {
    if (!slug || !scope?.isCurrent() || start.isPending) return;
    setNotice('');
    try {
      const result = await start.mutateAsync({ projectId: slug, workItemRef });
      if (!scope.isCurrent()) return;
      if ('elsewhere' in result && result.elsewhere) {
        setNotice('Another project already has an open Task for this item.');
        return;
      }
      if (!result.existing && !result.briefSaved) {
        toastStore.upsert({
          tone: 'warning',
          duration: 12_000,
          message:
            'Task created. Open the linked issue to read the description and comments that couldn’t be copied.',
        });
      }
      void map.refetch();
      navigate(`/tasks/${encodeURIComponent(result.task.id)}`, {
        taskView: 'conversation',
      });
    } catch (error) {
      setNotice(errorText(error));
    }
  }
  if (map.error)
    return (
      <ErrorState
        variant="compact"
        title="Work map unavailable"
        description={errorText(map.error)}
        action={<Button onClick={() => void map.refetch()}>Retry</Button>}
      />
    );
  if (!map.data) return <SkeletonList count={3} label="Loading work map" />;
  let remaining = limit;
  const rows = (r: WorkRow) => {
    const { item, signal, pull } = r;
    return (
      <li key={r.key} data-subtask={!!item.task?.parent}>
        <Button
          className="work-row"
          aria-current={row?.key === r.key ? 'true' : undefined}
          onClick={(event) => {
            source.current = event.currentTarget;
            select(r.key);
          }}
        >
          <span>
            <strong>{pull ? pullLabel(pull) : r.title}</strong>
            <small>
              {[
                pull
                  ? pull.snapshot?.title
                  : item.task?.status.replaceAll('_', ' '),
                !slug && item.project,
                item.pulls.length > 0 && !pull && `${item.pulls.length} PR`,
                item.chats.length > 0 &&
                  `${item.chats.length} ${item.chats.length === 1 ? 'chat' : 'chats'}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </span>
          <StatusChip tone={signal.urgent ? 'negative' : tones[signal.state]}>
            {signal.reason}
          </StatusChip>
        </Button>
      </li>
    );
  };
  return (
    <section className="work-map" aria-label="Work map">
      <div className="work-actions">
        <label htmlFor={`${id}show`}>
          Show
          <Select
            id={`${id}show`}
            value={view}
            onChange={(e) => {
              reset();
              setView(e.target.value as WorkView);
            }}
          >
            {Object.entries(views).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </Select>
        </label>
        <label htmlFor={`${id}group`}>
          Group by
          <Select
            id={`${id}group`}
            value={group}
            onChange={(e) => {
              const g = e.target.value as WorkGrouping;
              setGroup(g);
              reset();
              try {
                if (preference) localStorage.setItem(preference, g);
              } catch {
                /* Keep the choice for this visit. */
              }
            }}
          >
            {Object.entries(groupings).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Find work
          <input
            type="search"
            placeholder="Title, issue, PR or agent"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              reset();
            }}
          />
        </label>
        <Button
          disabled={map.isFetching}
          onClick={() => {
            void map.refetch();
            if (board) void issues.refetch();
          }}
        >
          Refresh
        </Button>
        {anchor && <Button onClick={() => jump(anchor)}>This Task</Button>}
      </div>
      {!task && !slug && <WorkPreferences settings={map.data.settings} />}
      {board && issues.isLoading && (
        <SkeletonList count={1} label="Loading project board" />
      )}
      {board && issues.error && (
        <ErrorState
          variant="compact"
          title="Tracker unavailable. Showing Station work."
        />
      )}
      {notice && (
        <ErrorState
          variant="compact"
          title="Task unavailable"
          description={notice}
        />
      )}
      {!map.data.feedbackEnabled && items.some((i) => i.pulls.length > 0) && (
        <p>
          For PR status, enable Pull request agent feedback in Feature previews.
        </p>
      )}
      <SplitPaneCompanion
        className="work-columns"
        inspection={{ containerFit: true }}
        companion={
          row && (
            <section
              aria-label="Work details"
              className="work-reader"
              data-companion-content=""
            >
              <div className="work-actions work-back">
                <Button ref={back} onClick={returnToList}>
                  Back to list
                </Button>
                <GraphToggle expanded={graph} toggle={() => setGraph(!graph)} />
              </div>
              <WorkDetail
                graph={graph}
                key={row.key}
                row={row}
                items={items}
                now={now}
                pivot={pivot}
                select={jump}
              />
            </section>
          )
        }
      >
        <div className="work-list" tabIndex={-1} ref={list}>
          {!groups.length && (
            <Empty
              label={
                view === 'attention' && !query
                  ? 'No work needs attention'
                  : 'No matching work'
              }
              description="Choose another view or change your search."
            />
          )}
          {groups.map((g) => {
            if (remaining <= 0) {
              remaining = -1;
              return null;
            }
            const slice = g.rows.slice(0, remaining);
            remaining -= Math.max(1, g.rows.length);
            const ref = g.issue?.workItemRef;
            const children =
              group === 'task'
                ? g.rows.flatMap(({ item }) =>
                    item.task?.parent && item.key !== g.key ? [item] : [],
                  )
                : [];
            return (
              <section key={g.key}>
                <h4>
                  {g.issue?.title ?? g.label}{' '}
                  {children.length > 0 && view === 'all' && !query && (
                    <small>{subtaskProgress(children)}</small>
                  )}
                </h4>
                {ref && (
                  <div className="work-actions">
                    <Tracker value={ref} />
                    <small>{g.issue?.status}</small>
                    {!g.rows.some(
                      (r) =>
                        r.item.task?.verifiedTracker &&
                        r.item.task.status !== 'done' &&
                        r.item.task.status !== 'canceled',
                    ) && (
                      <Button
                        disabled={start.isPending}
                        onClick={() => void launch(ref)}
                      >
                        Start Task
                      </Button>
                    )}
                  </div>
                )}
                <ul className={children.length > 0 ? 'work-branch' : undefined}>
                  {slice.map(rows)}
                </ul>
              </section>
            );
          })}
          {remaining < 0 && (
            <Button onClick={() => more(limit + 40)}>Show more</Button>
          )}
        </div>
      </SplitPaneCompanion>
    </section>
  );
}
