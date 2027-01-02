import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type AnySessionInventoryGroupPage,
  type AnySessionInventoryProjection,
  deriveSessionWorkItemGithubUrl,
  SESSION_INVENTORY_V1,
  type SessionInventoryGroupPage,
  type SessionInventoryGroupState,
  type SessionInventoryProjection,
  type SessionInventoryScope,
  type SessionInventoryV2Group,
  type SessionInventoryV2GroupId,
  type SessionInventoryV2GroupPage,
  type SessionInventoryV2Projection,
  type SessionInventoryV2Row,
  type StationSessionOutputRow,
} from '@kontourai/station-contracts/session-inventory';

export function mergeSessionInventoryGroupPages(
  projection: SessionInventoryProjection | undefined,
  pages: readonly SessionInventoryGroupPage[],
  scope: SessionInventoryScope,
): SessionInventoryProjection | undefined;
export function mergeSessionInventoryGroupPages(
  projection: SessionInventoryV2Projection | undefined,
  pages: readonly SessionInventoryV2GroupPage[],
  scope: SessionInventoryScope,
): SessionInventoryV2Projection | undefined;
export function mergeSessionInventoryGroupPages(
  projection: AnySessionInventoryProjection | undefined,
  pages: readonly AnySessionInventoryGroupPage[],
  scope: SessionInventoryScope,
): AnySessionInventoryProjection | undefined;
export function mergeSessionInventoryGroupPages(
  projection: AnySessionInventoryProjection | undefined,
  pages: readonly AnySessionInventoryGroupPage[],
  scope: SessionInventoryScope,
): AnySessionInventoryProjection | undefined {
  const json = JSON.stringify;
  const scopeKey = json(scope);
  if (!projection || scopeKey !== json(projection.scope)) return undefined;
  let current: AnySessionInventoryProjection = projection;

  const indexes = new Map<
    SessionInventoryV2GroupId,
    [SessionInventoryV2Row[], Map<string, SessionInventoryV2Row>]
  >();
  for (const page of pages) {
    if (page.version !== projection.version || scopeKey !== json(page.scope))
      return undefined;
    if (
      scope.kind === 'current-answer' &&
      (json(page.basis) !== json(projection.basis) ||
        json(page.basisBinding) !== json(projection.basisBinding))
    )
      return undefined;
    const group = page.group;
    const existing = projection.groups.find((item) => item.id === group.id);
    if (!existing) return undefined;
    // The preview stays in the original projection. Index only appended
    // rows so retries retain the first occurrence and its object identity.
    const [items, appended] = indexes.get(group.id) ?? [
      [...existing.items],
      new Map<string, SessionInventoryV2Row>(),
    ];
    indexes.set(group.id, [items, appended]);
    for (const row of group.items) {
      const prior =
        appended.get(row.key) ??
        existing.items.find((item) => item.key === row.key);
      if (prior && json(prior) !== json(row)) return undefined;
      if (!prior) {
        items.push(row);
        appended.set(row.key, row);
      }
    }
    current = {
      ...current,
      groups: current.groups.map((item) =>
        item.id === group.id ? { ...group, items } : item,
      ),
    } as AnySessionInventoryProjection;
  }
  return current;
}

export type SessionInventoryDensity = 'compact' | 'full';
export type SessionInventorySelection = {
  scope: SessionInventoryScope;
  groupId: SessionInventoryV2GroupId;
  itemKey?: string;
};
export type SessionInventoryAction =
  | 'inspect-output'
  | 'keep-file'
  | 'keep-pr'
  | 'open-work-item';

export type SessionInventoryViewItem = {
  key: string;
  label: string;
  relation: 'Contributed to this answer' | 'Context from this Session';
  classification: 'current' | 'kept';
  actions: readonly SessionInventoryAction[];
  /**
   * An owner-reported state the row's title does not carry. Today only a
   * command with no recorded outcome (#4178); the words claim neither
   * success nor failure.
   */
  status?: 'No result recorded';
  row?: SessionInventoryV2Row;
};
export type SessionInventoryLiveItem = {
  key: string;
  kind: 'tool' | 'agent' | 'approval';
  label: string;
};
export type SessionInventoryViewGroup = {
  id: SessionInventoryV2GroupId;
  key: string;
  label: string;
  count: string | null;
  state: SessionInventoryGroupState;
  stateCopy: string;
  gaps: readonly string[];
  items: readonly SessionInventoryViewItem[];
  continuation?: string;
  selected: boolean;
  selectedItemKey?: string;
  focusKey: string;
};
export type SessionInventoryViewModel = {
  density: SessionInventoryDensity;
  scope: SessionInventoryScope;
  scopeLabel: string;
  groups: readonly SessionInventoryViewGroup[];
  selection: SessionInventorySelection;
  repairedSelection: boolean;
};

