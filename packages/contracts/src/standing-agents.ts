import type { InboundWebhookEventTrigger } from './inbound-webhook.js';
import type { ToolCompletedEvent } from './runtime-events.js';
import type { SchedulerManualRunReceipt } from './scheduler.js';

export const STANDING_AGENT_PREVIEW = 'standing-agents';
export const STANDING_AGENT_ROUTINE_PREFIX = 'standing-agent-';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ROUTINE_NAME = new RegExp(
  `^${STANDING_AGENT_ROUTINE_PREFIX}(${UUID})-${UUID}$`,
);
const ROUTINE_TURN = new RegExp(`^standing-agent:(${UUID}):scheduler:`);

export function standingAgentIdForRoutine(name: string): string | undefined {
  return ROUTINE_NAME.exec(name)?.[1];
}

export function standingAgentIdForRoutineTurn(
  turnId: string,
): string | undefined {
  return ROUTINE_TURN.exec(turnId)?.[1];
}

export const STANDING_AGENT_STARTERS = {
  'dependency-keeper': {
    name: 'Dependency keeper',
    instructions:
      'Review dependency updates and summarize priority, compatibility and verification steps. Ask before changing files or opening a pull request.',
  },
  'pr-watcher': {
    name: 'PR watcher',
    instructions:
      'Summarize changes in pull request checks and reviews. Call out decisions that need me. Ask before writing to GitHub.',
  },
  'morning-brief': {
    name: 'Morning brief',
    instructions:
      'Summarize recent work, open decisions and upcoming priorities. Cite the sources you used.',
  },
} as const;

export type StandingAgentStarter = keyof typeof STANDING_AGENT_STARTERS;
export type StandingAgentHost =
  | { kind: 'local' }
  | { kind: 'peer'; stationId: string };
export type StandingAgentChannelRef = { kind: string; id: string };
export type StandingAgentChannelOption = StandingAgentChannelRef & {
  label: string;
  state: 'available' | 'disabled' | 'unauthorized';
  bound: boolean;
};
export type StandingAgentPeerStatus =
  | 'peer_authorized'
  | 'peer_unpaired'
  | 'peer_unreachable'
  | 'peer_unauthorized';
export type StandingAgentPlacement = {
  status: 'local' | StandingAgentPeerStatus;
  canManageRoutines: boolean;
  reason?: string;
};
export type StandingAgentRoutineRun = Pick<
  SchedulerManualRunReceipt,
  'outcome' | 'runId'
>;

export type StandingAgentMemoryNote = { id: string; text: string };

export type OrbitRunReceipt = {
  openRequest?: string;
  reply: string;
  replyTruncated: boolean;
  tools: { name: string; status: ToolCompletedEvent['status'] }[];
  toolsTruncated: boolean;
  /** Exact Station message placed in the home chat, including the notes at the time. */
  message: string;
};

export type OrbitAgendaItem = {
  agentId: string;
  routineId: string;
  name: string;
  nextRun: string;
};

export type StandingAgentRoutineLink = {
  supportsReceipts?: boolean;
  id: string;
  name: string;
  enabled: boolean;
  cron?: string;
  timezone?: string;
  eventTrigger?: InboundWebhookEventTrigger;
  nextRun?: string;
};

export const ORBIT_PATCHES = ['orbit', 'signal', 'sunrise', 'stripes'] as const;
export type OrbitPatchId = (typeof ORBIT_PATCHES)[number];

export type StandingAgentRecord = {
  patch?: OrbitPatchId;
  id: string;
  name: string;
  agentSlug: string;
  instructions: string;
  home: { conversationId: string; started: boolean };
  host: StandingAgentHost;
  channels: StandingAgentChannelRef[];
  memory: StandingAgentMemoryNote[];
  createdAt: string;
  updatedAt: string;
};

export type CreateStandingAgent = Pick<
  StandingAgentRecord,
  'name' | 'agentSlug' | 'instructions' | 'host' | 'patch'
> & { conversationId?: string; createRequestId?: string };

export type UpdateStandingAgent = Partial<
  Pick<StandingAgentRecord, 'name' | 'instructions' | 'memory' | 'patch'>
>;

export type CreateStandingAgentRoutine = {
  name: string;
  prompt: string;
} & (
  | { cron: string; timezone?: string; eventTrigger?: never }
  | { eventTrigger: InboundWebhookEventTrigger; cron?: never }
);

export type StandingAgentInventory = {
  supportsPatches?: boolean;
  supportsRoutineTimezone?: boolean;
  supportsCreateRequestId?: boolean;
  agents: StandingAgentRecord[];
  peers: { id: string; name: string }[];
};

export function standingAgentStarterDraft(
  starter: StandingAgentStarter | undefined,
  intent: string,
  agentSlug: string,
): CreateStandingAgent {
  const preset = starter && STANDING_AGENT_STARTERS[starter];
  const description = intent.trim();
  return {
    name:
      preset?.name ??
      (intent.split(/[\r\n\u2028\u2029]/, 1)[0] ?? '').trim().slice(0, 100),
    instructions: [preset?.instructions, description]
      .filter(Boolean)
      .join('\n\n'),
    agentSlug,
    host: { kind: 'local' },
  };
}
