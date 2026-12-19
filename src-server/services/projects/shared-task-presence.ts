import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  PROJECT_SHARED_TASK_PRESENCE_VERSION,
  type ProjectSharedTaskPresence,
  type ProjectSharedTaskPresenceCommand,
} from '@kontourai/station-contracts/project-shared-task';
import type { createTaskMemberAdmission } from '../../runtime/routes/task-member-admission.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { principalForDeviceBinding } from '../access/device-binding-principal.js';
import {
  captureSharedTaskStanding,
  recoverSharedTaskStanding,
} from '../identity/shared-task-standing.js';
import type { ProjectSharedTaskReference } from './project-shared-task-service.js';

type Target = ProjectSharedTaskReference & { principalId: string };
type Access = ReturnType<typeof createTaskMemberAdmission>;
interface PresencePorts {
  owners: Parameters<typeof captureSharedTaskStanding>[0];
  access: Pick<Access, 'admit' | 'admitPrincipal'>;
  enabled(): boolean;
  generation(): number;
  mayAccess(
    request: Request,
    method: 'GET' | 'POST',
    slug: string,
    taskId: string,
  ): boolean;
}

type PresenceHint =
  | 'presence-available'
  | 'presence-changed'
  | 'presence-unavailable';

type Lease = {
  principalId: string;
  visitId: string;
  leaseId: string;
  generation: string;
  label: string;
  publicKey: string;
  expires: number;
  sequence: number;
  typingUntil?: number;
  timer?: ReturnType<typeof setTimeout>;
  current(): boolean;
};

type Observer = {
  principalId: string;
  current(): boolean;
  notify(hint: PresenceHint): void;
};

function admitted(
  expected: Target,
  actual: ReturnType<Access['admit']>,
  revision: number,
) {
  return (
    actual?.member.principal.id === expected.principalId &&
    actual.member.revision === revision &&
    actual.member.status === 'active' &&
    actual.member.actions.includes('view') &&
    actual.shareId === expected.shareId &&
    actual.taskCreatedAt === expected.task.createdAt &&
    isDeepStrictEqual(actual.scope, expected.project)
  );
}

function safe(test: () => boolean) {
  try {
    return test() === true;
  } catch {
    return false;
  }
}

// The lease retains an independently revocable standing witness. Do not
// retain the issuing HTTP request, its cookie, or its credential.
function leaseWitness(
  access: PresencePorts['access'],
  target: Target,
  revision: number,
  standing: () => boolean,
) {
  return () =>
    standing() &&
    admitted(
      target,
      access.admitPrincipal(
        target.principalId,
        target.task.id,
        'view',
        new Map(),
      ),
      revision,
    );
}

// No record for a private reader. A second Device shares the person's
// existing alias. There are at most 32 published people and 900 aliases.
function participantLabel(
  leases: Set<Lease> | undefined,
  principalId: string,
  seed: number,
) {
  const used = new Set<string>();
  for (const lease of leases ?? []) {
    if (lease.principalId === principalId) return lease.label;
    used.add(lease.label);
  }
  let slot = seed % 900;
  while (used.has(`Participant ${100 + slot}`)) slot = (slot + 1) % 900;
  return `Participant ${100 + slot}`;
}