const labels: Readonly<Record<SessionInventoryV2GroupId, string>> = {
  inputs: 'Inputs',
  execution: 'Execution',
  decisions: 'Decisions',
  outputs: 'Outputs',
  'work-items': 'Work items',
  // What a Flow's steps found (gate and policy verdicts, gate evaluations):
  // Release 05's word, so the Task and Details name it alike. Never
  // "Verified" or "Checked", which say someone other than the agent looked.
  'verification-delivery': 'Step results',
  sources: 'Sources',
  kept: 'Kept',
  attention: 'Attention',
  resources: 'Resources',
  'live-now': 'Live now',
};

function scopeLabel(scope: SessionInventoryScope): string {
  return scope.kind === 'current-answer'
    ? 'Current answer'
    : scope.kind === 'kept-in-task'
      ? `Kept in Task “${scope.taskId}”`
      : 'Whole Session';
}

function sameScope(
  left: SessionInventoryScope,
  right: SessionInventoryScope,
): boolean {
  return (
    left.kind === right.kind &&
    left.sessionId === right.sessionId &&
    (left.kind !== 'current-answer' ||
      left.turnId === (right as typeof left).turnId) &&
    (left.kind !== 'kept-in-task' ||
      left.taskId === (right as typeof left).taskId)
  );
}

const gapCopies = {
  'not-captured': 'Not captured by this owner.',
  restricted: 'This owner is restricted.',
  unavailable: 'This owner is unavailable.',
  'unsupported-version': 'This owner does not provide this projection version.',
  corrupt: 'This owner returned an invalid projection.',
} as const;

function stateCopy(
  group: { state: SessionInventoryGroupState; items: readonly unknown[] },
  label: string,
): string {
  if (group.state === 'available')
    return group.items.length
      ? ''
      : `No ${label.toLocaleLowerCase()} are available.`;
  if (group.state === 'empty')
    return `No ${label.toLocaleLowerCase()} were recorded for this scope.`;
  return gapCopies[group.state];
}

export function sessionOutputLabel({
  label,
  descriptor,
}: StationSessionOutputRow['output']): string {
  if (label) return label;
  if (descriptor.kind === 'workspace-file') return descriptor.relativePath;
  const { owner, name } = descriptor.repository;
  return `${owner}/${name} ${pullRequestWording(descriptor).reference}`;
}

function itemLabel(row: SessionInventoryV2Row): string {
  switch (row.kind) {
    case 'thread-authored-input':
      // A file sent with a message is named, so a list of them reads as one.
      return row.inputKind === 'attachment'
        ? row.attachmentDescriptors.map(({ name }) => name).join(', ') ||
            'Attachment'
        : row.inputKind === 'steer'
          ? 'Steer'
          : 'Authored message';
    case 'surface-answer-contribution':
      return 'Answer contribution';
    case 'flow-agents-narrative':
      return 'Retained narrative';
    case 'thread-tool-result':
      return row.name;
    case 'station-plan-snapshot':
      return `Plan snapshot ${row.revision}`;
    case 'station-request-decision':
      return `Request ${row.status}`;
    case 'station-delegation':
      return 'Delegation';
    case 'station-session-output':
      return sessionOutputLabel(row.output);
    case 'flow-gate-verdict':
      return `Gate ${row.verdict}`;
    case 'flow-policy-verdict':
      return `Policy ${row.verdict}`;
    case 'gate-evaluation':
      return `Gate evaluation ${row.verdict}`;
    case 'task-kept-answer':
    case 'task-kept-input':
    case 'task-kept-result':
    case 'task-kept-output':
      return `Kept ${row.kind.slice(10)}`;
    case 'task-kept-gate':
      return 'Kept gate evaluation';
    case 'task-kept-pull-request':
      return 'Kept pull request';
    case 'station-resource-summary':
      return 'Resource summary';
    case 'station-session-work-item':
      return row.workItemRef.slice(7);
  }
}

