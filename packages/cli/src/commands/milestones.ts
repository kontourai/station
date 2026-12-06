/**
 * #5868: `station milestones` — the milestone feed for a person's saved
 * credential: one line per moment across every chat they may read (a turn
 * ended, a person is needed, a scheduled run settled), instead of a wait on
 * each chat. Ids and times only; `station sessions digest` says what
 * happened.
 *
 * Without `--follow` it prints what the feed holds after `--after` and the
 * cursor to continue from. With `--follow` it keeps polling (each poll is
 * held open by Station until something happens) and prints each milestone
 * as it arrives, until Ctrl-C (exit 130) or a refusal.
 *
 * `--json` prints this command's own projection: one object for a page, one
 * line per milestone or notice when following.
 */

import type {
  Milestone,
  MilestonesMissed,
} from '@kontourai/station-contracts/milestone-feed';
import { pollMilestones, readMilestones } from '@kontourai/station-sdk/client';
import { optionalValueFlag, type ParsedCoreArgs } from './core-api.js';

/** One milestone as this command documents it. */
function project(milestone: Milestone) {
  return {
    kind: milestone.kind,
    sessionId: milestone.sessionId,
    ...(milestone.conversationId
      ? { conversationId: milestone.conversationId }
      : {}),
    ...(milestone.projectId ? { projectId: milestone.projectId } : {}),
    ...(milestone.requestId ? { requestId: milestone.requestId } : {}),
    ...(milestone.pullRequest
      ? { pullRequest: { ref: milestone.pullRequest.ref } }
      : {}),
    ...(milestone.runId ? { runId: milestone.runId } : {}),
    occurredAt: milestone.occurredAt,
  };
}

function line(milestone: Milestone): string {
  const detail = [
    milestone.requestId ? `request ${milestone.requestId}` : '',
    milestone.pullRequest ? `pull request ${milestone.pullRequest.ref}` : '',
    milestone.runId ? `run ${milestone.runId}` : '',
    milestone.projectId ? `Project ${milestone.projectId}` : '',
  ].filter(Boolean);
  return `${milestone.occurredAt}  ${milestone.kind.padEnd(29)}  ${milestone.sessionId}${detail.length ? `  ${detail.join(', ')}` : ''}`;
}

const missedLine = (missed: MilestonesMissed): string =>
  missed.reason === 'restarted'
    ? 'Missed milestones: the feed cannot continue from that cursor (Station restarted, the feed was turned off, or the cursor is not one it gave you for this read). Showing what it holds now.'
    : 'Missed milestones: the feed no longer holds everything since that cursor. Showing what it holds now.';

function parseLimit(parsed: ParsedCoreArgs): number | undefined {
  const raw = optionalValueFlag(parsed, 'limit');
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) < 1)
    throw new Error('--limit must be a whole number of at least 1.');
  return Number(raw);
}

export async function runMilestonesCommand(
  apiBase: string,
  parsed: ParsedCoreArgs,
): Promise<void> {
  if (parsed.flags.on !== undefined)
    throw new Error(
      '--on selects where work runs; milestones are read on the targeted Station. Use --station=<name> to read another Station.',
    );
  if (parsed.positionals.length > 0)
    throw new Error(
      `Unexpected argument: ${parsed.positionals[0]}. Use --project=<slug> to narrow to one Project.`,
    );
  const projectSlug = optionalValueFlag(parsed, 'project');
  const after = optionalValueFlag(parsed, 'after');
  const limit = parseLimit(parsed);
  const jsonMode = parsed.flags.json === true;

  if (parsed.flags.follow !== true) {
    const page = await readMilestones(apiBase, {
      ...(after ? { after } : {}),
      ...(projectSlug ? { projectSlug } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    if (jsonMode) {
      console.log(
        JSON.stringify({
          milestones: page.milestones.map(project),
          cursor: page.cursor,
          ...(page.missed ? { missed: { reason: page.missed.reason } } : {}),
        }),
      );
      return;
    }
    if (page.missed) console.error(missedLine(page.missed));
    for (const milestone of page.milestones) console.log(line(milestone));
    if (page.milestones.length === 0) console.log('No milestones.');
    console.log(`Next: --after=${page.cursor}`);
    return;
  }

  if (limit !== undefined)
    throw new Error('--limit applies to one page; --follow prints every one.');
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.on('SIGINT', onSigint);
  let cursor = after;
  try {
    // One run of the poll loop ends when milestones were missed; carry on
    // from the cursor that page gave, having said so.
    for (let missed = true; missed && !controller.signal.aborted; ) {
      missed = false;
      for await (const page of pollMilestones(
        apiBase,
        {
          ...(cursor ? { after: cursor } : {}),
          ...(projectSlug ? { projectSlug } : {}),
        },
        { signal: controller.signal },
      )) {
        cursor = page.cursor;
        if (page.missed) {
          missed = true;
          if (jsonMode)
            console.log(
              JSON.stringify({ frame: 'missed', reason: page.missed.reason }),
            );
          else console.error(missedLine(page.missed));
        }
        for (const milestone of page.milestones)
          console.log(
            jsonMode
              ? JSON.stringify({ frame: 'milestone', ...project(milestone) })
              : line(milestone),
          );
      }
    }
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
  process.exitCode = 130;
}
