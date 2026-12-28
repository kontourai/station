import {
  deliversAuthoredToolServers,
  type EngineCapabilityMatrix,
  resolveEngineCapabilityMatrix,
} from './engine-capability-matrix.js';

/**
 * What each engine gets from Station, for a screen to show: six features, each
 * with whether it arrives, and where it doesn't, one plain sentence and the
 * one action that would change it. Derived from the engine capability matrix,
 * so a screen invents neither a value nor a word.
 */
export type EngineFeatureId =
  | 'instructions'
  | 'tools'
  | 'skills'
  | 'commands'
  | 'model'
  | 'steering';

/** Something the person can do that makes the feature arrive. */
export interface EngineFeatureAction {
  kind: 'update-engine';
  /** The button's words, such as "Update Codex". */
  label: string;
}

export type EngineFeature = {
  id: EngineFeatureId;
  /** The short name, for a picture or a column. */
  label: string;
} & (
  | { arrival: 'arrives' }
  | {
      /**
       * `another-way`: the engine gets it, but not as the feature itself (an
       * Agent's instructions as part of the first message). It does not count
       * as one of the six. `missing`: the engine does not get it.
       */
      arrival: 'another-way' | 'missing';
      sentence: string;
      /** Only where the action really makes the feature arrive. */
      action?: EngineFeatureAction;
    }
);

type FeatureState =
  | { arrival: 'arrives' }
  | {
      arrival: 'another-way' | 'missing';
      sentence: string;
      action?: EngineFeatureAction;
    };

const ARRIVES: FeatureState = { arrival: 'arrives' };

function missing(sentence: string): FeatureState {
  return { arrival: 'missing', sentence };
}

function instructions(
  matrix: EngineCapabilityMatrix,
  name: string,
): FeatureState {
  if (matrix.systemPrompt.state !== 'unsupported') return ARRIVES;
  return matrix.instructionsInFirstTurn.state !== 'unsupported'
    ? {
        arrival: 'another-way',
        sentence: `${name} gets your instructions in your first message.`,
      }
    : missing(`${name} doesn't get your instructions.`);
}

/**
 * What an engine that can't look up skills does with them, said the same way
 * on the engine's page and in an agent's settings.
 */
export function skillsNotLookedUpSentence(
  matrix: EngineCapabilityMatrix,
  name: string,
): string {
  return matrix.commands.state !== 'unsupported'
    ? `${name} can't look up your skills by itself. You can still call one with /.`
    : `${name} doesn't get your skills.`;
}

function skills(matrix: EngineCapabilityMatrix, name: string): FeatureState {
  return matrix.skills.state !== 'unsupported'
    ? ARRIVES
    : missing(skillsNotLookedUpSentence(matrix, name));
}

function steering(matrix: EngineCapabilityMatrix, name: string): FeatureState {
  const placement = matrix.durability?.steerPlacement;
  return placement && placement.state !== 'none'
    ? ARRIVES
    : missing(`${name} takes a new message only when it's done.`);
}

/**
 * The connection a screen shows. Station's own engine has none, so a screen
 * passes `{ id: 'station', name, engineId: 'station' }`: an id alone names a
 * connection Station does not know, which gets nothing.
 */
export type EngineFeatureConnection = {
  id: string;
  name: string;
} & NonNullable<Parameters<typeof resolveEngineCapabilityMatrix>[1]>;

/** The six features of one connected engine, always all six, in this order. */
export function engineFeatures(
  connection: EngineFeatureConnection,
): EngineFeature[] {
  const matrix = resolveEngineCapabilityMatrix(connection.id, connection);
  const { name } = connection;
  return [
    {
      id: 'instructions',
      label: 'Instructions',
      ...instructions(matrix, name),
    },
    {
      id: 'tools',
      label: 'Tools',
      // The servers a person sets up: an engine that takes only a chat's
      // default Station tools (#6067) does not get those.
      ...(deliversAuthoredToolServers(matrix)
        ? ARRIVES
        : missing(`${name} doesn't get your tool servers.`)),
    },
    { id: 'skills', label: 'Skills', ...skills(matrix, name) },
    {
      id: 'commands',
      label: 'Commands',
      ...(matrix.commands.state !== 'unsupported'
        ? ARRIVES
        : missing(`${name} doesn't get your commands.`)),
    },
    {
      id: 'model',
      label: 'Model',
      ...(matrix.modelSelection.state !== 'unsupported'
        ? ARRIVES
        : missing(`You can't pick ${name}'s model in Station.`)),
    },
    { id: 'steering', label: 'Steering', ...steering(matrix, name) },
  ];
}

/**
 * The six features of an engine nobody added yet, to compare before adding it.
 * Such an engine is added as a command that speaks ACP, OpenCode too, and gets
 * what those get. An engine Station runs itself already has a connection
 * before it is set up: use `engineFeatures`.
 */
export function engineFeaturesBeforeAdding(entry: {
  name: string;
}): EngineFeature[] {
  return engineFeatures({ id: 'acp', name: entry.name, type: 'acp' });
}

/** How many of the six arrive. Only `arrives` counts. */
export function arrivingFeatureCount(
  features: readonly EngineFeature[],
): number {
  return features.filter((feature) => feature.arrival === 'arrives').length;
}
