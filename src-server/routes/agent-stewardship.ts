/**
 * Agent maintainers, suspension and saved teams for one Project (#6397).
 *
 * Mounted inside the tool-library routes, which already resolve the person,
 * their current Project authority and a guarded delivery for this Project.
 * Nothing here starts work or grants access.
 */
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  AGENT_STEWARDSHIP_ACTIONS,
  type AgentSteward,
  type AgentStewardshipView,
  PROJECT_AGENT_TEAM_MEMBER_LIMIT,
  type ProjectAgentStewardship,
  type ProjectAgentTeamsView,
} from '@kontourai/station-contracts/agent-stewardship';
import type { Context, Hono } from 'hono';
import { z } from 'zod/v3';
import type {
  AgentStewardshipService,
  StewardshipActor,
} from '../services/agents/agent-stewardship-service.js';
import {
  AgentStewardshipRefusal,
  type AgentStewardshipStore,
} from '../services/agents/agent-stewardship-store.js';
import type { ToolLibraryActor } from './tool-library.js';

type ProjectActor = ToolLibraryActor & {
  project: NonNullable<ToolLibraryActor['project']>;
};

export interface AgentStewardshipRouteDeps {
  service: AgentStewardshipService;
  store: AgentStewardshipStore;
  /** The Task collaboration preview. Off still lets a person lift a hold. */
  enabled(): boolean;
  mayMaintain(projectId: string, principalId: string): boolean;
  /** Whether this Agent's audience admits the caller. */
  admits(
    actor: ProjectActor,
    agent: Pick<AgentSpec, 'audience' | 'project'>,
  ): boolean;
  /** People who may run work in the Project and can see this Agent. */
  candidates(
    project: { id: string; slug: string },
    agent: Pick<AgentSpec, 'audience' | 'project'>,
  ): readonly AgentSteward[];
}

export interface AgentStewardshipHost {
  deps: AgentStewardshipRouteDeps;
  actor(c: Context, slug?: string): Promise<ToolLibraryActor>;
  /** Resolves the same person again and refuses a changed identity. */
  current(c: Context, actor: ToolLibraryActor): Promise<ToolLibraryActor>;
  withinProject<T>(
    c: Context,
    actor: ToolLibraryActor,
    operation: () => Promise<T>,
    action: 'view',
  ): Promise<T>;
  listAgents(): Promise<Array<{ slug: string; project?: string }>>;
  getAgent(slug: string): Promise<AgentSpec>;
  body(c: Context): Promise<unknown>;
  response(
    c: Context,
    actor: ToolLibraryActor,
    data: unknown,
  ): Promise<Response>;
}

const id = z.string().min(1).max(2048);
const intent = { projectId: id, expectedActor: id };
const commandSchema = z
  .object({
    ...intent,
    action: z.enum(AGENT_STEWARDSHIP_ACTIONS),
    expectedRevision: z.number().int().min(0),
    to: id.optional(),
  })
  .strict()
  .refine((value) => (value.action === 'offer') === (value.to !== undefined));
