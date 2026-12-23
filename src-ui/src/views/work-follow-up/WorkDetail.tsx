import { pullRequestFeedbackKey } from '@kontourai/station-contracts/pull-request-feedback';
import {
  pullSignal,
  type WorkCommitment,
  type WorkGrouping,
  type WorkItem,
  type WorkSource,
} from '@kontourai/station-contracts/work-follow-up';
import { useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import {
  ConnectionGraph,
  type ConnectionNode,
} from '../../components/ConnectionGraph';
import { ForgeMark, forgeForHost } from '../../components/icons/ForgeMark';
import {
  AgentGlyph,
  BranchGlyph,
  ChecklistGlyph,
  LinkGlyph,
  MessageGlyph,
  PullRequestGlyph,
} from '../../components/icons/Glyph';
import {
  TrackerBrand,
  trackerFromUrl,
} from '../../components/icons/TrackerBrand';
import { ErrorState } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useOpenPullRequestInRegion } from '../../contexts/useOpenInRegion';
import { requestTaskShaping } from '../../lib/task-shaping';
import { errorText } from '../../utils/errorText';
import { useSaveWork } from './useWorkFollowUp';
import { WorkEditor } from './WorkEditor';
import { WorkTimeline } from './WorkTimeline';
import {
  pullLabel,
  subtaskProgress,
  trackerLabel,
  trackers,
  trackerUrl,
  type WorkRow,
} from './work-follow-up-model';

