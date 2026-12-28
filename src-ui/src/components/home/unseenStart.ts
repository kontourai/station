import type { AgentData } from '../../contexts/AgentsContext';
import type { useNewChatSelectionModel } from '../../hooks/useNewChatSelectionModel';
import {
  type BackgroundStart,
  dispatchBackgroundStart,
} from '../../lib/background-start';
import type { NewChatStartSelection } from '../../lib/newChatIntent';
import type { SeveralModelStart } from '../chat-start/startChatSelection';

import { GLOBAL_CONTEXT } from '../modals/new-chat-modal-utils';
import { startModelKey } from '../modals/useSeveralModelChoices';

type SelectionModel = ReturnType<typeof useNewChatSelectionModel>;

/**
 * The chat a start opens while the person is somewhere else, from what the
 * chips chose. Nobody is there to answer a question, so a choice that would
 * need one (another Station, a Model that is gone) gives no start.
 */
function chatToStart(
  agent: AgentData | undefined,
  chosen: NewChatStartSelection,
  selection: SelectionModel,
  text: string,
  files: File[],
): SeveralModelStart | undefined {
  const { model } = chosen;
  const project = selection.viewModel.selectedProject;
  if (
    !agent ||
    (model?.environmentId && model.environmentId !== 'current') ||
    (chosen.context !== GLOBAL_CONTEXT && project?.slug !== chosen.context)
  )
    return undefined;
  if (
    model?.modelId &&
    !selection.executionModelsForAgent(agent).some(
      (offered) =>
        offered.available !== false &&
        startModelKey(offered) ===
          startModelKey({
            id: model.modelId ?? '',
            providerId: model.providerId || offered.providerId,
            executionAgentId: model.executionAgentId,
          }),
    )
  )
    return undefined;
  const fallback = selection.defaultEffectiveModelForAgent(agent);
  return {
    label: fallback.label,
    selection: {
      agent,
      projectSlug: project?.slug,
      projectName: project?.name,
      initialMessage: text,
      modelOverride: model?.modelId ?? fallback.id ?? undefined,
      modelSource: model?.modelId ? 'session override' : fallback.source,
      defaultModel: fallback.id || undefined,
      defaultModelSource: fallback.source,
      providerOptions: model?.providerOptions,
      providerId: model?.providerId,
      providerType: model?.providerType,
      experienceDraft: undefined,
      sendInitialMessage: true,
      executionAgentId: model?.executionAgentId,
      expectedDefinitionFingerprint: model?.expectedDefinitionFingerprint,
      executionOnCurrentStation:
        model?.environmentId === 'current' || undefined,
      initialFiles: files.length ? files : undefined,
      ambientContext: undefined,
      workspaceMode: chosen.workspaceMode,
      permissions:
        chosen.approvalMode || chosen.autopilot
          ? {
              queuedApprovalMode: chosen.approvalMode,
              startAutopilot: chosen.autopilot,
            }
          : undefined,
    },
  };
}

/** About ten seconds: a dock that is still loading takes the start then. */
const DOCK_TRIES = 100;
const DOCK_PAUSE_MS = 100;

/**
 * Starts that chat, once, without a move. `settle` hears whether the chat
 * exists; from then on the chat and its own notices carry the message.
 */
export async function startUnseen(
  agent: AgentData | undefined,
  chosen: NewChatStartSelection,
  selection: SelectionModel,
  text: string,
  files: File[],
  isCurrent: () => boolean,
  settle: (started: boolean) => void,
) {
  const start = chatToStart(agent, chosen, selection, text, files);
  let opened = false;
  const detail: BackgroundStart | undefined = start && {
    start,
    draftText: text,
    sender: {
      isCurrent: () => !opened,
      onOpened: () => {
        opened = true;
        settle(true);
      },
      onResult: () => {
        if (!opened) settle(false);
      },
    },
  };
  for (let tries = 0; detail && tries < DOCK_TRIES && isCurrent(); tries += 1) {
    if (dispatchBackgroundStart(detail)) return;
    await new Promise((resolve) => setTimeout(resolve, DOCK_PAUSE_MS));
  }
  settle(false);
}
