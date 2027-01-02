import { parseEpochMs } from './parseEpochMs';
import { plural } from './plural';

const STATION_BRANCH = /^station\/(?:[^/]+\/)*([^/]+)-[0-9a-f]{32}(?:-(\d+))?$/;

/**
 * The branches Station made for its own copies: a chat's or a Task's name with
 * its digest at the end, and a number for commits made on no branch. A person's
 * own branch can end like that too, so Station's beginning is asked for as
 * well. A Project with a prefix of its own keeps them among the others.
 */
export const isStationBranch = (name: string) => STATION_BRANCH.test(name);

/** A Session's id as Station writes it into a branch name. */
const inBranchName = (sessionId: string) =>
  sessionId
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

/** The titles of the Sessions one can read, by how a branch names them. */
export const titlesByBranchName = (
  sessions: ReadonlyArray<{ threadId: string; displayTitle?: string }>,
): Array<[string, string]> =>
  sessions.flatMap(({ threadId, displayTitle }) => {
    const title = displayTitle?.trim();
    return title ? [[inBranchName(threadId), title] as [string, string]] : [];
  });

/**
 * Whose branch it is, for a person: the chat's title, and whether it has the
 * commits that were made on no branch. Without a title one can read, the name.
 */
export function stationBranchLabel(
  name: string,
  titles: ReadonlyMap<string, string>,
): string {
  const [, chat, number] = STATION_BRANCH.exec(name) ?? [];
  const title = chat && titles.get(chat);
  if (!title) return name;
  return number ? `${title} · commits made on no branch` : title;
}

/**
 * How long ago a commit was made, in Git's own words and steps ("36 hours ago"
 * is "2 days ago"): the branch menu has them from Git, so both say the same.
 */
export function commitAge(iso: string | undefined, now = Date.now()): string {
  const at = parseEpochMs(iso);
  if (at === undefined) return '';
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  const minutes = Math.floor((seconds + 30) / 60);
  const hours = Math.floor((minutes + 30) / 60);
  const days = Math.floor((hours + 12) / 24);
  if (seconds < 90) return `${plural(seconds, 'second')} ago`;
  if (minutes < 90) return `${plural(minutes, 'minute')} ago`;
  if (hours < 36) return `${plural(hours, 'hour')} ago`;
  if (days < 14) return `${plural(days, 'day')} ago`;
  if (days < 70) return `${plural(Math.floor((days + 3) / 7), 'week')} ago`;
  if (days < 365) return `${plural(Math.floor((days + 15) / 30), 'month')} ago`;
  if (days >= 5 * 365)
    return `${plural(Math.floor((days + 183) / 365), 'year')} ago`;
  const all = Math.floor((days * 24 + 365) / 730);
  const [years, months] = [Math.floor(all / 12), all % 12];
  return `${plural(years, 'year')}${months ? `, ${plural(months, 'month')}` : ''} ago`;
}
