/**
 * #5868: `station milestones` — the milestone feed for a person's saved
 * credential: one line per moment across every chat they may read (a turn
 * ended, a person is needed, a scheduled run settled), instead of a wait on
 * each chat. Ids and times only; `station sessions digest` says what
 * happened.
 *
 * Without `--follow` it prints what the feed holds after `--after` and the
 * cursor to continue from. With `--follow` it stays connected and prints
 * each milestone as it happens, until Ctrl-C (exit 130) or a refusal.
 *
 * `--json` prints this command's own projection: one object for a page, one
 * line per frame when following.
 */

import type {
  Milestone,
  MilestonesMissed,
} from '@kontourai/station-contracts/milestone-feed';
import {
  type MilestoneStreamHandlers,
  readMilestones,
  streamMilestones,
} from '@kontourai/station-sdk/client';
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
    ...(milestone.turnId ? { turnId: milestone.turnId } : {}),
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
    milestone.turnId ? `turn ${milestone.turnId}` : '',
    milestone.requestId ? `request ${milestone.requestId}` : '',
    milestone.pullRequest ? `pull request ${milestone.pullRequest.ref}` : '',
    milestone.runId ? `run ${milestone.runId}` : '',
    milestone.projectId ? `Project ${milestone.projectId}` : '',
  ].filter(Boolean);
  return `${milestone.occurredAt}  ${milestone.kind.padEnd(29)}  ${milestone.sessionId}${detail.length ? `  ${detail.join(', ')}` : ''}`;
}

const missedLine = (missed: MilestonesMissed): string =>
  missed.reason === 'restarted'
    ? 'Missed milestones: the feed started over since that cursor (Station restarted, or the feed was turned off). Showing what it holds now.'
    : 'Missed milestones: the feed no longer holds everything since that cursor. Showing what it holds now.';

function parseLimit(parsed: ParsedCoreArgs): number | undefined {
  const raw = optionalValueFlag(parsed, 'limit');
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) < 1)
    throw new Error('--limit must be a whole number of at least 1.');
  return Number(raw);
}

/**
 * Follow the stream until `signal` aborts or the Station refuses. Resolves
 * with the refusal, or `undefined` when the person stopped it.
 */
async function followMilestones(input: {
  apiBase: string;
  after?: string;
  projectSlug?: string;
  signal: AbortSignal;
  onMilestone: MilestoneStreamHandlers['onMilestone'];
  onMissed: NonNullable<MilestoneStreamHandlers['onMissed']>;
}): Promise<unknown> {
  let refusal: unknown;
  const stream = streamMilestones(
    input.apiBase,
    {
      ...(input.after ? { after: input.after } : {}),
      ...(input.projectSlug ? { projectSlug: input.projectSlug } : {}),
    },
    {
      onMilestone: input.onMilestone,
      onMissed: input.onMissed,
      onRefused: (error) => {
        refusal = error;
      },
    },
    // Following has no end, so no whole-request deadline.
    { timeoutMs: null },
  );
  const close = () => stream.close();
  input.signal.addEventListener('abort', close, { once: true });
  if (input.signal.aborted) close();
  try {
    await stream.completed;
  } finally {
    input.signal.removeEventListener('abort', close);
  }
  return refusal;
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
  let refusal: unknown;
  try {
    refusal = await followMilestones({
      apiBase,
      ...(after ? { after } : {}),
      ...(projectSlug ? { projectSlug } : {}),
      signal: controller.signal,
      onMilestone: (milestone) =>
        console.log(
          jsonMode
            ? JSON.stringify({ frame: 'milestone', ...project(milestone) })
            : line(milestone),
        ),
      onMissed: (missed) =>
        jsonMode
          ? console.log(
              JSON.stringify({ frame: 'missed', reason: missed.reason }),
            )
          : console.error(missedLine(missed)),
    });
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
  if (refusal !== undefined) throw refusal;
  process.exitCode = 130;
}
