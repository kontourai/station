import { isDeepStrictEqual } from 'node:util';
import {
  isSharedAgentRequest,
  isSharedThreadRef,
  type SharedAgentRequest,
  type SharedResultRef,
  type SharedThreadRef,
  type TaskRoomContextSnapshot,
} from '@kontourai/station-contracts/task-room-work';
import { z } from 'zod/v3';
import type { createTaskMemberAdmission } from '../../runtime/routes/task-member-admission.js';
import {
  captureSharedTaskStanding,
  recoverSharedTaskStanding,
  sharedTaskStandingReference,
} from '../identity/shared-task-standing.js';
import {
  type inspectSharedAgentConfiguration,
  resolveSharedAgentConfiguration,
  type SharedAgentSelection,
} from './task-room-shared-agent.js';
import type { SharedReservationOutcome } from './task-room-shared-reservation.js';
import {
  resolveSharedTaskRoomResult,
  type SharedResultReadAuthority,
} from './task-room-shared-result.js';
import type { TaskRoomWorkModule } from './task-room-work-module.js';

const text = z.string().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().positive().safe();
const generation = z.object({
  epoch: text,
  subject: text,
  generation: revision,
  digest,
});
const bindingSchema = z
  .object({
    actorId: text,
    standing: sharedTaskStandingReference,
    scope: z
      .object({
        stationId: text,
        localProjectId: text,
        localProjectSlug: text,
        portableProjectId: text,
      })
      .strict(),
    shareId: text,
    thread: z.custom<SharedThreadRef>(isSharedThreadRef),
    acceptedAt: z.string().datetime(),
    memberRevision: revision,
    modelId: text,
    agent: generation.extend({ kind: z.literal('agent') }).strict(),
    compute: generation.extend({ kind: z.literal('provider') }).strict(),
    definitionFingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    computeDigest: digest,
  })
  .strict()
  .refine(
    (b) =>
      b.actorId === b.standing.session.principalId &&
      b.scope.stationId === b.standing.device.environmentId &&
      b.scope.localProjectId === b.thread.projectId &&
      b.agent.epoch === b.compute.epoch,
  );
export type SharedAgentBinding = z.infer<typeof bindingSchema>;
type Binding = SharedAgentBinding;

export function validSharedAgentBinding(
  value: unknown,
  saved: SharedAgentRequest,
): value is Binding {
  const parsed = bindingSchema.safeParse(value);
  return (
    parsed.success &&
    parsed.data.agent.subject === saved.agentId &&
    parsed.data.modelId === saved.modelId &&
    parsed.data.actorId === saved.expectedActorId &&
    parsed.data.thread.taskCreatedAt === saved.taskCreatedAt &&
    (saved.target.kind === 'new-thread' ||
      isDeepStrictEqual(parsed.data.thread, saved.target.thread))
  );
}

type Sources = Parameters<typeof inspectSharedAgentConfiguration>[0] & {
  request: Request;
  owners: Parameters<typeof captureSharedTaskStanding>[0];
  access: ReturnType<typeof createTaskMemberAdmission>;
  work: TaskRoomWorkModule;
  selection: SharedAgentSelection;
  intent: SharedAgentRequest;
  thread: SharedThreadRef;
  currentThread(thread: SharedThreadRef): boolean;
  readBrief(): Promise<TaskRoomContextSnapshot | null | undefined>;
  resultAuthority(ref: SharedResultRef): SharedResultReadAuthority | undefined;
};

/**
 * Private reservation only. A replay must match the original approval and
 * generations. Any later inference still needs a fresh fingerprint check
 * against the exact Agent and provider it will invoke.
 */
