import { readFileSync } from 'node:fs';
import { JSON_SCHEMA, load } from 'js-yaml';
import { describe, expect, test } from 'vitest';
import { resolveReviewedRunners } from '../lib/ci-runners.mjs';

describe('issue lifecycle workflow', () => {
  const workflow = resolveReviewedRunners(
    readFileSync('.github/workflows/issue-lifecycle.yml', 'utf8'),
  );
  test('uses only issue events and grants the minimum label mutation permission', () => {
    expect(workflow).toContain(
      'issues:\n    types: [opened, reopened, labeled]',
    );
    expect(workflow).toContain('issue_comment:\n    types: [created]');
    expect(workflow).toContain('contents: read');
    expect(workflow).toContain('issues: write');
    expect(workflow).not.toContain('pull_request:');
  });
  test('every checkout reads the default branch without persisting credentials', () => {
    const document = load(workflow, { schema: JSON_SCHEMA }) as {
      jobs: Record<
        string,
        { steps?: Array<{ uses?: string; with?: Record<string, unknown> }> }
      >;
    };
    const checkouts = Object.values(document.jobs).flatMap((job) =>
      (job.steps ?? []).filter((step) =>
        step.uses?.startsWith('actions/checkout@'),
      ),
    );
    expect(checkouts.length).toBeGreaterThan(0);
    for (const checkout of checkouts) {
      expect(checkout.with).toMatchObject({
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        ref: '${{ github.event.repository.default_branch }}',
        'persist-credentials': false,
      });
    }
  });
  // A comment on a pull request raises issue_comment with
  // `issue.pull_request` set; the job is skipped before a runner starts.
  // Issue events and comments on issues carry no `pull_request` key.
  test('admits only actionable label and reporter events in addition to issue creation and reopening', () => {
    const document = load(workflow, { schema: JSON_SCHEMA }) as {
      jobs: Record<string, { if?: string }>;
    };
    expect(document.jobs.reduce.if).toBe(
      `\${{ !github.event.issue.pull_request &&
  (github.event_name == 'issues' && (github.event.action != 'labeled' || github.event.label.name == 'needs:reporter') ||
   github.event_name == 'issue_comment' && github.event.comment.user.login == github.event.issue.user.login &&
   contains(github.event.issue.labels.*.name, 'needs:reporter')) }}`,
    );
  });
  test('checks maintainer permission and delegates all label decisions to the reducer', () => {
    expect(workflow).toContain('getCollaboratorPermissionLevel');
    expect(workflow).toContain('reduceIssueLifecycle(input)');
    expect(workflow).toContain('issues.addLabels');
    expect(workflow).toContain('issues.removeLabel');
  });
});
