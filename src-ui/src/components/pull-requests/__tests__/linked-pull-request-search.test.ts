import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import { describe, expect, test } from 'vitest';
import {
  linkedPullRequestDescription,
  linkedPullRequestVisualState,
  matchLinkedPullRequests,
  parsePullRequestQuery,
} from '../linked-pull-request-search';

function link(
  ref: string,
  status: ConversationPullRequestLinkObservation['status'],
  repository = { owner: 'kontourai', name: 'station' },
  host = 'github.com',
): ConversationPullRequestLinkObservation {
  return {
    provider: 'github',
    host,
    repository,
    ref,
    source: 'explicit',
    observedAt: '2026-12-07T00:00:00.000Z',
    status,
  };
}

const pins = link('5593', {
  state: 'current',
  title: 'Pin GitHub Actions with Dependabot',
  pullRequestState: 'OPEN',
  checks: 'failing',
});
const other = link(
  '5593',
  { state: 'current', title: 'Other repo change', pullRequestState: 'MERGED' },
  { owner: 'kontourai', name: 'website' },
);
const unknown = link('12', { state: 'unavailable', reason: 'gh unavailable' });

describe('parsePullRequestQuery', () => {
  test.each([
    ['5593', { ref: '5593' }],
    ['#5593', { ref: '5593' }],
    ['  !12 ', { ref: '12' }],
    [
      'kontourai/station#5593',
      { owner: 'kontourai', name: 'station', ref: '5593' },
    ],
    [
      'https://github.com/kontourai/station/pull/5593/files',
      { host: 'github.com', owner: 'kontourai', name: 'station', ref: '5593' },
    ],
    [
      'https://gitlab.example.com/group/sub/app/-/merge_requests/7',
      { host: 'gitlab.example.com', owner: 'group/sub', name: 'app', ref: '7' },
    ],
  ])('%s names one pull request', (query, expected) => {
    expect(parsePullRequestQuery(query)).toEqual(expected);
  });

  test.each([
    'pin actions',
    '#0',
    'https://github.com/kontourai/station',
    '55 93',
  ])('%s is free text', (query) => {
    expect(parsePullRequestQuery(query)).toBeNull();
  });
});

describe('matchLinkedPullRequests', () => {
  const links = [pins, other, unknown];

  test('a bare number matches every repository with that number', () => {
    expect(matchLinkedPullRequests('#5593', links)).toEqual([pins, other]);
  });

  test('owner/repo#N and a URL narrow to that repository', () => {
    expect(matchLinkedPullRequests('KontourAI/Station#5593', links)).toEqual([
      pins,
    ]);
    expect(
      matchLinkedPullRequests(
        'https://github.com/kontourai/website/pull/5593',
        links,
      ),
    ).toEqual([other]);
    expect(
      matchLinkedPullRequests(
        'https://gitlab.com/kontourai/station/-/merge_requests/5593',
        links,
      ),
    ).toEqual([]);
  });

  test('title words match in any order, case-insensitively', () => {
    expect(matchLinkedPullRequests('dependabot PIN', links)).toEqual([pins]);
    expect(matchLinkedPullRequests('dependabot website', links)).toEqual([]);
  });

  test('an unavailable link is found by number but never by title', () => {
    expect(matchLinkedPullRequests('12', links)).toEqual([unknown]);
    expect(matchLinkedPullRequests('gh', links)).toEqual([]);
  });

  test('a one-character or missing query matches nothing', () => {
    expect(matchLinkedPullRequests('p', links)).toEqual([]);
    expect(matchLinkedPullRequests('5593', undefined)).toEqual([]);
  });
});

describe('visual state and description', () => {
  test.each([
    [pins, 'open'],
    [other, 'merged'],
    [unknown, 'unknown'],
    [
      link('1', {
        state: 'current',
        title: 'Draft',
        pullRequestState: 'OPEN',
        isDraft: true,
      }),
      'draft',
    ],
    [
      link('2', { state: 'current', title: 'No', pullRequestState: 'CLOSED' }),
      'closed',
    ],
  ] as const)('%#: %s', (value, state) => {
    expect(linkedPullRequestVisualState(value)).toBe(state);
  });

  test('the description carries number, title, repository and state', () => {
    expect(linkedPullRequestDescription(pins)).toBe(
      '#5593 Pin GitHub Actions with Dependabot · kontourai/station · Open, checks failing',
    );
    expect(linkedPullRequestDescription(unknown)).toBe(
      '#12 · kontourai/station · Status unavailable',
    );
  });
});
