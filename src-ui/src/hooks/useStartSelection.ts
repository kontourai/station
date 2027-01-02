import { useCallback, useState, useSyncExternalStore } from 'react';
import { agentRunnability } from '../components/agent-runnability';
import {
  type SettledAgent,
  startAgentProblem,
} from '../components/chat-start/start-agent-problem';
import {
  agentIsUpdating,
  GLOBAL_CONTEXT,
} from '../components/modals/new-chat-modal-utils';
import type { AgentData } from '../contexts/AgentsContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { useDeviceSettingsActions } from '../contexts/DeviceSettingsContext';
import type { NewChatStartSelection } from '../lib/newChatIntent';
import type {
  NewChatModelChoice,
  SelectableModel,
} from '../utils/modelCapabilities';
import {
  resolveModelChoice,
  sanitizeRuntimeOptionsForModel,
  updateModelRuntimeOption,
} from '../utils/modelCapabilities';
import {
  buildLastChosenModelBindingKey,
  clearLastChosenModel,
  trackLastChosenModel,
} from './lastChosenModel';
import { effectiveExecutionStationId } from './useExecutionStationCatalog';
import type { useNewChatSelectionModel } from './useNewChatSelectionModel';
import { trackContextAgent, useContextAgent } from './useRecentAgents';

type SelectionModel = ReturnType<typeof useNewChatSelectionModel>;

/** A paired chat runs the verified counterpart, even if this engine is unavailable here. */
export function canStartAgent(
  agent: AgentData,
  choice: NewChatModelChoice | undefined,
  pairedChat: boolean,
) {
  return pairedChat
    ? Boolean(
        choice?.executionAgentId &&
          choice.expectedDefinitionFingerprint &&
          choice.expectedDefinitionFingerprint === agent.definitionFingerprint,
      )
    : agentRunnability(agent).runnable;
}

/**
 * This tab's start choices, shared by every mounted composer: the Agent
 * chosen per context and the Model choice (provider and runtime options)
 * per context, binding and Agent. Home and the dock's draft read and write
 * the same entries, so a chip changed on either is the chip on both, and a
 * Reset on either is a Reset on both.
 *
 * Kept apart from the persisted memory on purpose. Memory (`trackContext
 * Agent`, `trackLastChosenModel`) is the default for the next session and
 * is also written by other chats' accepted turns; a choice the person made
 * in this tab outranks it until they change or reset it here. Memory stays
 * the source when nothing was chosen in this tab.
 */
type StartAgentChoice = {
  slug: string;
  /** What it was called then, should the list lose it. */
  name?: string;
  /**
   * Picked as a step toward setup (or handed over with one), not picked to
   * start with: shown only once it can start.
   */
  untilReady?: boolean;
};
const startChoices = {
  agents: new Map<string, StartAgentChoice>(),
  models: new Map<string, { choice: NewChatModelChoice; work?: string }>(),
  /**
   * Home's own project pick (a context) per Station access, like the Agent
   * choices: a pick made under one Station is not Home's pick under another.
   * Nothing the dock reads.
   */
  homeProjects: new Map<string, string>(),
  version: 0,
};
const startChoiceListeners = new Set<() => void>();
function changeStartChoices(change: () => void) {
  change();
  startChoices.version += 1;
  for (const listener of startChoiceListeners) listener();
}
function subscribeStartChoices(listener: () => void) {
  startChoiceListeners.add(listener);
  return () => {
    startChoiceListeners.delete(listener);
  };
}
const startChoicesVersion = () => startChoices.version;

/** Test seam: a fresh tab. */
export function resetStartChoicesForTests() {
  changeStartChoices(() => {
    startChoices.agents.clear();
    startChoices.models.clear();
    startChoices.homeProjects.clear();
  });
}

