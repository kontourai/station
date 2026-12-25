/**
 * Durable Agent maintainers, suspensions and saved teams (#6397).
 *
 * Kept apart from the tool-library policy file on purpose: that file's schema
 * is strict, so an older Station reading a new field there would refuse every
 * Project tool. An older Station ignores this file instead.
 *
 * This store keeps the transitions consistent. It never decides who is
 * asking: `AgentStewardshipService` authorizes, and `authorize` runs again
 * under the file lock immediately before a change is written.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AGENT_STEWARDSHIP_ACTIONS,
  AGENT_STEWARDSHIP_HISTORY_LIMIT,
  type AgentSteward,
  type AgentStewardshipAction,
  type AgentStewardshipEvent,
  type AgentStewardshipRecord,
  agentHoldMessage,
  PROJECT_AGENT_TEAM_LIMIT,
  PROJECT_AGENT_TEAM_MEMBER_LIMIT,
  type ProjectAgentTeam,
  type ProjectAgentTeamMember,
} from '@kontourai/station-contracts/agent-stewardship';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { z } from 'zod/v3';
import { JsonFileStore } from '../infra/json-store.js';

const id = z.string().min(1).max(2048);
const person = z
  .object({ principalId: id, display: z.string().max(512) })
  .strict();
const recordSchema = z
  .object({
    projectId: id,
    revision: z.number().int().positive(),
    maintainer: person.optional(),
    offer: z
      .object({ to: person, by: person, at: z.string() })
      .strict()
      .optional(),
    suspended: z.object({ by: person, at: z.string() }).strict().optional(),
    maintainerLeftAt: z.string().optional(),
    history: z
      .array(
        z
          .object({
            at: z.string(),
            kind: z.enum([...AGENT_STEWARDSHIP_ACTIONS, 'maintainer-left']),
            by: z.string().optional(),
            to: z.string().optional(),
          })
          .strict(),
      )
      .max(AGENT_STEWARDSHIP_HISTORY_LIMIT),
  })
  .strict();
const teamSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(80),
    revision: z.number().int().positive(),
    members: z
      .array(z.object({ id, revision: z.string().max(64) }).strict())
      .min(1)
      .max(PROJECT_AGENT_TEAM_MEMBER_LIMIT),
  })
  .strict();
const stateSchema = z
  .object({
    version: z.literal(1),
    agents: z.record(recordSchema),
    teams: z.record(z.array(teamSchema).max(PROJECT_AGENT_TEAM_LIMIT)),
  })
  .strict();
type State = z.infer<typeof stateSchema>;
type StoredRecord = z.infer<typeof recordSchema>;

export class AgentStewardshipRefusal extends Error {
  constructor(
    readonly code: 'forbidden' | 'conflict' | 'unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'AgentStewardshipRefusal';
  }
}

const changed = () =>
  new AgentStewardshipRefusal(
    'conflict',
    'This agent changed. Refresh and try again.',
  );

export class AgentStewardshipStore {
  private readonly file: string;
  private readonly store: JsonFileStore<State>;

  constructor(
    home: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(home, 'security', 'agent-stewardship.json');
    this.store = new JsonFileStore<State>(
      this.file,
      { version: 1, agents: {}, teams: {} },
      {
        onCorruption: 'throw',
        durableAtomicWrite: true,
        maxReadBytes: 2 * 1024 * 1024,
      },
    );
  }

  private read(): State {
    return stateSchema.parse(this.store.read());
  }

  private async change<T>(
    authorize: () => Promise<void>,
    apply: (state: State) => T,
  ): Promise<T> {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const release = await acquireFileMutationLockAsync(`${this.file}.lock`);
    try {
      await authorize();
      const state = this.read();
      const result = apply(state);
      this.store.write(stateSchema.parse(state));
      return result;
    } finally {
      release();
    }
  }

  record(slug: string): AgentStewardshipRecord | undefined {
    const agents = this.read().agents;
    return Object.hasOwn(agents, slug) ? agents[slug] : undefined;
  }

  records(): Record<string, AgentStewardshipRecord> {
    return this.read().agents;
  }

  /** The one question every start path asks. An unreadable file throws. */
  assertMayWork(slug: string): void {
    const message = agentHoldMessage(this.record(slug));
    if (message) throw new AgentStewardshipRefusal('forbidden', message);
  }

  /** `from` is the revision the person saw; 0 when there was no record. */
  async apply(
    input: {
      slug: string;
      projectId: string;
      action: AgentStewardshipAction;
      from: number;
      actor: AgentSteward;
      to?: AgentSteward;
    },
    authorize: () => Promise<void>,
  ): Promise<AgentStewardshipRecord> {
    return this.change(authorize, (state) => {
      const stored = Object.hasOwn(state.agents, input.slug)
        ? state.agents[input.slug]
        : undefined;
      if ((stored?.revision ?? 0) !== input.from) throw changed();
      const at = new Date(this.now()).toISOString();
      const next: StoredRecord = stored
        ? { ...stored, history: [...stored.history] }
        : { projectId: input.projectId, revision: 0, history: [] };
      // The Agent moved to another Project: the people named for the earlier
      // one stay out of this one. A hold moves with the Agent.
      if (next.projectId !== input.projectId) {
        next.projectId = input.projectId;
        next.history = [];
        delete next.maintainer;
        delete next.offer;
      }
      transition(next, input, at);
      record(next, {
        at,
        kind: input.action,
        by: input.actor.display,
        ...(input.action === 'offer' && input.to
          ? { to: input.to.display }
          : {}),
      });
      state.agents[input.slug] = next;
      return next;
    });
  }

  /** Latch a departure. Restored access must not lift it by itself. */
  async markMaintainerLeft(
    slug: string,
    maintainerId: string,
    stillGone: () => boolean,
  ): Promise<boolean> {
    return this.change(
      async () => {},
      (state) => {
        const stored = Object.hasOwn(state.agents, slug)
          ? state.agents[slug]
          : undefined;
        if (
          !stored ||
          stored.maintainerLeftAt ||
          stored.maintainer?.principalId !== maintainerId ||
          !stillGone()
        )
          return false;
        const at = new Date(this.now()).toISOString();
        stored.maintainerLeftAt = at;
        record(stored, { at, kind: 'maintainer-left' });
        return true;
      },
    );
  }

  /** A deleted Agent's ID can be reused, and must not inherit its record. */
  async forget(slug: string): Promise<void> {
    if (!this.record(slug)) return;
    await this.change(
      async () => {},
      (state) => {
        delete state.agents[slug];
      },
    );
  }

  /**
   * The Project is gone, with its teams and the people named for its Agents.
   * The Agents stay, and so does what holds one of them back: deleting a
   * Project must not set a held Agent to work again.
   */
  async forgetProject(projectId: string): Promise<void> {
    if (!this.store.holds(JSON.stringify(projectId))) return;
    const release = await acquireFileMutationLockAsync(`${this.file}.lock`);
    try {
      const state = this.read();
      delete state.teams[projectId];
      for (const [slug, stored] of Object.entries(state.agents)) {
        if (stored.projectId !== projectId) continue;
        const { revision, suspended, maintainerLeftAt } = stored;
        const held = { projectId, revision: revision + 1, history: [] };
        const rest: StoredRecord = {
          ...held,
          ...(suspended ? { suspended } : {}),
          ...(maintainerLeftAt ? { maintainerLeftAt } : {}),
        };
        if (agentHoldMessage(rest)) state.agents[slug] = rest;
        else delete state.agents[slug];
      }
      this.store.writeForGood(stateSchema.parse(state));
    } finally {
      release();
    }
  }

  teams(projectId: string): readonly ProjectAgentTeam[] {
    const teams = this.read().teams;
    return Object.hasOwn(teams, projectId) ? (teams[projectId] ?? []) : [];
  }

  async saveTeam(
    projectId: string,
    input: {
      id?: string;
      expectedRevision: number;
      name: string;
      members: readonly ProjectAgentTeamMember[];
    },
    authorize: () => Promise<void>,
  ): Promise<ProjectAgentTeam> {
    return this.change(authorize, (state) => {
      const teams = Object.hasOwn(state.teams, projectId)
        ? (state.teams[projectId] ?? [])
        : [];
      const current = input.id
        ? teams.find((team) => team.id === input.id)
        : undefined;
      if ((current?.revision ?? 0) !== input.expectedRevision)
        throw new AgentStewardshipRefusal(
          'conflict',
          'This team changed. Refresh and try again.',
        );
      const name = input.name.trim();
      if (
        teams.some(
          (team) =>
            team.id !== current?.id &&
            team.name.toLowerCase() === name.toLowerCase(),
        )
      )
        throw new AgentStewardshipRefusal(
          'conflict',
          'A team with this name already exists.',
        );
      if (!current && teams.length >= PROJECT_AGENT_TEAM_LIMIT)
        throw new AgentStewardshipRefusal(
          'conflict',
          'Remove a saved team first.',
        );
      const team = {
        id: current?.id ?? randomUUID(),
        name,
        revision: (current?.revision ?? 0) + 1,
        members: input.members.map((member) => ({ ...member })),
      };
      state.teams[projectId] = current
        ? teams.map((row) => (row.id === team.id ? team : row))
        : [...teams, team];
      return team;
    });
  }

  async removeTeam(
    projectId: string,
    teamId: string,
    expectedRevision: number,
    authorize: () => Promise<void>,
  ): Promise<void> {
    await this.change(authorize, (state) => {
      const teams = Object.hasOwn(state.teams, projectId)
        ? (state.teams[projectId] ?? [])
        : [];
      const team = teams.find((row) => row.id === teamId);
      if (!team || team.revision !== expectedRevision)
        throw new AgentStewardshipRefusal(
          'conflict',
          'This team changed. Refresh and try again.',
        );
      state.teams[projectId] = teams.filter((row) => row !== team);
    });
  }
}