export function createSharedTaskPresence(ports: PresencePorts) {
  const lifetime = new AbortController();
  const secret = randomBytes(32);
  const visits = new Map<string, Set<Lease>>();
  const watchers = new Map<string, Set<Observer>>();
  let sweep: ReturnType<typeof setInterval> | undefined;
  let epoch = ports.generation();
  let leaseCount = 0;
  let observerCount = 0;

  function stopWhenIdle() {
    if (!leaseCount && !observerCount) {
      clearInterval(sweep);
      sweep = undefined;
    }
  }

  function wake(key: string, changed: boolean, pulse = false) {
    const observers = watchers.get(key);
    if (!observers) return;
    for (const observer of observers) {
      if (!safe(observer.current)) {
        observers.delete(observer);
        observerCount--;
        observer.notify('presence-unavailable');
      } else if (
        changed ||
        (pulse &&
          [...(visits.get(key) ?? [])].some(
            (lease) => lease.principalId !== observer.principalId,
          ))
      )
        observer.notify('presence-changed');
    }
    if (!observers.size) watchers.delete(key);
    stopWhenIdle();
  }

  // A lease expires independently of typing. Timer closures retain no request.
  function clearTyping(lease: Lease) {
    clearTimeout(lease.timer);
    delete lease.timer;
    delete lease.typingUntil;
  }

  function typing(
    key: string,
    lease: Lease,
    sequence: number,
    active: boolean,
  ) {
    clearTyping(lease);
    lease.sequence = sequence;
    if (active) {
      lease.typingUntil = performance.now() + 5_000;
      lease.timer = setTimeout(() => {
        if (lease.sequence !== sequence || !lease.typingUntil) return;
        clearTyping(lease);
        if (enabled()) wake(key, true);
      }, 5_000);
      lease.timer.unref?.();
    }
    wake(key, true);
  }

  function prune(key: string) {
    const leases = visits.get(key);
    const now = performance.now();
    if (!leases) return false;
    const departed = new Set<string>();
    let stopped = false;
    for (const lease of leases) {
      const expired = lease.expires <= now || !safe(lease.current);
      if (lease.typingUntil && (expired || lease.typingUntil <= now)) {
        clearTyping(lease);
        stopped = true;
      }
      if (expired) {
        departed.add(lease.principalId);
        leases.delete(lease);
        leaseCount--;
      }
    }
    if (!leases.size) visits.delete(key);
    for (const lease of leases) departed.delete(lease.principalId);
    stopWhenIdle();
    return stopped || departed.size > 0;
  }

  function reset() {
    for (const leases of visits.values())
      for (const lease of leases) clearTyping(lease);
    visits.clear();
    leaseCount = 0;
    for (const observers of watchers.values())
      for (const observer of observers) observer.notify('presence-unavailable');
    watchers.clear();
    observerCount = 0;
    clearInterval(sweep);
    sweep = undefined;
  }

  function enabled() {
    const generation = ports.generation();
    const active = !lifetime.signal.aborted && safe(ports.enabled);
    if (!active || generation !== epoch) {
      reset();
      epoch = generation;
    }
    return active;
  }

  function refresh(pulse = false) {
    if (!enabled()) return;
    for (const key of new Set([...visits.keys(), ...watchers.keys()]))
      wake(key, prune(key), pulse);
    stopWhenIdle();
  }

  function startSweep() {
    sweep ??= setInterval(() => refresh(true), 10_000);
    sweep.unref?.();
  }

  function open(request: Request, target: Target) {
    if (!enabled()) return;
    const start = epoch;
    const { principalId, project, task, shareId } = target;
    const slug = project.localProjectSlug;
    const device = getRuntimeAuthenticatedRequestPrincipal(request);
    const session = ports.owners.accounts.captureSharedTaskSession(request);
    const admission = ports.access.admit(request, task.id, 'view');
    if (
      device?.kind !== 'credential' ||
      device.authority !== 'device-credential' ||
      device.deviceKind !== 'device' ||
      !device.deviceId ||
      session?.principalId !== principalId ||
      !admission
    )
      return;
    const revision = admission.member.revision;
    const current = () =>
      safe(() => {
        if (
          request.signal.aborted ||
          lifetime.signal.aborted ||
          ports.generation() !== start ||
          !ports.enabled() ||
          getRuntimeAuthenticatedRequestPrincipal(request) !== device ||
          !session.current() ||
          !ports.mayAccess(request, 'GET', slug, task.id)
        )
          return false;
        const paired = ports.owners.pairing.identifyDevice(device.credential);
        const binding = paired?.principalBinding;
        return (
          paired?.id === device.deviceId &&
          paired?.credentialKind !== 'personal-token' &&
          !!binding &&
          'kind' in binding &&
          binding.kind === 'account' &&
          principalForDeviceBinding(binding).id === principalId &&
          admitted(
            target,
            ports.access.admit(request, task.id, 'view'),
            revision,
          )
        );
      });
    if (!current()) return;
    const key = JSON.stringify([
      start,
      project.stationId,
      project.localProjectId,
      slug,
      project.portableProjectId,
      task.id,
      task.createdAt,
      shareId,
    ]);
    const digest = (...parts: unknown[]) =>
      createHmac('sha256', secret)
        .update(JSON.stringify([key, ...parts]))
        .digest();
    // Bind consent to the exact alias shown. A newly occupied alias requires
    // a fresh read before publishing; never silently pick a different one.
    if (prune(key)) wake(key, true);
    const seed = digest('alias', principalId).readUInt32BE();
    const label = participantLabel(visits.get(key), principalId, seed);
    const token = digest(
      'consent',
      label,
      session.reference,
      device.deviceId,
      revision,
    ).toString('hex');
    const generation = `${token.slice(0, 8)}-${token.slice(8, 12)}-4${token.slice(13, 16)}-8${token.slice(17, 20)}-${token.slice(20, 32)}`;
    const canPublish = () => ports.mayAccess(request, 'POST', slug, task.id);

    const supportsTyping = request.headers.get('X-Station-Typing') === '1';
    const canType = () =>
      supportsTyping &&
      canPublish() &&
      admitted(
        target,
        ports.access.admit(request, task.id, 'discuss'),
        revision,
      );

    function snapshot(leaseId?: string): ProjectSharedTaskPresence | undefined {
      if (!current()) return;
      if (prune(key)) wake(key, true);
      if (
        leaseId &&
        ![...(visits.get(key) ?? [])].some(
          (lease) =>
            lease.leaseId === leaseId && lease.generation === generation,
        )
      )
        return;
      const people = new Map<
        string,
        ProjectSharedTaskPresence['people'][number]
      >();
      for (const lease of visits.get(key) ?? []) {
        if (lease.principalId === principalId) continue;
        const person = people.get(lease.principalId) ?? {
          key: lease.publicKey,
          label: lease.label,
        };
        if (supportsTyping && lease.typingUntil) person.typing = true;
        people.set(lease.principalId, person);
      }
      const publish = canPublish();
      if (
        publish &&
        [...people.values()].some((person) => person.label === label)
      )
        return;
      return {
        version: PROJECT_SHARED_TASK_PRESENCE_VERSION,
        shareId,
        generation,
        canPublish: publish,
        ...(canType() ? { canType: true as const } : {}),
        ...(publish ? { selfLabel: label } : {}),
        people: [...people.values()],
        ...(leaseId ? { leaseId } : {}),
      };
    }

    async function prepare(command: ProjectSharedTaskPresenceCommand) {
      if (generation !== command.generation || !current() || !canPublish())
        return;
      const actor = captureSharedTaskStanding(ports.owners, request);
      if (actor?.principalId !== principalId) return;
      const witness =
        command.command === 'show'
          ? await recoverSharedTaskStanding(
              ports.owners,
              actor.reference,
              lifetime.signal,
            )
          : undefined;
      if (command.command === 'show' && witness?.principalId !== principalId)
        return;
      const detached =
        witness &&
        leaseWitness(ports.access, target, revision, witness.current);
      // Executed synchronously inside the Task and publication fences.
      return () => {
        if (!current() || !canPublish() || !actor.current()) return;
        if (prune(key)) wake(key, true);
        const leases = visits.get(key) ?? new Set<Lease>();
        const mine = [...leases].filter(
          (lease) => lease.principalId === principalId,
        );
        const visit = mine.find(
          (lease) =>
            lease.visitId === command.visitId &&
            lease.generation === generation,
        );
        if (command.command === 'show') {
          if (visit) return snapshot(visit.leaseId);
          if (
            !detached?.() ||
            participantLabel(leases, principalId, seed) !== label
          )
            return;
          if (
            mine.length >= 2 ||
            leaseCount >= 1024 ||
            (!leases.size && visits.size >= 256) ||
            (!mine.length &&
              new Set([...leases].map((lease) => lease.principalId)).size >= 32)
          )
            return 'capacity' as const;
          const lease: Lease = {
            visitId: command.visitId,
            leaseId: randomUUID(),
            generation,
            principalId,
            publicKey: mine[0]?.publicKey ?? randomUUID(),
            label,
            current: detached,
            sequence: 0,
            expires: performance.now() + 30_000,
          };
          leases.add(lease);
          visits.set(key, leases);
          leaseCount++;
          startSweep();
          if (!mine.length) wake(key, true);
          return snapshot(lease.leaseId);
        }
        if (!visit || command.leaseId !== visit.leaseId) return;
        if (command.command === 'typing') {
          if (!canType() || command.sequence <= visit.sequence) return;
          typing(key, visit, command.sequence, command.typing);
          return snapshot(visit.leaseId);
        }
        if (command.command === 'hide') {
          const wasTyping = !!visit.typingUntil;
          clearTyping(visit);
          leases.delete(visit);
          leaseCount--;
          if (!leases.size) visits.delete(key);
          if (mine.length === 1 || wasTyping) wake(key, true);
          stopWhenIdle();
          return snapshot();
        }
        visit.expires = performance.now() + 30_000;
        return snapshot(visit.leaseId);
      };
    }

    function watch(notify: Observer['notify']) {
      const observers = watchers.get(key) ?? new Set<Observer>();
      if (
        !current() ||
        observerCount >= 1024 ||
        observers.size >= 64 ||
        [...observers].filter((item) => item.principalId === principalId)
          .length >= 4
      )
        return;
      const observer = { principalId, current, notify };
      watchers.set(key, observers);
      observers.add(observer);
      observerCount++;
      startSweep();
      notify('presence-available');
      return () => {
        if (watchers.get(key) !== observers || !observers.delete(observer))
          return;
        observerCount--;
        if (!observers.size) watchers.delete(key);
        stopWhenIdle();
      };
    }
    return { current, snapshot, prepare, watch };
  }

  return {
    enabled,
    open,
    refresh: () => refresh(),
    stop() {
      lifetime.abort();
      reset();
    },
  };
}
