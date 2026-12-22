import type { AgentSharedRequestsIssue } from '@kontourai/station-contracts/enriched-agent';
import { InlineLink } from '../../components/InlineLink';

type Fix = 'connection' | 'default' | 'instructions' | 'models' | 'replace';

/**
 * The server decides whether shared requests can run. This only words its
 * answer, once, for the Agent's page, the Project row and Manage models.
 */
const ISSUES: Record<AgentSharedRequestsIssue, [problem: string, fix: Fix]> = {
  engine: ["Shared requests can't run on this engine.", 'replace'],
  'agent-options': [
    "Shared requests can't use this agent's account or options.",
    'replace',
  ],
  instructions: [
    'Shared requests need instructions of 32 KB or less.',
    'instructions',
  ],
  'provider-missing': ["This agent's connection is gone.", 'replace'],
  'provider-duplicate': ['Two connections share one ID.', 'connection'],
  'provider-type': ['Shared requests need an Ollama connection.', 'replace'],
  'provider-off': ["This agent's connection is turned off.", 'connection'],
  'provider-capability': [
    "This agent's connection has no chat models.",
    'connection',
  ],
  'provider-address': [
    'Shared requests need the address http://localhost:11434.',
    'connection',
  ],
  'provider-settings': [
    "Shared requests can't use this connection's extra settings.",
    'connection',
  ],
  'model-name': ["Shared requests can't use the listed models.", 'models'],
  'default-model': ['Only the default model can be used.', 'default'],
  'provider-unreadable': ["Couldn't read the saved connections.", 'connection'],
};

const connections = (
  <InlineLink to="/customize/providers">Connections</InlineLink>
);

export function sharedRequestsProblem(issue: AgentSharedRequestsIssue) {
  // A newer Station may send a code this page doesn't know.
  return ISSUES[issue]?.[0] ?? "Shared requests can't run.";
}

/** What to do about it, where the reader is standing. */
export function SharedRequestsFix({
  issue,
  project,
  managing = false,
}: {
  issue: AgentSharedRequestsIssue;
  project?: string;
  /** Inside Manage models, where the controls are on the same screen. */
  managing?: boolean;
}) {
  const fix = ISSUES[issue]?.[1];
  if (fix === 'connection') return <>Fix it in {connections}.</>;
  if (fix === 'default') return <>Change it in {connections}.</>;
  if (fix === 'instructions') return <>Edit this agent's instructions.</>;
  if (!fix) return null;
  if (managing)
    return fix === 'models' ? (
      <>Choose others or turn off shared requests.</>
    ) : (
      <>
        Turn off shared requests below and set up a new agent. You can't turn
        them back on for this one.
      </>
    );
  // The list is managed from the owning Project. A copy leaves it behind.
  if (!project) return <>Duplicate this agent to use it without the list.</>;
  const settings = (
    <InlineLink to={`/projects/${encodeURIComponent(project)}/edit#agents`}>
      Project settings
    </InlineLink>
  );
  return fix === 'models' ? (
    <>Choose others in {settings}.</>
  ) : (
    <>
      Turn off shared requests in {settings} and set up a new agent. You can't
      turn them back on for this one.
    </>
  );
}
