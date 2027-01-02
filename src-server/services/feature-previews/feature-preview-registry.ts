/**
 * Runtime-derived Feature Previews registry (archive#2961).
 *
 * Runtime previews are bound by composition; built-in UI previews name their
 * consuming surface here.
 * A bound consumer returns the selector used at its real branch; persistence
 * alone can never make a removed consumer visible.
 */

import { join } from 'node:path';
import { isRecord } from '../../utils/is-record.js';
import type { Logger } from '../../utils/logger.js';
import {
  GrantsFileStore,
  GrantsStoreUnavailableError,
} from '../plugins/grants-file-store.js';

export interface FeaturePreviewDefinition {
  id: string;
  label: string;
  description: string;
  defaultEnabled?: boolean;
  /**
   * Why it cannot work on this Station's computer, as a person reads it. It
   * can then not be turned on; one already on can still be turned off.
   */
  unavailable?: string;
}

export interface FeaturePreview extends FeaturePreviewDefinition {
  enabled: boolean;
}

/** A graduated preview's catalog entry, read from the setting that replaced it. */
export interface GraduatedFeaturePreviewDefinition {
  id: string;
  label: string;
  description: string;
  enabled: () => boolean;
}

export interface GraduatedFeaturePreview {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  graduated: true;
}

/** A live branch selector owned by one runtime consumer. */
export interface FeaturePreviewSelector {
  select<T>(branches: { enabled: () => T; disabled: () => T }): T;
}

/**
 * `migratedTo` marks a retired preview whose choice was carried into the
 * setting it names (`retired-preview-choices.ts`).
 */
type FeaturePreviewState = Record<
  string,
  { enabled: boolean; migratedTo?: string }
>;

class FeaturePreviewStateUnavailableError extends GrantsStoreUnavailableError {
  constructor(
    storePath: string,
    detail: string,
    options?: { cause?: unknown },
  ) {
    super(storePath, detail, options);
    this.name = 'FeaturePreviewStateUnavailableError';
  }
}

export class FeaturePreviewNotOfferedError extends Error {
  constructor(id: string) {
    super(`Feature preview '${id}' is not currently offered.`);
    this.name = 'FeaturePreviewNotOfferedError';
  }
}

export class FeaturePreviewUnavailableHereError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'FeaturePreviewUnavailableHereError';
  }
}

export function featurePreviewStatePath(homeDir: string): string {
  return join(homeDir, 'config', 'feature-previews.json');
}

function stateProblems(value: unknown): string[] {
  if (!isRecord(value)) return ['must be an object keyed by preview id'];
  const problems: string[] = [];
  for (const [id, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.enabled !== 'boolean') {
      problems.push(`${id}: must contain a boolean enabled value`);
    }
  }
  return problems;
}

/** The saved choices, under the cross-process lock the registry also takes. */
export function featurePreviewStateStore(
  homeDir: string,
): GrantsFileStore<FeaturePreviewState> {
  return new GrantsFileStore<FeaturePreviewState>({
    filePath: featurePreviewStatePath(homeDir),
    storeLabel: 'feature-previews',
    shapeProblems: stateProblems,
    makeUnavailableError: (path, detail, cause) =>
      new FeaturePreviewStateUnavailableError(path, detail, { cause }),
    emptyValue: {},
  });
}

/**
 * Owns persisted operator choices and the ephemeral set of live consumers.
 * The latter intentionally is not persisted: persistence may remember a
 * choice, but it can never make a removed consumer appear in the UI.
 */
export class FeaturePreviewRegistry {
  readonly chatWorkspace: FeaturePreviewSelector;
  private readonly consumers = new Map<string, FeaturePreviewDefinition>();
  private readonly graduatedEntries = new Map<
    string,
    GraduatedFeaturePreviewDefinition
  >();
  private readonly generations = new Map<string, number>();
  private readonly state: GrantsFileStore<FeaturePreviewState>;

  constructor(
    homeDir: string,
    private readonly logger: Logger,
  ) {
    this.chatWorkspace = this.bind({
      id: 'chat-workspace',
      label: 'Chat workspace',
      description:
        'In wide docks, open Chats beside the conversation. Open Details from an answer or a command. Inline Inbox approvals also work with this preview off.',
    });
    // UI-only: the client shows the Apps library while this reads on. It
    // stays a preview until Release 14's single Apps page replaces it.
    this.rememberConsumer({
      id: 'apps-library',
      label: 'Apps library',
      description:
        'Find your saved views and apps, edit details and inspect saved content.',
    });
    // UI-only: Task Details shows the capability and evidence path while
    // this reads on. It stays a preview; Release 05's "Was it checked?" on
    // the Task takes over what is useful in it.
    this.rememberConsumer({
      id: 'task-capabilities',
      label: 'Task capabilities',
      description:
        'Inspect Project tool setup and follow Task work to its artifacts and receipts.',
    });
    this.state = featurePreviewStateStore(homeDir);
  }

