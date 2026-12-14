import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DeviceLabAccount,
  DeviceLabCommand,
  DeviceLabProvider,
  DeviceLabView,
  MobileDeviceSummary,
} from '@kontourai/station-contracts/mobile-device';
import { ToolServerCredentialStore } from '../plugins/tool-server-credential-store.js';
import { appiumScreen } from './device-lab-providers.js';
import type { DeviceShare } from './device-shares.js';

export interface LabActor {
  operator: boolean;
  project: string | null;
}
export interface Allocation {
  id: string;
  expiresAt: number;
  project: string;
  state: 'starting' | 'active' | 'cleaning' | 'blocked';
  resource?: string;
  deviceName?: string;
  status?: string;
  launch?: string;
  idleSince?: number;
}
export interface LabDriver {
  create(
    account: DeviceLabAccount,
    lease: Allocation,
    gateway: string,
  ): Promise<string>;
  release(
    account: DeviceLabAccount,
    lease: Allocation,
    gateway: string,
  ): Promise<void>;
  inspect?(
    account: DeviceLabAccount,
    lease: Allocation,
    gateway: string,
  ): Promise<void>;
  watching?(account: DeviceLabAccount, lease: Allocation): Promise<boolean>;
}

interface Slot {
  id: string;
  account: DeviceLabAccount;
  owner: string | null;
  grants: string[];
  queue: { project: string; until: number }[];
  day: string;
  spent: number;
  requested?: Array<{ project: string; minutes: number }>;
  lease?: Allocation;
  gateway: string;
}
interface Policy {
  enabled: DeviceLabProvider[];
  gateway: string;
}
type LabErrorCode =
  | 'denied'
  | 'busy'
  | 'cleanup'
  | 'gateway'
  | 'limit'
  | 'invalid'
  | 'confirm'
  | 'start';
export class LabError extends Error {
  constructor(readonly code: LabErrorCode) {
    super(code);
  }
}
const day = () => new Date().toISOString().slice(0, 10);
function requireLab(
  value: unknown,
  code: LabErrorCode = 'denied',
): asserts value {
  if (!value) throw new LabError(code);
}
const claimMs = 120_000;

/** A durable record per account. Never replay a start on restart. */
export class DeviceLab {
  private vault?: ToolServerCredentialStore;
  private get store() {
    this.vault ??= new ToolServerCredentialStore(
      join(this.home, 'devices', 'lab'),
    );
    return this.vault;
  }
  private readonly slots = new Map<string, Slot>();
  private policy: Policy = { enabled: [], gateway: '' };
  private readonly writes = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopping = false;
  private readonly recovered = new Set<string>();

  constructor(
    private readonly home: string,
    readonly enabled: () => boolean,
    private readonly driver: LabDriver,
    private readonly projectExists: (id: string) => boolean,
  ) {
    if (existsSync(join(home, 'devices', 'lab', 'security')))
      for (const key of this.store.bucketIds()) {
        const record = this.store.get(key, 'LAB');
        if (key === 'policy') this.policy = JSON.parse(record);
        else {
          const slot: Slot = JSON.parse(record);
          this.slots.set(key, slot);
          if (slot.lease) this.recovered.add(key);
        }
      }
    if (this.slots.size) {
      this.schedule();
      void this.sweep();
    }
  }
  private schedule() {
    if (
      this.timer ||
      this.stopping ||
      ![...this.slots.values()].some(
        (slot) =>
          slot.queue.length || (slot.lease && slot.lease.state !== 'blocked'),
      )
    )
      return;
    this.timer = setInterval(() => void this.sweep(), 15_000);
    this.timer.unref();
  }

