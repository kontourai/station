import { isCurrentInboxItem } from '../../views/home/conversation-read-state';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { InboxRow } from './ChatDockInboxRows';
import type { MobileActivityGroup } from './mobile-activity-groups';

type WorkspaceChatEntry = { item: HomeWorkItem; snoozed: boolean };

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
  return [...byProject.values()];
}

export function WorkspaceChatRow({
  item,
  snoozed,
  now,
  workFacts,
  activeChatSessionId,
  onActivate,
  option,
}: {
  item: HomeWorkItem;
  snoozed: boolean;
  now: number;
  workFacts?: WorkFactsById;
  activeChatSessionId?: string | null;
  onActivate: (item: HomeWorkItem) => void;
  option?: NonNullable<
    React.ComponentProps<typeof InboxRow>['chatList']
  >['option'];
}) {
  return (
    <InboxRow
      item={item}
      isCurrent={isCurrentInboxItem(item, activeChatSessionId)}
      isSnoozed={snoozed}
      now={now}
      onActivate={onActivate}
      facts={workFacts?.get(item.id)}
      size="slim"
      hoverCard={false}
      chatList={{ option }}
    />
  );
}
