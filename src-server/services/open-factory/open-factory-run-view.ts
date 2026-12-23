/** Project a stored run into the operator view without advancing the reducer. */
import {
  type OpenFactoryPlan,
  type OpenFactoryRunState,
} from '@kontourai/flow-agents/open-factory-plan';
import {
  OPEN_FACTORY_RUN_VIEW_FORMAT,
  type OpenFactoryChangeView,
  type OpenFactoryDefinitionView,
  type OpenFactoryRunStatus,
  type OpenFactoryRunView,
  type OpenFactoryStageOutput,
} from '@kontourai/station-contracts/open-factory-run';
import { LOCAL_HOST } from './open-factory-agent-host.js';
import {
  notesRequiredFor,
  planView,
  READ_ONLY_REVIEW_HOST,
} from './open-factory-review-host.js';
import type { BoundRequest } from './open-factory-run-preview.js';

export interface RunRecord {
  local?: OpenFactoryRunView['local'];
  claim?: string;
  checkoutDigest?: string;
  subjectCreatedAt?: string;
  id: string;
  revision: number;
  projectId: string;
  task: { id: string; createdAt: string };
  grantId: string;
  idempotencyKey: string;
  launchedBy: string;
  launchedAt: string;
  updatedAt: string;
  request: BoundRequest;
  reviewDigest: string;
  definition: OpenFactoryDefinitionView;
  change: OpenFactoryChangeView | null;
  plan: OpenFactoryPlan;
  planDigest: string;
  state: OpenFactoryRunState;
  outputs: Record<string, OpenFactoryStageOutput>;
  responses: OpenFactoryRunView['responses'];
  cancellation: OpenFactoryRunView['cancellation'];
  attention: OpenFactoryRunView['attention'];
  taskStatus: OpenFactoryRunView['taskStatus'];
}

export function openGate(run: RunRecord) {
  const cursor = run.state.cursor;
  if (run.state.status !== 'active' || cursor?.phase !== 'pause') return null;
  const stage = run.plan.stages.find((entry) => entry.name === cursor.stage);
  const pause = stage?.pauses[cursor.index];
  return stage && pause ? { stage, pause, cursor } : null;
}

export function factoryRunView(
  run: RunRecord,
  grantRevokedAt: string | null,
): OpenFactoryRunView {
  const open = openGate(run);
  const host = run.request.local ? LOCAL_HOST : READ_ONLY_REVIEW_HOST;
  const stages = run.plan.stages.map((stage) => {
    const attempts: OpenFactoryRunView['stages'][number]['attempts'] = [];
    for (const record of run.state.history) {
      if (record.type === 'stage-started' && record.stage === stage.name)
        attempts.push({
          attempt: record.attempt,
          worker: stage.worker,
          status: 'running',
          outputDigest: null,
          output: null,
        });
      if (
        (record.type === 'stage-completed' || record.type === 'stage-failed') &&
        record.stage === stage.name
      ) {
        const attempt = attempts.find(
          (entry) => entry.attempt === record.attempt,
        );
        if (attempt) {
          attempt.status =
            record.type === 'stage-completed' ? 'completed' : 'failed';
          attempt.outputDigest =
            record.type === 'stage-completed' ? record.output : null;
          attempt.output =
            run.outputs[`${stage.name}#${record.attempt}`] ?? null;
        }
      }
    }
    return { name: stage.name, attempts };
  });
  return {
    format: OPEN_FACTORY_RUN_VIEW_FORMAT,
    ...(run.local ? { local: run.local } : {}),
    id: run.id,
    revision: run.revision,
    status: run.state.status as OpenFactoryRunStatus,
    project: { id: run.projectId },
    task: { ...run.task },
    grantId: run.grantId,
    grantRevokedAt,
    launchedBy: run.launchedBy,
    launchedAt: run.launchedAt,
    updatedAt: run.updatedAt,
    provenance: {
      commit: run.request.revision,
      root: run.definition.root,
      factoryDigest: run.plan.binding.factoryDigest,
      planDigest: run.planDigest,
      configurationDigest: run.plan.binding.configurationDigest,
      reviewDigest: run.reviewDigest,
      specVersion: run.plan.binding.specVersion,
      specRevision: run.plan.binding.specRevision,
      host: { ...run.plan.binding.host },
      stageHost: {
        id: host.id,
        version: host.version,
      },
    },
    definition: run.definition,
    change: run.change,
    plan: planView(run.plan, run.request.mapping.workers, run.request.gates),
    cursor: run.state.cursor ? { ...run.state.cursor } : null,
    pending: open
      ? {
          kind: 'human-response',
          stage: open.stage.name,
          attempt: open.cursor.attempt,
          gate: open.pause.gate,
          prompt: open.pause.prompt,
          outputs: open.pause.outputs,
          answers: [...(open.pause.answers ?? [])],
          notesRequired: notesRequiredFor(
            run.request.gates,
            open.stage.name,
            open.pause.gate,
          ),
        }
      : null,
    attention: run.attention,
    stages,
    history: run.state.history.map((record) => ({ ...record })),
    responses: run.responses.map((response) => ({ ...response })),
    cancellation: run.cancellation,
    taskStatus: run.taskStatus,
  };
}
