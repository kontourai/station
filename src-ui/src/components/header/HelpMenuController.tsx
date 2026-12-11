import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { getPathForView } from '../../app-shell/routing';
import { useAgents } from '../../contexts/AgentsContext';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useLaunchChat } from '../../hooks/useActiveChatSessions';
import type { NavigationView } from '../../types';
import type { resolveAgentExecution } from '../../utils/execution';
import type { selectHelpPromptTarget } from '../agent-selection-policy';
import { HelpMenu } from './HelpMenu';
import { getHelpPrompts } from './help-prompts';
import { getHeaderBreadcrumb } from './utils';

export default function HelpMenuController({
  isOpen,
  currentView,
  onClose,
  launch,
  returnFocusTarget,
}: {
  isOpen: boolean;
  currentView?: NavigationView;
  onClose: () => void;
  /** Where focus goes on close, when the control that opened Help is gone. */
  returnFocusTarget?: HTMLElement | null;
  launch: {
    useEngineConnections: () => ConnectionConfig[] | undefined;
    selectTarget: typeof selectHelpPromptTarget;
    resolveExecution: typeof resolveAgentExecution;
    track: (
      outcome: 'no-target' | 'launched' | 'send-failed',
      projectScoped: boolean,
    ) => void;
  };
}) {
  const { apiBase } = useApiBase();
  const { navigate } = useNavigationActions();
  const agents = useAgents();
  const agentConnections = launch.useEngineConnections() ?? [];
  const launchChat = useLaunchChat(apiBase);
  const projectSlug = getHeaderBreadcrumb(currentView)?.projectSlug;

  function handleHelpPrompt(prompt: string) {
    onClose();
    // A Project-owned agent is eligible only in that Project.
    const chatTarget = launch.selectTarget({
      agents,
      agentConnections,
      selectedProjectSlug: projectSlug,
    });
    if (!chatTarget) {
      navigate(getPathForView({ type: 'connections-engines' })!);
      launch.track('no-target', Boolean(projectSlug));
      return;
    }
    void launchChat(
      chatTarget.slug,
      chatTarget.name,
      prompt,
      projectSlug,
      undefined,
      launch.resolveExecution(chatTarget),
    ).then(
      () => launch.track('launched', Boolean(projectSlug)),
      () => launch.track('send-failed', Boolean(projectSlug)),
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
