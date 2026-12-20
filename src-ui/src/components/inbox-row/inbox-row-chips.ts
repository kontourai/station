import {
  type WorkClaimView,
  workClaimSubjectDetail,
  workClaimSubjectLabel,
} from '@kontourai/station-contracts/work-claims';
import { clockTime } from '../../utils/relativeTime';
import {
  type HomeWorkItem,
  isTerminalLifecycle,
} from '../../views/home/home-view-model';

/**
 * The inbox row's compact chip line (#3043). A chip exists only when its
 * fact does: this returns nothing for a row with none, and the row then
 * renders no chip line at all.
 *
 * NOT HERE, because no row-level fact backs them:
 * - the branch: `ProviderSession` declares `workspaceIsolation`, but the
 *   summary the server builds (`buildOrchestrationSessionSummary`) never
 *   carries it, so a branch is only ever a git read;
 * - a diff stat: no read Station exposes carries insertions/deletions (git
 *   status reports file counts only);
 * - a pull request and its checks: links are a per-conversation read the
 *   hover card makes on demand, and the link observation carries no checks
 *   state.
 *
 * Nor an unsent draft (#4266): a whole chip line for it pushed the row a line
 * taller. It is a pencil on the project line (`DraftMarker`).
 */
export type InboxRowChipKind = 'remote' | 'woke' | 'agent-message' | 'claim';

export interface InboxRowChip {
  kind: InboxRowChipKind;
  label: string;
  /** The full text on hover, when the label is short for it. */
  title?: string;
}

/**
 * #3413 part B: what the Session says it is on, from its active claims (the
 * server answers only unreleased, unexpired claims of a Session that has not
 * ended). One chip: the newest claim's subject, and how many more.
 */
function claimChip(claims: readonly WorkClaimView[]): InboxRowChip | undefined {
  const labelled = claims.filter((claim) => workClaimSubjectLabel(claim));
  const [newest, ...rest] = labelled;
  if (!newest) return undefined;
  const label = `On ${workClaimSubjectLabel(newest)}${rest.length > 0 ? ` +${rest.length}` : ''}`;
  const title = labelled
    .map((claim) => {
      // A future instant: the wall-clock time, with the weekday when the
      // claim runs past today.
      const until = clockTime(Date.parse(claim.expiresAt), Date.now());
      return `Claimed: ${workClaimSubjectDetail(claim)}${claim.note ? ` — ${claim.note}` : ''} (until ${until})`;
    })
    .join('\n');
  return { kind: 'claim', label, title };
}

/** The row facts chips read; a row with no lifecycle reads as live. */
type InboxRowChipFacts = Pick<
  HomeWorkItem,
  'environmentLabel' | 'receivedAgentMessage'
> &
  Partial<Pick<HomeWorkItem, 'lifecycleLabel'>>;

/**
 * Who sent the latest input, named, while it still needs a look: the work it
 * started is live, or it finished and the person has not read the result.
 * Once it is handled and read, the row's own status says enough and the
 * sender stays in the chat and its hover card; a chip on every finished row
 * that another agent once messaged only cost a line.
 */
function agentMessageChip(
  item: InboxRowChipFacts,
  unread: boolean | undefined,
): InboxRowChip | undefined {
  if (!item.receivedAgentMessage) return undefined;
  if (
    item.lifecycleLabel &&
    isTerminalLifecycle(item.lifecycleLabel) &&
    !unread
  )
    return undefined;
  return { kind: 'agent-message', label: item.receivedAgentMessage };
}

export function inboxRowChips(
  item: InboxRowChipFacts,
  local: {
    isWoken?: boolean;
    stationLabel?: string;
    readOnlyTask?: boolean;
    claims?: readonly WorkClaimView[];
    /** Whether the row reads unread right now (`rowReadsUnread`). */
    unread?: boolean;
  } = {},
): InboxRowChip[] {
  const chips: InboxRowChip[] = [];
  const agentMessage = agentMessageChip(item, local.unread);
  if (agentMessage) chips.push(agentMessage);
  const claim = local.claims ? claimChip(local.claims) : undefined;
  if (claim) chips.push(claim);
  const station = local.stationLabel ?? item.environmentLabel;
  if (station) {
    chips.push({
      kind: 'remote',
      label: local.readOnlyTask
        ? `Read-only task · Station: ${station}`
        : `Station: ${station}`,
    });
  }
  if (local.isWoken) {
    chips.push({ kind: 'woke', label: 'Woke from snooze' });
  }
  return chips;
}
