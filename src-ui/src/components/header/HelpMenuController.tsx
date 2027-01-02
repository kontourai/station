import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { getPathForView } from '../../app-shell/routing';
import { useAgents } from '../../contexts/AgentsContext';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useLaunchChat } from '../../hooks/useActiveChatSessions';
import { openNewChatDraft } from '../../lib/newChatIntent';
import type { NavigationView } from '../../types';
import type { resolveAgentExecution } from '../../utils/execution';
import type { selectHelpPromptTarget } from '../agent-selection-policy';
import { GLOBAL_CONTEXT } from '../modals/new-chat-modal-utils';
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
    selectTarget: typeof selectHelpPromptTarget;
    resolveExecution: typeof resolveAgentExecution;
    track: (
      outcome: 'no-target' | 'draft-opened' | 'launched' | 'send-failed',
      projectScoped: boolean,
    ) => void;
  };
}) {
  const { apiBase } = useApiBase();
  const { navigate, setDockState } = useNavigationActions();
  const agents = useAgents();
  const { data: agentConnections = [] } = useEngineConnectionsQuery();
  const launchChat = useLaunchChat(apiBase);
  const projectSlug = getHeaderBreadcrumb(currentView)?.projectSlug;

  function handleHelpPrompt(prompt: string) {
    onClose();
    const target = launch.selectTarget({ agents, agentConnections });
    if (!target) {
      navigate(getPathForView({ type: 'connections-engines' })!);
      launch.track('no-target', Boolean(projectSlug));
      return;
    }
    const { agent, canStart } = target;
    if (!canStart) {
      // The draft says what the Assistant needs; Send stays the person's.
      void openNewChatDraft(
        {
          initialPrompt: prompt,
          fillOnlyIfEmpty: true,
          selection: {
            context: projectSlug ?? GLOBAL_CONTEXT,
            agentSlug: agent.slug,
          },
        },
        () => showChatPageOrDock(() => setDockState(true)),
      );
      launch.track('draft-opened', Boolean(projectSlug));
      return;
    }
    void launchChat(
      agent.slug,
      agent.name,
      prompt,
      projectSlug,
      undefined,
      launch.resolveExecution(agent),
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
