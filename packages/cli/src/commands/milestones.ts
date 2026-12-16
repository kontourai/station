/**
 * #5868: `station milestones` — the milestone feed, for the Station
 * operator's saved credential: one line per moment in one Project's chats of
 * their own (a turn finished, was stopped or failed, a chat needs a person),
 * instead of a wait on each chat. Ids and times only; `station sessions
 * digest` says what happened.
 *
 * Without `--follow` it prints one page after `--after` and the cursor to
 * continue from. With `--follow` it asks again after `--interval` seconds,
 * printing each milestone as it is found, until Ctrl-C (exit 130) or until
 * a read ends it: Station refuses (the credential no longer reads, the
 * Project is not found), a read times out, a page says more and does not move
 * on, or this Station has no such route
 * (the preview is off, it is hosted, or it is older). Each of those is one
 * short line and a non-zero exit. Station holds nothing between the reads.
 *
 * `--json` prints this command's own projection: one object for a page, one
 * line per milestone when following.
 */

import {
  MILESTONE_FOLLOW_MAX_INTERVAL_MS,
  MILESTONE_FOLLOW_MIN_INTERVAL_MS,
  type Milestone,
} from '@kontourai/station-contracts/milestone-feed';
import {
  followMilestones,
  listMilestones,
} from '@kontourai/station-sdk/client';
import { optionalValueFlag, type ParsedCoreArgs } from './core-api.js';

/** One milestone as this command documents it. */
function project(milestone: Milestone) {
  return {
    kind: milestone.kind,
    sessionId: milestone.sessionId,
    at: milestone.at,
  };
}

function line(milestone: Milestone): string {
  return `${milestone.at}  ${milestone.kind.padEnd(13)}  ${milestone.sessionId}`;
}

function parseLimit(parsed: ParsedCoreArgs): number | undefined {
  const raw = optionalValueFlag(parsed, 'limit');
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) < 1)
    throw new Error('--limit must be a whole number of at least 1.');
  return Number(raw);
}

/** `--interval` is in seconds: from one to an hour, to the millisecond. */
function parseIntervalMs(parsed: ParsedCoreArgs): number {
  const raw = optionalValueFlag(parsed, 'interval');
  if (raw === undefined) return 5_000;
  const ms = Math.round(Number(raw) * 1000);
  if (
    !/^\d+(\.\d{1,3})?$/.test(raw.trim()) ||
    ms < MILESTONE_FOLLOW_MIN_INTERVAL_MS ||
    ms > MILESTONE_FOLLOW_MAX_INTERVAL_MS
  )
    throw new Error(
      `--interval is a number of seconds from ${MILESTONE_FOLLOW_MIN_INTERVAL_MS / 1000} to ${MILESTONE_FOLLOW_MAX_INTERVAL_MS / 1000}.`,
    );
  return ms;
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
      `Unexpected argument: ${parsed.positionals[0]}. Name the Project with --project=<slug>.`,
    );
  const projectSlug = optionalValueFlag(parsed, 'project');
  if (!projectSlug) throw new Error('Name the Project with --project=<slug>.');
  const after = optionalValueFlag(parsed, 'after');
  const limit = parseLimit(parsed);
  const jsonMode = parsed.flags.json === true;
  const follow = parsed.flags.follow === true;
  if (!follow && parsed.flags.interval !== undefined)
    throw new Error('--interval applies to --follow.');

  const request = {
    projectSlug,
    ...(after ? { after } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };

  if (!follow) {
    const page = await listMilestones(apiBase, request);
    if (jsonMode) {
      console.log(
        JSON.stringify({
          milestones: page.milestones.map(project),
          cursor: page.cursor,
          more: page.more,
        }),
      );
      return;
    }
    for (const milestone of page.milestones) console.log(line(milestone));
    if (page.milestones.length === 0) console.log('No milestones.');
    console.log(`Next: --after=${page.cursor}`);
    if (page.more) console.log('More: read again at once.');
    return;
  }

  if (limit !== undefined)
    throw new Error('--limit applies to one page; --follow prints every one.');
  const intervalMs = parseIntervalMs(parsed);
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.on('SIGINT', onSigint);
  try {
    // Ending on a refusal is the iterator throwing: the command fails, which
    // is how the CLI exits non-zero with one line.
    for await (const page of followMilestones(apiBase, request, {
      intervalMs,
      signal: controller.signal,
    }))
      for (const milestone of page.milestones)
        console.log(
          jsonMode ? JSON.stringify(project(milestone)) : line(milestone),
        );
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
  process.exitCode = 130;
}
