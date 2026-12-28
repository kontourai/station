import type { SettingDefinition } from '@kontourai/station-contracts/settings-registry';
import { SettingDetails } from './SettingDetails';

const SUMMARIES: Readonly<Record<string, string>> = {
  approvalGuardian:
    'Use a second model to screen approval requests. Adds a model call for each screening.',
  defaultApprovalMode:
    'Permissions for new sessions, including unattended runs. Full access removes the sandbox and approval prompts.',
  defaultMaxOutputTokens:
    'Maximum tokens per response. Leave empty to use the model’s limit.',
  defaultWorkspaceIsolation:
    'New chats work in the Project’s folder, or each in a separate copy with Git.',
  noProjectChatFolder:
    'Each new chat gets a private folder of its own, or works in your home folder.',
  knowledgeStores:
    'Searchable after a Knowledge reindex; applies after a restart. Turning it off later does not remove them.',
  workspaceCheckpoints:
    'Keep a snapshot of the folder at each step, for 90 days. Uses disk space; applies after a restart.',
  usageLimitAutoResume:
    'Resend a Claude Code or Codex turn stopped by a usage limit once the limit resets. Spends quota while you are away.',
  claudeArtifactsEnabled:
    'Let Claude Code publish pages to claude.ai. Needs a Claude subscription.',
  chatHostImages: 'Show the pictures an agent names in its reply.',
  reviewGuidesEnabled:
    'Let AI write a guide through a pull request. This sends the change to the model below.',
  reviewGuideModel: 'Empty: Station’s model for structured answers.',
  reviewGuideInstructions:
    'Your wishes for the guide. Which files it covers stays the same.',
  defaultModel:
    'Fallback model for managed turns after the agent, Project, and provider defaults.',
  distributionProfile:
    'Choose the layout sources offered to Projects. Changes apply after restarting Station.',
  otelTelemetryEndpoint: 'Counts after Station restarts',
  productTelemetryEndpoint: 'The full address, with its path',
  registryUrl:
    'Source for installable resources. Applies after restarting Station.',
  terminalShell: 'Choose the shell used by Station terminals on the host.',
  terminalHistoryEnabled:
    'Write terminal output to disk so it survives a restart. Off keeps recent output in memory only.',
  terminalHistoryDirectory:
    'Absolute directory for terminal history. Ended terminals’ history moves here.',
  terminalHistoryMaxAgeDays:
    'Delete an ended terminal’s history after this many days.',
  terminalHistoryMaxTerminalMiB:
    'History each terminal keeps. The oldest output goes first.',
  terminalHistoryMaxTotalMiB:
    'History all terminals keep together. The oldest ended terminals go first.',
  mcpUiHost:
    'Display interactive MCP tool interfaces in sandboxed chat frames.',
  mobileDeviceHubUrl:
    'Local device helper address. Applies after restarting Station.',
  androidSdkPath:
    'Android SDK folder for emulators. Applies without restarting Station.',
  javaHomePath:
    'Java for Android’s SDK tools. Applies without restarting Station.',
  disableDefaultSkillRegistries:
    'Use only your skill registries after restarting Station.',
  surfaceTrustFromVeritasEvidence:
    'Include the latest workspace Veritas evidence in each project’s Trust panel.',
  attachedSessionsOutsideProjects:
    'Import conversations outside projects into Activity and search. Turning off stops new imports; existing history stays.',
};

/** Said in full: the row's own "Where it comes from" has the rest. */
const COMPLETE: ReadonlySet<string> = new Set([
  'otelTelemetryEndpoint',
  'productTelemetryEndpoint',
]);

/** Keep operational details available without turning each row into a paragraph. */
export function SettingDescription({
  definition,
}: {
  definition: SettingDefinition;
}) {
  const summary = SUMMARIES[definition.key];
  if (!summary) return <>{definition.description}</>;
  if (COMPLETE.has(definition.key)) return <>{summary}</>;
  return (
    <>
      {summary}
      <SettingDetails>
        <p>{definition.description}</p>
      </SettingDetails>
    </>
  );
}