export function Tracker({ value }: { value: string }) {
  const href = trackerUrl(value);
  const brand = href && trackerFromUrl(href);
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {brand && <TrackerBrand name={brand} markOnly />} {trackerLabel(value)}
    </a>
  ) : (
    <span>{value}</span>
  );
}
export function WorkDetail({
  graph,
  row,
  items,
  pivot,
  select,
  now,
}: {
  graph: boolean;
  row: WorkRow;
  items: WorkItem[];
  pivot: (group: WorkGrouping, q: string) => void;
  select: (item: WorkItem) => void;
  now: number;
}) {
  const { navigate } = useNavigation();
  const open = useOpenPullRequestInRegion();
  const save = useSaveWork();
  const [editor, edit] = useState<{
    source: WorkSource;
    record?: WorkCommitment;
  }>();
  const [failed, fail] = useState(false);
  const { item } = row;
  const { task } = item;
  const refs = trackers(item);
  const childOf = (i: WorkItem, parent: WorkItem) =>
    !!parent.task &&
    i.task?.parent?.taskId === parent.task.taskId &&
    i.task.parent.taskCreatedAt === parent.task.taskCreatedAt;
  const children = items.filter((i) => childOf(i, item));
  const parent = items.find((i) => childOf(item, i));
  const source: WorkSource = task
    ? { task: { taskId: task.taskId, taskCreatedAt: task.taskCreatedAt } }
    : { sessionId: item.chats[0]?.sessionId };
  const chat = (threadId: string, messageId?: string) => {
    // A saved answer can belong to an older session in the same conversation.
    const source = item.chats.find((c) => c.sessionId === threadId);
    openChatsStore.focus({
      sessionId: source?.id ?? threadId,
      conversationId: source?.id,
      agentSlug: source?.agent,
      projectSlug: source?.project,
      threadId,
      messageId,
    });
  };
  function review(p: WorkItem['pulls'][number]) {
    if (!open) return;
    const { host, repository, ref } = p;
    fail(
      !open(
        { host, owner: repository.owner, repository: repository.name, ref },
        item.projectId ?? null,
      ).ok,
    );
  }
  const openTask = () =>
    task &&
    navigate(`/tasks/${encodeURIComponent(task.taskId)}`, {
      taskView: 'conversation',
    });
  function connections() {
    const links: ConnectionNode[] = [];
    for (const child of children) {
      if (child.task)
        links.push({
          key: child.key,
          name: child.task.title,
          icon: <BranchGlyph />,
          detail: `Subtask · ${child.task.status.replaceAll('_', ' ')}`,
          tone: child.task.status === 'blocked' ? 'caution' : 'active',
          open: () => select(child),
        });
    }
    for (const pull of item.pulls) {
      const forge = forgeForHost(pull.host);
      const signal = pullSignal(pull, now);
      links.push({
        key: `pr:${pullRequestFeedbackKey(pull)}`,
        name: pullLabel(pull),
        icon: forge ? <ForgeMark forge={forge} /> : <PullRequestGlyph />,
        detail: `PR · ${signal.reason}`,
        tone: signal.urgent
          ? 'negative'
          : signal.state === 'done'
            ? 'positive'
            : 'active',
        open: open ? () => review(pull) : undefined,
      });
    }
    for (const ref of refs) {
      const url = trackerUrl(ref);
      const brand = url && trackerFromUrl(url);
      links.push({
        key: `ref:${ref}`,
        name: trackerLabel(ref),
        icon: brand ? <TrackerBrand name={brand} markOnly /> : <LinkGlyph />,
        detail:
          task?.verifiedTracker && task.tracker === ref
            ? 'Project board'
            : 'Reference',
        open: () => pivot('tracker', ref),
      });
    }
    for (const c of item.chats)
      links.push({
        key: `chat:${c.sessionId}`,
        name: c.title ?? 'Chat',
        detail: [c.agent, c.state].filter(Boolean).join(' · '),
        icon: <MessageGlyph />,
        open: () => chat(c.sessionId),
      });
    const agent = task?.agent;
    if (agent)
      links.push({
        key: `agent:${agent}`,
        name: agent,
        detail: 'Agent',
        icon: <AgentGlyph />,
        open: () => pivot('agent', agent),
      });
    for (const r of task?.references ?? [])
      links.push({
        key: JSON.stringify([r.kind, r.id]),
        icon: <LinkGlyph />,
        name: r.label,
        detail: 'Knowledge & evidence',
        open: () => pivot('knowledge', r.label),
      });
    return {
      source: parent?.task
        ? {
            key: parent.key,
            name: parent.task.title,
            detail: 'Parent Task',
            icon: <ChecklistGlyph />,
            open: () => select(parent),
          }
        : undefined,
      center: {
        key: item.key,
        name: task?.title ?? row.title,
        detail: task ? 'Task room' : row.signal.reason,
        icon: task ? <ChecklistGlyph /> : <MessageGlyph />,
        open: task ? openTask : undefined,
      },
      links,
    };
  }
  return (
    <div className="work-detail">
      <div>
        <small>
          {item.project} · {row.signal.reason}
        </small>
        <h3>{row.title}</h3>
      </div>
      {task && (
        <ActionRow
          primaryFirst
          overflowLabel="More Task actions"
          primary={
            <Button variant="primary" onClick={openTask}>
              Open room
            </Button>
          }
          secondary={
            <Button
              onClick={() =>
                navigate(`/tasks/${encodeURIComponent(task.taskId)}`, {
                  taskView: 'plan',
                })
              }
            >
              Plan
            </Button>
          }
          overflow={
            task.agent
              ? [
                  {
                    key: 'agent',
                    label: `View work by ${task.agent}`,
                    onSelect: () => pivot('agent', task.agent ?? ''),
                  },
                ]
              : []
          }
        />
      )}
      {graph && <ConnectionGraph label="Connected work" {...connections()} />}
      {(parent || children.length > 0) && (
        <section>
          <h4>Task breakdown</h4>
          {parent && (
            <Button onClick={() => select(parent)}>
              Parent · {parent.task?.title}
            </Button>
          )}
          {children.length > 0 && (
            <>
              <small>{subtaskProgress(children)}</small>
              <ul className="work-trail">
                {children.map((i) => (
                  <li key={i.key}>
                    <Button onClick={() => select(i)}>{i.task?.title}</Button>
                    <small>{i.task?.status.replaceAll('_', ' ')}</small>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {refs.length > 0 && (
        <section>
          <h4>Tracker items</h4>
          {refs.map((ref) => (
            <div key={ref} className="work-actions">
              <Tracker value={ref} />
              <small>
                {task?.verifiedTracker && ref === task.tracker
                  ? 'Project board'
                  : 'Reference'}
              </small>
              <Button onClick={() => pivot('tracker', ref)}>
                Related work
              </Button>
            </div>
          ))}
        </section>
      )}
      <section>
        <h4>Follow-ups</h4>
        {item.missingSource && (
          <p>
            The original source is unavailable. Your follow-up is still here.
          </p>
        )}
        {item.commitments.map((c) => {
          const v = c.history.at(-1);
          if (!v) return null;
          const { next, resume, owner, due, tracker } = v;
          const { sessionId, turnId, messageId } = c.source;
          return (
            <div className="work-note" key={c.id} data-row-menu="">
              <strong>
                {v.complete ? 'Completed · ' : ''}
                {next}
              </strong>
              <small>
                {owner} · {resume}
                {due ? ` · due ${due.slice(0, 10)} UTC` : ''}
              </small>
              <ActionRow
                primaryFirst
                overflowLabel="More follow-up actions"
                primary={
                  <Button
                    disabled={save.isPending}
                    onClick={() =>
                      save.mutate({
                        kind: 'update',
                        id: c.id,
                        revision: c.history.length,
                        fields: { next, resume, owner, due, tracker },
                        complete: !v.complete,
                      })
                    }
                  >
                    {v.complete ? 'Reopen' : 'Complete'}
                  </Button>
                }
                secondary={
                  <Button
                    disabled={save.isPending}
                    onClick={() => edit({ record: c, source: c.source })}
                  >
                    Edit
                  </Button>
                }
                overflow={
                  !item.missingSource && sessionId
                    ? [
                        {
                          key: 'source',
                          label: 'View source',
                          onSelect: () => chat(sessionId, messageId),
                        },
                        ...(!task
                          ? [
                              {
                                key: 'shape',
                                label: 'Shape a Task',
                                onSelect: () =>
                                  requestTaskShaping({
                                    projectSlug: item.project,
                                    source: {
                                      sessionId,
                                      turnId,
                                      excerpt: next,
                                    },
                                  }),
                              },
                            ]
                          : []),
                      ]
                    : []
                }
              />
            </div>
          );
        })}
        {save.error && (
          <ErrorState
            title="Couldn’t update follow-up"
            description={errorText(save.error)}
            variant="compact"
          />
        )}
        {!item.missingSource && (
          <Button onClick={() => edit({ source })}>Add follow-up</Button>
        )}
      </section>
      {item.pulls.length > 0 && (
        <section>
          <h4>Pull requests</h4>
          {failed && (
            <ErrorState
              variant="compact"
              title="Couldn’t open the review pane"
            />
          )}
          {item.pulls.map((p) => {
            const { provider, host, repository, ref, snapshot: s } = p;
            const name = pullLabel(p);
            const href = s?.url && trackerUrl(s.url);
            return (
              <div
                key={host + name}
                className="work-note"
                data-highlight={p === row.pull}
              >
                <strong>
                  {name} · {s?.title ?? host}
                </strong>
                <small>
                  {pullSignal(p, now).reason} · {p.origin}{' '}
                  {s?.head?.slice(0, 8)}
                </small>
                {s && (
                  <small>
                    {[
                      s.sourceBranch && s.targetBranch
                        ? `${s.sourceBranch} → ${s.targetBranch}`
                        : null,
                      s.checks && `CI ${s.checks}`,
                      s.reviewDecision?.replaceAll('_', ' '),
                      s.landing?.state,
                      s.observedAt &&
                        `Checked ${new Date(s.observedAt).toLocaleString()}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                )}
                <div className="work-actions">
                  {open && <Button onClick={() => review(p)}>Review PR</Button>}
                  {href && (
                    <a target="_blank" rel="noopener noreferrer" href={href}>
                      Open on forge
                    </a>
                  )}
                  {p.waits.map((w) => (
                    <Button key={w.chat + w.since} onClick={() => chat(w.chat)}>
                      Chat · Waiting for {w.until}
                    </Button>
                  ))}
                  {p.feedback && (
                    <Button onClick={() => p.feedback && chat(p.feedback.chat)}>
                      Chat · {p.feedback.state}
                    </Button>
                  )}
                  <Button
                    onClick={() =>
                      edit({
                        source: {
                          ...source,
                          pull: { provider, host, repository, ref },
                        },
                      })
                    }
                  >
                    Follow up
                  </Button>
                </div>
              </div>
            );
          })}
        </section>
      )}
      {item.chats.length > 0 && (
        <section>
          <h4>Conversations</h4>
          {item.chats.map((c) => (
            <div className="work-actions" key={c.sessionId}>
              <Button onClick={() => chat(c.sessionId)}>
                {c.title ?? 'Open chat'}
              </Button>
              <small>{c.state}</small>
              {c.agent && (
                <Button onClick={() => pivot('agent', c.agent ?? '')}>
                  {c.agent}
                </Button>
              )}
            </div>
          ))}
        </section>
      )}
      {task && task.references.length > 0 && (
        <section>
          <h4>Knowledge & evidence</h4>
          {task.references.map((r) => (
            <Button
              key={r.kind + r.id}
              onClick={() => pivot('knowledge', r.label)}
            >
              {r.label}
            </Button>
          ))}
        </section>
      )}
      <WorkTimeline item={item} />
      {editor && <WorkEditor {...editor} onClose={() => edit(undefined)} />}
    </div>
  );
}
