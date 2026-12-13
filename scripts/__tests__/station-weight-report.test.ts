import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { expect, test } from 'vitest';
import { weightReport } from '../bench/station-weight-report.mjs';

const revision = 'a'.repeat(40);
const baseline = JSON.parse(
  readFileSync(
    join(__dirname, '../bench/station-weight-baseline.json'),
    'utf8',
  ),
);
function fixture() {
  const measured = (value: number) => ({ status: 'measured', value });
  return {
    kind: 'station-weight',
    schemaVersion: 2,
    reportOnly: true,
    dirty: false,
    sourceRevision: revision,
    host: { fingerprint: '0123456789abcdef', cpuModel: 'PRIVATE' },
    settings: { idleSessions: 5 },
    outcome: 'completed',
    gate: { passed: true },
    repoRules: { claudeMd: true, agentsMd: true },
    metrics: {
      ...Object.fromEntries(
        Object.entries<number>(baseline.request.values).map(([id, n]) => [
          id,
          measured(n),
        ]),
      ),
      serverReadyMs: { ...measured(5400), launcherOutputTail: ['PRIVATE'] },
      idleCpuPercent: measured(0.1),
      restMemoryBytes: { ...measured(700000000), basis: 'rss' },
      idleSessionsMemoryBytes: {
        ...measured(1200000000),
        basis: 'rss',
        sessions: 5,
        byRole: [
          { role: 'claude', memoryBytes: 500000000, processCount: 3 },
          { role: 'PRIVATE', memoryBytes: 700000000, processCount: 1 },
        ],
      },
      leftoverAfterStopMemoryBytes: measured(0),
    },
    requestConversation: {
      status: 'measured',
      turns: [1, 2, 3].map((ordinal) => ({
        ordinal,
        status: 'measured',
        prompt: 'PRIVATE',
        stationAdded: {
          addedText: { bytes: ordinal * 50, excerpts: ['PRIVATE'] },
        },
      })),
    },
  };
}

test('reports five-session weight independently of host budgets and publishes only selected fields', () => {
  const report = weightReport(fixture(), baseline, revision);
  expect(report.passed).toBe(true);
  expect(report.requests).toHaveLength(4);
  expect(report.addedTextBytesByTurn).toEqual([50, 100, 150]);
  expect(report.claude).toEqual({ memoryBytes: 500000000, processCount: 3 });
  expect(JSON.stringify(report)).not.toContain('PRIVATE');
});

test('retains measured regressions and fails on a new side call or a surviving process', () => {
  const result = fixture();
  Object.assign(result.metrics, {
    'request.sideCallCount': { status: 'measured', value: 1 },
  });
  const report = weightReport(result, baseline, revision);
  expect(report.passed).toBe(false);
  expect(report.requests).toContainEqual(
    expect.objectContaining({
      id: 'request.sideCallCount',
      verdict: 'FAIL',
      value: 1,
    }),
  );
  const survivor = fixture();
  survivor.metrics.leftoverAfterStopMemoryBytes.value = 1;
  expect(weightReport(survivor, baseline, revision).passed).toBe(false);
});

test('rejects stale, incomplete and incomparable evidence', () => {
  const result = fixture();
  expect(() => weightReport(result, baseline, 'b'.repeat(40))).toThrow(
    /clean measurement/,
  );
  expect(() =>
    weightReport({ ...result, dirty: true }, baseline, revision),
  ).toThrow(/clean measurement/);
  expect(() => weightReport(result, { schemaVersion: 2 }, revision)).toThrow(
    /baseline/,
  );
  result.metrics.serverReadyMs.status = 'not_measured';
  expect(() => weightReport(result, baseline, revision)).toThrow(
    /serverReadyMs/,
  );
  const short = fixture();
  short.requestConversation.turns.pop();
  expect(() => weightReport(short, baseline, revision)).toThrow(/three paired/);
  const rules = fixture();
  rules.repoRules.agentsMd = false;
  expect(() => weightReport(rules, baseline, revision)).toThrow(/instructions/);
  const wrong = fixture();
  wrong.metrics.idleSessionsMemoryBytes.sessions = 3;
  expect(() => weightReport(wrong, baseline, revision)).toThrow(/five idle/);
});

const workflow = load(
  readFileSync(
    join(__dirname, '../../.github/workflows/station-weight.yml'),
    'utf8',
  ),
) as {
  permissions: unknown;
  on: Record<string, unknown>;
  jobs: {
    measure: {
      steps: Array<{
        uses?: string;
        with?: { path?: string; 'node-version-file'?: string | boolean };
      }>;
    };
  };
};

test('only setup-node selects the Node runtime for the isolated launcher', () => {
  const { steps } = workflow.jobs.measure;
  const versionFile = (action: string) =>
    steps.find((step) => step.uses?.startsWith(`${action}@`))?.with?.[
      'node-version-file'
    ];
  expect(versionFile('actions/setup-node')).toBe('.nvmrc');
  expect(versionFile('pnpm/setup')).toBe(false);
});

test('release and branch automation upload only the summary from a read-only job', () => {
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(Object.keys(workflow.on)).toEqual(
    expect.arrayContaining(['workflow_call', 'push', 'workflow_dispatch']),
  );
  expect(
    workflow.jobs.measure.steps
      .filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
      .map((step) => step.with?.path),
  ).toEqual([`\${{ runner.temp }}/weight-summary.json`]);
});