  /**
   * Bind a real runtime consumer during composition and return its live
   * branch selector. There is no catalog API: removing this binding removes
   * the consumer from the offered previews, while selection still reads the
   * current persisted choice at the consuming branch.
   */
  bind(definition: FeaturePreviewDefinition): FeaturePreviewSelector {
    this.rememberConsumer(definition);
    return {
      select: <T>(branches: { enabled: () => T; disabled: () => T }): T => {
        if (this.enabledForRuntime(definition)) return branches.enabled();
        return branches.disabled();
      },
    };
  }

  list(): FeaturePreview[] {
    const state = this.state.read();
    return [...this.consumers.values()].map((definition) => ({
      ...definition,
      enabled:
        state[definition.id]?.enabled ?? definition.defaultEnabled === true,
    }));
  }

  /**
   * The operator's saved choice for `id`, bound or not: `undefined` when the
   * home never saved one. For a graduation that carries a retired preview's
   * choice into its ordinary setting; it never makes a preview offered.
   * Throws when the stored choices cannot be read.
   */
  savedChoice(id: string): boolean | undefined {
    return this.state.read()[id]?.enabled;
  }

  /**
   * Remove a graduated preview's saved choice once its setting holds it, so
   * the old choice cannot decide again after that setting is cleared. Only a
   * graduated ID: an offered preview's choice, or one a build binds only
   * conditionally, is never pruned.
   */
  async forgetGraduatedChoice(id: string): Promise<void> {
    if (!this.graduatedEntries.has(id))
      throw new Error(`Feature preview '${id}' has not graduated.`);
    await this.state.mutate(
      id,
      (current) => {
        delete current[id];
        return current;
      },
      { skipUnchanged: true },
    );
  }

  /**
   * Keep a graduated preview in the catalog for clients released before it
   * graduated, which hide its behavior unless the catalog lists it as on.
   * `enabled` is read for every catalog answer, so the entry follows the
   * setting that replaced the switch. The entry has no bind: updating it is
   * refused as not offered, and selection never reads it.
   */
  keepGraduated(entry: GraduatedFeaturePreviewDefinition): void {
    if (this.consumers.has(entry.id))
      throw new Error(
        `Feature preview '${entry.id}' cannot be both offered and graduated.`,
      );
    this.graduatedEntries.set(entry.id, entry);
  }

  /** The compatibility entries {@link keepGraduated} registered, as they read now. */
  graduated(): GraduatedFeaturePreview[] {
    return [...this.graduatedEntries.values()].map(
      ({ enabled, ...definition }) => ({
        ...definition,
        enabled: enabled(),
        graduated: true,
      }),
    );
  }

  async setEnabled(id: string, enabled: boolean): Promise<FeaturePreview> {
    const definition = this.consumers.get(id);
    if (!definition) throw new FeaturePreviewNotOfferedError(id);
    if (enabled && definition.unavailable)
      throw new FeaturePreviewUnavailableHereError(definition.unavailable);
    await this.state.mutate(id, (current) => {
      current[id] = { enabled };
      return current;
    });
    this.generations.set(id, this.generation(id) + 1);
    this.logger.info('Feature preview updated', { id, enabled });
    return { ...definition, enabled };
  }

  /** In-process generation fences consumers across a choice change. */
  generation(id: string): number {
    return this.generations.get(id) ?? 0;
  }

  private rememberConsumer(definition: FeaturePreviewDefinition): void {
    if (this.graduatedEntries.has(definition.id))
      throw new Error(
        `Feature preview '${definition.id}' cannot be both offered and graduated.`,
      );
    const current = this.consumers.get(definition.id);
    if (current && JSON.stringify(current) !== JSON.stringify(definition)) {
      throw new Error(
        `Feature preview '${definition.id}' was consumed with conflicting definitions.`,
      );
    }
    this.consumers.set(definition.id, { ...definition });
  }

  private enabledForRuntime(definition: FeaturePreviewDefinition): boolean {
    try {
      return (
        this.state.read()[definition.id]?.enabled ??
        definition.defaultEnabled === true
      );
    } catch (error) {
      // A corrupt optional-preview store must never enable work that spends a
      // peer's resources. The route still surfaces the read failure instead
      // of pretending the catalog is genuinely empty.
      this.logger.error(
        'Feature preview state is unavailable; disabling preview',
        {
          id: definition.id,
          error,
        },
      );
      return false;
    }
  }
}
