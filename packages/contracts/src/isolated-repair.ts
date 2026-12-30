/** Isolated repairs are separate durable executions attached to a canonical Task. */
export interface IsolatedRepairBudget {
  maxProviderRequests: number;
  maxWallRuntimeMs: number;
}
export type IsolatedRepairPhase =
  | 'planned'
  | 'executing'
  | 'proposed'
  | 'rejected'
  | 'reviewed'
  | 'granted'
  | 'publishing'
  | 'published'
  | 'indeterminate'
  | 'canceled';
export interface IsolatedRepairProjection {
  runId: string;
  taskId: string;
  taskIncarnation: string;
  intentId: string;
  repository: string;
  failedSha: string;
  workflowRun: string;
  workflowAttempt: string;
  phase: IsolatedRepairPhase;
  bindingDigest?: string;
  resultDigest?: string;
  reasonCode?: string;
  /** A published draft is not merge or deployment evidence. */
  pullRequestUrl?: string;
}

/** Said wherever a repair would be set up or started on Windows. */
export const DOCKER_REPAIRS_ON_WINDOWS =
  "Repairs in Docker don't work on Windows yet. To use them, run Station on a Mac or a Linux computer.";

/** What stopped a repair, as far as Station can tell. */
export const ISOLATED_REPAIR_STOP_REASONS = [
  'docker',
  'credential',
  'source',
  'python',
  'space',
  'policy',
  'time-limit',
  'person',
  'changed',
  'station-ended',
  'other',
] as const;
export type IsolatedRepairStopReason =
  (typeof ISOLATED_REPAIR_STOP_REASONS)[number];

/** Why Station blocked a repair's Task ({@link TaskRecord.repairStop}). */
export interface IsolatedRepairStop {
  /**
   * Whether a model request may have been sent. `false` only when Station's
   * own relay forwarded none, so no model ran and nothing was spent.
   */
  ran: boolean;
  reason: IsolatedRepairStopReason;
  /** What failed, as reported: bounded, without paths or keys. */
  detail?: string;
  at: string;
}

const STOP_WORDS: Readonly<
  Record<IsolatedRepairStopReason, readonly [cause: string, help: string]>
> = {
  docker: ["Station couldn't use Docker.", 'Start Docker.'],
  credential: [
    "Station couldn't read the provider's key.",
    "Check the key in the repair's profile.",
  ],
  source: [
    "Station couldn't read the Project's code.",
    "Check the Project's folder and its GitHub address.",
  ],
  python: [
    "Station couldn't check the free space, which needs Python 3.",
    'Install Python 3.',
  ],
  space: [
    'There was too little free space for a repair.',
    'Free some space on this computer.',
  ],
  policy: [
    "This Station's managed policy doesn't allow repairs in Docker here.",
    'Ask the person who manages the policy.',
  ],
  'time-limit': [
    'The repair reached its time limit.',
    "Raise the limit in the repair's rule if it needs longer.",
  ],
  person: ['A person stopped the repair.', ''],
  changed: [
    'Its rule, profile or Task changed, so Station stopped it.',
    'Check that the rule and the profile are on.',
  ],
  'station-ended': ['Station closed during the repair.', ''],
  other: ['Something went wrong.', ''],
};

/** A stopped repair in words, the same on its Task, on Home and on the board. */
export function isolatedRepairStopWords(stop: IsolatedRepairStop): {
  word: string;
  reason: string;
  nextStep: string;
} {
  const [cause, help] = STOP_WORDS[stop.reason] ?? STOP_WORDS.other;
  const sentence = (...parts: string[]) => parts.filter(Boolean).join(' ');
  if (!stop.ran)
    return {
      word: "Repair didn't start",
      reason: sentence(cause, 'No model ran and nothing was spent.'),
      nextStep: sentence(help, 'The next failure starts a new repair.'),
    };
  return {
    word: 'Repair stopped',
    reason: sentence(
      stop.reason === 'other'
        ? 'The repair stopped while it was running.'
        : cause,
      'Its result is unknown, and it may have cost credits.',
    ),
    nextStep: sentence(
      help,
      'Station starts no new repair for this failure until a person settles this one.',
    ),
  };
}
