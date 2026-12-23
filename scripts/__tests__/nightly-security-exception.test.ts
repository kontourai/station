import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  EXCEPTION_ENVIRONMENT,
  nightlySecurityException,
} from '../nightly-security-exception.mjs';

const source = 'a'.repeat(40);
const policy = 'b'.repeat(40);
const now = Date.parse('2026-12-22T12:00:00Z') / 1000;
const iso = (time: number) => new Date(time * 1000).toISOString();
const env = {
  GITHUB_RUN_ID: '123',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_ACTOR: 'requester',
  RELEASE_SHA: source,
  POLICY_SHA: policy,
  EXCEPTION_REASON: 'Fix for a sign-in outage; parse5 is build-time only',
};
const scan = (kind: string, passed: boolean, times: object) => ({
  value: {
    schemaVersion: 1,
    kind,
    sourceSha: source,
    policySha: policy,
    scanCompleted: true,
    passed,
    ...times,
  },
  sha256: 'c'.repeat(64),
});
const native = scan('station.native-advisory', true, {
  startedAt: iso(now - 600),
});
const npm = scan('station.release-advisory', false, {
  auditedAt: iso(now - 300),
});
const approval = {
  state: 'approved',
  comment: 'Reviewed the parse5 finding',
  environments: [{ name: EXCEPTION_ENVIRONMENT }],
  user: { login: 'maintainer', id: 7, type: 'User' },
};
const change = (receipt: typeof npm, value: object) => ({
  ...receipt,
  value: { ...receipt.value, ...value },
});

describe('Nightly security exception', () => {
  it('binds a named approval and reason to one run until the scans expire', () => {
    const expires = now - 600 + 6 * 3600;
    expect(
      nightlySecurityException({ native, npm }, [approval], env, now),
    ).toMatchObject({
      decision: `exception/123/1/nightly/${source}/${policy}/${expires}`,
      requestedBy: 'requester',
      reason: env.EXCEPTION_REASON,
      approvedBy: [{ login: 'maintainer', id: 7, comment: approval.comment }],
      scans: [
        { kind: 'station.native-advisory', passed: true },
        {
          kind: 'station.release-advisory',
          passed: false,
          sha256: npm.sha256,
        },
      ],
      expiresAt: iso(expires),
    });
  });

  it.each([
    ['no protection rule left an approval', []],
    ['a rejection', [{ ...approval, state: 'rejected' }]],
    [
      'a rejection beside an approval',
      [approval, { ...approval, state: 'rejected' }],
    ],
    [
      'another environment',
      [{ ...approval, environments: [{ name: 'native-release' }] }],
    ],
    ['a bot', [{ ...approval, user: { ...approval.user, type: 'Bot' } }]],
  ])('refuses %s', (_label, approvals) => {
    expect(() =>
      nightlySecurityException({ native, npm }, approvals, env, now),
    ).toThrow(/no named approval/);
  });

  it.each([
    [
      'an incomplete scan',
      { npm: change(npm, { scanCompleted: false }) },
      /incomplete/,
    ],
    [
      'another source',
      { npm: change(npm, { sourceSha: policy }) },
      /another source/,
    ],
    [
      'another policy',
      { native: change(native, { policySha: source }) },
      /another source/,
    ],
    ['swapped receipts', { native: npm, npm: native }, /incomplete/],
    [
      'a scan without a start time',
      { npm: change(npm, { auditedAt: undefined }) },
      /incomplete/,
    ],
    [
      'nothing to approve',
      { npm: change(npm, { passed: true }) },
      /no finding/,
    ],
    [
      'expired scans',
      { native: change(native, { startedAt: iso(now - 21600) }) },
      /expired/,
    ],
  ])('refuses %s', (_label, receipts, message) => {
    expect(() =>
      nightlySecurityException(
        { native, npm, ...receipts },
        [approval],
        env,
        now,
      ),
    ).toThrow(message);
  });

  it.each([
    [{ GITHUB_RUN_ATTEMPT: '2' }, /new dispatch/],
    [{ EXCEPTION_REASON: '  urgent  ' }, /reason/],
    [{ POLICY_SHA: '' }, /identity/],
  ])('refuses request %o', (changes, message) => {
    expect(() =>
      nightlySecurityException(
        { native, npm },
        [approval],
        { ...env, ...changes },
        now,
      ),
    ).toThrow(message);
  });

  it('waits for the protected environment and retains the record before release', () => {
    const { jobs } = load(
      readFileSync(
        resolve(import.meta.dirname, '../../.github/workflows/nightly.yml'),
        'utf8',
      ),
    ) as { jobs: Record<string, any> };
    const job = jobs['security-exception'];
    expect(job.environment).toBe(EXCEPTION_ENVIRONMENT);
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read' });
    for (const required of [
      "github.event_name == 'workflow_dispatch'",
      "inputs.security_exception_reason != ''",
      "needs.advisory.outputs.decision == ''",
    ])
      expect(job.if).toContain(required);
    const [bind, retain, release] = job.steps.slice(-3);
    expect(bind.run).toContain('/actions/runs/$GITHUB_RUN_ID/approvals');
    expect(bind.run).not.toContain('inputs.');
    expect(retain.with['if-no-files-found']).toBe('error');
    expect(release.id).toBe('decision');
  });
});
