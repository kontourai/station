import { digestOfValue } from './open-factory-review-host.js';
import type { OpenFactoryTaskRecord } from './open-factory-run-service.js';
import type { RunRecord } from './open-factory-run-view.js';

export function taskBrief(task: OpenFactoryTaskRecord) {
  const {
    id,
    createdAt,
    projectId,
    title,
    description,
    agentId,
    skillName,
    workItemRef,
  } = task;
  return {
    id,
    createdAt,
    projectId,
    title,
    description,
    agentId: agentId ?? null,
    skillName: skillName ?? null,
    workItemRef: workItemRef ?? null,
  };
}

export interface FactoryPolicy {
  projectId: string;
  slug: string;
  runId: string;
  by: string;
  at: string;
}

/** A change to the definition, mapping, vocabulary or required answer needs
 * deliberate replacement. A later refusal supersedes an earlier approval. */
function policyKey(run: RunRecord) {
  return digestOfValue({
    project: run.projectId,
    commit: run.definition.commit,
    checkout: run.checkoutDigest ?? null,
    change: run.request.change ?? null,
    plan: run.planDigest,
    configuration: run.local?.configurationDigest ?? null,
    model: run.local?.modelDigest ?? null,
    tag: run.local?.modelId ?? null,
    agent: run.local?.agentId ?? null,
    answers: run.request.gates,
    required: run.local?.subject?.requiredAnswer ?? null,
  });
}

export function approvedTaskRun(run: RunRecord) {
  const answer = run.local?.subject?.requiredAnswer;
  return (
    !!answer &&
    run.state.status === 'completed' &&
    run.responses.length > 0 &&
    run.responses.every((x) => x.answer === answer) &&
    run.responses.length ===
      run.plan.stages.reduce((n, s) => n + s.pauses.length, 0) &&
    run.plan.stages.every((s) => run.outputs[`${s.name}#1`]?.inference?.turnId)
  );
}

export function policyApproval(
  data: {
    runs: RunRecord[];
    grants: { id: string; revokedAt: string | null }[];
  },
  policy: FactoryPolicy,
  task: OpenFactoryTaskRecord,
) {
  const anchor = data.runs.find(
    (run) => run.id === policy.runId && run.projectId === policy.projectId,
  );
  const run = [...data.runs]
    .reverse()
    .find(
      (run) =>
        run.projectId === policy.projectId &&
        run.local?.subject?.taskId === task.id,
    );
  if (
    !anchor ||
    !run ||
    !approvedTaskRun(run) ||
    run.local?.taskDigest !== digestOfValue(taskBrief(task)) ||
    policyKey(run) !== policyKey(anchor) ||
    !data.grants.some(
      (grant) => grant.id === run.grantId && grant.revokedAt === null,
    )
  )
    return;
  return run;
}