const teamSchema = z
  .object({
    ...intent,
    id: z.string().uuid().optional(),
    expectedRevision: z.number().int().min(0),
    name: z.string().trim().min(1).max(80),
    members: z
      .array(
        z.object({ id, revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
      )
      .min(1)
      .max(PROJECT_AGENT_TEAM_MEMBER_LIMIT)
      .refine(
        (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
      ),
  })
  .strict();
const removeTeamSchema = z
  .object({ ...intent, expectedRevision: z.number().int().positive() })
  .strict();

/** Actions that only lift a hold or answer an offer stay open. */
const ALWAYS_OPEN = new Set(['accept', 'decline', 'cancel', 'resume']);

export function registerAgentStewardshipRoutes(
  app: Hono,
  host: AgentStewardshipHost,
): void {
  const { deps } = host;

  async function projectActor(c: Context): Promise<ProjectActor> {
    const actor = await host.actor(c, c.req.param('slug'));
    if (!actor.project)
      throw new AgentStewardshipRefusal('forbidden', 'Choose a Project.');
    return actor as ProjectActor;
  }
  function assertIntent(
    actor: ProjectActor,
    data: { projectId: string; expectedActor: string },
  ) {
    if (
      actor.project.id !== data.projectId ||
      actor.access.principalId !== data.expectedActor
    )
      throw new AgentStewardshipRefusal(
        'conflict',
        'Your access changed. Reopen this view.',
      );
  }
  function assertEnabled() {
    if (!deps.enabled())
      throw new AgentStewardshipRefusal(
        'forbidden',
        'Turn on Task collaboration in Settings first.',
      );
  }
  const steward = (actor: ProjectActor): StewardshipActor => ({
    person: {
      principalId: actor.access.principalId,
      display: actor.access.name,
    },
    administers: actor.canManageAgents,
    eligible: deps.mayMaintain(actor.project.id, actor.access.principalId),
    operator: actor.access.station.operator,
  });
  /** Unknown, in another Project and hidden all read the same. */
  async function visibleAgent(actor: ProjectActor, slug: string) {
    const row = (await host.listAgents()).find(
      (agent) => agent.slug === slug && agent.project === actor.project.slug,
    );
    const spec = row && (await host.getAgent(slug));
    if (
      !spec ||
      spec.project !== actor.project.slug ||
      !deps.admits(actor, spec)
    )
      throw new AgentStewardshipRefusal('forbidden', 'Agent unavailable.');
    return spec;
  }

  app.get('/projects/:slug/stewardship', async (c) => {
    const actor = await projectActor(c);
    const agents: ProjectAgentStewardship[] = [];
    for (const row of await host.listAgents()) {
      if (row.project !== actor.project.slug) continue;
      const spec = await host.getAgent(row.slug);
      if (!deps.admits(actor, spec)) continue;
      agents.push({
        name: spec.name,
        ...(spec.description ? { description: spec.description } : {}),
        stewardship: view(actor, row.slug, spec),
      });
    }
    return host.response(c, actor, agents);
  });

  function view(
    actor: ProjectActor,
    slug: string,
    spec: AgentSpec,
  ): AgentStewardshipView {
    return deps.service.view(slug, actor.project.id, steward(actor), () =>
      deps.candidates(actor.project, spec),
    );
  }

  app.post('/projects/:slug/agents/:agent/stewardship', async (c) => {
    const data = commandSchema.parse(await host.body(c));
    const actor = await projectActor(c);
    assertIntent(actor, data);
    if (!ALWAYS_OPEN.has(data.action)) assertEnabled();
    const slug = c.req.param('agent');
    const result = await host.withinProject(
      c,
      actor,
      async () => {
        const spec = await visibleAgent(actor, slug);
        return deps.service.apply(
          {
            slug,
            projectId: actor.project.id,
            action: data.action,
            expectedRevision: data.expectedRevision,
            to: data.to,
            candidates: () => deps.candidates(actor.project, spec),
          },
          async () => {
            const fresh = (await host.current(c, actor)) as ProjectActor;
            await visibleAgent(fresh, slug);
            return steward(fresh);
          },
        );
      },
      'view',
    );
    // Stop after the Project lease is released: the hold is already durable,
    // and waiting on engines must not block other changes to the Project.
    const stop =
      data.action === 'suspend' ? await deps.service.stop(slug) : undefined;
    return host.response(c, actor, { view: result, ...(stop && { stop }) });
  });

  app.get('/projects/:slug/teams', async (c) => {
    const actor = await projectActor(c);
    const visible = new Set<string>();
    for (const row of await host.listAgents())
      if (
        row.project === actor.project.slug &&
        deps.admits(actor, await host.getAgent(row.slug))
      )
        visible.add(row.slug);
    const known = new Set((await host.listAgents()).map((row) => row.slug));
    const data: ProjectAgentTeamsView = {
      canEdit: actor.canManageAgents,
      teams: deps.store.teams(actor.project.id).map((team) => {
        // A deleted member stays listed, so the person is asked about it.
        const members = team.members.filter(
          (member) => visible.has(member.id) || !known.has(member.id),
        );
        const hidden = team.members.length - members.length;
        return {
          ...team,
          members,
          ...(hidden ? { hiddenMembers: hidden } : {}),
        };
      }),
    };
    return host.response(c, actor, data);
  });

  function assertMayEditTeams(actor: ToolLibraryActor) {
    if (!actor.canManageAgents)
      throw new AgentStewardshipRefusal(
        'forbidden',
        'Project admin access is required.',
      );
  }

  app.post('/projects/:slug/teams', async (c) => {
    const data = teamSchema.parse(await host.body(c));
    const actor = await projectActor(c);
    assertIntent(actor, data);
    assertEnabled();
    const saved = await host.withinProject(
      c,
      actor,
      () =>
        deps.store.saveTeam(actor.project.id, data, async () => {
          const fresh = (await host.current(c, actor)) as ProjectActor;
          assertMayEditTeams(fresh);
          for (const member of data.members)
            await visibleAgent(fresh, member.id);
        }),
      'view',
    );
    return host.response(c, actor, saved);
  });

  app.delete('/projects/:slug/teams/:team', async (c) => {
    const data = removeTeamSchema.parse(await host.body(c));
    const actor = await projectActor(c);
    assertIntent(actor, data);
    await host.withinProject(
      c,
      actor,
      () =>
        deps.store.removeTeam(
          actor.project.id,
          c.req.param('team'),
          data.expectedRevision,
          async () => assertMayEditTeams(await host.current(c, actor)),
        ),
      'view',
    );
    return host.response(c, actor, { removed: true });
  });
}
