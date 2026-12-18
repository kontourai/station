/**
 * The third-party history setting: a master switch and one consent per
 * provider, both off by default. It replaced the `external-session-history`
 * Feature Preview on 2026-12-18 (owner decision, @briananderson1222).
 *
 * Stored in `<home>/config/external-session-history.json` through the
 * fail-closed consent store (`GrantsFileStore`): an unreadable or ill-shaped
 * file refuses every read of provider history instead of reading as "on".
 * Every admission reads the file, so a change made by any request applies to
 * the next check of every other request, including an import in progress.
 */

import { join } from 'node:path';
import {
  EXTERNAL_SESSION_HISTORY_PREVIEW,
  EXTERNAL_SESSION_HISTORY_PROVIDERS,
  type ExternalSessionHistoryProvider,
  type ExternalSessionHistoryRefusalReason,
  type ExternalSessionHistorySettings,
  type ExternalSessionHistorySettingsUpdate,
} from '@kontourai/station-contracts/orchestration';
import { isRecord } from '../../utils/is-record.js';
import type { Logger } from '../../utils/logger.js';
import { acpSessionListingEnabled } from '../acp/acp-session-listing.js';
import { featurePreviewStatePath } from '../feature-previews/feature-preview-registry.js';
import {
  GrantsFileStore,
  GrantsStoreUnavailableError,
} from '../plugins/grants-file-store.js';

/** The master switch's key in the store, beside one key per provider. */
const MASTER_KEY = 'history';

type ConsentState = Record<string, { enabled: boolean }>;

export const EXTERNAL_SESSION_HISTORY_SETTINGS_PATH =
  '/settings?view=host-runtime&highlight=external-session-history';

const PROVIDER_LABELS: Record<ExternalSessionHistoryProvider, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  grok: 'Grok',
  acp: 'Custom engines',
};

export function externalSessionHistorySettingsPath(homeDir: string): string {
  return join(homeDir, 'config', 'external-session-history.json');
}

export function isExternalSessionHistoryProvider(
  value: string,
): value is ExternalSessionHistoryProvider {
  return (EXTERNAL_SESSION_HISTORY_PROVIDERS as readonly string[]).includes(
    value,
  );
}

function consentProblems(value: unknown): string[] {
  if (!isRecord(value)) return ['must be an object keyed by consent'];
  const problems: string[] = [];
  // Unknown keys are kept and ignored, so a downgrade past a newer provider
  // does not turn the whole file unreadable.
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.enabled !== 'boolean')
      problems.push(`${key}: must contain a boolean enabled value`);
  }
  return problems;
}

class ExternalSessionHistorySettingsUnavailableError extends GrantsStoreUnavailableError {
  constructor(storePath: string, detail: string, cause: unknown) {
    super(storePath, detail, { cause });
    this.name = 'ExternalSessionHistorySettingsUnavailableError';
  }
}

/** A refused request, in the envelope clients of the retired preview read. */
export class ExternalSessionHistoryRefusedError extends Error {
  readonly refusal: {
    success: false;
    error: string;
    code: 'feature_preview_disabled';
    previewId: typeof EXTERNAL_SESSION_HISTORY_PREVIEW;
    settingsPath: typeof EXTERNAL_SESSION_HISTORY_SETTINGS_PATH;
    reason: ExternalSessionHistoryRefusalReason;
    provider?: string;
  };
  constructor(reason: ExternalSessionHistoryRefusalReason, provider?: string) {
    const error =
      reason === 'history_off'
        ? 'Turn on Third-party history in Settings → Advanced → Host options.'
        : provider && isExternalSessionHistoryProvider(provider)
          ? `Turn on ${PROVIDER_LABELS[provider]} under Third-party history in Settings → Advanced → Host options.`
          : 'Turn on an engine under Third-party history in Settings → Advanced → Host options.';
    super(error);
    this.refusal = {
      success: false,
      error,
      code: 'feature_preview_disabled',
      previewId: EXTERNAL_SESSION_HISTORY_PREVIEW,
      settingsPath: EXTERNAL_SESSION_HISTORY_SETTINGS_PATH,
      reason,
      ...(provider ? { provider } : {}),
    };
  }
}

export type ExternalSessionHistoryMigration =
  | { outcome: 'already-saved' }
  | { outcome: 'migrated'; previewEnabled: boolean }
  | { outcome: 'preview-unreadable' };

export class ExternalSessionHistorySettingsStore {
  private readonly store: GrantsFileStore<ConsentState>;
  private readonly acpListing: () => boolean;

  constructor(
    private readonly options: {
      homeDir: string;
      logger?: Logger;
      /** Defaults to the `STATION_EXTERNAL_ACP_SESSIONS=1` opt-in. */
      acpListing?: () => boolean;
    },
  ) {
    this.acpListing = options.acpListing ?? (() => acpSessionListingEnabled());
    this.store = new GrantsFileStore<ConsentState>({
      filePath: externalSessionHistorySettingsPath(options.homeDir),
      storeLabel: 'external-session-history',
      shapeProblems: consentProblems,
      makeUnavailableError: (path, detail, cause) =>
        new ExternalSessionHistorySettingsUnavailableError(path, detail, cause),
      emptyValue: {},
    });
  }

  /** Throws when the file cannot be read; callers that admit work refuse. */
  read(): ExternalSessionHistorySettings {
    return this.project(this.store.read());
  }

