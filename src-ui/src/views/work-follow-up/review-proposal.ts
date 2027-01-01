import type { WorkReviewDraft } from '@kontourai/station-contracts/work-review';

export const initialReview: WorkReviewDraft = {
  order: 'undecided',
  scope: 'all',
  trigger: 'manual',
  coordinator: 'none',
  reviewer: 'none',
  destination: 'chat',
  presentation: 'compact',
};

export const weeklyReview: WorkReviewDraft = {
  ...initialReview,
  order: 'downstream-impact',
  coordinator: 'coordinate',
  reviewer: 'release-review',
  destination: 'plan',
  trigger: 'weekly',
};

export const choices = {
  order: {
    undecided: 'Choose later',
    'downstream-impact': 'Most waiting chats first',
    'oldest-first': 'Oldest block first',
    'customer-impact': 'Customer impact first',
  },
  scope: {
    all: 'All blockers',
    'exclude-tooling': 'Leave out internal tooling',
    releases: 'Stalled releases',
  },
  trigger: {
    manual: 'On request',
    weekly: 'Weekly',
    monday: 'Mondays',
    friday: 'Fridays',
  },
  coordinator: {
    none: 'No coordinator',
    coordinate: 'Use the coordinate Skill',
  },
  reviewer: {
    none: 'No reviewer',
    'release-review': 'Release review Skill',
    'evidence-review': 'Evidence review Skill',
  },
  destination: { chat: 'Chat', plan: 'Project plan' },
  presentation: { compact: 'Compact list', grouped: 'Grouped list' },
} satisfies {
  [K in keyof WorkReviewDraft]: Record<WorkReviewDraft[K], string>;
};

export const labels: Record<keyof WorkReviewDraft, string> = {
  order: 'Ranking',
  scope: 'Include',
  trigger: 'When',
  coordinator: 'Coordinator',
  reviewer: 'Reviewer',
  destination: 'Show in',
  presentation: 'Presentation',
};

export const fields = Object.keys(labels) as (keyof WorkReviewDraft)[];

// Match only explicit requests. Never retain a message as instructions or infer
// a missing choice from the rest of the conversation.
const requests: [RegExp, Partial<WorkReviewDraft>][] = [
  [
    /\b(?:put )?customer[- ]impact(?:ing)?(?: blockers)? first\b/i,
    { order: 'customer-impact' },
  ],
  [/\boldest(?: block(?:er)?s?)? first\b/i, { order: 'oldest-first' }],
  [
    /\b(?:downstream impact|most waiting chats) first\b/i,
    { order: 'downstream-impact' },
  ],
  [
    /\b(?:leave out|exclude|skip) internal tooling\b/i,
    { scope: 'exclude-tooling' },
  ],
  [/\bstalled releases\b/i, { scope: 'releases' }],
  [/\ball blockers\b/i, { scope: 'all' }],
  [/\bevery monday\b/i, { trigger: 'monday' }],
  [/\bevery friday\b/i, { trigger: 'friday' }],
  [/\bon request\b/i, { trigger: 'manual' }],
  [
    /\b(?:evidence[- ]review(?:er)?|review evidence)\b/i,
    { reviewer: 'evidence-review' },
  ],
  [/\brelease[- ]review(?:er)?\b/i, { reviewer: 'release-review' }],
  [/\b(?:remove the|no) reviewer\b/i, { reviewer: 'none' }],
  [/\b(?:a )?grouped (?:list|view)\b/i, { presentation: 'grouped' }],
  [/\bcompact (?:list|view)\b/i, { presentation: 'compact' }],
  [/\bin chat\b/i, { destination: 'chat' }],
  [/\bin (?:the )?project plan\b/i, { destination: 'plan' }],
];

export function proposeReview(text: string, base: WorkReviewDraft) {
  const changes: Partial<WorkReviewDraft> = {};
  if (/\b(?:not|never|don['’]t|instead of|without|except)\b/i.test(text))
    return null;
  for (const [pattern, edit] of requests) {
    if (!pattern.test(text)) continue;
    if (fields.some((key) => edit[key] && changes[key])) return null;
    Object.assign(changes, edit);
  }
  return Object.keys(changes).length ? { ...base, ...changes } : null;
}
