import type {
  ProjectSharedTaskPresence,
  ProjectSharedTaskSummary,
} from '@kontourai/station-contracts/project-shared-task';
import {
  changeProjectSharedTaskPresence,
  readProjectSharedTaskPresence,
} from '@kontourai/station-sdk/project-shared-tasks';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { requireGuestAccount } from './guest-account-authority';

interface Visit {
  generation: string;
  visitId: string;
  leaseId?: string;
  confirmed?: boolean;
}

export type GuestPresenceView = {
  roster: ProjectSharedTaskPresence;
  visible: boolean;
  pending?: 'show' | 'hide';
  show: () => void;
  hide: () => void;
};

const renewalMs = 10_000;
const freshnessMs = 25_000;

// Created only after a positive hint on the exact publication's history watch.
// Presence never enters the query cache, draft store or the Task room.
export function observeGuestPresence(
  apiBase: string,
  principalId: string,
  shared: ProjectSharedTaskSummary,
  render: (view?: GuestPresenceView) => void,
) {
  let active = true;
  let hidden = document.hidden;
  let offline = navigator.onLine === false;
  let cycle = new AbortController();
  let roster: ProjectSharedTaskPresence | undefined;
  let visit: Visit | undefined;
  let hiding = false;
  let reading = false;
  let dirty = false;
  let renewal: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function current(signal: AbortSignal) {
    return active && !hidden && !offline && !document.hidden && !signal.aborted;
  }

  function update() {
    if (!roster || (!roster.people.length && !roster.canPublish))
      return render();
    const reviewed = roster;
    const reviewedVisit = visit;
    const reviewedSignal = cycle.signal;
    render({
      roster,
      visible: hiding || !!visit?.confirmed,
      pending: hiding ? 'hide' : visit && !visit.confirmed ? 'show' : undefined,
      show: () => {
        if (
          visit ||
          hiding ||
          !current(reviewedSignal) ||
          !roster?.canPublish ||
          reviewed.generation !== roster.generation ||
          reviewed.selfLabel !== roster.selfLabel
        )
          return;
        visit = {
          generation: reviewed.generation,
          visitId: randomCorrelationId(),
        };
        update();
        void publish(visit, cycle.signal);
      },
      hide: () => {
        if (
          !current(reviewedSignal) ||
          visit !== reviewedVisit ||
          !visit?.leaseId ||
          !visit.confirmed ||
          visit.generation !== reviewed.generation
        )
          return;
        const { signal } = cycle;
        const prior = visit;
        clearTimeout(renewal);
        visit = undefined;
        hiding = true;
        update();
        void withdraw(prior)
          .then(() => {
            if (!current(signal)) return;
            hiding = false;
            update();
          })
          .catch(() => {
            if (current(signal)) clear();
          });
      },
    });
  }

  async function withdraw(prior: Visit) {
    if (!prior.leaseId) return;
    // Best effort on departure. The host expires the lease even if the page
    // closes without sending the request. A new show always has a new visit.
    await changeProjectSharedTaskPresence(
      apiBase,
      shared,
      {
        command: 'hide',
        generation: prior.generation,
        visitId: prior.visitId,
        leaseId: prior.leaseId,
      },
      { principalId },
    );
  }

  function leave() {
    clearTimeout(renewal);
    const prior = visit;
    visit = undefined;
    if (prior)
      void withdraw(prior).catch(() => {
        /* Server expiry bounds an unreachable visit. */
      });
  }

  function clear() {
    cycle.abort();
    cycle = new AbortController();
    clearTimeout(expiry);
    leave();
    hiding = false;
    roster = undefined;
    reading = false;
    dirty = false;
    render();
  }

  async function publish(attempt: Visit, signal: AbortSignal) {
    const leaseId = attempt.leaseId;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    try {
      await requireGuestAccount(apiBase, principalId, deadline);
      if (!current(signal) || visit !== attempt) return;
      const { visitId, generation } = attempt;
      const result = await changeProjectSharedTaskPresence(
        apiBase,
        shared,
        leaseId
          ? { command: 'renew', generation, visitId, leaseId }
          : { command: 'show', generation, visitId },
        { principalId, signal: deadline },
      );
      if (!current(signal) || attempt !== visit) {
        if (!leaseId) await withdraw({ ...attempt, leaseId: result.leaseId });
        return;
      }
      attempt.leaseId = result.leaseId;
      await requireGuestAccount(apiBase, principalId, deadline);
      if (!current(signal) || attempt !== visit) return;
      if (result.selfLabel !== roster?.selfLabel) return clear();
      attempt.confirmed = true;
      // A write response could predate a newer roster read. Only use its lease.
      update();
      renewal = setTimeout(() => void publish(attempt, signal), renewalMs);
    } catch {
      if (current(signal) && attempt === visit) clear();
    }
  }

  async function refresh() {
    const { signal } = cycle;
    if (!current(signal)) return;
    if (reading) {
      dirty = true;
      return;
    }
    reading = true;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    try {
      await requireGuestAccount(apiBase, principalId, deadline);
      if (!current(signal)) return;
      const view = await readProjectSharedTaskPresence(apiBase, shared, {
        principalId,
        signal: deadline,
      });
      await requireGuestAccount(apiBase, principalId, deadline);
      if (!current(signal) || dirty) return;
      if (
        roster &&
        (roster.generation !== view.generation ||
          roster.selfLabel !== view.selfLabel)
      )
        leave();
      roster = view;
      clearTimeout(expiry);
      if (view.people.length) expiry = setTimeout(clear, freshnessMs);
      update();
    } catch {
      if (current(signal)) clear();
    } finally {
      if (!signal.aborted) {
        reading = false;
        if (dirty) {
          dirty = false;
          void refresh();
        }
      }
    }
  }

  function suspend() {
    hidden = true;
    clear();
  }
  function resume() {
    if (!hidden || document.hidden) return;
    hidden = false;
    void refresh();
  }
  function disconnect() {
    offline = true;
    clear();
  }
  function reconnect() {
    if (!offline) return;
    offline = false;
    void refresh();
  }
  function visibility() {
    if (document.hidden) suspend();
    else resume();
  }
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('offline', disconnect);
  window.addEventListener('online', reconnect);
  window.addEventListener('pagehide', suspend);
  window.addEventListener('pageshow', resume);
  void refresh();
  return {
    refresh,
    close() {
      active = false;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', resume);
      clear();
    },
  };
}
