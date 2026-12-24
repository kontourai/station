import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useState } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { explainSessionFailure } from '../../utils/attention';
import { InboxUpdateRows } from '../notifications/InboxUpdateRows';
import type {
  InboxUpdate,
  useInboxUpdateCompletion,
} from '../notifications/inbox-updates';
import type { RowMenuItem } from '../notifications/RowMenu';
import { snoozeMenuItems, type useInboxSnooze } from '../notifications/snooze';
import { NeedGroup } from './NeedGroup';
import { NeedRow } from './NeedRow';
import {
  attentionNeeds,
  automationNeeds,
  type Need,
  taskNeedRows,
} from './needs-model';
import { groupTrouble } from './trouble-groups';
import { UndoneRow } from './UndoneRow';
import { useOpenNeed } from './useOpenNeed';

const NOBODY = new Set<string>();

/**
 * Whether one line and one button say it all. An entry with a step of its own
 * (sign in, choose a provider, send again, check again) keeps that step in
 * reach, in today's row.
 */
function fitsOneRow(row: InboxUpdate): boolean {
  if (row.kind !== 'attention') return false;
  switch (row.item.kind) {
    case 'needs_input':
    case 'follow-up-due':
    case 'task-waiting':
      return true;
    // Its text says all there is, where it has nowhere to lead.
    case 'notice':
      return row.item.openHref !== undefined;
    case 'session-failed': {
      const { recovery, signInEngine } = explainSessionFailure(row.item);
      return !recovery && !signInEngine;
    }
    default:
      return false;
  }
}

/** What failed or stopped, below the requests that wait for an answer. */
export function TroubleEntries({
  rows,
  jobs,
  now,
  inbox,
  completion,
  snooze,
  projectNames,
  selected,
  onSelect,
  onOpen,
  inlineUndo = false,
}: {
  rows: readonly InboxUpdate[];
  jobs: readonly SchedulerJob[];
  now: number;
  inbox: AttentionInboxController;
  completion: ReturnType<typeof useInboxUpdateCompletion>;
  snooze: ReturnType<typeof useInboxSnooze>;
  projectNames: ReadonlyMap<string, string>;
  /** The entry shown beside the list, by its key on the page. */
  selected?: string;
  /** Absent where the page has no room beside the list. */
  onSelect?: (key: string) => void;
  /** Told when a row leads away, so a panel can close behind it. */
  onOpen?: () => void;
  /** Offers Undo in the row's place, where a pop-up would be covered. */
  inlineUndo?: boolean;
}) {
  const leaveTo = useOpenNeed(() => {});
  const openNeed = (need: Need) => {
    leaveTo(need);
    onOpen?.();
  };
  const [open, setOpen] = useState<string>();
  const menuFor = (row: InboxUpdate): RowMenuItem[] => [
    ...(completion.eligible(row)
      ? [
          {
            id: 'dismiss',
            label: 'Mark done',
            onSelect: () => completion.offer([row]),
          },
        ]
      : []),
    ...(snooze.enabled && row.kind === 'attention'
      ? snoozeMenuItems(
          (until) => snooze.attention(row.item, until),
          snooze.pending,
        )
      : []),
  ];
  const needOf = (item: AttentionItem): Need | undefined =>
    attentionNeeds([item], NOBODY, projectNames, now)[0];
  const single = (row: InboxUpdate) => {
    const phase = inlineUndo ? completion.phase(row) : undefined;
    if (phase)
      return (
        <UndoneRow
          key={`${row.kind}:${row.id}`}
          of="need-row"
          phase={phase}
          undoKeys={[completion.key(row)]}
        />
      );
    const need =
      row.kind === 'attention' && fitsOneRow(row)
        ? needOf(row.item)
        : undefined;
    return need ? (
      <NeedRow
        key={need.key}
        need={need}
        now={now}
        onOpen={openNeed}
        menuItems={menuFor(row)}
        selected={selected === `${row.kind}:${row.id}`}
        onSelect={onSelect && (() => onSelect(`${row.kind}:${row.id}`))}
      />
    ) : (
      <li key={`${row.kind}:${row.id}`} className="needs-list__own-step">
        <InboxUpdateRows
          rows={[row]}
          inbox={inbox}
          completion={completion}
          onOpen={onOpen}
        />
      </li>
    );
  };
  const isTask = (row: InboxUpdate) =>
    row.kind === 'attention' && row.item.kind === 'task-waiting';
  const taskRow = (need: Need) => {
    const row = rows.find(
      (candidate) => `attention:${candidate.id}` === need.key,
    );
    return {
      menuItems: row ? menuFor(row) : [],
      selected: selected === need.key,
      onSelect: onSelect && (() => onSelect(need.key)),
    };
  };
  const tasks = taskNeedRows(
    attentionNeeds(
      rows.flatMap((row) =>
        row.kind === 'attention' && isTask(row) ? [row.item] : [],
      ),
      NOBODY,
      projectNames,
      now,
    ),
    now,
  );
  return (
    <ul className="needs-list">
      {automationNeeds(jobs, now).map((need) => (
        <NeedRow
          key={need.key}
          need={need}
          now={now}
          onOpen={openNeed}
          selected={selected === need.key}
          onSelect={onSelect && (() => onSelect(need.key))}
        />
      ))}
      {groupTrouble(rows.filter((row) => !isTask(row))).map((group) => {
        if (group.kind === 'one') return single(group.row);
        // Marked done together, so they come back together.
        const phases = group.rows.map(completion.phase);
        if (phases.every((phase) => phase !== undefined))
          return (
            <UndoneRow
              key={group.key}
              of="need-row"
              phase={phases.find((phase) => phase !== 'done') ?? 'done'}
              undoKeys={group.rows.map(completion.key)}
            />
          );
        const expanded = open === group.key;
        const eligible = group.rows.filter(completion.eligible);
        return (
          <li key={group.key}>
            <ul>
              <NeedRow
                need={{
                  key: group.key,
                  kind: 'failed',
                  interrupted: true,
                  title: `${group.rows.length} chats were interrupted when Station restarted`,
                  place: 'Nothing you wrote is lost',
                  at: Date.parse(group.rows[0]?.item.updatedAt ?? ''),
                  action: expanded ? 'Hide' : 'Show',
                  target: { automation: '' },
                }}
                now={now}
                expanded={expanded}
                onOpen={() => setOpen(expanded ? undefined : group.key)}
                menuItems={
                  eligible.length > 0
                    ? [
                        {
                          id: 'dismiss',
                          label: 'Mark all done',
                          onSelect: () => completion.offer(eligible, true),
                        },
                      ]
                    : []
                }
              />
              {expanded && group.rows.map(single)}
            </ul>
          </li>
        );
      })}
      {tasks.map((need) =>
        'group' in need.target ? (
          <NeedGroup
            key={need.key}
            need={need}
            now={now}
            onOpen={openNeed}
            members={need.target.group}
            propsOf={taskRow}
          />
        ) : (
          <NeedRow
            key={need.key}
            need={need}
            now={now}
            onOpen={openNeed}
            {...taskRow(need)}
          />
        ),
      )}
    </ul>
  );
}
