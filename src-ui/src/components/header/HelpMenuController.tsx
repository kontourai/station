import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { telemetry, useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { getPathForView } from '../../app-shell/routing';
import { useAgents } from '../../contexts/AgentsContext';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useLaunchChat } from '../../hooks/useActiveChatSessions';
import type { NavigationView } from '../../types';
import { resolveAgentExecution } from '../../utils/execution';
import { selectHelpPromptTarget } from '../agent-selection-policy';
import { HelpMenu } from './HelpMenu';
import { getHelpPrompts } from './help-prompts';
import { getHeaderBreadcrumb } from './utils';

export default function HelpMenuController({
  isOpen,
  currentView,
  onClose,
}: {
  isOpen: boolean;
  currentView?: NavigationView;
  onClose: () => void;
}) {
  const { apiBase } = useApiBase();
  const { navigate } = useNavigationActions();
  const agents = useAgents();
  const { data: agentConnections = [] } = useEngineConnectionsQuery() as {
    data?: ConnectionConfig[];
  };
  const launchChat = useLaunchChat(apiBase);
  const projectSlug = getHeaderBreadcrumb(currentView)?.projectSlug;

  function handleHelpPrompt(prompt: string) {
    onClose();
    // A Project-owned agent is eligible only in that Project.
    const chatTarget = selectHelpPromptTarget({
      agents,
      agentConnections,
      selectedProjectSlug: projectSlug,
    });
    if (!chatTarget) {
      navigate(getPathForView({ type: 'connections-engines' })!);
      telemetry.track('ui.chat.entry', {
        source: 'header-help',
        outcome: 'no-target',
        projectScoped: projectSlug ? 1 : 0,
      });
      return;
    }
    void launchChat(
      chatTarget.slug,
      chatTarget.name,
      prompt,
      projectSlug,
      undefined,
      resolveAgentExecution(chatTarget),
    ).then(
      () => {
        telemetry.track('ui.chat.entry', {
          source: 'header-help',
          outcome: 'launched',
          projectScoped: projectSlug ? 1 : 0,
        });
      },
      () => {
        telemetry.track('ui.chat.entry', {
          source: 'header-help',
          outcome: 'send-failed',
          projectScoped: projectSlug ? 1 : 0,
        });
      },
    );
  }

  return (
    <HelpMenu
      isOpen={isOpen}
      onClose={onClose}
      prompts={getHelpPrompts(currentView)}
      onSelectPrompt={handleHelpPrompt}
    />
  );
}
