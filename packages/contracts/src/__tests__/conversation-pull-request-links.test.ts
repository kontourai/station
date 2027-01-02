import { describe, expect, it } from 'vitest';
import {
  type ConversationPullRequestLinkObservation,
  type LinkedPullRequestSnapshot,
  linkedPullRequestDescription,
  linkedPullRequestMatches,
  pullRequestListWording,
  pullRequestWording,
} from '../conversation-pull-request-links.js';

const open: LinkedPullRequestSnapshot = {
  title: 'Change',
  pullRequestState: 'OPEN',
  isDraft: false,
  mergeability: 'mergeable',
};

describe('linked pull request filters', () => {
  it('expires a queue removal and lets passing checks supersede it', () => {
    const at = '2026-11-26T10:00:00Z';
    const now = Date.parse(at);
    const removed: LinkedPullRequestSnapshot = {
      ...open,
      landing: { state: 'removed', id: 'removal-1', at },
    };
    expect(linkedPullRequestMatches(removed, 'failing', now)).toBe(true);
    expect(
      linkedPullRequestMatches(removed, 'failing', now + 16 * 60_000),
    ).toBe(false);
    expect(
      linkedPullRequestMatches(
        { ...removed, checks: 'passing' },
        'failing',
        now,
      ),
    ).toBe(false);
  });

  it.each(['not-queued', 'not-applicable'] as const)(
    'uses explicit forge merge readiness when reviews are absent and landing is %s',
    (state) => {
      const snapshot: LinkedPullRequestSnapshot = {
        ...open,
        checks: 'passing',
        landing: { state },
      };
      expect(linkedPullRequestMatches(snapshot, 'ready')).toBe(false);
      expect(
        linkedPullRequestMatches(
          { ...snapshot, reviewGateSatisfied: true },
          'ready',
        ),
      ).toBe(true);
      expect(
        linkedPullRequestMatches(
          {
            ...snapshot,
            reviewDecision: 'review_required',
            reviewGateSatisfied: true,
          },
          'ready',
        ),
      ).toBe(false);
    },
  );
});

describe('pullRequestWording (#4834)', () => {
  it('numbers a GitLab merge request with !, whatever the provider’s case', () => {
    for (const provider of ['gitlab', 'GitLab'])
      expect(pullRequestWording({ provider, ref: '42' })).toEqual({
        reference: '!42',
        noun: 'merge request',
        headingNoun: 'Merge request',
        abbreviation: 'MR',
      });
  });

  it('numbers a GitHub pull request, or any other provider’s, with #', () => {
    for (const provider of ['github', 'gitea', ''])
      expect(pullRequestWording({ provider, ref: '42' })).toEqual({
        reference: '#42',
        noun: 'pull request',
        headingNoun: 'Pull request',
        abbreviation: 'PR',
      });
  });
});

describe('pullRequestListWording (#4834)', () => {
  const github = { provider: 'github' };
  const gitlab = { provider: 'GitLab' };

  it('names a list from one kind of forge by that forge’s plain name', () => {
    expect(pullRequestListWording([github, { provider: 'gitea' }])).toEqual({
      heading: 'Pull requests',
      plural: 'pull requests',
      noun: 'pull request',
      headingNoun: 'Pull request',
      abbreviation: 'PRs',
    });
    expect(pullRequestListWording([gitlab, { provider: 'gitlab' }])).toEqual({
      heading: 'Merge requests',
      plural: 'merge requests',
      noun: 'merge request',
      headingNoun: 'Merge request',
      abbreviation: 'MRs',
    });
  });

  it('names both kinds when a list holds pull and merge requests', () => {
    expect(pullRequestListWording([github, gitlab])).toEqual({
      heading: 'Pull and merge requests',
      plural: 'pull and merge requests',
      noun: 'pull or merge request',
      headingNoun: 'Pull and merge request',
      abbreviation: 'PRs and MRs',
    });
  });

  it('keeps “Pull requests” for an empty list', () => {
    expect(pullRequestListWording([]).heading).toBe('Pull requests');
  });
});

describe('linkedPullRequestDescription (#4834)', () => {
  const link = (provider: string): ConversationPullRequestLinkObservation => ({
    provider,
    host: provider === 'gitlab' ? 'gitlab.com' : 'github.com',
    repository: { owner: 'acme', name: 'app' },
    ref: '42',
    source: 'explicit',
    observedAt: '2026-12-01T00:00:00Z',
    status: {
      state: 'current',
      title: 'Ship it',
      pullRequestState: 'OPEN',
    },
  });

  it('starts with the number as the forge writes it', () => {
    expect(linkedPullRequestDescription(link('gitlab'))).toBe(
      '!42 Ship it · acme/app · Open',
    );
    expect(linkedPullRequestDescription(link('github'))).toBe(
      '#42 Ship it · acme/app · Open',
    );
  });
});
