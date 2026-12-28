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
  readonly pullRequestWorkspace: FeaturePreviewSelector;
  readonly taskInboxActions: FeaturePreviewSelector;
  /** #6397: new Agent maintainers, suspensions and saved teams. */
  readonly taskCollaboration: FeaturePreviewSelector;
  readonly stationFleet: FeaturePreviewSelector;
  private readonly consumers = new Map<string, FeaturePreviewDefinition>();
  private readonly graduatedEntries = new Map<
    string,
    GraduatedFeaturePreviewDefinition
  >();
  private readonly generations = new Map<string, number>();
  private readonly listeners = new Set<
    (id: string, enabled: boolean) => void
  >();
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
    this.rememberConsumer({
      id: 'several-model-start',
      label: 'Start on several models',
      description:
        'Start one request on up to four model and effort choices in a worktree Project.',
    });
    this.rememberConsumer({
      id: 'send-and-start-another',
      label: 'Send and start another',
      description:
        'Send from the chat dock and keep a fresh draft open with the same setup.',
    });
    this.rememberConsumer({
      id: 'citations',
      label: 'Citations',
      description:
        'Cite any chat message or tool output, add a comment to a quote, and cite from the phone selection menu.',
    });
    this.rememberConsumer({
      id: 'draft-references',
      label: 'Draft references',
      description:
        'Add Task context, visual replies and Browser notes to drafts. Save selected references to Task memory.',
    });
    this.rememberConsumer({
      id: 'adaptive-skill-questions',
      label: 'Adaptive skill questions',
      description:
        'Answer one visual skill question at a time and review grouped answers before sending.',
    });
    this.rememberConsumer({
      id: 'task-capabilities',
      label: 'Task capabilities',
      description:
        'Inspect Project tool setup and follow Task work to its artifacts and receipts.',
    });
    this.rememberConsumer({
      id: 'global-find',
      label: 'Global find',
      description:
        'Search Tasks, messages and commands together from the header or a Project.',
    });
    this.rememberConsumer({
      id: 'station-voice',
      label: 'Station Voice',
      description:
        'Talk in a chat, listen to replies and manage speech services. Speech services may send audio or text off this device.',
    });
    this.rememberConsumer({
      id: 'notification-inbox',
      label: 'Notification inbox',
      description:
        'Review requests beside the list, see mentions and group notifications by Project.',
    });
    this.taskInboxActions = this.bind({
      id: 'task-inbox-actions',
      label: 'Task Inbox actions',
      description:
        'Open questions and reviews from Tasks in Chats. Mark failed checks reviewed on this device.',
    });
    this.taskCollaboration = this.bind({
      id: 'task-collaboration',
      label: 'Task collaboration',
      description:
        'Review a Task’s audience, inspect, suspend and hand over Agents, and invite a saved team without starting work.',
    });
    this.rememberConsumer({
      id: 'conversation-mcp',
      label: 'Station in other apps',
      description:
        'Connect local MCP apps to chats. Apps with control can start work and spend provider credits.',
    });
    this.stationFleet = this.bind({
      id: 'station-fleet-dashboard',
      label: 'Station Fleet',
      description:
        'Compare connected Stations for Project tasks. Set how many incoming tasks can run at once or pause new work.',
    });
    this.rememberConsumer({
      id: 'navigation-history',
      label: 'Back and Forward',
      description:
        'Move between recently visited pages from the desktop toolbar.',
    });
    this.rememberConsumer({
      id: 'ops-cockpit',
      label: 'Ops Cockpit',
      description:
        'Show work lanes and Orbit in the installed Ops Cockpit reference layout.',
    });
    this.chatWorkspace = this.bind({
      id: 'chat-workspace',
      label: 'Chat workspace',
      description:
        'Use four-corner chat rows and customize Row details. In wide docks, open Chats beside the conversation. Inline Inbox approvals also work with this preview off.',
    });
    this.pullRequestWorkspace = this.bind({
      id: 'pull-request-workspace',
      label: 'Pull request workspace',
      description:
        'Review pull requests beside the list, inspect checks, and link pull requests opened from a chat.',
    });
    this.rememberConsumer({
      id: 'apps-library',
      label: 'Apps library',
      description:
        'Browse, search and personalize your Boards in an app launcher.',
    });
    this.rememberConsumer({
      id: 'native-attention-badge',
      label: 'iPhone attention badge',
      description:
        'Show the active Station’s Needs you count on the app icon while Station is running. The count can be seen on the Home Screen and can be stale while the app is suspended.',
    });
    this.rememberConsumer({
      id: 'linux-tray-actions',
      label: 'Linux tray actions',
      description:
        'Click the Linux tray icon to open Station and hover to see pending local access requests. Requires a desktop that exposes status notifier clicks and tooltips. The menu remains available by right-click.',
    });
    this.rememberConsumer({
      id: 'native-project-browser',
      label: 'Native Project browser',
      description:
        'Open the current HTTPS site separately on this device from the Browser pane. Cookies stay on this device per Station, Project, user and site on supported Apple and Windows versions. Linux uses a temporary window. The separate view is not shared with Agents.',
    });
    this.rememberConsumer({
      id: 'inline-browser-activity',
      label: 'Inline browser activity',
      description:
        'Watch an agent browser beside its tool calls in a conversation, or move the same session to a floating view or Browser pane. Recording remains an explicit action.',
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
    // The engine page's Program field and Environment editor save through
    // `PUT /api/connections/:id` and `PUT /config/app`. The UI reads this
    // choice to show the controls, and those two routes (bound in
    // `configureRuntimeRoutes`) read it to refuse a change to an engine's
    // program while it is off. Their command-authority checks, and writes to
    // an engine's environment, do not depend on it.
    this.rememberConsumer({
      id: 'engine-launch-settings',
      label: 'Engine program and environment',
      description:
        'On the engine page, choose the program an engine starts and, for Claude Code and Codex, add write-only environment variables. Changing either needs permission to run commands.',
    });
    this.rememberConsumer({
      id: 'usage-views',
      label: 'Usage views',
      description: 'Compare recorded usage by day, model, provider or project.',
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

  subscribe(listener: (id: string, enabled: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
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
    for (const listener of this.listeners) listener(id, enabled);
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
