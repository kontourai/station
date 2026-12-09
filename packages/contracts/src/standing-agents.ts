import type { SchedulerManualRunReceipt } from './scheduler.js';

export const STANDING_AGENT_PREVIEW = 'standing-agents';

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
export type StandingAgentRoutineRun = Pick<
  SchedulerManualRunReceipt,
  'outcome' | 'runId'
>;

export type StandingAgentMemoryNote = { id: string; text: string };

export type StandingAgentRoutineLink = {
  id: string;
  name: string;
  enabled: boolean;
  cron?: string;
  nextRun?: string;
};

export type StandingAgentRecord = {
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
  'name' | 'agentSlug' | 'instructions' | 'host'
> & { conversationId?: string };

export type UpdateStandingAgent = Partial<
  Pick<StandingAgentRecord, 'name' | 'instructions' | 'channels' | 'memory'>
>;

export type CreateStandingAgentRoutine = {
  name: string;
  prompt: string;
  cron: string;
};

export type StandingAgentInventory = {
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
