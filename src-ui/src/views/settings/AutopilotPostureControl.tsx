import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  AUTOPILOT_MAX_DURATION_SECONDS,
  AUTOPILOT_PREVIEW_ID,
  type AutopilotPosture,
} from '@kontourai/station-contracts/autopilot';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import {
  ComposerAutopilotStatus,
  ComposerChoiceSummary,
} from '../../components/ComposerChoiceSummary';
import { ArrowDownGlyph } from '../../components/icons/Glyph';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../../components/ResponsiveDialogSurface';
import { ErrorState } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import './AutopilotPostureControl.css';

export const AUTOPILOT_GRANTS_PATH = '/config/autopilot-grants';

export async function readAutopilotPayload<T>(
  request: Promise<Response>,
): Promise<T> {
  const response = await request;
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.error ?? 'Unable to read autopilot grants.');
  }
  return result as T;
}

export function useAutopilotPreviewEnabled(): boolean {
  const previews = useFeaturePreviewsQuery();
  return Boolean(
    previews.data?.some(
      ({ id, enabled }) => id === AUTOPILOT_PREVIEW_ID && enabled,
    ),
  );
}

export function formatAutopilotExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Until restart';
  return `Ends ${new Date(expiresAt).toLocaleTimeString()}`;
}

interface AutopilotSessionPosturePayload {
  data: AutopilotPosture;
  managedBlocked?: boolean;
}

/** The chat-tree durations the composer offers; the default is marked. */
const CHAT_DURATION_OPTIONS = [
  { seconds: 3600, label: '1 hour' },
  { seconds: 14_400, label: '4 hours' },
  { seconds: 21_600, label: '6 hours' },
  { seconds: AUTOPILOT_MAX_DURATION_SECONDS, label: '24 hours' },
] as const;

const AUTOPILOT_DESCRIPTION =
  'Full access for a while, then back to your mode.';
const CHAT_AUTOPILOT_SCOPE =
  'This chat and the work it starts. Safety limits stay on.';

export function DraftAutopilotSection({
  selection,
  blocked,
}: {
  selection?: { seconds?: number; onPick: (seconds?: number) => void };
  blocked: boolean;
}) {
  const previewEnabled = useAutopilotPreviewEnabled();
  if (!previewEnabled) return null;
  return (
    <div className="composer-mode-sheet__notes">
      <strong>Autopilot{!blocked && !selection?.seconds && ' · Off'}</strong>
      <span>
        {AUTOPILOT_DESCRIPTION} {CHAT_AUTOPILOT_SCOPE}
      </span>
      {selection && !blocked ? (
        <fieldset
          className="composer-mode-sheet__duration"
          aria-label="Autopilot duration"
        >
          {CHAT_DURATION_OPTIONS.map(({ seconds, label }) => (
            <Button
              key={seconds}
              size="sm"
              aria-pressed={selection.seconds === seconds}
              onClick={() =>
                selection.onPick(
                  selection.seconds === seconds ? undefined : seconds,
                )
              }
            >
              {label}
            </Button>
          ))}
        </fieldset>
      ) : (
        <span>
          {blocked
            ? 'Managed by your organization.'
            : 'Choose a duration after the chat starts.'}
        </span>
      )}
    </div>
  );
}

function formatRemaining(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return 'until restart';
  const minutes = Math.max(1, Math.ceil((expiresAt - now) / 60_000));
  if (minutes < 60) return `${minutes}m left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h left` : `${hours}h ${rest}m left`;
}

/**
 * This chat's autopilot, as one compact composer control: a quiet chip that
 * says whether autopilot is on and for how long, and opens a small menu to
 * turn it on for a chosen time or stop it. Opening the menu never arms it;
 * picking a duration under the stated effect does.
 */
