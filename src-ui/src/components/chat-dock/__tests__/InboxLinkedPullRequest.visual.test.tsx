/** @vitest-environment jsdom */

/**
 * The Linked pull requests preview turns the inbox row's pull request chip
 * into a state glyph plus `#N` (and `+N` for more), with the words moved to
 * the tooltip and accessible name. Off, the row keeps its text chip.
 */

import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { InboxLinkedPullRequest } from '../InboxLinkedPullRequest';

vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ id: 'p1', slug: 'station' }] }),
}));

function link(
  ref: string,
  status: ConversationPullRequestLinkObservation['status'],
): ConversationPullRequestLinkObservation {
  return {
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'kontourai', name: 'station' },
    ref,
    source: 'explicit',
    observedAt: '2026-12-07T00:00:00.000Z',
    status,
  };
}

const open = link('5593', {
  state: 'current',
  title: 'Pin actions',
  pullRequestState: 'OPEN',
  checks: 'failing',
});
const merged = link('5591', {
  state: 'current',
  title: 'Linked facts',
  pullRequestState: 'MERGED',
});
const closed = link('5000', {
  state: 'current',
  title: 'Abandoned',
  pullRequestState: 'CLOSED',
});
const draft = link('5001', {
  state: 'current',
  title: 'Sketch',
  pullRequestState: 'OPEN',
  isDraft: true,
});
const unavailable = link('12', { state: 'unavailable', reason: 'no gh' });

function preview(enabled: boolean) {
  deviceSettingsStore.merge({
    developerToolsEnabled: enabled,
    experimentalLinkedPullRequestsEnabled: enabled,
  });
}

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
});
afterEach(() => cleanup());

describe('inbox linked pull request chip', () => {
  test.each([
    [open, 'open', 'Open, checks failing'],
    [merged, 'merged', 'Merged'],
    [closed, 'closed', 'Closed'],
    [draft, 'draft', 'Draft'],
    [unavailable, 'unknown', 'Status unavailable'],
  ] as const)(
    'preview on: %#. shows the %s glyph and #N only',
    (value, state, words) => {
      preview(true);
      const { container } = render(
        <InboxLinkedPullRequest links={[value]} projectSlug="station" />,
      );
      const button = screen.getByRole('button');
      expect(button.textContent).toBe(`#${value.ref}`);
      expect(
        container.querySelector('.linked-pr-mark')?.getAttribute('data-state'),
      ).toBe(state);
      expect(container.querySelector('svg')).not.toBeNull();
      expect(button.getAttribute('aria-label')).toContain(words);
      expect(button.getAttribute('title')).toContain(`kontourai/station`);
    },
  );

  test('preview on: failing checks add a dot; several links show +N', () => {
    preview(true);
    const { container } = render(
      <InboxLinkedPullRequest
        links={[open, merged, closed]}
        projectSlug="station"
      />,
    );
    const trigger = screen.getByRole('button');
    expect(trigger.textContent).toBe('#5593+2');
    expect(
      container.querySelector('.linked-pr-mark')?.getAttribute('data-checks'),
    ).toBe('failing');
    expect(container.querySelector('.linked-pr-mark__checks')).not.toBeNull();
    expect(trigger.getAttribute('aria-label')).toContain(
      'Open one of 3 linked pull requests, first #5593 Pin actions',
    );
  });

  test.each([false, true])(
    'terminal status outranks earlier checks (preview %s)',
    (enabled) => {
      preview(enabled);
      const finished = link('7', {
        state: 'current',
        title: 'Shipped',
        pullRequestState: 'MERGED',
        checks: 'failing',
        isDraft: true,
      });
      const { container } = render(
        <InboxLinkedPullRequest links={[finished]} />,
      );
      const button = screen.getByRole('button');
      expect(button.getAttribute('aria-label')).toContain('Merged');
      expect(container.querySelector('[data-checks]')).toBeNull();
      if (!enabled) expect(button.textContent).toBe('#7 · Merged');
    },
  );

  test('preview off: the existing text chip, no glyph', () => {
    preview(false);
    const { container } = render(
      <InboxLinkedPullRequest links={[merged]} projectSlug="station" />,
    );
    expect(screen.getByRole('button').textContent).toBe('#5591 · Merged');
    expect(container.querySelector('.linked-pr-mark')).toBeNull();
  });

  // #4834: a GitLab link is merge request !n in the chip and its name; a
  // GitHub link beside it makes the menu name both kinds.
  const mr = (ref: string, title: string) => ({
    ...link(ref, { state: 'current', title, pullRequestState: 'OPEN' }),
    provider: 'gitlab',
    host: 'gitlab.com',
  });

  test.each([false, true])(
    'a GitLab merge request reads !n and “merge request” (preview %s)',
    (enabled) => {
      preview(enabled);
      render(<InboxLinkedPullRequest links={[mr('42', 'Parser fix')]} />);
      const button = screen.getByRole('button');
      expect(button.textContent).toBe('!42');
      expect(button.getAttribute('aria-label')).toMatch(
        /^Open merge request !42/,
      );
      expect(button.getAttribute('aria-label')).not.toMatch(/pull request|#42/);
    },
  );

  test('GitLab links count as MRs; with a GitHub link, as PRs and MRs', () => {
    preview(false);
    render(
      <InboxLinkedPullRequest
        links={[mr('42', 'Parser fix'), mr('43', 'Lexer fix')]}
      />,
    );
    expect(screen.getByRole('button').textContent).toBe('2 MRs');
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(
      'Open one of 2 linked merge requests',
    );
    cleanup();
    render(<InboxLinkedPullRequest links={[open, mr('42', 'Parser fix')]} />);
    expect(screen.getByRole('button').textContent).toBe('2 PRs and MRs');
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(
      'Open one of 2 linked pull and merge requests',
    );
  });
});
