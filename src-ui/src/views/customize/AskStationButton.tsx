import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { telemetry, useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { selectHelpPromptTarget } from '../../components/agent-selection-policy';
import { Button } from '../../components/Button';
import { MessageGlyph } from '../../components/icons/Glyph';
import { PageFrameActions } from '../../components/page-frame';
import { useAgents } from '../../contexts/AgentsContext';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useLaunchChat } from '../../hooks/useActiveChatSessions';
import { resolveAgentExecution } from '../../utils/execution';

/**
 * What the chat starts with. The Station Assistant reads what is set up with
 * the same tools the header's Ask Station prompts use. It cannot save a key or
 * create a provider (those are a person's to complete), so the prompt says so
 * and asks it to point at the item where the person finishes.
 */
const SET_UP_PROMPT =
  "Check setup with system_status and list_providers, then ask what I want to set up. You can't save keys or add providers; say where.";

/**
 * "Ask Station to set something up": starts a chat with the prompt above, on
 * the same Agent the header's Ask Station prompts start on. With no Agent
 * that can start a chat, it opens Engines, where one is added, exactly as the
 * header does.
 */
export function AskStationButton() {
  const { apiBase } = useApiBase();
  const { navigate } = useNavigation();
  const agents = useAgents();
  const launchChat = useLaunchChat(apiBase);
  const { data: agentConnections = [] } = useEngineConnectionsQuery() as {
    data?: ConnectionConfig[];
  };

  const ask = () => {
    const target = selectHelpPromptTarget({ agents, agentConnections });
    if (!target) {
      navigate('/customize/engines');
      telemetry.track('ui.chat.entry', {
        source: 'customize-ask',
        outcome: 'no-target',
        projectScoped: 0,
      });
      return;
    }
    void launchChat(
      target.slug,
      target.name,
      SET_UP_PROMPT,
      undefined,
      undefined,
      resolveAgentExecution(target),
    ).then(
      () =>
        telemetry.track('ui.chat.entry', {
          source: 'customize-ask',
          outcome: 'launched',
          projectScoped: 0,
        }),
      () =>
        telemetry.track('ui.chat.entry', {
          source: 'customize-ask',
          outcome: 'send-failed',
          projectScoped: 0,
        }),
    );
  };

  return (
    <PageFrameActions>
      <Button variant="secondary" size="sm" onClick={ask}>
        <MessageGlyph aria-hidden="true" /> Ask Station to set something up
      </Button>
    </PageFrameActions>
  );
}
