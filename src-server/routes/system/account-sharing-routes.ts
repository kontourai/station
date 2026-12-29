import type {
  AccountSharingApplyResult,
  AccountSharingChoice,
  AccountSharingOriginOption,
  AccountSharingSettingView,
} from '@kontourai/station-contracts/local-accounts';
import { isLoopbackOrUnspecifiedUrl } from '@kontourai/station-contracts/station-routes';
import { type Context, Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { z } from 'zod/v3';
import type { HandoffRequestOutcome } from '../../runtime/bootstrap/supervisor-link.js';
import { browserVisibleHost } from '../../security/runtime-request-security.js';
import {
  CONSENT_SESSION_COOKIE,
  type ConsentChannelService,
} from '../../services/consent/consent-channel.js';
import {
  CONSENT_TRANSACTION_TTL_MS,
  ConsentCommitRefusedError,
} from '../../services/consent/consent-transactions.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { offeredAccountSharingOrigin } from '../../services/identity/account-sharing-origins.js';
import {
  AccountSharingPublishedWriteError,
  armStagedAccountSharingChange,
  readAccountSharingRecord,
  stageAccountSharingChange,
  withdrawStagedAccountSharingChange,
} from '../../services/identity/account-sharing-setting.js';

/** What the running Station adopted at startup, and who decided it. */
export interface AccountSharingRuntimeState {
  /** Process configuration that decides instead of the stored setting. */
  lockedBy: readonly string[];
  active: AccountSharingSettingView['active'];
  startupFailure?: string;
}

export interface AccountSharingRouteDependencies {
  homeDirectory: string;
  consentChannel: ConsentChannelService;
  /** The existing operator check (`projectMembershipAuthority(...).operator()`). */
  requireOperator: (request: Request) => Promise<void>;
  state: () => AccountSharingRuntimeState;
  /** The `project-sharing-setting` Feature Preview; off refuses both routes. */
  preview: FeaturePreviewSelector;
  origins: (context: Context) => Promise<AccountSharingOriginOption[]>;
  supervised: () => boolean;
  requestHandoff: () => Promise<HandoffRequestOutcome>;
  logger?: {
    info?: (message: string, meta?: Record<string, unknown>) => void;
    warn?: (message: string, meta?: Record<string, unknown>) => void;
  };
}

export const ACCOUNT_SHARING_PREVIEW_ID = 'project-sharing-setting';
const MAX_BODY_BYTES = 4096;
const choiceSchema = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }).strict(),
  z
    .object({ enabled: z.literal(true), publicOrigin: z.string().max(2048) })
    .strict(),
]);

function refuse(
  c: Context,
  status: 400 | 403 | 409 | 503 | 504,
  code: string,
  error: string,
) {
  return c.json({ success: false, code, error }, status);
}

function activeMatches(
  active: AccountSharingRuntimeState['active'],
  choice: AccountSharingChoice,
): boolean {
  return choice.enabled
    ? active.projectSharing &&
        active.localAccounts &&
        active.publicOrigin === choice.publicOrigin
    : !active.projectSharing && !active.localAccounts;
}

/**
 * #4305: Settings → Advanced → System → Project sharing with local accounts. Operator
 * only. A change is validated here, staged in the Station home, and adopted
 * by the next generation the process supervisor hands off to; that
 * generation commits it or the one after rolls it back
 * (`account-sharing-setting.ts`).
 */
