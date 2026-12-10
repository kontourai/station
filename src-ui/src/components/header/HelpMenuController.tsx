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
  returnFocusTarget,
}: {
  isOpen: boolean;
  currentView?: NavigationView;
  onClose: () => void;
  /** Where focus goes on close, when the control that opened Help is gone. */
  returnFocusTarget?: HTMLElement | null;
}) {
  const { apiBase } = useApiBase();
  const { navigate } = useNavigationActions();
  const agents = useAgents();
  const agentConnections = useEngineConnectionsQuery().data ?? [];
  const launchChat = useLaunchChat(apiBase);
  const projectSlug = getHeaderBreadcrumb(currentView)?.projectSlug;

  function track(outcome: 'no-target' | 'launched' | 'send-failed') {
    telemetry.track('ui.chat.entry', {
      source: 'header-help',
      outcome,
      projectScoped: Number(Boolean(projectSlug)),
    });
  }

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
      track('no-target');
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
      () => track('launched'),
      () => track('send-failed'),
    );
  }

  return (
    <HelpMenu
      isOpen={isOpen}
      onClose={onClose}
      prompts={getHelpPrompts(currentView)}
      onSelectPrompt={handleHelpPrompt}
      returnFocusTarget={returnFocusTarget}
    />
  );
}