  private live(slot: Slot) {
    const lease = slot.lease;
    return lease &&
      lease.state === 'active' &&
      !this.stopping &&
      this.enabled() &&
      !this.recovered.has(slot.id) &&
      this.policy.enabled.includes(slot.account.provider) &&
      lease.expiresAt > Date.now() &&
      this.projectExists(lease.project)
      ? lease
      : undefined;
  }
  owns(deviceId: unknown) {
    return (
      [...this.slots.values()].some(
        (s) =>
          s.account.provider === 'local' &&
          s.lease?.resource === deviceId &&
          typeof deviceId === 'string',
      ) ||
      (typeof deviceId === 'string' &&
        /^station_lab_[a-f0-9]{12,32}$/.test(deviceId))
    );
  }
  inventory(): MobileDeviceSummary[] {
    const result: MobileDeviceSummary[] = [];
    for (const slot of this.slots.values()) {
      if (slot.account.provider !== 'local') continue;
      const lease = this.live(slot);
      if (lease?.deviceName && lease.resource)
        result.push({
          hostId: 'local',
          platform: slot.account.platform,
          deviceId: lease.resource,
          name: lease.deviceName,
          runtime: slot.account.platform === 'ios' ? 'iOS' : 'Android',
          booted: false,
        });
    }
    return result;
  }
  grants(project: string): DeviceShare[] {
    const shares: DeviceShare[] = [];
    for (const slot of this.slots.values()) {
      if (slot.account.provider !== 'local' || slot.lease?.project !== project)
        continue;
      const lease = this.live(slot);
      if (lease?.project === project && lease.resource)
        shares.push({
          hostId: 'local',
          platform: slot.account.platform,
          deviceId: lease.resource,
          label: slot.account.label,
          addedBy: 'device-lab',
          addedAt: new Date(lease.expiresAt).toISOString(),
        });
    }
    return shares;
  }
  view(
    actor: LabActor,
    projects: Array<{ id: string; slug: string }>,
  ): DeviceLabView {
    const today = day();
    const visibleSlugs = new Map(
      projects
        .filter(({ id }) =>
          actor.project ? id === actor.project : actor.operator,
        )
        .map(({ id, slug }) => [id, slug]),
    );
    const slots: DeviceLabView['slots'] = [];
    for (const slot of this.slots.values()) {
      const granted =
        !!actor.project &&
        (slot.owner === actor.project || slot.grants.includes(actor.project));
      if (!granted && (!actor.operator || (slot.owner && actor.project)))
        continue;
      const { lease, account } = slot;
      const active = this.live(slot);
      const visible =
        lease &&
        (lease.project === actor.project || (actor.operator && !actor.project));
      slots.push({
        id: slot.id,
        label: account.label,
        platform: account.platform,
        provider: account.provider,
        owner: slot.owner ? 'project' : 'operator',
        granted,
        allowReconcile:
          actor.operator &&
          slot.account.provider !== 'local' &&
          lease?.state === 'blocked',
        remainingMinutes:
          account.dailyMinutes - (slot.day === today ? slot.spent : 0),
        usage: {
          dailyMinutes: account.dailyMinutes,
          projects:
            slot.day !== today
              ? []
              : (slot.requested ?? []).flatMap(({ project, minutes }) => {
                  const slug = visibleSlugs.get(project);
                  return slug ? [{ slug, minutes }] : [];
                }),
        },
        state: lease?.state ?? 'available',
        waiting: slot.queue.length,
        position: slot.queue.findIndex((q) => q.project === actor.project) + 1,
        ...(visible
          ? {
              reservation: {
                id: lease.id,
                expiresAt: lease.expiresAt,
                ...(active?.deviceName
                  ? { deviceName: active.deviceName }
                  : {}),
                ...(active?.status ? { status: active.status } : {}),
              },
            }
          : {}),
      });
    }
    return {
      operator: actor.operator,
      projects: actor.operator ? projects.map(({ slug }) => slug) : [],
      enabled: [...this.policy.enabled],
      slots,
    };
  }

  private async exclusive(key: string, fn: () => Promise<void>) {
    requireLab(!this.writes.has(key), 'busy');
    const work = Promise.resolve().then(fn);
    this.writes.set(key, work);
    try {
      await work;
    } finally {
      this.writes.delete(key);
    }
  }
  private async save(s: Slot) {
    // Never persist an interactive bearer URL.
    await this.store.upsert(
      s.id,
      'LAB',
      JSON.stringify(s, (k, v) => (k === 'launch' ? undefined : v)),
    );
    this.slots.set(s.id, s);
    this.schedule();
  }
  private pruneQueue(slot: Slot, remove?: string, clear = false) {
    const before = slot.queue;
    const now = Date.now();
    slot.queue = before.filter(
      (q) =>
        !clear &&
        q.project !== remove &&
        q.until > now &&
        this.projectExists(q.project),
    );
    if (!slot.lease && slot.queue[0] && slot.queue[0] !== before[0])
      slot.queue[0].until = now + claimMs;
    return slot.queue.length !== before.length;
  }

