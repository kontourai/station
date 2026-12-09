import type { ComponentProps } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useConfig } from '../../contexts/ConfigContext';
import {
  effectiveExecutionStationId,
  useExecutionStations,
} from '../../hooks/useExecutionStationCatalog';
import type { useNewChatSelectionModel } from '../../hooks/useNewChatSelectionModel';
import type { useStartSelection } from '../../hooks/useStartSelection';
import type { SelectableModel } from '../../utils/modelCapabilities';
import type { AgentFixRoute } from '../AgentReadinessCell';
import { agentFixRoute } from '../AgentReadinessCell';
import { LazyBoundary } from '../LazyBoundary';
import {
  GLOBAL_CONTEXT,
  resolveNewChatAgentEnable,
  resolveNewChatWorkspaceHint,
} from '../modals/new-chat-modal-utils';
import { SkeletonBlock } from '../state';
import {
  StartAgentMenu,
  StartModelPicker,
  StartProjectMenu,
  StartStationMenu,
} from './StartMenus';

const loadNewProjectModal = () =>
  import('../modals/NewProjectModal').then(({ NewProjectModal }) => ({
    default: NewProjectModal,
  }));

export type StartPickerMenu = {
  kind:
    | 'agents'
    | 'project'
    | 'create-project'
    | 'model'
    | 'add-model'
    | 'station';
  trigger: HTMLElement | null;
  agentSlug?: string;
};

