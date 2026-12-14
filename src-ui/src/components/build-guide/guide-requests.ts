const visual =
  'Publish clickable HTML in chat with sample data and choices if supported. Leave project files unchanged.';

export const starts = [
  {
    label: 'Interview me',
    request:
      'Ask one question at a time about users, constraints and success. Recommend an answer, let me skip and summarize decisions.',
  },
  {
    label: 'Explore ideas',
    request: `Show the same flow three ways and compare the trade-offs. ${visual}`,
  },
  {
    label: 'Make a prototype',
    request: `Prototype one interaction and an error case, then ask for feedback. ${visual}`,
  },
  {
    label: 'Plan first',
    request:
      'Plan small steps with dependencies and a check for each. Wait for review before coding.',
  },
];

export const taskRequests = {
  build: {
    label: 'Build the next step',
    request:
      'Implement the smallest useful step. Show what changed and check it against the agreed behavior.',
  },
  brief: {
    label: 'Update the brief',
    request:
      'Propose a Task summary with decisions, assumptions, risks and next steps. Ask before saving it to Task memory.',
  },
  split: {
    label: 'Coordinate work',
    request:
      'Propose independent assignments with dependencies, files, costs and checks. Flag overlaps and ask before delegating.',
  },
};

export const taskChoices = {
  refine: {
    label: 'Compare designs',
    request: `Refine the selected design and show what changed. Keep the original. ${visual}`,
  },
  verify: {
    label: 'Check a requirement',
    request:
      'Compare expected and actual behavior. Report the revision, steps, evidence and untested cases without changing Task status.',
  },
  fresh: {
    label: 'Start fresh',
    request:
      'Confirm workspace isolation before editing. Use these lessons for a new attempt and show how to compare it with the original.',
  },
};
export type TaskChoice = keyof typeof taskChoices;

export function fitsTaskDraft(draft: string, request: string) {
  return (draft ? draft.length + 2 : 0) + request.length <= 12_000;
}
