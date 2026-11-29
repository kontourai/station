import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { telemetry, useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { selectHelpPromptTarget } from '../../components/agent-selection-policy';
import { Button } from '../../components/Button';
import {
  useDockNewChatDraftHasText,
  useDockNewChatDraftOpen,
} from '../../components/chat-dock/dockNewChatDraftPresence';
import { MessageGlyph } from '../../components/icons/Glyph';
import { GLOBAL_CONTEXT } from '../../components/modals/new-chat-modal-utils';
import { PageFrameActions } from '../../components/page-frame';
import { useAgents } from '../../contexts/AgentsContext';
import {
  useNavigation,
  useNavigationActions,
} from '../../contexts/NavigationContext';
import { dispatchNewChatIntent } from '../../lib/newChatIntent';

/**
 * The person's own request, written into the composer. It is a draft: nothing
 * runs until they press Send. The Station Assistant reads what is set up with
 * the same tools the header's Ask Station prompts use, does what its tools
 * allow, and for a provider, a key or a tool server (which only a person can
 * complete) opens that page.
 */
const SET_UP = {
  prompt:
    'Help me set something up. Check what is set up with system_status and list_providers, then ask what I want. Do what your tools allow. For a provider, a key or a tool server, open its page with navigate_to so I can finish it myself.',
};

/** Frames to wait for a dock that was just opened to start listening. */
const DOCK_OPEN_FRAMES = 90;

/**
 * "Ask Station to set something up": opens a new chat on the Agent that
 * answers the header's Ask Station prompts, with the request above in the
 * composer, and sends nothing. With no Agent that can start a chat it opens
 * Engines, where one is added, exactly as the header does.
 *
 * With a draft already open in the dock that holds text (this one, edited, or
 * the person's own) it asks the dock only to show New chat. The dock answers that bare
 * request by revealing the open draft and focusing its text box, and keeps
 * what is typed: a request that carries a prompt would replace it, and the
 * dock has no confirmation for that. An open draft that is empty has nothing
 * to lose, so the request fills it.
 */
export function AskStationButton() {
  const { navigate } = useNavigation();
  const { setDockState } = useNavigationActions();
  const agents = useAgents();
  const draftOpen = useDockNewChatDraftOpen();
  const draftHasText = useDockNewChatDraftHasText();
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
    if (draftOpen && draftHasText && dispatchNewChatIntent({})) {
      telemetry.track('ui.chat.entry', {
        source: 'customize-ask',
        outcome: 'draft-kept',
        projectScoped: 0,
      });
      return;
    }
    const intent = {
      initialPrompt: SET_UP.prompt,
      selection: { context: GLOBAL_CONTEXT, agentSlug: target.slug },
    };
    // A draft, never a start: no `startWithDefault`, so the dock opens its
    // composer with the text and the Agent chosen and waits for Send.
    const open = () => dispatchNewChatIntent(intent);
    if (!open()) {
      // No dock was listening: show one, then hand it the draft once it is.
      showChatPageOrDock(() => setDockState(true));
      let frames = 0;
      const retry = () => {
        if (open() || ++frames >= DOCK_OPEN_FRAMES) return;
        requestAnimationFrame(retry);
      };
      requestAnimationFrame(retry);
    }
    telemetry.track('ui.chat.entry', {
      source: 'customize-ask',
      outcome: 'draft-opened',
      projectScoped: 0,
    });
  };

  return (
    <PageFrameActions>
      <Button variant="secondary" size="sm" onClick={ask}>
        <MessageGlyph aria-hidden="true" /> Ask Station to set something up
      </Button>
    </PageFrameActions>
  );
}
