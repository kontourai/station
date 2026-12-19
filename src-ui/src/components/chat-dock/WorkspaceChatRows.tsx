import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { isCurrentInboxItem } from '../../views/home/conversation-read-state';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { useChatRowDetails } from '../inbox-row/ChatRowDetails';
import { InboxRow } from './ChatDockInboxRows';
import type { MobileActivityGroup } from './mobile-activity-groups';

import { sideChatRelationOf } from './useSideChatRelation';

type WorkspaceChatEntry = {
  item: HomeWorkItem;
  snoozed: boolean;
  sideChatParent?: HomeWorkItem;
};

export type WorkspaceSideChatInventory = ReadonlyMap<
  string,
  Pick<ConversationListItem, 'forkProvenance'>
>;

export interface WorkspaceChatGroup {
  key: string;
  label: string;
  localProject?: string;
  rows: WorkspaceChatEntry[];
}

export function groupWorkspaceChats(
  groups: MobileActivityGroup[],
  projectNames: ReadonlyMap<string, string>,
  workFacts?: WorkFactsById,
  sideChatInventory?: WorkspaceSideChatInventory,
) {
  const byProject = new Map<string, WorkspaceChatGroup>();
  const seen = new Set<string>();
  for (const group of groups) {
    for (const root of [...group.items, ...(group.older ?? [])]) {
      for (const item of [root, ...(group.childrenById?.get(root.id) ?? [])]) {
        if (item.kind === 'task' || seen.has(item.id)) continue;
        seen.add(item.id);
        const station = workFacts?.get(item.id)?.station;
        const owner = station?.id ?? item.environmentId;
        const ownerLabel = station?.label ?? item.environmentLabel ?? owner;
        const localProject = owner ? undefined : item.projectSlug;
        const project =
          (localProject && projectNames.get(localProject)) ||
          item.projectLabel ||
          'No project';
        const key = JSON.stringify([owner, item.projectSlug]);
        let projectGroup = byProject.get(key);
        if (!projectGroup) {
          projectGroup = {
            key,
            label: ownerLabel ? `${project} · ${ownerLabel}` : project,
            localProject,
            rows: [],
          };
          byProject.set(key, projectGroup);
        }
        projectGroup.rows.push({ item, snoozed: group.id === 'snoozed' });
      }
    }
  }
  const projects = [...byProject.values()];
  if (!sideChatInventory) return projects;
  return projects.map((group) => {
    const conversationRows = new Map<string, WorkspaceChatEntry>();
    for (const row of group.rows) {
      const { conversationId, environmentId } = row.item;
      if (
        conversationId &&
        !environmentId &&
        !workFacts?.get(row.item.id)?.station
      ) {
        conversationRows.set(conversationId, row);
      }
    }
    const children = new Map<string, WorkspaceChatEntry[]>();
    const childIds = new Set<string>();
    for (const [conversationId, row] of conversationRows) {
      const relation = sideChatRelationOf(
        sideChatInventory.get(conversationId),
      );
      if (relation.state !== 'side-chat') continue;
      const parent = conversationRows.get(relation.parentId);
      if (!parent) continue;
      const siblings = children.get(parent.item.id) ?? [];
      siblings.push({ ...row, sideChatParent: parent.item });
      children.set(parent.item.id, siblings);
      childIds.add(row.item.id);
    }
    return {
      ...group,
      rows: group.rows.flatMap((row) =>
        childIds.has(row.item.id)
          ? []
          : [row, ...(children.get(row.item.id) ?? [])],
      ),
    };
  });
}

export function WorkspaceChatRow({
  item,
  snoozed,
  sideChatParent,
  now,
  workFacts,
  activeChatSessionId,
  onActivate,
  option,
  projectName,
  projectAccent,
  projectIcon,
}: {
  item: HomeWorkItem;
  snoozed: boolean;
  sideChatParent?: HomeWorkItem;
  now: number;
  workFacts?: WorkFactsById;
  activeChatSessionId?: string | null;
  onActivate: (item: HomeWorkItem) => void;
  projectName?: string;
  projectAccent?: string;
  projectIcon?: string;
  option?: NonNullable<
    React.ComponentProps<typeof InboxRow>['chatList']
  >['option'];
}) {
  const details = useChatRowDetails();
  const rowDetails = option ? undefined : details;
  const facts = workFacts?.get(item.id);
  const showProjectArtwork =
    rowDetails &&
    !item.environmentId &&
    !facts?.station &&
    facts?.hostDetails !== false &&
    item.delegationEnvironmentKind !== 'peer';
  return (
    <InboxRow
      item={item}
      isCurrent={isCurrentInboxItem(item, activeChatSessionId)}
      isSnoozed={snoozed}
      now={now}
      onActivate={onActivate}
      facts={facts}
      size={rowDetails ? 'card' : 'slim'}
      compact={!!rowDetails}
      projectName={projectName}
      projectAccent={showProjectArtwork ? projectAccent : undefined}
      projectIcon={showProjectArtwork ? projectIcon : undefined}
      rowDetails={rowDetails}
      hoverCard={false}
      chatList={{ option, sideChatParent: sideChatParent?.title }}
    />
  );
}