/**
 * What the start composer's chips choose, on Home and in the dock's draft
 * alike. Both surfaces call this over their own `useNewChatSelectionModel`,
 * so a chip means the same thing on either:
 *
 * - **Agent**: this tab's choice for the context (shared, see
 *   `startChoices`), else without a Project the remembered one
 *   (`useContextAgent`, live), else the selection model's default, which in a
 *   Project is the same on every device. All of these stay while they cannot
 *   start (`problem`): the chat never moves to another Agent by itself.
 *   Choosing an Agent that can start also remembers it.
 * - **Model**: this tab's choice for the Agent (provider and runtime
 *   options included), else the default, which already reads the
 *   remembered Model. Choosing remembers its id with `trackLastChosenModel`;
 *   Reset forgets both. Runtime options are not remembered across sessions:
 *   the memory has no field for them.
 *
 * The project is the context itself: the dock's draft remembers it with
 * `useBindStartProject`, Home keeps its own (`useHomeStartProject`).
 */
export function useStartSelection(
  selection: SelectionModel,
  context: string,
  /** A message stands in the box: whom it goes to changes only by a pick. */
  holding = false,
) {
  const { namespace } = useAuthorityPersistence();
  useSyncExternalStore(
    subscribeStartChoices,
    startChoicesVersion,
    startChoicesVersion,
  );
  const {
    viewModel,
    defaultSelection,
    modelChoiceKey,
    defaultEffectiveModelForAgent,
    executionModelsForAgent,
  } = selection;
  const flatList = viewModel.flatList;
  const scopedAgents = viewModel.scopedAgents ?? [];
  const agentKey = JSON.stringify([namespace, context]);
  // In a Project, Station remembers it for every device (`projectAgentOrder`).
  const inBrowser = useContextAgent(namespace, context);
  const remembered = context === GLOBAL_CONTEXT ? inBrowser : undefined;
  const tabChoice = startChoices.agents.get(agentKey);
  const modelKey = (target: AgentData) =>
    JSON.stringify([namespace, modelChoiceKey(target)]);
  const modelChoiceFor = (target: AgentData) =>
    startChoices.models.get(modelKey(target))?.choice;
  const findAgent = (slug: string) =>
    scopedAgents.find((candidate) => candidate.slug === slug) ??
    flatList.find((candidate) => candidate.slug === slug) ??
    selection.knownAgents?.find((candidate) => candidate.slug === slug);
  /** It runs, or this tab picked a Model that runs it through another engine. */
  const canStart = (target: AgentData) =>
    agentRunnability(target).runnable ||
    Boolean(modelChoiceFor(target)?.executionAgentId);
  // An Agent picked from the menu in this tab is shown even when it cannot
  // start here: the person can still run it on another Station or fix it.
  // So are the one used last and a default somebody saved: the chat never moves
  // to another Agent by itself. Every other source (a choice made on the way to
  // setup, the only one ready) yields only an Agent that can start, so a
  // never-set-up Agent is never selected for the person. Searched by scope,
  // not by the Agent list's search box, so typing a search never empties the
  // chip.
  const picked = tabChoice ? findAgent(tabChoice.slug) : undefined;
  const pickedHere = Boolean(
    tabChoice && (!tabChoice.untilReady || (picked && canStart(picked))),
  );
  const rememberedAgent = remembered ? findAgent(remembered) : undefined;
  const rememberedHere = Boolean(rememberedAgent && canStart(rememberedAgent));
  const offered = rememberedHere ? rememberedAgent : defaultSelection?.agent;
  const expected: SettledAgent | undefined =
    rememberedHere && rememberedAgent
      ? { slug: rememberedAgent.slug, by: 'last' }
      : selection.settledAgent;
  const nowSettled: SettledAgent | undefined = expected && {
    ...expected,
    ...(findAgent(expected.slug) && { name: findAgent(expected.slug)?.name }),
  };
  const known = selection.agentsRead && selection.selectedContextResolved;
  // The one the message was begun for, until the box is empty again.
  const [held, setHeld] = useState<{ key: string; agent: SettledAgent }>();
  if (held && (!holding || held.key !== agentKey)) setHeld(undefined);
  else if (!held && holding && known && nowSettled)
    setHeld({ key: agentKey, agent: nowSettled });
  const counted = holding && held?.key === agentKey ? held.agent : nowSettled;
  /** Whom the person counts on; also while the list is still being read. */
  const settled: SettledAgent | undefined =
    pickedHere && tabChoice
      ? {
          slug: tabChoice.slug,
          name: picked?.name ?? tabChoice.name,
          by: 'picked',
        }
      : counted;
  const settledHere = settled && findAgent(settled.slug);
  // Not whole yet, or its own engine is still being looked at.
  const waiting = Boolean(
    settled &&
      (settledHere ? agentIsUpdating(settledHere) : !selection.agentsConfirmed),
  );
  const agent: AgentData | undefined = pickedHere
    ? picked
    : held && counted
      ? waiting
        ? undefined
        : settledHere
      : offered;
  /** Whose choice the chip shows: the person's, their last one, or Station's default. */
  const agentSource: 'picked' | 'remembered' | 'default' = pickedHere
    ? 'picked'
    : agent && agent.slug === remembered && canStart(agent)
      ? 'remembered'
      : 'default';
  // Another Station runs its own engines, so this one can't say it is missing.
  const runsElsewhere =
    settledHere !== undefined &&
    effectiveExecutionStationId(
      modelChoiceFor(settledHere)?.environmentId,
      viewModel.selectedProject?.defaultEnvironment,
    ) !== 'current';
  /**
   * The box's line when the Agent it names can't start. A start then opens the
   * list and sends nothing. Absent while that isn't known yet.
   */
  const problem =
    settled &&
    !waiting &&
    !runsElsewhere &&
    !(settledHere && canStart(settledHere))
      ? startAgentProblem(settled, !selection.onStation(settled.slug))
      : undefined;

  // This tab keeps the choice, but only an Agent that can start becomes the
  // next session's default: opening setup and backing out must not leave a
  // broken Agent remembered.
  const chooseAgent = (slug: string, options?: { untilReady?: boolean }) => {
    changeStartChoices(() =>
      startChoices.agents.set(agentKey, {
        slug,
        name: findAgent(slug)?.name,
        ...(options?.untilReady ? { untilReady: true } : {}),
      }),
    );
    const target = findAgent(slug);
    if (context !== GLOBAL_CONTEXT || !target || !canStart(target)) return;
    try {
      trackContextAgent(namespace, context, slug);
    } catch {
      /* Choice memory must not block choosing. */
    }
  };

  const modelFor = (target: AgentData) => {
    const work = startChoices.models.get(modelKey(target))?.work;
    const resolved = resolveModelChoice(
      modelChoiceFor(target),
      defaultEffectiveModelForAgent(target),
      executionModelsForAgent(target),
    );
    return work
      ? { ...resolved, label: `${work} · ${resolved.label}` }
      : resolved;
  };

  const updateModelChoice = (
    target: AgentData,
    update: (current: NewChatModelChoice) => NewChatModelChoice,
    work?: string,
  ) => {
    const key = modelKey(target);
    changeStartChoices(() =>
      startChoices.models.set(key, {
        choice: update(modelChoiceFor(target) ?? { providerOptions: {} }),
        work,
      }),
    );
  };

  const chooseModel = (
    target: AgentData,
    model: SelectableModel,
    work?: string,
  ) => {
    updateModelChoice(
      target,
      (current) => ({
        ...current,
        modelId: model.id,
        executionAgentId: model.executionAgentId,
        environmentId: model.environmentId,
        expectedDefinitionFingerprint: model.expectedDefinitionFingerprint,
        providerId: model.providerId,
        providerType: model.providerType,
        providerOptions: sanitizeRuntimeOptionsForModel(
          model,
          current.providerOptions,
        ),
      }),
      work,
    );
    if (!work && !model.executionAgentId)
      trackLastChosenModel(buildLastChosenModelBindingKey(target), model.id);
    // A Model picked on an Agent's row means that Agent.
    chooseAgent(target.slug);
  };

  /** A choice handed over from another surface, as it was made there. */
  const seedModelChoice = (target: AgentData, choice: NewChatModelChoice) =>
    updateModelChoice(target, () => choice);

  const setExecutionEnvironment = (target: AgentData, environmentId: string) =>
    updateModelChoice(target, () => ({ environmentId, providerOptions: {} }));

  const resetModel = (target: AgentData) => {
    const key = modelKey(target);
    changeStartChoices(() => startChoices.models.delete(key));
    clearLastChosenModel(buildLastChosenModelBindingKey(target));
  };

  const setRuntimeOption = (target: AgentData, key: string, value: unknown) =>
    updateModelChoice(
      target,
      (current) => ({
        ...current,
        providerOptions: updateModelRuntimeOption(
          current.providerOptions,
          key,
          value,
        ),
      }),
      startChoices.models.get(modelKey(target))?.work,
    );

  /** The selection a start carries, exactly as the chips show it. */
  const startSelection = (
    target: AgentData | undefined = agent,
  ): NewChatStartSelection => ({
    context,
    ...(target ? { agentSlug: target.slug } : {}),
    ...(target && modelChoiceFor(target)
      ? { model: modelChoiceFor(target) }
      : {}),
  });

  return {
    agent,
    agentSource,
    settled,
    waiting,
    problem,
    chooseAgent,
    modelFor,
    modelChoiceFor,
    chooseModel,
    // Home and the dock may receive the same catalog. Only fill the choice
    // while the draft still needs a model on that Station.
    chooseOnlyModel(target: AgentData, model: SelectableModel) {
      const current = modelChoiceFor(target);
      if (
        current &&
        current.environmentId === model.environmentId &&
        !current.executionAgentId
      )
        chooseModel(target, model);
    },
    seedModelChoice,
    resetModel,
    setRuntimeOption,
    setExecutionEnvironment,
    startSelection,
  };
}

