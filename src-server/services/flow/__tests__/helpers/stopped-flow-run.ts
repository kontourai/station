import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSyntheticTrustBundle } from '../../../evidence/trust-bundle.js';
import type { FlowRunService } from '../../flow-run-service.js';

export const STOPPED_GATE = 'implement-gate';

function definition(id: string, names: { title?: string; label?: string }) {
  return {
    id,
    version: '1',
    ...(names.title ? { title: names.title } : {}),
    steps: [
      {
        id: 'implement',
        next: 'publish',
        ...(names.label ? { label: names.label } : {}),
      },
      { id: 'publish', next: null },
    ],
    gates: {
      [STOPPED_GATE]: {
        step: 'implement',
        expects: [
          {
            id: 'scoped-diff',
            kind: 'trust.bundle',
            required: true,
            description: 'The change stays within the plan.',
            bundle_claim: {
              claimType: 'quality.tests',
              accepted_statuses: ['assumed'],
            },
          },
        ],
        on_route_back: { default: 'implement' },
        route_back_policy: { max_attempts: 2, on_exceeded: 'block' },
      },
    },
  };
}

/** Makes a folder a Flow workspace with one definition: two attempts, then stop. */
export function writeFlowDefinition(
  cwd: string,
  id = 'small-change',
  names: { title?: string; label?: string } = {},
) {
  mkdirSync(join(cwd, '.flow', 'definitions'), { recursive: true });
  writeFileSync(
    join(cwd, '.flow', 'config.json'),
    JSON.stringify({ schema_version: '0.1' }),
  );
  writeFileSync(
    join(cwd, '.flow', 'definitions', `${id}.json`),
    JSON.stringify(definition(id, names)),
  );
}

/** Uses up a run's two attempts, and stops it with the third. */
export async function stopFlowRun(
  flow: FlowRunService,
  cwd: string,
  runId: string,
  id = 'small-change',
  tries = 3,
) {
  await flow.startRun(cwd, { definition: id, runId });
  for (let attempt = 1; attempt <= tries; attempt++) {
    const file = join(cwd, `${runId}-${attempt}.json`);
    writeFileSync(
      file,
      JSON.stringify(
        buildSyntheticTrustBundle({
          claimType: 'quality.tests',
          subjectId: runId,
        }),
      ),
    );
    await flow.attachEvidence(cwd, runId, {
      gate: STOPPED_GATE,
      file,
      status: 'failed',
    });
    await flow.evaluate(cwd, runId, STOPPED_GATE);
  }
}