export function AutopilotPostureControl({
  apiBase,
  sessionId,
  conversationId,
}: {
  apiBase: string;
  sessionId?: string;
  conversationId?: string;
}) {
  const host = useHostRequestAuthorityScope();
  const previewEnabled = useAutopilotPreviewEnabled();
  const authority = host?.apiBase === apiBase ? host : undefined;
  const targetId = sessionId ?? conversationId;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const choiceSummaryId = useId();
  const publishChoiceSummary = useContext(ComposerChoiceSummary);
  const publishAutopilotStatus = useContext(ComposerAutopilotStatus);
  const inRunPanel = Boolean(publishChoiceSummary);

  const postureKey = [
    'autopilot-posture',
    authority?.authorityKey,
    targetId,
  ] as const;

  const query = useQuery({
    enabled: Boolean(authority && targetId && previewEnabled),
    queryKey: postureKey,
    queryFn: async ({ signal }): Promise<AutopilotSessionPosturePayload> => {
      if (!authority || !targetId) return { data: { active: false } };
      return readAutopilotPayload<AutopilotSessionPosturePayload>(
        getJson(
          `${authority.apiBase}${AUTOPILOT_GRANTS_PATH}/sessions/${encodeURIComponent(targetId)}`,
          { requestScope: authority, signal },
        ),
      );
    },
    retry: false,
    refetchInterval: 10_000,
  });

  const toggle = useMutation({
    mutationFn: async (
      action:
        | { kind: 'enable'; rootConversationId: string; seconds: number }
        | { kind: 'revoke'; grantId: string },
    ) => {
      if (!authority) return;
      const endpoint =
        action.kind === 'revoke'
          ? `${authority.apiBase}${AUTOPILOT_GRANTS_PATH}/${encodeURIComponent(action.grantId)}`
          : `${authority.apiBase}${AUTOPILOT_GRANTS_PATH}`;
      const response = await authenticatedFetch(endpoint, {
        method: action.kind === 'revoke' ? 'DELETE' : 'POST',
        ...(action.kind === 'enable'
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                scope: {
                  kind: 'conversation-tree',
                  rootConversationId: action.rootConversationId,
                },
                expiry: { kind: 'duration', seconds: action.seconds },
              }),
            }
          : {}),
        requestScope: authority,
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(
          failure?.error ?? 'Unable to update autopilot mode for this chat.',
        );
      }
    },
    onSuccess: () => {
      setOpen(false);
      void client.invalidateQueries({ queryKey: postureKey });
      void client.invalidateQueries({ queryKey: ['autopilot-grants'] });
    },
  });

  const posture = query.data?.data;
  const rootId = conversationId ?? sessionId;
  const visible = Boolean(
    authority &&
      previewEnabled &&
      targetId &&
      !query.isError &&
      posture &&
      (posture.active || (!query.data?.managedBlocked && rootId)),
  );
  const remaining =
    visible && posture?.active
      ? formatRemaining(posture.expiresAt, Date.now())
      : undefined;

  useEffect(() => {
    publishAutopilotStatus?.(
      visible && posture?.active
        ? { active: true, remaining }
        : { active: false },
    );
    return () => publishAutopilotStatus?.(null);
  }, [publishAutopilotStatus, visible, posture?.active, remaining]);

  useEffect(() => {
    if (!publishChoiceSummary) return;
    publishChoiceSummary(
      choiceSummaryId,
      visible && posture?.active
        ? `Autopilot: ${remaining ?? 'on'}`
        : undefined,
      undefined,
      Boolean(visible && posture?.active),
    );
    return () => publishChoiceSummary(choiceSummaryId, undefined);
  }, [
    publishChoiceSummary,
    choiceSummaryId,
    visible,
    posture?.active,
    remaining,
  ]);

  if (!visible || !posture) return null;

  const close = () => {
    setOpen(false);
    toggle.reset();
  };
  const scopeLabel = posture.active
    ? posture.scope.kind === 'user'
      ? 'All chats'
      : 'This chat & spawned work'
    : undefined;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`choice-trigger autopilot-chip${inRunPanel ? ' autopilot-chip--panel' : ''}`}
        data-active={posture.active || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          posture.active ? `Autopilot on, ${remaining}` : 'Autopilot off'
        }
        title={
          posture.active
            ? `Autopilot · ${scopeLabel} · ${formatAutopilotExpiry(posture.expiresAt)}`
            : 'Autopilot'
        }
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="autopilot-chip__dot" aria-hidden="true" />
        <span className="autopilot-chip__label" aria-hidden="true">
          Autopilot
          {posture.active && (
            <span className="autopilot-chip__remaining">{` · ${remaining}`}</span>
          )}
        </span>
        <ArrowDownGlyph className="choice-caret" />
      </button>
      {open && (
        <ResponsiveDialogSurface
          layer="popover"
          ariaLabel="Autopilot"
          onClose={close}
          historyMode="entry"
          returnFocusTarget={trigger.current}
          anchorRef={trigger}
          // Anchored to the chip's trailing edge, like the composer's other
          // right-hand menus; without an alignment variant the panel falls
          // back to the overlay's bottom-left corner.
          overlayClassName="composer-popover-overlay composer-popover-overlay--end"
          panelClassName="composer-popover-panel composer-actions-menu__panel autopilot-menu"
        >
          <ResponsiveDialogHeader
            title={posture.active ? 'Autopilot is on' : 'Autopilot'}
            closeLabel="Close autopilot menu"
            onClose={close}
          />
          <div className="composer-mode-sheet__notes autopilot-menu__notes">
            {posture.active ? (
              <>
                <span>{scopeLabel}</span>
                <span>{`${formatAutopilotExpiry(posture.expiresAt)} · ${remaining}`}</span>
              </>
            ) : (
              <span>
                {AUTOPILOT_DESCRIPTION} {CHAT_AUTOPILOT_SCOPE}
              </span>
            )}
          </div>
          <div
            className="composer-actions-menu__list"
            role="menu"
            aria-label="Autopilot"
          >
            {posture.active ? (
              <button
                type="button"
                role="menuitem"
                className="composer-actions-menu__item"
                data-tone="danger"
                disabled={toggle.isPending}
                onClick={() =>
                  toggle.mutate({ kind: 'revoke', grantId: posture.grantId })
                }
              >
                Stop autopilot
              </button>
            ) : (
              rootId &&
              CHAT_DURATION_OPTIONS.map((option) => (
                <button
                  key={option.seconds}
                  type="button"
                  role="menuitem"
                  className="composer-actions-menu__item"
                  aria-label={`Turn on autopilot for ${option.label}`}
                  disabled={toggle.isPending}
                  onClick={() =>
                    toggle.mutate({
                      kind: 'enable',
                      rootConversationId: rootId,
                      seconds: option.seconds,
                    })
                  }
                >
                  <span aria-hidden="true">{`For ${option.label}`}</span>
                  {option.seconds === AUTOPILOT_DEFAULT_DURATION_SECONDS && (
                    <span
                      className="composer-actions-menu__item-hint"
                      aria-hidden="true"
                    >
                      Default
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
          {toggle.isError && (
            <ErrorState
              variant="compact"
              title={userFacingErrorMessage(toggle.error)}
            />
          )}
        </ResponsiveDialogSurface>
      )}
    </>
  );
}
