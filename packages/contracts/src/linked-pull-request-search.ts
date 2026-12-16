import type { ConversationPullRequestLinkObservation } from './conversation-pull-request-links.js';

/**
 * A query that names one pull request: `5593`, `#5593`, `owner/repo#5593`,
 * `!12` (GitLab), or a GitHub `/pull/N` or GitLab `/-/merge_requests/N` URL.
 * Anything else is free text, matched against linked pull request titles.
 */
export interface PullRequestReferenceQuery {
  ref: string;
  host?: string;
  owner?: string;
  name?: string;
}

const NUMBER = /^[#!]?([1-9]\d{0,9})$/;
const QUALIFIED = /^([\w.-]+(?:\/[\w.-]+)*)\/([\w.-]+)[#!]([1-9]\d{0,9})$/;
// GitHub `/owner/repo/pull/N`; GitLab `/group/sub/repo/-/merge_requests/N`.
const URL_PATH =
  /^\/(.+)\/([^/]+)\/(?:pull|pulls|-\/merge_requests)\/([1-9]\d{0,9})(?:\/.*)?$/;

export function parsePullRequestQuery(
  query: string,
): PullRequestReferenceQuery | null {
  const text = query.trim();
  const number = NUMBER.exec(text);
  if (number) return { ref: number[1]! };
  const qualified = QUALIFIED.exec(text);
  if (qualified)
    return { owner: qualified[1]!, name: qualified[2]!, ref: qualified[3]! };
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    const url = new URL(text);
    const path = URL_PATH.exec(url.pathname);
    if (!path) return null;
    return {
      host: url.host,
      owner: decodeURIComponent(path[1]!),
      name: decodeURIComponent(path[2]!),
      ref: path[3]!,
    };
  } catch {
    // A pasted URL may contain an incomplete percent escape.
    return null;
  }
}

const same = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();

/**
 * The linked pull requests a query names, in link order. A reference query
 * matches by identity (number, and repository or host when given); free text
 * matches when every word appears in an observed title. Links whose status is
 * unavailable carry no title, so only a reference query can find them.
 */
export function matchLinkedPullRequests(
  query: string,
  links: readonly ConversationPullRequestLinkObservation[] | undefined,
): ConversationPullRequestLinkObservation[] {
  if (!links?.length) return [];
  const reference = parsePullRequestQuery(query);
  if (reference)
    return links.filter(
      (link) =>
        link.ref === reference.ref &&
        (!reference.host || same(link.host, reference.host)) &&
        (!reference.owner || same(link.repository.owner, reference.owner)) &&
        (!reference.name || same(link.repository.name, reference.name)),
    );
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length || words.join(' ').length < 2) return [];
  return links.filter((link) => {
    if (link.status.state !== 'current') return false;
    const title = link.status.title.toLowerCase();
    return words.every((word) => title.includes(word));
  });
}