function record(target: StoredRecord, event: AgentStewardshipEvent): void {
  target.revision += 1;
  target.history = [...target.history, event].slice(
    -AGENT_STEWARDSHIP_HISTORY_LIMIT,
  );
}

function transition(
  next: StoredRecord,
  input: {
    action: AgentStewardshipAction;
    actor: AgentSteward;
    to?: AgentSteward;
  },
  at: string,
): void {
  const takeOver = (maintainer: AgentSteward) => {
    next.maintainer = { ...maintainer };
    delete next.offer;
    delete next.maintainerLeftAt;
  };
  switch (input.action) {
    case 'claim':
      // An active maintainer hands over by offer, never by being replaced.
      if (next.maintainer && !next.maintainerLeftAt) throw changed();
      takeOver(input.actor);
      return;
    case 'offer':
      if (
        !input.to ||
        (input.to.principalId === next.maintainer?.principalId &&
          !next.maintainerLeftAt)
      )
        throw changed();
      next.offer = { to: { ...input.to }, by: { ...input.actor }, at };
      return;
    case 'accept':
      if (next.offer?.to.principalId !== input.actor.principalId)
        throw changed();
      takeOver(input.actor);
      return;
    case 'decline':
    case 'cancel':
      if (!next.offer) throw changed();
      delete next.offer;
      return;
    case 'suspend':
      if (next.suspended) throw changed();
      next.suspended = { by: { ...input.actor }, at };
      return;
    case 'resume':
      if (!next.suspended) throw changed();
      delete next.suspended;
  }
}
