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
  sequence: number;
  wantsTyping: boolean;
  onTyping?: (typing: boolean) => void;
}

export type GuestPresenceView = {
  roster: ProjectSharedTaskPresence;
  visible: boolean;
  pending?: 'show' | 'hide';
  show: (typing?: boolean) => void;
  setTyping: (enabled: boolean) => void;
  onTyping?: (typing: boolean) => void;
  hide: () => void;
};

const typingMs = 2500;
const typingExpiryMs = 5000;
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
  let typingExpiry: ReturnType<typeof setTimeout> | undefined;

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
      onTyping: visit?.onTyping,
      setTyping: (enabled) => {
        if (
          !current(reviewedSignal) ||
          hiding ||
          !visit?.confirmed ||
          visit !== reviewedVisit ||
          roster?.generation !== reviewed.generation ||
          !roster.canType ||
          !reviewed.canType
        )
          return;
        configureTyping(visit, enabled);
        update();
      },
      show: (typing = false) => {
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
          sequence: 0,
          wantsTyping:
            typing === true && !!reviewed.canType && !!roster.canType,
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
        prior.onTyping?.(false);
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

  // One callback per grant so roster refreshes never interrupt the composer.
  // Only a boolean crosses this boundary, never text or cursor positions.
  function configureTyping(attempt: Visit, enabled: boolean) {
    attempt.wantsTyping = enabled;
    if (!enabled) {
      attempt.onTyping?.(false);
      attempt.onTyping = undefined;
      return;
    }
    if (attempt.onTyping || !attempt.confirmed || !attempt.leaseId) return;
    const { signal } = cycle;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let pulse: ReturnType<typeof setTimeout> | undefined;
    let lastEdit = 0;
    const available = () =>
      visit === attempt &&
      attempt.onTyping === activity &&
      current(signal) &&
      roster?.canType;
    function renew() {
      if (!available() || Date.now() - lastEdit >= typingMs)
        return activity(false);
      void signalTyping(attempt, true, signal);
      pulse = setTimeout(renew, typingMs);
    }
    function activity(typing: boolean) {
      if (!typing) {
        clearTimeout(idle);
        clearTimeout(pulse);
        if (pulse !== undefined && visit === attempt && current(signal))
          void signalTyping(attempt, false, signal);
        pulse = undefined;
        return;
      }
      if (!available()) return;
      lastEdit = Date.now();
      clearTimeout(idle);
      idle = setTimeout(() => activity(false), typingMs);
      if (pulse === undefined) renew();
    }
    attempt.onTyping = activity;
  }

  async function signalTyping(
    attempt: Visit,
    typing: boolean,
    signal: AbortSignal,
  ) {
    const { leaseId, generation, visitId } = attempt;
    if (!leaseId) return;
    const sequence = ++attempt.sequence;
    const latest = () =>
      current(signal) && attempt === visit && sequence === attempt.sequence;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(typingMs)]);
    try {
      await requireGuestAccount(apiBase, principalId, deadline);
      if (!latest() || (typing && !attempt.onTyping)) return;
      const result = await changeProjectSharedTaskPresence(
        apiBase,
        shared,
        { command: 'typing', generation, visitId, leaseId, typing, sequence },
        { principalId, signal: deadline },
      );
      if (!latest()) return;
      if (result.selfLabel !== roster?.selfLabel) return clear();
      await requireGuestAccount(apiBase, principalId, deadline);
    } catch {
      // A delayed start may lose to a stop. Never retry or invalidate the
      // independent permission to reply, even when the host is unavailable.
      if (typing && latest()) {
        configureTyping(attempt, false);
        update();
      }
    }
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
    prior?.onTyping?.(false);
    if (prior)
      void withdraw(prior).catch(() => {
        /* Server expiry bounds an unreachable visit. */
      });
  }

  function clear() {
    cycle.abort();
    cycle = new AbortController();
    clearTimeout(expiry);
    clearTimeout(typingExpiry);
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
      configureTyping(
        attempt,
        attempt.wantsTyping && !!result.canType && !!roster?.canType,
      );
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
      if (visit && !view.canType) configureTyping(visit, false);
      // A lost stop or a disconnected sender cannot leave an indefinite hint.
      clearTimeout(typingExpiry);
      if (view.people.some((person) => person.typing)) {
        typingExpiry = setTimeout(() => {
          if (roster !== view || !current(signal)) return;
          roster = {
            ...view,
            people: view.people.map(({ key, label }) => ({ key, label })),
          };
          update();
        }, typingExpiryMs);
      }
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
  function blur() {
    visit?.onTyping?.(false);
  }
  window.addEventListener('blur', blur);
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
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', resume);
      clear();
    },
  };
}