  private async release(s: Slot) {
    const lease = s.lease;
    if (!lease) return;
    lease.state = 'cleaning';
    await this.save(s);
    try {
      await this.driver.release(s.account, lease, s.gateway);
    } catch {
      lease.state = 'blocked';
      await this.save(s);
      throw new LabError('cleanup');
    }
    this.pruneQueue(s);
    delete s.lease;
    this.recovered.delete(s.id);
    if (s.queue[0]) s.queue[0].until = Date.now() + claimMs;
    await this.save(s);
  }

  async launch(actor: LabActor, slotId: string, reservation: string) {
    const slot = this.slots.get(slotId);
    requireLab(slot && slot.account.provider === 'aws');
    const lease = this.live(slot);
    requireLab(
      lease && lease.id === reservation && lease.project === actor.project,
    );
    await this.driver.inspect?.(slot.account, lease, slot.gateway);
    requireLab(this.live(slot) === lease && lease.launch);
    return lease.launch;
  }
  async screen(
    actor: LabActor,
    slotId: string,
    reservation: string,
    tap?: { x: number; y: number },
  ) {
    const slot = this.slots.get(slotId);
    requireLab(slot);
    const lease = this.live(slot);
    requireLab(
      lease && lease.id === reservation && lease.project === actor.project,
    );
    const image = await appiumScreen(slot.account, lease, tap);
    requireLab(this.live(slot) === lease);
    return image;
  }
  async run(
    actor: LabActor,
    command: DeviceLabCommand,
    current: () => boolean,
  ) {
    requireLab(!this.stopping && this.enabled() && current());
    const project = actor.project;
    if (command.kind === 'policy') {
      requireLab(actor.operator);
      await this.exclusive('policy', async () => {
        requireLab(current() && this.enabled());
        const { provider, enabled, gateway } = command;
        const policy = structuredClone(this.policy);
        policy.enabled = policy.enabled.filter((p) => p !== provider);
        if (enabled) {
          if (provider === 'simlock') {
            requireLab(
              ![...this.slots.values()].some(
                (s) => s.account.provider === provider && s.gateway !== gateway,
              ),
              'gateway',
            );
            policy.gateway = gateway;
          }
          policy.enabled.push(provider);
        }
        await this.store.upsert('policy', 'LAB', JSON.stringify(policy));
        this.policy = policy;
      });
      await this.sweep();
      return;
    }
    if (command.kind === 'connect') {
      const { account, owner } = command;
      requireLab(this.policy.enabled.includes(account.provider));
      requireLab(
        owner === 'operator'
          ? actor.operator
          : project && account.provider !== 'local',
      );
      await this.exclusive('policy', async () => {
        requireLab(
          current() &&
            this.enabled() &&
            this.policy.enabled.includes(account.provider),
        );
        requireLab(
          this.slots.size < 100 &&
            [...this.slots.values()].filter(
              (s) => s.owner === project && project,
            ).length < 10,
          'limit',
        );
        await this.save({
          id: randomUUID(),
          owner: owner === 'operator' ? null : project,
          account,
          grants: [],
          queue: [],
          day: day(),
          spent: 0,
          gateway: account.provider === 'simlock' ? this.policy.gateway : '',
        });
      });
      return;
    }
    await this.exclusive(command.slot, async () => {
      const slot = this.slots.get(command.slot);
      requireLab(slot && current() && this.enabled());
      const admin =
        (actor.operator && (!slot.owner || !project)) ||
        (!!project && slot.owner === project);
      const allowed =
        project && (slot.owner === project || slot.grants.includes(project));
      if (command.kind === 'disconnect') {
        requireLab(admin);
        requireLab(!slot.lease, 'busy');
        await this.store.remove(slot.id, 'LAB');
        this.slots.delete(slot.id);
        return;
      }
      if (command.kind === 'grant') {
        requireLab(actor.operator && !slot.owner && project);
        slot.grants = slot.grants.filter((p) => p !== project);
        if (command.enabled) {
          requireLab(slot.grants.length < 100, 'limit');
          slot.grants.push(project);
        } else {
          this.pruneQueue(slot, project);
          if (slot.lease?.project === project) return this.release(slot);
        }
        return this.save(slot);
      }
      if (command.kind === 'reconcile') {
        requireLab(
          actor.operator &&
            slot.account.provider !== 'local' &&
            slot.lease?.state === 'blocked' &&
            slot.lease.id === command.reservation,
        );
        // Unknown remote outcomes require a human check. No provider work is replayed.
        this.pruneQueue(slot);
        delete slot.lease;
        this.recovered.delete(slot.id);
        if (slot.queue[0]) slot.queue[0].until = Date.now() + claimMs;
        return this.save(slot);
      }
      if (command.kind === 'return' || command.kind === 'retry') {
        requireLab(
          slot.lease &&
            slot.lease.id === command.reservation &&
            (actor.operator || slot.lease.project === project),
        );
        return this.release(slot);
      }
      requireLab(
        project &&
          allowed &&
          this.policy.enabled.includes(slot.account.provider),
      );
      if (this.pruneQueue(slot)) await this.save(slot);
      const position = slot.queue.findIndex((q) => q.project === project);
      if (command.kind === 'leave') {
        this.pruneQueue(slot, project);
        return this.save(slot);
      }
      if (command.kind === 'queue') {
        requireLab(
          (slot.lease || slot.queue.length) &&
            slot.lease?.project !== project &&
            position < 0 &&
            slot.queue.length < 50,
          'busy',
        );
        slot.queue.push({ project, until: Date.now() + 3_600_000 });
        return this.save(slot);
      }
      if (command.kind !== 'reserve') throw new LabError('invalid');
      requireLab(!slot.lease && (!slot.queue.length || position === 0), 'busy');
      requireLab(
        slot.account.provider === 'local' || command.confirmCharge,
        'confirm',
      );
      const today = day();
      if (slot.day !== today) {
        slot.day = today;
        slot.requested = [];
        slot.spent = 0;
      }
      requireLab(
        slot.spent + command.minutes <= slot.account.dailyMinutes,
        'limit',
      );
      slot.spent += command.minutes;
      slot.requested ??= [];
      const row = slot.requested.find((entry) => entry.project === project);
      if (row) row.minutes += command.minutes;
      else slot.requested.push({ project, minutes: command.minutes });
      if (position === 0) slot.queue.shift();
      const lease: Allocation = {
        id: randomUUID(),
        project,
        state: 'starting',
        expiresAt: Date.now() + command.minutes * 60_000,
      };
      slot.lease = lease;
      await this.save(slot);
      try {
        requireLab(
          current() &&
            !this.stopping &&
            this.enabled() &&
            this.policy.enabled.includes(slot.account.provider),
        );
        lease.resource = await this.driver.create(
          slot.account,
          lease,
          slot.gateway,
        );
        await this.save(slot);
        requireLab(
          current() &&
            this.enabled() &&
            !this.stopping &&
            this.policy.enabled.includes(slot.account.provider),
        );
        lease.state = 'active';
        await this.save(slot);
      } catch {
        await this.release(slot);
        throw new LabError('start');
      }
    });
  }

