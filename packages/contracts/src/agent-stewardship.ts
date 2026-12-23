/**
 * Who looks after a Project Agent, and whether it may take work (#6397).
 *
 * An Agent with no record works as before: nobody is named and nothing is
 * held. A record never grants access. It names one responsible person and can
 * only stop work:
 *
 * - **suspended**: a maintainer or Project admin stopped the Agent. It admits
 *   no turn until one of them resumes it.
 * - **maintainer left**: the named person lost access to run work in the
 *   Project. The Agent admits no turn until someone else accepts it.
 *   Restoring the earlier person's access does not lift this.
 *
 * Both survive an engine change, because the record follows the Agent ID.
 */
export interface AgentSteward {
  readonly principalId: string;
  readonly display: string;
}

export const AGENT_STEWARDSHIP_ACTIONS = [
  'claim',
  'offer',
  'accept',
  'decline',
  'cancel',
  'suspend',
  'resume',
] as const;
export type AgentStewardshipAction = (typeof AGENT_STEWARDSHIP_ACTIONS)[number];

export interface AgentStewardshipEvent {
  readonly at: string;
  readonly kind: AgentStewardshipAction | 'maintainer-left';
  /** Absent when Station recorded the change itself. */
  readonly by?: string;
  /** The person an offer named. */
  readonly to?: string;
}

/** Entries kept per Agent, newest last. */
export const AGENT_STEWARDSHIP_HISTORY_LIMIT = 50;

export interface AgentStewardshipRecord {
  readonly projectId: string;
  /** Advances on every change. A command names the revision it was made from. */
  readonly revision: number;
  readonly maintainer?: AgentSteward;
  readonly offer?: {
    readonly to: AgentSteward;
    readonly by: AgentSteward;
    readonly at: string;
  };
  readonly suspended?: { readonly by: AgentSteward; readonly at: string };
  readonly maintainerLeftAt?: string;
  readonly history: readonly AgentStewardshipEvent[];
}

export interface AgentStewardshipView
  extends Omit<AgentStewardshipRecord, 'projectId'> {
  readonly agentId: string;
  /** What this caller may do now. The Station checks again on every command. */
  readonly may: readonly AgentStewardshipAction[];
  /** People this caller may offer the Agent to. Absent when they may not offer. */
  readonly candidates?: readonly AgentSteward[];
  /**
   * Whether a turn is running now. Absent when this caller may not see it,
   * which is different from idle.
   */
  readonly activity?: 'working' | 'idle';
  /** This caller can chat with the Agent privately on this Station. */
  readonly canMessage: boolean;
}

export interface AgentStewardshipCommand {
  readonly action: AgentStewardshipAction;
  readonly projectId: string;
  readonly expectedActor: string;
  readonly expectedRevision: number;
  /** Required by `offer`, refused by every other action. */
  readonly to?: string;
}

export interface AgentStewardshipResult {
  readonly view: AgentStewardshipView;
  /** Present when the command stopped work. */
  readonly stop?: {
    readonly interrupted: number;
    readonly stillRunning: number;
    readonly failed: number;
  };
}

/** One Agent this caller may see in the Project. */
export interface ProjectAgentStewardship {
  readonly name: string;
  readonly description?: string;
  readonly stewardship: AgentStewardshipView;
}

/** What a refused turn says, or `undefined` when the Agent may take work. */
export function agentHoldMessage(
  record:
    | Pick<AgentStewardshipRecord, 'suspended' | 'maintainerLeftAt'>
    | undefined,
): string | undefined {
  if (record?.maintainerLeftAt)
    return 'This agent needs a new maintainer before it can take work.';
  if (record?.suspended)
    return 'This agent is suspended. Its maintainer or a Project admin can resume it.';
  return undefined;
}

export const PROJECT_AGENT_TEAM_MEMBER_LIMIT = 12;
export const PROJECT_AGENT_TEAM_LIMIT = 50;

export interface ProjectAgentTeamMember {
  readonly id: string;
  /** The setup reviewed when the team was saved. A change needs a new choice. */
  readonly revision: string;
}

/** A reusable selection. It grants no access and starts nothing. */
export interface ProjectAgentTeam {
  readonly id: string;
  readonly name: string;
  readonly revision: number;
  readonly members: readonly ProjectAgentTeamMember[];
  /** Members this caller may not see. They are counted, never named. */
  readonly hiddenMembers?: number;
}

export interface ProjectAgentTeamsView {
  readonly teams: readonly ProjectAgentTeam[];
  readonly canEdit: boolean;
}
