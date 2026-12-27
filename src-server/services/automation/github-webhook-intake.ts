/**
 * Native GitHub push webhook intake powered by `@kontourai/telltale` 0.1.4's
 * `githubWebhookSourceType`.
 *
 * Every delivery passes through Telltale's verification pipeline in order:
 * 1. Global unauthenticated flood budget (before any store read or audit);
 * 2. Per-credential rate limit;
 * 3. Per-request credential lookup from {@link AutomationStore} (immediate
 *    revocation and disablement, >=32-char secret floor);
 * 4. Header-only checks (`X-GitHub-Delivery`, `X-GitHub-Event`, `X-Hub-Signature-256`);
 * 5. Bounded body read;
 * 6. Constant-time HMAC-SHA256 verification over the raw received bytes;
 * 7. Strict UTF-8 JSON parse + closed-schema GitHub event normalization
 *    (stripping all actor-supplied free text);
 * 8. Atomic replay reservation keyed on `(sourceId, sha256(body))`;
 * 9. Emission with the exact same transport-agnostic `dedupKey` as `github-poll`,
 *    feeding Station's {@link recordAutomationEvent} matcher + episode engine
 *    and notifying reactive watch listeners.
 */

import { randomUUID } from 'node:crypto';
import {
  AUTOMATION_EVENT_FIELDS,
  AUTOMATION_EXECUTION_LIMITS,
  AUTOMATION_SCHEMA_VERSION,
  type AutomationEvent,
  type GitHubWebhookAutomationSource,
  isAutomationEventType,
  isGitHubNewItemEventType,
} from '@kontourai/station-contracts/automation';
import {
  type Clock,
  FailureBudget,
  InMemoryReplayLedger,
  type ReplayLedger,
  SystemClock,
  type TelltaleEvent,
  TelltaleHost,
  type UnauthenticatedBudget,
  type WebhookCredentials,
} from '@kontourai/telltale';
import type { Logger } from '../../utils/logger.js';
import type { FeaturePreviewSelector } from '../feature-previews/feature-preview-registry.js';
import {
  type AutomationIntakeResult,
  recordAutomationEvent,
} from './automation-intake.js';
import type { SharedAutomationLedger } from './automation-ledger.js';
import type { AutomationStore } from './automation-store.js';
import {
  GITHUB_AUTOMATION_OBSERVATIONS_PREVIEW_REFUSAL,
  githubAutomationObservationsPreviewEnabled,
  githubNewItemsPreviewEnabled,
} from './github-poll.js';

const SOURCE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const DEFAULT_MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_PER_CREDENTIAL_PER_MINUTE = 60;
const DEFAULT_UNAUTHENTICATED_PER_MINUTE = 300;
const DEFAULT_UNAUTHENTICATED_WINDOW_MS = 60_000;
const DEFAULT_MAX_EVENT_AGE_HOURS = Math.max(
  1,
  Math.round(AUTOMATION_EXECUTION_LIMITS.maxEventAgeMs / 3_600_000),
);

export type GitHubWebhookIntakeResult =
  | Readonly<{
      accepted: true;
      status: 202;
      event?: AutomationEvent;
      intake?: AutomationIntakeResult;
      ignored?: true;
    }>
  | Readonly<{
      accepted: false;
      status: 400 | 401 | 403 | 404 | 409 | 429 | 503;
      reason: string;
      retryable: boolean;
      retryAfterSeconds?: number;
      error?: string;
      previewId?: string;
      settingsPath?: string;
    }>;

export interface GitHubWebhookIntakeOptions {
  store: Pick<AutomationStore, 'read' | 'actionableRules'>;
  ledger: Pick<SharedAutomationLedger, 'get'>;
  logger: Pick<Logger, 'warn'>;
  /** Live `github-automation-observations` Feature Preview selector. */
  preview?: FeaturePreviewSelector | undefined;
  /** Live `github-automation-new-items` Feature Preview selector. */
  newItemsPreview?: FeaturePreviewSelector | undefined;
  clock?: Clock;
  replay?: ReplayLedger;
  unauthenticatedBudget?: UnauthenticatedBudget;
  maxBodyBytes?: number;
  perCredentialPerMinute?: number;
  maxEventAgeHours?: number;
  /** Invoked after an accepted, allow-listed event is recorded. */
  onEvent?: (event: AutomationEvent) => void | Promise<void>;
}

interface RegisteredWebhookSource {
  repository: string;
  listening: Promise<unknown>;
  unsubscribe?: () => void;
}

export class GitHubWebhookIntake {
  private readonly clock: Clock;
  private readonly budget: UnauthenticatedBudget;
  private readonly replay: ReplayLedger;
  private readonly host: TelltaleHost;
  private readonly registered = new Map<string, RegisteredWebhookSource>();
  private readonly maxBodyBytes: number;
  private readonly perCredentialPerMinute: number;
  private readonly maxEventAgeHours: number;