function toItem(
  row: SessionInventoryV2Row,
  groupId: SessionInventoryV2GroupId,
): SessionInventoryViewItem {
  return {
    key: row.key,
    label: itemLabel(row),
    relation: row.relations.includes('contributed-to')
      ? 'Contributed to this answer'
      : 'Context from this Session',
    classification:
      groupId === 'kept' || row.relations.includes('kept-in-task')
        ? 'kept'
        : 'current',
    actions:
      row.kind === 'station-session-work-item' &&
      deriveSessionWorkItemGithubUrl(row)
        ? ['open-work-item']
        : row.kind === 'station-session-output'
          ? row.output.descriptor.kind === 'workspace-file'
            ? ['inspect-output', 'keep-file']
            : ['inspect-output', 'keep-pr']
          : [],
    ...(row.kind === 'thread-tool-result' && row.terminalStatus === 'unresolved'
      ? { status: 'No result recorded' as const }
      : {}),
    row,
  };
}

/**
 * Presentation-only inventory model. It deliberately consumes only the
 * owner-projected transport; it neither joins records nor makes authority,
 * trust, completeness, or network decisions.
 */
export function buildSessionInventoryViewModel(
  projection: AnySessionInventoryProjection,
  selection: SessionInventorySelection,
  density: SessionInventoryDensity = 'full',
  liveItems: readonly SessionInventoryLiveItem[] = [],
): SessionInventoryViewModel {
  const byId = new Map(projection.groups.map((group) => [group.id, group]));
  const isV1 = projection.version === SESSION_INVENTORY_V1;
  const groupIds = (Object.keys(labels) as SessionInventoryV2GroupId[]).filter(
    (id) => !isV1 || id !== 'work-items',
  );
  const groups = groupIds.map((id) => {
    const group: Omit<SessionInventoryV2Group, 'id' | 'owner'> = byId.get(
      id,
    ) ?? {
      state: 'not-captured',
      items: [],
      gaps: [{ kind: 'not-captured' }],
    };
    const copy = stateCopy(group, labels[id]);
    const items =
      id === 'live-now' && liveItems.length
        ? liveItems.map((live) => ({
            key: `session-inventory:live:${live.kind}:${live.key}`,
            label: live.label,
            relation: 'Context from this Session' as const,
            classification: 'current' as const,
            actions: [],
          }))
        : group.items.map((row) => toItem(row, id));
    return {
      id,
      key: `session-inventory:group:${id}`,
      label: labels[id],
      count:
        id === 'live-now' && liveItems.length
          ? String(liveItems.length)
          : group.count
            ? group.count.kind === 'exact'
              ? String(group.count.value)
              : `${group.count.value}+`
            : null,
      state: id === 'live-now' && liveItems.length ? 'available' : group.state,
      stateCopy: copy,
      gaps: group.gaps
        .map((gap) => gapCopies[gap.kind])
        .filter((gap) => gap !== copy),
      items,
      ...(group.continuation ? { continuation: group.continuation } : {}),
      selected: false,
      focusKey: `session-inventory:group:${id}`,
    };
  });
  const requested =
    groups.find((group) => group.id === selection.groupId) ?? groups[0]!;
  const item = selection.itemKey
    ? requested.items.find((candidate) => candidate.key === selection.itemKey)
    : undefined;
  const repairedSelection =
    !sameScope(selection.scope, projection.scope) ||
    (!!selection.itemKey && !item) ||
    selection.groupId !== requested.id;
  const repaired: SessionInventorySelection = {
    scope: projection.scope,
    groupId: requested.id,
    ...(item ? { itemKey: item.key } : {}),
  };
  // Attention is a projection of every owner-qualified typed gap. It is
  // independent of the selected group and deliberately includes ordinary
  // not-captured/unsupported gaps, not only errors.
  const ownerGaps = [
    ...new Set(
      groups.flatMap((group) => (group.id === 'attention' ? [] : group.gaps)),
    ),
  ];
  const withAttention = isV1
    ? groups
    : groups.map((group) =>
        group.id === 'attention' && ownerGaps.length
          ? {
              ...group,
              gaps: [
                ...group.gaps,
                ...ownerGaps.filter((gap) => !group.gaps.includes(gap)),
              ],
              stateCopy: 'Some owner context needs attention.',
            }
          : group,
      );
  return {
    density,
    scope: projection.scope,
    scopeLabel: scopeLabel(projection.scope),
    groups: withAttention.map((group) =>
      group.id === requested.id
        ? {
            ...group,
            selected: true,
            ...(item ? { selectedItemKey: item.key } : {}),
          }
        : group,
    ),
    selection: repaired,
    repairedSelection,
  };
}

/** Portable density is a local presentation choice; it never changes authority. */
export function buildSessionInventoryCompactViewModel(
  projection: AnySessionInventoryProjection,
  selection: SessionInventorySelection,
): SessionInventoryViewModel {
  return buildSessionInventoryViewModel(projection, selection, 'compact');
}
