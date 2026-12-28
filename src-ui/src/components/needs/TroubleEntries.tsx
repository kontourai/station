import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useState } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { explainSessionFailure } from '../../utils/attention';
import type { AnchoredMenuAction } from '../AnchoredMenuActions';
import { InboxUpdateRows } from '../notifications/InboxUpdateRows';
import type {
  InboxUpdate,
  useInboxUpdateCompletion,
} from '../notifications/inbox-updates';
import { snoozeMenuItems, type useInboxSnooze } from '../notifications/snooze';
import { NeedRow } from './NeedRow';
import {
  attentionNeeds,
  automationNeeds,
  type Need,
  restartNeed,
} from './needs-model';
import { groupTrouble } from './trouble-groups';
import { UndoneRow } from './UndoneRow';
import { useOpenNeed } from './useOpenNeed';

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
    case 'message-delivery':
      return true;
    // Its text says all there is, where it has nowhere to lead.
    case 'notice':
      return row.item.openHref !== undefined;
    case 'session-failed': {
      // Its engine needs a sign-in: the row names the engine and offers it.
      if (row.item.signInNeeded) return true;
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
  within = false,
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
  /** In its chat's card, which names the chat: the row says only what is up. */
  within?: boolean;
}) {
  const leaveTo = useOpenNeed(() => {});
  const openNeed = (need: Need) => {
    leaveTo(need);
    onOpen?.();
  };
  const [open, setOpen] = useState<string>();
  const menuFor = (row: InboxUpdate): AnchoredMenuAction[] => [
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
  const needOf = (item: AttentionItem): Need | undefined => {
    const [need] = attentionNeeds([item], projectNames, now);
    return need && within
      ? { ...need, title: need.what ?? need.place, place: '', what: undefined }
      : need;
  };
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
      {groupTrouble(rows).map((group) => {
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
                  ...restartNeed(
                    group.rows.flatMap((row) =>
                      row.kind === 'attention' ? [row.item] : [],
                    ),
                  ),
                  key: group.key,
                  action: expanded ? 'Hide' : 'Show',
                  target: { inbox: true },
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
    </ul>
  );
}
