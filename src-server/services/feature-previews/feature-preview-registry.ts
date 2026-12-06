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
}

export interface FeaturePreview extends FeaturePreviewDefinition {
  enabled: boolean;
}

/** A live branch selector owned by one runtime consumer. */
export interface FeaturePreviewSelector {
  select<T>(branches: { enabled: () => T; disabled: () => T }): T;
}

type FeaturePreviewState = Record<string, { enabled: boolean }>;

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

/**
 * Owns persisted operator choices and the ephemeral set of live consumers.
 * The latter intentionally is not persisted: persistence may remember a
 * choice, but it can never make a removed consumer appear in the UI.
 */
export class FeaturePreviewRegistry {
  private readonly consumers = new Map<string, FeaturePreviewDefinition>();
  private readonly generations = new Map<string, number>();
  private readonly watchers = new Map<string, Set<() => void>>();
  private readonly state: GrantsFileStore<FeaturePreviewState>;

  constructor(
    homeDir: string,
    private readonly logger: Logger,
  ) {
    this.rememberConsumer({
      id: 'task-review',
      label: 'Task review',
      description:
        'Review Task plans, outputs and Screens with anchored comments and send them to the lead agent.',
    });
    // Chat-only: Continue is an ordinary send through the chat's own send
    // path, so no server branch reads this choice.
    this.rememberConsumer({
      id: 'continue-interrupted-turn',
      label: 'Continue after restart',
      description:
        'Offer Continue on a chat turn a Station restart cut off. It sends the agent a short note to pick up where it stopped.',
    });
    this.rememberConsumer({
      id: 'task-capabilities',
      label: 'Task capabilities',
      description:
        'Inspect Project tool setup and follow Task work to its artifacts and receipts.',
    });
    this.rememberConsumer({
      id: 'inbox-task-questions',
      label: 'Inbox Task questions',
      description:
        'Show open-question counts and open the Task Plan from the Inbox.',
    });
    this.rememberConsumer({
      id: 'task-collaboration',
      label: 'Task collaboration',
      description: 'Show member names and presence in shared Task rooms.',
    });
    this.rememberConsumer({
      id: 'pull-request-workspace',
      label: 'Pull request workspace',
      description:
        'Group and search pull requests in Coding and review them in dedicated tabs.',
    });
    this.rememberConsumer({
      id: 'apps-library',
      label: 'Apps library',
      description:
        'Browse, search and personalize your Boards in an app launcher.',
    });
    this.rememberConsumer({
      id: 'chat-apps',
      label: 'Chat apps',
      description:
        'Show integration capability status and Task write-back history.',
    });
    this.rememberConsumer({
      id: 'inline-browser-activity',
      label: 'Inline browser activity',
      description:
        'Watch an agent browser beside its tool calls in a conversation, or move the same session to a floating view or Browser pane. Recording remains an explicit action.',
    });
    // Consumed by the start composers' "Use a visual skill" entry points. The
    // inventory route and authoring contract stay unconditional: hiding the
    // entry points does not change what an installed plugin may declare.
    this.rememberConsumer({
      id: 'visual-skills',
      label: 'Visual skills',
      description:
        'Offer installed visual skills when starting a chat: guided question rounds and optional plugin panes around a bundled Skill.',
    });
    this.rememberConsumer({
      id: 'integration-content-trust',
      label: 'Content trust settings',
      description:
        'Configure how tool servers and built-in tools behave after reading untrusted content.',
    });
    // UI-only: Continue in Project and Setup recommendations draft in the
    // browser and create Projects and Tasks through their ordinary routes,
    // which keep their own access checks; no server branch reads this choice.
    this.rememberConsumer({
      id: 'continue-in-project',
      label: 'Save to Project',
      description:
        'Save work from a chat as a Task or use it to start a Project.',
    });
    // UI-only: the shell reads the link from its own address and opens a
    // draft, and the composer builds the link in the browser; no server branch
    // reads this choice.
    this.rememberConsumer({
      id: 'prompt-links',
      label: 'Prompt links',
      description:
        'Open a new chat draft from a link, and copy a link to a draft. You read the draft and press Start.',
    });
    this.state = new GrantsFileStore<FeaturePreviewState>({
      filePath: featurePreviewStatePath(homeDir),
      storeLabel: 'feature-previews',
      shapeProblems: stateProblems,
      makeUnavailableError: (path, detail, cause) =>
        new FeaturePreviewStateUnavailableError(path, detail, { cause }),
      emptyValue: {},
    });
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

  async setEnabled(id: string, enabled: boolean): Promise<FeaturePreview> {
    const definition = this.consumers.get(id);
    if (!definition) throw new FeaturePreviewNotOfferedError(id);
    await this.state.mutate(id, (current) => {
      current[id] = { enabled };
      return current;
    });
    this.generations.set(id, this.generation(id) + 1);
    this.logger.info('Feature preview updated', { id, enabled });
    for (const listener of [...(this.watchers.get(id) ?? [])]) {
      try {
        listener();
      } catch (error) {
        // A consumer that fails to follow a change never fails the change.
        this.logger.error('Feature preview change listener failed', {
          id,
          error,
        });
      }
    }
    return { ...definition, enabled };
  }

  /**
   * Call `listener` after this preview's choice changes here, for a consumer
   * that holds state while it is on (subscriptions, a buffer) and must drop
   * it at the change rather than at its next operation. It is told that the
   * choice changed, not what it is: the consumer still selects. Returns the
   * unsubscribe.
   */
  onChange(id: string, listener: () => void): () => void {
    const listeners = this.watchers.get(id) ?? new Set<() => void>();
    this.watchers.set(id, listeners);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /** In-process generation fences consumers across a choice change. */
  generation(id: string): number {
    return this.generations.get(id) ?? 0;
  }

  private rememberConsumer(definition: FeaturePreviewDefinition): void {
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
