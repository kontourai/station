import {
  isOrbitDashboard,
  type OrbitDashboard,
  type OrbitSection,
} from '@kontourai/station-contracts/standing-agents';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { ChatMessage } from '../../types';

export type OrbitScope = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

export const sectionNames: Record<OrbitSection, string> = {
  reply: 'Latest reply',
  pullRequests: 'Pull requests',
  runs: 'Last run',
  schedule: 'Next run',
};

export const defaultDashboard: OrbitDashboard = {
  sections: ['pullRequests', 'schedule', 'reply', 'runs'],
  shortcuts: [],
};

export function lastReply(messages?: readonly ChatMessage[]) {
  if (!messages) return;
  let answer: ChatMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i];
    if (
      row.role === 'assistant' &&
      !row.rewound &&
      !row.ephemeral &&
      !row.interruptedTurnBoundaryId
    ) {
      answer = row;
      break;
    }
  }
  if (!answer) return;
  const text = answer.contentParts?.length
    ? answer.contentParts
        .filter((part) => part.type === 'text')
        .map((part) => part.content)
        .join('\n')
    : answer.content;
  return text.trim();
}

export function dashboardProposal(reply: string) {
  if (reply.length > 16000) return;
  const block = /^(?:```orbit-panel)\s*\n([\s\S]+?)\n```\s*$/m.exec(reply);
  if (!block) return;
  try {
    const value: unknown = JSON.parse(block[1]);
    if (isOrbitDashboard(value)) return value;
  } catch {
    // A partial reply or invalid suggestion stays ordinary chat text.
  }
}

export function proposalPrompt(dashboard: OrbitDashboard, request: string) {
  return [
    'Suggest a dashboard for this Orbit chat. ' +
      (request.trim() ||
        'Choose cards and shortcuts for your responsibilities.'),
    'Reply with a single JSON object in a fenced code block tagged orbit-panel. No tool calls or changes.',
    'Use this shape: {"sections":["reply","pullRequests","schedule","runs"],"shortcuts":[{"label":"Weekly brief","prompt":"Summarize this week’s changes."}]}',
    'Choose any of those sections once each, in display order. Include up to six distinct plain-text shortcuts (48 characters per label, 800 per prompt). Keep at least one section or shortcut.',
    `Current dashboard: ${JSON.stringify(dashboard)}`,
  ].join('\n');
}
