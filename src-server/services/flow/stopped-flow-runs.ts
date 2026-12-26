import {
  FLOW_EXCEPTION_CHECK_WINDOW_MS,
  isRetiredFlowDefinition,
} from '@kontourai/station-contracts';
import type { GateExceptionAttentionItem } from '@kontourai/station-contracts/attention';
import { gateExceptionInstance } from '@kontourai/station-contracts/attention-request-instance';
import { errorMessage } from '../../utils/error-message.js';
import type { FlowRunService } from './flow-run-service.js';

/**
 * Runs read per Project, newest first. A Project that holds more stopped runs
 * than this has a list to look at, not a question to answer.
 */
const MAX_STOPPED_RUNS_PER_PROJECT = 20;

export interface FlowRunProject {
  slug: string;
  workingDirectory?: string;
}

/** One gate that has used up its attempts: its run waits for a person. */
export interface StoppedFlowRun {
  projectSlug: string;
  runId: string;
  definitionId: string;
  gateId: string;
  attempt?: number;
  step: NonNullable<GateExceptionAttentionItem['step']>;
  run: NonNullable<GateExceptionAttentionItem['run']>;
  missing: NonNullable<GateExceptionAttentionItem['missing']>;
  /** When the last attempt failed. */
  stoppedAt?: string;
  /** A time of this run that never moves, for a run with no dated stop. */
  startedAt: string;
}

type FlowRuns = Pick<
  FlowRunService,
  'listRuns' | 'getRunConsole' | 'settleAcceptedException'
>;
type FlowConsole = Awaited<ReturnType<FlowRunService['getRunConsole']>>;
type FlowGate = FlowConsole['gates'][number];

/** A name worth showing: not empty, and not the id said a second time. */
function named(value: string | null | undefined, id: string) {
  const name = value?.trim();
  return name && name !== id ? name : undefined;
}

/**
 * Flow dates every transition, and a run that is out of attempts refuses to be
 * evaluated again, so the transition of the gate's current attempt is the stop.
 */
function stoppedAt(flow: FlowConsole, gate: FlowGate): string | undefined {
  return (
    flow.transitions.find(
      (transition) =>
        transition.gate_id === gate.id &&
        transition.raw.attempt === gate.attempt &&
        transition.at,
    )?.at ?? undefined
  );
}

function stoppedGates(
  projectSlug: string,
  runId: string,
  flow: FlowConsole,
): StoppedFlowRun[] {
  const open = new Set(flow.open_gates);
  return flow.gates
    .filter(
      (gate) =>
        gate.status === 'block' &&
        gate.limit_exceeded === true &&
        !gate.accepted_exception_id &&
        open.has(gate.id),
    )
    .map((gate) => {
      const missing = gate.expectations.filter(
        (expectation) =>
          expectation.required && gate.missing.includes(expectation.id),
      );
      const description = missing[0]?.description?.trim();
      const label = named(
        flow.steps.find((step) => step.id === gate.step_id)?.label,
        gate.step_id,
      );
      const title = named(flow.definition.title, flow.definition.id);
      const subject = named(flow.run.subject, runId);
      const stopped = stoppedAt(flow, gate);
      return {
        projectSlug,
        runId,
        definitionId: flow.definition.id,
        gateId: gate.id,
        ...(gate.attempt === undefined ? {} : { attempt: gate.attempt }),
        step: { id: gate.step_id, ...(label ? { label } : {}) },
        run: {
          id: runId,
          ...(title ? { title } : {}),
          ...(subject ? { subject } : {}),
        },
        missing: {
          ...(description ? { description } : {}),
          more: Math.max(0, missing.length - 1),
        },
        ...(stopped ? { stoppedAt: stopped } : {}),
        startedAt:
          flow.transitions.find((transition) => transition.at)?.at ??
          new Date(0).toISOString(),
      };
    });
}

/**
 * Every run that is out of attempts, found by Project. A run need not belong
 * to a chat: `station flow` and other tools start runs in a Project's folder.
 *
 * A folder two Projects share is read once per Project, because each has its
 * own readers. One unreadable Project or run never hides the others.
 *
 * A run whose accepted exception does not count yet is checked on the way.
 */
export async function listStoppedFlowRuns(
  flowRuns: FlowRuns,
  projects: readonly FlowRunProject[],
  logger?: { warn(message: string, meta?: Record<string, unknown>): void },
): Promise<StoppedFlowRun[]> {
  const stopped = await Promise.all(
    projects.map(async ({ slug, workingDirectory }) => {
      if (!workingDirectory) return [];
      try {
        const runs = await flowRuns.listRuns(workingDirectory);
        for (const { run_id: runId } of runs.filter(
          // A run changes with its acceptance at the latest, so one untouched
          // for longer has no exception Station still checks.
          ({ status, updated_at: changed }) =>
            status === 'accepted_by_exception' &&
            Date.now() - Date.parse(changed ?? '') <
              FLOW_EXCEPTION_CHECK_WINDOW_MS,
        ))
          await flowRuns
            .settleAcceptedException(workingDirectory, runId)
            .catch((error) =>
              logger?.warn('Could not read an excepted Flow run', {
                projectSlug: slug,
                runId,
                error: errorMessage(error),
              }),
            );
        const blocked = runs
          .filter(
            (run) =>
              run.status === 'blocked' &&
              !isRetiredFlowDefinition(run.definition_id),
          )
          .slice(0, MAX_STOPPED_RUNS_PER_PROJECT);
        const gates = await Promise.all(
          blocked.map(async ({ run_id: runId }) => {
            try {
              return stoppedGates(
                slug,
                runId,
                await flowRuns.getRunConsole(workingDirectory, runId),
              );
            } catch (error) {
              logger?.warn('Could not read a blocked Flow run', {
                projectSlug: slug,
                runId,
                error: errorMessage(error),
              });
              return [];
            }
          }),
        );
        return gates.flat();
      } catch (error) {
        logger?.warn('Could not list the Flow runs of a Project', {
          projectSlug: slug,
          error: errorMessage(error),
        });
        return [];
      }
    }),
  );
  return stopped.flat();
}

/** The Inbox entry for a stopped run: a person accepts it, or looks why. */
export function stoppedFlowRunAttention(
  stopped: StoppedFlowRun,
): GateExceptionAttentionItem {
  const { projectSlug, runId, gateId, missing, step, run } = stopped;
  const at = stopped.stoppedAt ?? stopped.startedAt;
  const sentence = missing.description
    ? `Missing: ${missing.description}`
    : 'A required check is missing.';
  return {
    // Run ids are only unique within a Project.
    id: `gate-exception:${projectSlug}:${runId}:${gateId}`,
    kind: 'gate-exception',
    requestInstanceId: gateExceptionInstance(
      projectSlug,
      runId,
      gateId,
      stopped.attempt,
    ),
    title: `${run.title ?? stopped.definitionId} stopped at “${step.label ?? step.id}”`,
    body: missing.more > 0 ? `${sentence} And ${missing.more} more.` : sentence,
    createdAt: at,
    // Snoozing and setting aside end when this gets newer: on a new stop only.
    updatedAt: at,
    projectSlug,
    openHref: `/projects/${encodeURIComponent(projectSlug)}/flow-console?run=${encodeURIComponent(runId)}`,
    source: { runId, gateId, projectSlug },
    limitExceeded: true,
    missing,
    step,
    run,
    ...(stopped.stoppedAt ? { stoppedAt: stopped.stoppedAt } : {}),
  };
}