  async sweep() {
    if (
      ![...this.slots.values()].some(
        (slot) =>
          slot.queue.length || (slot.lease && slot.lease.state !== 'blocked'),
      )
    ) {
      clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    await Promise.all(
      [...this.slots.values()].map(async (slot) => {
        if (this.writes.has(slot.id) || (!slot.lease && !slot.queue.length))
          return;
        await this.exclusive(slot.id, async () => {
          const { account, lease } = slot;
          const off =
            this.stopping ||
            !this.enabled() ||
            !this.policy.enabled.includes(account.provider);
          if (this.pruneQueue(slot, undefined, off)) await this.save(slot);
          if (!lease || lease.state === 'blocked') return;
          if (!this.live(slot)) return this.release(slot);
          if (account.provider === 'local' && this.driver.watching) {
            if (await this.driver.watching(account, lease))
              delete lease.idleSince;
            else lease.idleSince ??= Date.now();
            if (lease.idleSince && Date.now() - lease.idleSince >= 300_000)
              return this.release(slot);
          }
          if (this.driver.inspect && account.provider !== 'local')
            await this.driver.inspect(account, lease, slot.gateway);
        }).catch(() => {
          /* Failed cleanup remains blocked for explicit retry. */
        });
      }),
    );
  }
  async dispose() {
    this.stopping = true;
    clearInterval(this.timer);
    await Promise.allSettled(this.writes.values());
    await this.sweep();
  }
}