  /** The master switch, or `false` when the file cannot be read. */
  enabled(): boolean {
    try {
      return this.store.read()[MASTER_KEY]?.enabled === true;
    } catch {
      return false;
    }
  }

  /**
   * Refuses unless the master switch is on and, when `provider` is given,
   * that provider is consented. Reads the saved file every call.
   */
  assertAdmitted(provider?: string): void {
    let state: ConsentState;
    try {
      state = this.store.read();
    } catch (error) {
      this.options.logger?.warn(
        'Third-party history settings could not be read; refusing',
        { error: error instanceof Error ? error.message : String(error) },
      );
      throw new ExternalSessionHistoryRefusedError('history_off');
    }
    if (state[MASTER_KEY]?.enabled !== true)
      throw new ExternalSessionHistoryRefusedError('history_off');
    if (provider === undefined) return;
    if (
      !isExternalSessionHistoryProvider(provider) ||
      state[provider]?.enabled !== true
    )
      throw new ExternalSessionHistoryRefusedError(
        'provider_not_consented',
        provider,
      );
  }

  /** Providers a listing without a `provider` may read, at this moment. */
  consentedProviders(): ExternalSessionHistoryProvider[] {
    const settings = this.read();
    return EXTERNAL_SESSION_HISTORY_PROVIDERS.filter(
      (provider) => settings.providers[provider],
    );
  }

  async update(
    patch: ExternalSessionHistorySettingsUpdate,
  ): Promise<ExternalSessionHistorySettings> {
    const next = await this.store.mutate(MASTER_KEY, (current) => {
      const state = this.complete(current);
      if (patch.enabled !== undefined)
        state[MASTER_KEY] = { enabled: patch.enabled };
      for (const provider of EXTERNAL_SESSION_HISTORY_PROVIDERS) {
        const enabled = patch.providers?.[provider];
        if (enabled !== undefined) state[provider] = { enabled };
      }
      return state;
    });
    this.options.logger?.info('Third-party history settings updated', {
      enabled: next[MASTER_KEY]?.enabled === true,
      providers: EXTERNAL_SESSION_HISTORY_PROVIDERS.filter(
        (provider) => next[provider]?.enabled === true,
      ),
    });
    return this.project(next);
  }

  /**
   * One-time carry-over from the retired preview, run at startup before any
   * route is served. Once the file holds a choice it is never touched again.
   *
   * - Preview saved on: the setting on, with every provider Station could
   *   already read consented. That is Claude Code, Codex, OpenCode and Grok,
   *   plus ACP only when `STATION_EXTERNAL_ACP_SESSIONS=1` is set now.
   * - Preview saved off, or never saved: everything off.
   * - Preview file unreadable: nothing is written, so everything reads as
   *   off and the next start tries again (the preview was also off then).
   */
  async migrateFromPreview(): Promise<ExternalSessionHistoryMigration> {
    let previewEnabled: boolean;
    try {
      const previews = new GrantsFileStore<ConsentState>({
        filePath: featurePreviewStatePath(this.options.homeDir),
        storeLabel: 'feature-previews',
        shapeProblems: consentProblems,
        makeUnavailableError: (path, detail, cause) =>
          new ExternalSessionHistorySettingsUnavailableError(
            path,
            detail,
            cause,
          ),
        emptyValue: {},
      }).read();
      previewEnabled =
        previews[EXTERNAL_SESSION_HISTORY_PREVIEW]?.enabled === true;
    } catch (error) {
      this.options.logger?.warn(
        'The saved Third-party history preview choice could not be read; leaving the setting off',
        { error: error instanceof Error ? error.message : String(error) },
      );
      return { outcome: 'preview-unreadable' };
    }
    let migrated = false;
    await this.store.mutate(
      MASTER_KEY,
      (current) => {
        if (Object.keys(current).length > 0) return current;
        migrated = true;
        const state = this.complete(current);
        state[MASTER_KEY] = { enabled: previewEnabled };
        for (const provider of EXTERNAL_SESSION_HISTORY_PROVIDERS)
          state[provider] = { enabled: previewEnabled };
        // ACP sessions were listed only with the environment opt-in.
        state.acp = { enabled: previewEnabled && this.acpListing() };
        return state;
      },
      { skipUnchanged: true },
    );
    if (!migrated) return { outcome: 'already-saved' };
    this.options.logger?.info(
      'Third-party history preview choice carried over to its setting',
      { previewEnabled },
    );
    return { outcome: 'migrated', previewEnabled };
  }

  private complete(current: ConsentState): ConsentState {
    const state = current;
    state[MASTER_KEY] ??= { enabled: false };
    for (const provider of EXTERNAL_SESSION_HISTORY_PROVIDERS)
      state[provider] ??= { enabled: false };
    return state;
  }

  private project(state: ConsentState): ExternalSessionHistorySettings {
    const providers = Object.fromEntries(
      EXTERNAL_SESSION_HISTORY_PROVIDERS.map((provider) => [
        provider,
        state[provider]?.enabled === true,
      ]),
    ) as Record<ExternalSessionHistoryProvider, boolean>;
    return {
      enabled: state[MASTER_KEY]?.enabled === true,
      providers,
      acpListing: this.acpListing(),
    };
  }
}