export function createAccountSharingRoutes(
  deps: AccountSharingRouteDependencies,
) {
  const app = new Hono();
  let applyInFlight = false;
  let decisionTail: Promise<void> = Promise.resolve();

  const authorize = async (c: Context) => {
    c.header('Cache-Control', 'no-store');
    return operatorCurrent(c.req.raw);
  };
  const operatorCurrent = async (request: Request) => {
    try {
      await deps.requireOperator(request);
      return true;
    } catch {
      return false;
    }
  };
  /** The preview refusal, or undefined when the preview is on. */
  const previewRefusal = (c: Context) => {
    try {
      requireFeaturePreview(
        deps.preview,
        ACCOUNT_SHARING_PREVIEW_ID,
        'Project sharing setting',
      );
      return undefined;
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404);
      throw error;
    }
  };
  const operatorRequired = (c: Context) =>
    refuse(
      c,
      403,
      'operator_required',
      'Only the Station operator can change Project sharing.',
    );

  app.get('/', async (c) => {
    if (!(await authorize(c))) return operatorRequired(c);
    const refused = previewRefusal(c);
    if (refused) return refused;
    const state = deps.state();
    const locked = state.lockedBy.length > 0;
    const view: AccountSharingSettingView = {
      source: locked ? 'deployment' : 'setting',
      lockedBy: [...state.lockedBy],
      active: state.active,
      origins: locked ? [] : await deps.origins(c),
      restart: deps.supervised() ? 'supervised' : 'unavailable',
      ...(state.startupFailure ? { startupFailure: state.startupFailure } : {}),
    };
    if (!locked) {
      const read = readAccountSharingRecord(deps.homeDirectory);
      view.stored = read.record.committed;
      if (read.kind === 'unreadable') view.storedUnreadable = true;
      if (read.record.lastApply) view.lastApply = read.record.lastApply;
      if (read.record.pending)
        view.pending = {
          choice: read.record.pending.choice,
          ready: read.record.pending.ready === true,
        };
    }
    return c.json({ success: true, data: view });
  });

  app.put('/', async (c) => {
    if (!(await authorize(c))) return operatorRequired(c);
    const refused = previewRefusal(c);
    if (refused) return refused;
    let choice: AccountSharingChoice;
    try {
      const text = await c.req.text();
      if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES)
        throw new z.ZodError([]);
      choice = choiceSchema.parse(JSON.parse(text));
    } catch {
      return refuse(c, 400, 'invalid_request', 'The setting is not valid.');
    }
    const state = deps.state();
    if (state.lockedBy.length > 0)
      return refuse(
        c,
        409,
        'set_by_deployment',
        `This Station's deployment sets Project sharing (${state.lockedBy.join(', ')}).`,
      );
    if (choice.enabled) {
      const origin = offeredAccountSharingOrigin(
        await deps.origins(c),
        choice.publicOrigin,
      );
      if (!origin)
        return refuse(
          c,
          400,
          'origin_not_offered',
          'Choose one of the sign-in addresses this Station offers.',
        );
      choice = { enabled: true, publicOrigin: origin };
    }
    const applyConfirmed = async () => {
      // Before the no-op check: while a change is restarting this Station,
      // "matches what is active" says nothing about what comes next.
      if (applyInFlight)
        return refuse(
          c,
          409,
          'apply_in_flight',
          'A change to Project sharing is already restarting this Station.',
        );
      const pending = readAccountSharingRecord(deps.homeDirectory).record
        .pending;
      if (pending) {
        if (pending.ready || pending.attempted)
          return refuse(
            c,
            409,
            'pending_recovery',
            'Station is still applying a previous change. Wait for it to finish.',
          );
        try {
          withdrawStagedAccountSharingChange(
            deps.homeDirectory,
            'A new change replaced the previous one before it started.',
          );
        } catch {
          return refuse(
            c,
            503,
            'pending_recovery',
            'Station could not cancel the previous change. Try again later.',
          );
        }
      }
      if (activeMatches(state.active, choice)) {
        const result: AccountSharingApplyResult = { changed: false };
        return c.json({ success: true, data: result });
      }
      if (!deps.supervised())
        return refuse(
          c,
          409,
          'restart_unavailable',
          'This Station was not started by the process supervisor, so it cannot restart itself to apply this.',
        );
      applyInFlight = true;
      let handedOff = false;
      try {
        // Re-check just before the write, as account administration does.
        if (!(await operatorCurrent(c.req.raw))) return operatorRequired(c);
        try {
          stageAccountSharingChange(deps.homeDirectory, choice);
        } catch {
          let withdrawn = true;
          try {
            withdrawStagedAccountSharingChange(
              deps.homeDirectory,
              'Saving the change failed.',
            );
          } catch {
            withdrawn = false;
          }
          return refuse(
            c,
            503,
            'setting_unavailable',
            withdrawn
              ? 'Station could not save the setting.'
              : 'Station could not save the setting. Review the change again.',
          );
        }
        const outcome = await deps
          .requestHandoff()
          .catch(() => ({ status: 'unanswered' as const }));
        if (outcome.status === 'draining') {
          handedOff = true;
          let durabilityUncertain = false;
          try {
            armStagedAccountSharingChange(deps.homeDirectory);
          } catch (error) {
            if (!(error instanceof AccountSharingPublishedWriteError)) {
              try {
                withdrawStagedAccountSharingChange(
                  deps.homeDirectory,
                  'Station could not prepare the change for restart.',
                );
              } catch {}
              return refuse(
                c,
                503,
                'setting_unavailable',
                'Station could not prepare the setting for restart.',
              );
            }
            // Published bytes may be adopted. Do not report this request as failed.
            durabilityUncertain = true;
            deps.logger?.warn?.(
              'Project sharing publication durability is uncertain',
            );
          }
          deps.logger?.info?.('Project sharing: restarting to apply setting', {
            enabled: choice.enabled,
          });
          const result: AccountSharingApplyResult = {
            changed: true,
            restarting: true,
            ...(durabilityUncertain ? { durabilityUncertain: true } : {}),
          };
          return c.json({ success: true, data: result });
        }
        const detail =
          outcome.status === 'refused'
            ? `the supervisor refused the restart (${outcome.reason})`
            : outcome.status === 'rolled-back'
              ? 'the new Station process failed to start'
              : outcome.status === 'unanswered'
                ? 'the supervisor did not answer'
                : 'no supervisor runs this Station';
        let withdrawn = true;
        try {
          withdrawStagedAccountSharingChange(deps.homeDirectory, detail);
        } catch {
          withdrawn = false;
        }
        deps.logger?.warn?.('Project sharing: restart did not start', {
          status: outcome.status,
        });
        return refuse(
          c,
          outcome.status === 'unanswered' ? 504 : 409,
          'restart_failed',
          withdrawn
            ? `Nothing changed: ${detail}.`
            : 'Station could not restart. Review the change again.',
        );
      } finally {
        // This generation is draining after a handoff; it accepts no second apply.
        if (!handedOff) applyInFlight = false;
      }
    };

    if (
      activeMatches(state.active, choice) &&
      !readAccountSharingRecord(deps.homeDirectory).record.pending
    ) {
      const result: AccountSharingApplyResult = { changed: false };
      return c.json({ success: true, data: result });
    }
    if (!deps.supervised())
      return refuse(
        c,
        409,
        'restart_unavailable',
        'Station cannot restart itself to apply this.',
      );
    const channel = deps.consentChannel;
    if (channel.state().status !== 'listening')
      return refuse(
        c,
        503,
        'consent_unavailable',
        'The consent page is unavailable.',
      );
    const target = () => ({
      kind: 'account-sharing-setting',
      subject: 'station',
      fingerprint: JSON.stringify({
        choice,
        state: deps.state(),
        stored: readAccountSharingRecord(deps.homeDirectory),
      }),
    });
    const reviewed = target();
    const created = channel.store.create({
      tenantId: channel.tenantId,
      decisionPolicy: 'requester-session',
      target: reviewed,
      requester: { kind: 'operator', id: 'account-sharing' },
      rateKey: 'account-sharing-operator',
      description: {
        title: choice.enabled
          ? 'Turn on Project sharing?'
          : 'Turn off Project sharing?',
        // The outgoing generation aborts running agent turns as it shuts down.
        summary:
          'Station will restart to apply this setting. Chats and automations running now will stop.',
        items: choice.enabled
          ? [{ label: 'Sign-in address', detail: choice.publicOrigin }]
          : [],
        warning: !choice.enabled
          ? 'People will no longer be able to sign in.'
          : isLoopbackOrUnspecifiedUrl(choice.publicOrigin)
            ? 'People can sign in and be invited to Projects, but only on the computer Station runs on.'
            : 'People can sign in and be invited to Projects.',
        approveLabel: 'Confirm and restart',
        denyLabel: 'Cancel',
      },
      guardDecision: async (fn) => {
        const previous = decisionTail;
        let release!: () => void;
        decisionTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await fn();
        } finally {
          release();
        }
      },
      revalidateTarget: async () => {
        if (!(await operatorCurrent(c.req.raw)) || !deps.supervised())
          return null;
        try {
          requireFeaturePreview(
            deps.preview,
            ACCOUNT_SHARING_PREVIEW_ID,
            'Project sharing setting',
          );
        } catch {
          return null;
        }
        if (
          choice.enabled &&
          !offeredAccountSharingOrigin(
            await deps.origins(c),
            choice.publicOrigin,
          )
        )
          return null;
        return target();
      },
      commitApproval: async () => {
        const response = await applyConfirmed();
        const body = (await response.json()) as {
          success: boolean;
          error?: string;
          data?: AccountSharingApplyResult;
        };
        if (!response.ok || !body.success)
          throw new ConsentCommitRefusedError(
            body.error ?? 'The change could not be applied.',
            false,
          );
        // A successful handoff may already have published its choice. Keep
        // the decision successful even if an unexpected response has no data.
        return body.data ?? {};
      },
    });
    if (!created.ok)
      return refuse(
        c,
        503,
        'consent_unavailable',
        'The consent request could not be created.',
      );
    const host = browserVisibleHost({
      environment: c.env,
      header: (name) => c.req.header(name),
    });
    const reviewUrl = channel.reviewUrlFor(host, created.transaction.id);
    if (!reviewUrl)
      return refuse(
        c,
        503,
        'consent_unavailable',
        'The consent page address is unavailable.',
      );
    const secret = channel.store.decisionSessionSecretFor(
      channel.tenantId,
      created.transaction.id,
    );
    if (!secret)
      return refuse(
        c,
        503,
        'consent_unavailable',
        'The consent session is unavailable.',
      );
    setCookie(c, CONSENT_SESSION_COOKIE, secret, {
      httpOnly: true,
      path: '/consent',
      sameSite: 'Strict',
      maxAge: Math.ceil(CONSENT_TRANSACTION_TTL_MS / 1000),
    });
    return c.json(
      {
        success: true,
        data: {
          changed: true,
          confirmation: {
            id: created.transaction.id,
            reviewUrl,
            expiresAt: created.transaction.expiresAt,
          },
        },
      },
      202,
    );
  });
  return app;
}