/**
 * Remember the dock draft's project chip: it rebinds the dock
 * (`chatDockProjectSlug`), the setting the dock's project switcher writes
 * and that the dock's draft falls back to off a project page. Home never
 * writes or reads it (`useHomeStartProject`).
 *
 * "No workspace" stores `null`, the binding's own "no project bound" value,
 * which the start context reads back as No workspace. A project with no
 * folder is bound like any other; the start context then reads it as No
 * workspace, exactly as it does for a binding the switcher made, because a
 * chat cannot run in a project without a folder by default
 * (`resolveNewChatInitialContext`). The draft that picked it still starts in
 * it, in the home folder, as the chip says.
 */
export function useBindStartProject(): (context: string) => void {
  const { setDeviceSetting } = useDeviceSettingsActions();
  return useCallback(
    (context: string) =>
      setDeviceSetting(
        'chatDockProjectSlug',
        context === GLOBAL_CONTEXT ? null : context,
      ),
    [setDeviceSetting],
  );
}

const homeProjectKey = (namespace: string | null) => JSON.stringify(namespace);

/** Test seam: Home's chip already picked `context` under `namespace`. */
export function seedHomeStartProjectForTests(
  context: string | undefined,
  namespace: string | null = null,
) {
  changeStartChoices(() => {
    if (context === undefined)
      startChoices.homeProjects.delete(homeProjectKey(namespace));
    else startChoices.homeProjects.set(homeProjectKey(namespace), context);
  });
}

/**
 * Home's project pick, kept for this tab and this Station access. Home
 * starts in No project and changes only when the person picks a project in
 * its chip. It is Home's own: the dock's remembered binding is rebound
 * silently by opening any project, so Home never reads it, and a pick on
 * Home never writes it, so the dock never follows a choice made on Home.
 */
export function useHomeStartProject(): [
  string | undefined,
  (context: string) => void,
] {
  const { namespace } = useAuthorityPersistence();
  const key = homeProjectKey(namespace);
  const read = () => startChoices.homeProjects.get(key);
  const picked = useSyncExternalStore(subscribeStartChoices, read, read);
  const pick = useCallback(
    (context: string) => {
      changeStartChoices(() => {
        startChoices.homeProjects.set(key, context);
      });
    },
    [key],
  );
  return [picked, pick];
}
