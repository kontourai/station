import { pullRequestFeedbackKey } from '@kontourai/station-contracts/pull-request-feedback';
import { describe, expect, it } from 'vitest';
import { landingOverhead } from '../landing-tax.js';

const keep = {
  taskId: 'task',
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'org', name: 'repo' },
  ref: '1',
};
const createdAt = '2026-12-01T01:00:00Z';
const closedAt = '2026-12-01T02:00:00Z';
const receipt = {
  id: 'a',
  pricing: { status: 'unpriced' as const },
  stationId: 'local',
  provider: 'claude',
  taskId: 'task',
  inputTokens: 10,
  outputTokens: 5,
  occurredAt: createdAt,
};
const snapshot = {
  title: 'owner only',
  pullRequestState: 'CLOSED',
  createdAt,
  closedAt,
};
const key = pullRequestFeedbackKey(keep);
describe('landing overhead coverage', () => {
  it('omits amounts when attribution is ambiguous or timing evidence is absent', () => {
    const snapshots = new Map([[key, snapshot]]);
    const ambiguous = landingOverhead(
      [receipt],
      [keep, { ...keep, ref: '2' }],
      snapshots,
    );
    const missing = landingOverhead(
      [receipt],
      [keep],
      new Map([[key, { ...snapshot, createdAt: undefined }]]),
    );
    for (const result of [ambiguous, missing]) {
      expect(result.unmatchedReceipts).toBe(1);
      expect(result).not.toHaveProperty('postPrOpenTokens');
      expect(result).not.toHaveProperty('landingTaxRatio');
    }
  });
  it('counts one closed PR across duplicate links and excludes usage after close', () => {
    const report = landingOverhead(
      [
        receipt,
        { ...receipt, id: 'b', occurredAt: closedAt },
        { ...receipt, id: 'c', occurredAt: '2026-12-01T02:01:00Z' },
        { ...receipt, id: 'd', outputTokens: undefined },
      ],
      [keep, keep],
      new Map([[key, snapshot]]),
    );
    expect(report).toMatchObject({
      attributedReceipts: 2,
      unsupportedReceipts: 1,
      afterCloseReceipts: 1,
      observedClosedUnmergedPrs: 1,
      observedMergedPrs: 0,
      closedUnmergedTokens: 30,
      postPrOpenTokens: 30,
      prePrOpenTokens: 0,
      landingTaxRatio: 1,
    });
  });
  it('uses merge time and keeps a measured zero distinct from unknown', () => {
    const report = landingOverhead(
      [
        { ...receipt, inputTokens: 0, outputTokens: 0 },
        { ...receipt, id: 'b', occurredAt: closedAt },
      ],
      [keep],
      new Map([
        [key, { ...snapshot, pullRequestState: 'MERGED', mergedAt: createdAt }],
      ]),
    );
    expect(report).toMatchObject({
      attributedReceipts: 1,
      afterCloseReceipts: 1,
      observedMergedPrs: 1,
      closedUnmergedTokens: 0,
      postPrOpenTokens: 0,
    });
    expect(report).not.toHaveProperty('landingTaxRatio');
  });
});