  /** Per-delivery handoff from Telltale's emit subscriber back to `receive`. */
  private readonly deliveryOutcomes = new Map<
    string,
    { event?: AutomationEvent; intake?: AutomationIntakeResult; ignored?: true }
  >();

  constructor(private readonly options: GitHubWebhookIntakeOptions) {
    this.clock = options.clock ?? new SystemClock();
    this.budget =
      options.unauthenticatedBudget ??
      new FailureBudget(
        DEFAULT_UNAUTHENTICATED_PER_MINUTE,
        DEFAULT_UNAUTHENTICATED_WINDOW_MS,
      );
    this.replay = options.replay ?? new InMemoryReplayLedger();
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.perCredentialPerMinute =
      options.perCredentialPerMinute ?? DEFAULT_PER_CREDENTIAL_PER_MINUTE;
    this.maxEventAgeHours =
      options.maxEventAgeHours ?? DEFAULT_MAX_EVENT_AGE_HOURS;
    this.host = new TelltaleHost({
      clock: this.clock,
      logger: {
        info: () => undefined,
        warn: (message, meta) => options.logger.warn(message, meta),
      },
    });
  }

  private lookupWebhookSource(
    sourceId: string,
  ): GitHubWebhookAutomationSource | undefined {
    const config = this.options.store.read();
    const found = config.sources.find((source) => source.id === sourceId);
    return found?.kind === 'github-webhook' ? found : undefined;
  }

  private credentialsFor(sourceId: string): WebhookCredentials {
    return {
      lookup: (presentedId) => {
        if (presentedId !== sourceId)
          return { enabled: true, credential: undefined };
        const source = this.lookupWebhookSource(sourceId);
        if (!source) return { enabled: true, credential: undefined };
        if (!source.enabled) return { enabled: false };
        return {
          enabled: true,
          credential: {
            id: source.id,
            secret: source.secret,
            ...(source.revokedAt !== undefined
              ? { revokedAt: source.revokedAt }
              : {}),
          },
        };
      },
    };
  }

  private async ensureRegistered(
    source: GitHubWebhookAutomationSource,
  ): Promise<void> {
    const existing = this.registered.get(source.id);
    if (existing && existing.repository === source.repository) {
      await existing.listening;
      return;
    }
    if (existing) {
      existing.unsubscribe?.();
      this.host.remove(source.id);
      this.registered.delete(source.id);
    }
    this.host.add({
      id: source.id,
      type: 'github-webhook',
      trust: 'untrusted',
      options: {
        repository: source.repository,
        events: ['workflow_run', 'check_suite', 'pull_request', 'issues'],
        maxEventAgeHours: this.maxEventAgeHours,
        maxBodyBytes: this.maxBodyBytes,
        perCredentialPerMinute: this.perCredentialPerMinute,
      },
      bindings: {
        credentials: this.credentialsFor(source.id),
        replay: this.replay,
        budget: this.budget,
      },
    });
    const entry: RegisteredWebhookSource = {
      repository: source.repository,
      listening: Promise.resolve(),
    };
    const listening = this.host
      .subscribe(source.id, async (telltaleEvent) => {
        await this.handleTelltaleEvent(source.id, telltaleEvent);
      })
      .then((subscription) => {
        entry.unsubscribe = () => {
          subscription.unsubscribe();
        };
      });
    entry.listening = listening;
    this.registered.set(source.id, entry);
    await listening;
  }

