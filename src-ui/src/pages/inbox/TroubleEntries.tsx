import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useState } from 'react';
import { NeedRow } from '../../components/needs/NeedRow';
import {
  attentionNeeds,
  automationNeeds,
  type Need,
} from '../../components/needs/needs-model';
import { groupTrouble } from '../../components/needs/trouble-groups';
import { useOpenNeed } from '../../components/needs/useOpenNeed';
import { InboxUpdateRows } from '../../components/notifications/InboxUpdateRows';
import type {
  InboxUpdate,
  useInboxUpdateCompletion,
} from '../../components/notifications/inbox-updates';
import type { RowMenuItem } from '../../components/notifications/RowMenu';
import {
  snoozeMenuItems,
  type useInboxSnooze,
} from '../../components/notifications/snooze';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { explainSessionFailure } from '../../utils/attention';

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
      return true;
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
}) {
  const openNeed = useOpenNeed(() => {});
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
    attentionNeeds([item], NOBODY, projectNames)[0];
  const single = (row: InboxUpdate) => {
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
      <li key={`${row.kind}:${row.id}`} className="inbox-page__own-step">
        <InboxUpdateRows rows={[row]} inbox={inbox} completion={completion} />
      </li>
    );
  };
  return (
    <ul className="inbox-page__trouble">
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
        const expanded = open === group.key;
        const eligible = group.rows.filter(completion.eligible);
        return (
          <li key={group.key}>
            <ul>
              <NeedRow
                need={{
                  key: group.key,
                  kind: 'failed',
                  title: `${group.rows.length} chats stopped with the restart`,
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
    </ul>
  );
}