export function StartPickerMenus({
  menu,
  setMenu,
  layer,
  selection,
  start,
  context,
  search,
  onSearch,
  onFeedbackClear,
  onSetup,
  onRepair,
  enablePending,
  interactionDisabled,
  onChooseProject,
  addModel,
  canCreateProject = true,
  projectOverride,
  icons,
  accents,
}: {
  menu: StartPickerMenu;
  setMenu: (menu: StartPickerMenu | null) => void;
  layer: 'popover' | 'dialog';
  selection: ReturnType<typeof useNewChatSelectionModel>;
  start: ReturnType<typeof useStartSelection>;
  context: string;
  search: string;
  onSearch: (search: string) => void;
  onFeedbackClear: () => void;
  onSetup: () => void;
  onRepair: (agent: AgentData, route: AgentFixRoute) => void;
  enablePending: boolean;
  interactionDisabled?: boolean;
  onChooseProject: (context: string) => void;
  addModel?: {
    isChosen: (model: SelectableModel) => boolean;
    onChoose: (model: SelectableModel) => void;
  };
  canCreateProject?: boolean;
  projectOverride?: {
    options: ComponentProps<typeof StartProjectMenu>['options'];
    context: string;
    workspaceHint: ComponentProps<typeof StartProjectMenu>['workspaceHint'];
    folderlessHint?: ComponentProps<typeof StartProjectMenu>['folderlessHint'];
    icons?: ReadonlyMap<string, string>;
    accents?: ReadonlyMap<string, string>;
    onChoose: (context: string) => void;
  };
  icons: ReadonlyMap<string, string>;
  accents: ReadonlyMap<string, string>;
}) {
  const {
    viewModel,
    modelsLoading,
    runtimeLoading,
    setupError,
    refreshSetup,
    modelsForAgent,
    executionModelsForAgent,
    defaultEffectiveModelForAgent,
    modelConnections,
    acpConnections,
  } = selection;
  // #4389: where a No project chat runs on this Station.
  const noProjectChatFolder = useConfig()?.noProjectChatFolder ?? 'private';
  const close = () => {
    onSearch('');
    setMenu(null);
  };
  if (menu.kind === 'create-project') {
    return (
      <LazyBoundary
        load={loadNewProjectModal}
        pending={<SkeletonBlock label="Loading Project setup" />}
        componentProps={{
          isOpen: true,
          onClose: close,
          onCreated: onChooseProject,
          returnFocusTarget: menu.trigger,
        }}
      />
    );
  }
  if (menu.kind === 'agents')
    return (
      <StartAgentMenu
        anchor={menu.trigger}
        layer={layer}
        groups={viewModel.groups}
        flatList={viewModel.flatList}
        newChatDefaultSlug={selection.newChatDefaultSlug}
        selectedSlug={start.agent?.slug}
        loading={runtimeLoading || modelsLoading}
        error={setupError}
        onRetry={() => void refreshSetup().catch(() => undefined)}
        onSetUpConnections={onSetup}
        modelLabelFor={(agent) => start.modelFor(agent).label}
        modelUnavailableFor={(agent) =>
          modelsForAgent(agent).length === 0 && !modelsLoading
        }
        onOpenModel={(agent) =>
          setMenu({
            kind: 'model',
            trigger: menu.trigger,
            agentSlug: agent.slug,
          })
        }
        onChoose={(agent) => {
          start.chooseAgent(agent.slug);
          onFeedbackClear();
          close();
        }}
        onFix={onRepair}
        fixDisabledFor={(agent) =>
          agentFixRoute(agent) === 'enable' && resolveNewChatAgentEnable(agent)
            ? enablePending
            : undefined
        }
        interactionDisabled={interactionDisabled}
        search={search}
        onSearch={onSearch}
        notice={viewModel.compatibilityMessage}
        onClose={close}
      />
    );
  const workspaceHint = resolveNewChatWorkspaceHint({
    agent: start.agent,
    project: viewModel.selectedProject,
    acpConnections,
    noProjectChatFolder:
      context === GLOBAL_CONTEXT ? noProjectChatFolder : undefined,
  });
  if (menu.kind === 'project')
    return (
      <StartProjectMenu
        anchor={menu.trigger}
        layer={layer}
        options={projectOverride?.options ?? viewModel.contextOptions}
        selectedContext={projectOverride?.context ?? context}
        workspaceHint={projectOverride?.workspaceHint ?? workspaceHint}
        folderlessHint={
          projectOverride?.folderlessHint ??
          resolveNewChatWorkspaceHint({
            agent: start.agent,
            project: undefined,
            acpConnections,
          })
        }
        onCreate={
          !canCreateProject || projectOverride || interactionDisabled
            ? undefined
            : () => setMenu({ ...menu, kind: 'create-project' })
        }
        icons={projectOverride?.icons ?? icons}
        accents={projectOverride?.accents ?? accents}
        onChoose={(value) => {
          (projectOverride?.onChoose ?? onChooseProject)(value);
          close();
        }}
        onClose={close}
      />
    );
  const agent = viewModel.scopedAgents.find(
    (entry) => entry.slug === menu.agentSlug,
  );
  if (!agent) return null;
  if (menu.kind === 'add-model') {
    if (!addModel) return null;
    return (
      <StartModelPicker
        anchor={menu.trigger}
        layer={layer}
        models={executionModelsForAgent(agent).map((model) =>
          addModel.isChosen(model)
            ? {
                ...model,
                available: false,
                unavailableReason: 'Already chosen',
              }
            : model,
        )}
        loading={modelsLoading}
        modelConnections={modelConnections}
        onSelect={addModel.onChoose}
        onReset={() => {}}
        onRuntimeOptionChange={() => {}}
        onClose={close}
      />
    );
  }
  if (menu.kind === 'station')
    return (
      <StationMenu
        anchor={menu.trigger}
        layer={layer}
        selectedId={effectiveExecutionStationId(
          start.modelChoiceFor(agent)?.environmentId,
          viewModel.selectedProject?.defaultEnvironment,
        )}
        projectSelected={Boolean(viewModel.selectedProject)}
        onChoose={(environmentId) => {
          start.setExecutionEnvironment(agent, environmentId);
          // Another Station runs its own engines: choosing one continues
          // straight to that Station's engine and model, which Start needs.
          if (environmentId === 'current') close();
          else
            setMenu({
              kind: 'model',
              trigger: menu.trigger,
              agentSlug: agent.slug,
            });
        }}
        onClose={close}
      />
    );
  return (
    <StartModelPicker
      profile={agent}
      projectSelected={Boolean(viewModel.selectedProject)}
      onEnvironmentChange={(environmentId) =>
        start.setExecutionEnvironment(agent, environmentId)
      }
      anchor={menu.trigger}
      layer={layer}
      models={executionModelsForAgent(agent)}
      loading={modelsLoading}
      modelConnections={modelConnections}
      choice={start.modelChoiceFor(agent)}
      defaultModel={defaultEffectiveModelForAgent(agent)}
      onSelect={(model) => start.chooseModel(agent, model)}
      onReset={() => start.resetModel(agent)}
      onRuntimeOptionChange={(key, value) =>
        start.setRuntimeOption(agent, key, value)
      }
      onClose={close}
    />
  );
}

function StationMenu({
  anchor,
  layer,
  selectedId,
  projectSelected,
  onChoose,
  onClose,
}: {
  anchor: HTMLElement | null;
  layer: 'popover' | 'dialog';
  selectedId: string;
  projectSelected: boolean;
  onChoose: (environmentId: string) => void;
  onClose: () => void;
}) {
  const { stations, stationsUnavailable, retryStations } = useExecutionStations(
    {
      projectSelected,
      watchReadiness: true,
    },
  );
  return (
    <StartStationMenu
      anchor={anchor}
      layer={layer}
      stations={stations}
      selectedId={selectedId}
      stationsUnavailable={stationsUnavailable}
      onRetry={() => void retryStations()}
      onChoose={(station) => {
        // Re-choosing where it already runs changes nothing (and keeps the
        // chosen Model, which a Station change resets).
        if (station.id === selectedId) onClose();
        else onChoose(station.id);
      }}
      onClose={onClose}
    />
  );
}
