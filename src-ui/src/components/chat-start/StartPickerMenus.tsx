import { type ComponentProps, useState } from 'react';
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
import { Button } from '../Button';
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
import { startModelEfforts } from './startChatSelection';

type AddModel = {
  unavailableReason: (
    model: SelectableModel,
    effort?: string,
  ) => string | undefined;
  onChoose: (model: SelectableModel, effort?: string) => void;
};

function AddStartModelPicker({
  addModel,
  ...props
}: Omit<ComponentProps<typeof StartModelPicker>, 'onSelect'> & {
  addModel: AddModel;
}) {
  const [model, setModel] = useState<SelectableModel>();
  const [effort, setEffort] = useState<string>();
  const blocked = model && addModel.unavailableReason(model, effort);
  return (
    <StartModelPicker
      {...props}
      models={props.models.map((entry) => {
        const efforts = [undefined, ...startModelEfforts(entry)];
        const unavailableReason = efforts.every((value) =>
          addModel.unavailableReason(entry, value),
        )
          ? addModel.unavailableReason(entry)
          : undefined;
        const capabilities = entry.capabilities;
        return {
          ...entry,
          ...(unavailableReason ? { available: false, unavailableReason } : {}),
          capabilities: capabilities && {
            ...capabilities,
            supportsAdaptiveThinking: undefined,
            supportsFastMode: undefined,
            serviceTiers: undefined,
            supportsAutoMode: undefined,
          },
        };
      })}
      choice={
        model && {
          modelId: model.id,
          providerId: model.providerId,
          executionAgentId: model.executionAgentId,
          providerOptions: effort ? { effort } : {},
        }
      }
      keepOpenOnSelect={(entry) => startModelEfforts(entry).length > 0}
      onSelect={(entry) => {
        if (startModelEfforts(entry).length) {
          setModel(entry);
          setEffort(undefined);
        } else addModel.onChoose(entry);
      }}
      onRuntimeOptionChange={(key, value) => {
        if (key === 'effort')
          setEffort(typeof value === 'string' ? value : undefined);
      }}
      footer={
        model && (
          <>
            {blocked && <p role="status">{blocked}</p>}
            <Button
              type="button"
              variant="primary"
              disabled={Boolean(blocked)}
              onClick={() => {
                addModel.onChoose(model, effort);
                props.onClose();
              }}
            >
              Add this model
            </Button>
          </>
        )
      }
    />
  );
}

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
  /** Only connected destinations can replace a missing local engine. */
  offer?: Pick<
    ComponentProps<typeof StartStationMenu>,
    'stations' | 'peerListUpdatedAt' | 'onChoose'
  >;
  /** The person chose a Station before choosing an Agent. */
  forStation?: { id: string; name: string };
  /** With `agents`: Start asks who should do it. */
  asking?: true;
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
  onSetup: (destination: 'connections' | 'fleet') => void;
  onRepair: (agent: AgentData, route: AgentFixRoute) => void;
  enablePending: boolean;
  interactionDisabled?: boolean;
  onChooseProject: (context: string) => void;
  addModel?: AddModel;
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
    stillAnsweringFor,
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
        asking={menu.asking}
        selectedSlug={start.agent?.slug}
        loading={runtimeLoading || modelsLoading}
        error={setupError}
        onRetry={() => void refreshSetup().catch(() => undefined)}
        onSetUpConnections={() => onSetup('connections')}
        modelLabelFor={(agent) => start.modelFor(agent).label}
        modelUnavailableFor={(agent) =>
          modelsForAgent(agent).length === 0 &&
          !modelsLoading &&
          // Not told yet is not "none": the picker says who still answers.
          stillAnsweringFor(agent).length === 0
        }
        onOpenModel={(agent) =>
          setMenu({
            kind: 'model',
            trigger: menu.trigger,
            agentSlug: agent.slug,
          })
        }
        onChoose={(agent) => {
          if (menu.forStation)
            start.setExecutionEnvironment(agent, menu.forStation.id);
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
        notice={
          menu.forStation
            ? `Runs on ${menu.forStation.name}`
            : viewModel.compatibilityMessage
        }
        forStation={Boolean(menu.forStation)}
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
  if (menu.kind === 'station' && menu.offer) {
    const { stations, peerListUpdatedAt, onChoose } = menu.offer;
    return (
      <StartStationMenu
        anchor={menu.trigger}
        layer={layer}
        stations={stations}
        selectedId="current"
        stationsUnavailable={false}
        peerListUpdatedAt={peerListUpdatedAt}
        onChoose={(station) => {
          close();
          onChoose(station);
        }}
        onClose={close}
      />
    );
  }
  const agent = viewModel.scopedAgents.find(
    (entry) => entry.slug === menu.agentSlug,
  );
  if (!agent) return null;
  if (menu.kind === 'station')
    return (
      <StationMenu
        onManageFleet={() => onSetup('fleet')}
        anchor={menu.trigger}
        layer={layer}
        selectedId={effectiveExecutionStationId(
          start.modelChoiceFor(agent)?.environmentId,
          viewModel.selectedProject?.defaultEnvironment,
        )}
        projectSelected={Boolean(viewModel.selectedProject)}
        onChoose={(environmentId) => {
          start.setExecutionEnvironment(agent, environmentId);
          close();
        }}
        onClose={close}
      />
    );
  const pickerProps = {
    anchor: menu.trigger,
    layer,
    models: executionModelsForAgent(agent),
    stillAnswering: stillAnsweringFor(agent),
    loading: modelsLoading,
    modelConnections,
    onClose: close,
  };
  if (menu.kind === 'add-model') {
    if (!addModel) return null;
    return <AddStartModelPicker {...pickerProps} addModel={addModel} />;
  }
  return (
    <StartModelPicker
      {...pickerProps}
      profile={agent}
      workDefaults={
        viewModel.selectedProject &&
        effectiveExecutionStationId(
          start.modelChoiceFor(agent)?.environmentId,
          viewModel.selectedProject.defaultEnvironment,
        ) === 'current'
          ? {
              binding: selection.modelChoiceKey(agent),
              onApply: (model, kind) => {
                start.chooseModel(agent, model, kind);
                close();
              },
            }
          : undefined
      }
      projectSelected={Boolean(viewModel.selectedProject)}
      onEnvironmentChange={(environmentId) =>
        start.setExecutionEnvironment(agent, environmentId)
      }
      choice={start.modelChoiceFor(agent)}
      defaultModel={defaultEffectiveModelForAgent(agent)}
      onSelect={(model) => start.chooseModel(agent, model)}
      onReset={() => start.resetModel(agent)}
      onRuntimeOptionChange={(key, value) =>
        start.setRuntimeOption(agent, key, value)
      }
    />
  );
}

function StationMenu({
  onManageFleet,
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
  onManageFleet: () => void;
  onChoose: (environmentId: string) => void;
  onClose: () => void;
}) {
  const { stations, stationsUnavailable, retryStations, peers } =
    useExecutionStations({
      projectSelected,
      watchReadiness: true,
    });
  return (
    <StartStationMenu
      onManageFleet={onManageFleet}
      checkingPeers={peers.isFetching && !peers.isFetchedAfterMount}
      peerListUpdatedAt={peers.dataUpdatedAt}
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