  private async handleTelltaleEvent(
    sourceId: string,
    telltaleEvent: TelltaleEvent,
  ): Promise<void> {
    const stationType = `github.${telltaleEvent.name}`;
    if (!isAutomationEventType(stationType)) {
      this.deliveryOutcomes.set(telltaleEvent.id, { ignored: true });
      return;
    }
    const receivedAt = this.clock.now();
    const semanticKey = telltaleEvent.dedupKey ?? telltaleEvent.id;
    const allowedFields = new Set<string>(AUTOMATION_EVENT_FIELDS[stationType]);
    const fields: Record<string, string> = {};
    if (
      telltaleEvent.payload &&
      typeof telltaleEvent.payload === 'object' &&
      !Array.isArray(telltaleEvent.payload)
    ) {
      for (const [key, value] of Object.entries(
        telltaleEvent.payload as Record<string, unknown>,
      )) {
        if (typeof value === 'string' && allowedFields.has(key)) {
          fields[key] = value;
        }
      }
    }
    const event: AutomationEvent = {
      schemaVersion: AUTOMATION_SCHEMA_VERSION,
      eventId: randomUUID(),
      sourceId,
      sourceKind: 'github-webhook',
      type: stationType,
      ...(telltaleEvent.deliveryId
        ? { deliveryId: telltaleEvent.deliveryId }
        : {}),
      semanticKey,
      occurredAt: new Date(
        telltaleEvent.occurredAt ?? receivedAt,
      ).toISOString(),
      receivedAt: new Date(receivedAt).toISOString(),
      fields,
    };
    const source = this.lookupWebhookSource(sourceId);
    let intake: AutomationIntakeResult | undefined;
    if (
      !isGitHubNewItemEventType(stationType) ||
      !this.options.newItemsPreview ||
      githubNewItemsPreviewEnabled(this.options.newItemsPreview)
    ) {
      const rules = this.options.store.actionableRules(sourceId);
      intake = recordAutomationEvent({
        ledger: this.options.ledger.get(),
        rules,
        ...(source ? { source } : {}),
        event,
        transportId: telltaleEvent.deliveryId ?? semanticKey,
        now: receivedAt,
      });
    }
    this.deliveryOutcomes.set(
      telltaleEvent.id,
      intake ? { event, intake } : { event, ignored: true },
    );
    if (this.options.onEvent) {
      try {
        await this.options.onEvent(event);
      } catch (error) {
        this.options.logger.warn('GitHub webhook event listener failed', {
          sourceId,
          eventType: event.type,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  async receive(
    sourceId: string,
    request: {
      headers: Headers | Record<string, string | string[] | undefined>;
      body: () => Promise<Uint8Array | null>;
    },
  ): Promise<GitHubWebhookIntakeResult> {
    if (
      this.options.preview &&
      !githubAutomationObservationsPreviewEnabled(this.options.preview)
    ) {
      return {
        accepted: false,
        status: 404,
        reason: GITHUB_AUTOMATION_OBSERVATIONS_PREVIEW_REFUSAL.code,
        retryable: false,
        error: GITHUB_AUTOMATION_OBSERVATIONS_PREVIEW_REFUSAL.error,
        previewId: GITHUB_AUTOMATION_OBSERVATIONS_PREVIEW_REFUSAL.previewId,
        settingsPath:
          GITHUB_AUTOMATION_OBSERVATIONS_PREVIEW_REFUSAL.settingsPath,
      };
    }
    const now = this.clock.now();
    if (!SOURCE_ID_PATTERN.test(sourceId)) {
      if (!this.budget.admit(now)) {
        return {
          accepted: false,
          status: 429,
          reason: 'rate_limited',
          retryable: true,
        };
      }
      this.budget.release();
      this.budget.fail(now);
      return {
        accepted: false,
        status: 400,
        reason: 'malformed_request',
        retryable: false,
      };
    }

    if (!this.registered.has(sourceId)) {
      // Check global budget BEFORE reading store for an unregistered sourceId
      // so an unauthenticated flood of random paths never touches disk.
      if (!this.budget.admit(now)) {
        return {
          accepted: false,
          status: 429,
          reason: 'rate_limited',
          retryable: true,
        };
      }
      let source: GitHubWebhookAutomationSource | undefined;
      try {
        source = this.lookupWebhookSource(sourceId);
      } catch {
        this.budget.release();
        this.budget.fail(this.clock.now());
        return {
          accepted: false,
          status: 503,
          reason: 'policy_unavailable',
          retryable: true,
        };
      }
      this.budget.release();
      if (!source) {
        this.budget.fail(this.clock.now());
        return {
          accepted: false,
          status: 403,
          reason: 'unknown_source',
          retryable: false,
        };
      }
      await this.ensureRegistered(source);
    } else {
      // Keep repository in sync if the source was edited.
      try {
        const current = this.lookupWebhookSource(sourceId);
        if (current) await this.ensureRegistered(current);
      } catch {
        // Telltale's own per-request credential lookup will fail closed as policy_unavailable.
      }
    }

    const result = await this.host.receive(sourceId, request);
    if (!result.accepted) {
      return {
        accepted: false,
        status: result.status,
        reason: result.reason,
        retryable: result.retryable,
        ...(result.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: result.retryAfterSeconds }
          : {}),
      };
    }
    const outcome = result.event
      ? this.deliveryOutcomes.get(result.event.id)
      : undefined;
    if (result.event) this.deliveryOutcomes.delete(result.event.id);
    return {
      accepted: true,
      status: 202,
      ...(outcome?.event ? { event: outcome.event } : {}),
      ...(outcome?.intake ? { intake: outcome.intake } : {}),
      ...(outcome?.ignored ? { ignored: true } : {}),
    };
  }

  close(): void {
    for (const entry of this.registered.values()) {
      entry.unsubscribe?.();
    }
    this.registered.clear();
    void this.host.close();
  }
}