export async function reserveSharedTaskAgent(
  input: Sources,
): Promise<SharedReservationOutcome<Binding>> {
  const {
    request,
    owners,
    access,
    work,
    agents,
    providers,
    generations,
    currentThread,
    readBrief,
    resultAuthority,
  } = input;
  const { selection, intent, thread } = structuredClone({
    selection: input.selection,
    intent: input.intent,
    thread: input.thread,
  });
  const {
    expectedActorId: actorId,
    scope,
    shareId,
    taskId,
    taskCreatedAt,
    agentId,
    modelId,
  } = selection;
  const task = { projectId: scope.localProjectId, taskId, taskCreatedAt };
  if (
    !isSharedAgentRequest(intent) ||
    !isSharedThreadRef(thread) ||
    thread.projectId !== task.projectId ||
    thread.taskId !== taskId ||
    thread.taskCreatedAt !== taskCreatedAt ||
    intent.expectedActorId !== actorId ||
    intent.agentId !== agentId ||
    intent.modelId !== modelId ||
    intent.taskCreatedAt !== taskCreatedAt ||
    (intent.target.kind === 'thread' &&
      !isDeepStrictEqual(thread, intent.target.thread))
  )
    return { kind: 'refused', reason: 'input' };

  const denied = { kind: 'refused', reason: 'access' } as const;
  let standing: ReturnType<typeof captureSharedTaskStanding>;
  try {
    standing = captureSharedTaskStanding(owners, request);
  } catch {
    return denied;
  }
  if (!standing || standing.principalId !== actorId) return denied;
  const original = standing;
  function currentMember() {
    if (!original.current() || currentThread(structuredClone(thread)) !== true)
      return;
    const admission = access.admit(request, taskId, 'execute');
    if (
      !admission ||
      admission.shareId !== shareId ||
      admission.taskCreatedAt !== taskCreatedAt ||
      admission.member.principal.id !== actorId ||
      !isDeepStrictEqual(admission.scope, scope)
    )
      return;
    return admission.member;
  }
  function currentBinding(binding: Binding, submitted: SharedAgentRequest) {
    try {
      return (
        isDeepStrictEqual(submitted, intent) &&
        binding.actorId === actorId &&
        binding.shareId === shareId &&
        binding.agent.subject === agentId &&
        binding.modelId === modelId &&
        isDeepStrictEqual(binding.scope, scope) &&
        isDeepStrictEqual(binding.thread, thread) &&
        isDeepStrictEqual(binding.standing, original.reference) &&
        currentMember()?.revision === binding.memberRevision &&
        !agents.isPluginOwnedAgent(agentId) &&
        generations.current(binding.agent) === true &&
        generations.current(binding.compute) === true
      );
    } catch {
      return false;
    }
  }

  let captured: Binding | undefined;
  return work.reserveShared<Binding>({
    task,
    actorId,
    intent,
    validBinding: validSharedAgentBinding,
    current: currentBinding,
    async capture() {
      const inspection = await access.inspectSharedAgent(
        request,
        {
          agents,
          providers,
          generations,
          captureStanding: () => original,
        },
        selection,
      );
      if (!inspection) return;
      const parsed = bindingSchema.safeParse({
        ...inspection,
        actorId,
        scope,
        shareId,
        thread,
        standing: original.reference,
        acceptedAt: new Date().toISOString(),
        modelId,
      });
      if (!parsed.success) return;
      captured = parsed.data;
      return captured;
    },
    async readContext() {
      const binding = captured;
      if (!binding || !currentBinding(binding, intent)) return;
      const brief = await readBrief();
      if (!brief || !currentBinding(binding, intent)) return;
      const results = [];
      for (const ref of intent.context.results) {
        const authority = resultAuthority(structuredClone(ref));
        if (!authority) return;
        const answer = await resolveSharedTaskRoomResult(ref, {
          current() {
            if (!currentBinding(binding, intent)) return;
            const result = authority.current();
            return result?.shareId === shareId &&
              isDeepStrictEqual(result.scope, scope)
              ? result
              : undefined;
          },
          findByProposal: (id) => authority.findByProposal(id),
        });
        if (!answer) return;
        results.push(answer);
      }
      return { brief, results };
    },
  });
}

// Recovery is based on the retained account and Device, even if the original
// tab has closed. A replacement cookie, approval or edited Agent cannot stand
// in for them. Callers must also fence the exact journal operation and claim.
export async function recoverSharedAgentApproval(
  sources: Pick<
    Sources,
    | 'owners'
    | 'access'
    | 'agents'
    | 'providers'
    | 'generations'
    | 'currentThread'
  >,
  original: Binding,
  submitted: SharedAgentRequest,
  signal: AbortSignal,
) {
  try {
    const intent = structuredClone(submitted);
    const binding = structuredClone(original);
    if (
      !isSharedAgentRequest(intent) ||
      !validSharedAgentBinding(binding, intent)
    )
      return;
    const {
      actorId,
      standing,
      scope,
      thread,
      agent,
      compute,
      memberRevision,
      shareId,
      modelId,
    } = binding;
    const account = await recoverSharedTaskStanding(
      sources.owners,
      standing,
      signal,
    );
    if (!account || account.principalId !== actorId) return;
    const shares = new Map([[thread.taskId, shareId]]);
    function currentMember() {
      if (
        signal.aborted ||
        !account?.current() ||
        !sources.generations.current(agent) ||
        !sources.generations.current(compute) ||
        sources.agents.isPluginOwnedAgent(agent.subject) ||
        sources.currentThread(structuredClone(thread)) !== true
      )
        return;
      const admitted = sources.access.admitPrincipal(
        actorId,
        thread.taskId,
        'execute',
        shares,
      );
      if (
        !admitted ||
        admitted.shareId !== shareId ||
        admitted.taskCreatedAt !== thread.taskCreatedAt ||
        admitted.member.revision !== memberRevision ||
        !isDeepStrictEqual(admitted.scope, scope)
      )
        return;
      return admitted.member;
    }
    const value = await resolveSharedAgentConfiguration(
      sources,
      {
        expectedActorId: actorId,
        scope,
        taskId: thread.taskId,
        taskCreatedAt: thread.taskCreatedAt,
        shareId,
        agentId: agent.subject,
        modelId,
      },
      currentMember,
    );
    if (
      !value ||
      !isDeepStrictEqual(value.approval, {
        memberRevision,
        agent,
        compute,
        definitionFingerprint: binding.definitionFingerprint,
        computeDigest: binding.computeDigest,
      }) ||
      !currentMember()
    )
      return;
    return {
      instructions: value.instructions,
      current(candidate: Binding, request: SharedAgentRequest) {
        try {
          return (
            isDeepStrictEqual(binding, candidate) &&
            isDeepStrictEqual(intent, request) &&
            !!currentMember()
          );
        } catch {
          return false;
        }
      },
    };
  } catch {
    return undefined;
  }
}
