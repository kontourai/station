/**
 * tour-steps — the labelled sample walkthrough a phone shows before it is
 * paired to a Station (`UnpairedSampleWorkspace`).
 *
 * Home has no tour. These steps name the surfaces the sample draws, in its own
 * words, and nothing in the signed-in app anchors to them.
 */

interface FirstRunTourStep {
  id: string;
  title: string;
  /** One sentence. Why the evidence is here, not what the button does. */
  body: string;
  /** The sample surface this step is about (`unpaired-sample.ts`). */
  anchor: 'notifications' | 'schedule' | 'customize';
}

export const FIRST_RUN_ANCHOR_ATTRIBUTE = 'data-first-run-anchor';

export const FIRST_RUN_TOUR_STEPS: readonly FirstRunTourStep[] = [
  {
    id: 'decisions',
    title: 'Approve or reject work',
    body: 'Approvals stop here. Your decision is saved with the run.',
    anchor: 'notifications',
  },
  {
    id: 'schedule',
    title: 'Scheduled work',
    body: 'Scheduled runs keep the same record as runs you start.',
    anchor: 'schedule',
  },
  {
    id: 'command-palette',
    title: 'Customize your Station',
    body: 'Choose the agents, skills, engines, providers and tools that power your work.',
    anchor: 'customize',
  },
];
