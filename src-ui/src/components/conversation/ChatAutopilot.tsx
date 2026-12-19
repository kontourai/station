import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  type AutopilotPosture,
} from '@kontourai/station-contracts/autopilot';
import { authenticatedFetch } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import {
  type GrantAuthority,
  grantEndpoint,
  readGrantPayload,
} from '../../hooks/useGrantAuthority';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  ComposerAutopilotStatus,
  ComposerChoiceSummary,
} from '../ComposerChoiceSummary';
import { ArrowDownGlyph } from '../icons/Glyph';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { ErrorState } from '../state';
import {
  AUTOPILOT_DESCRIPTION,
  CHAT_AUTOPILOT_SCOPE,
  CHAT_DURATION_OPTIONS,
  formatAutopilotExpiry,
} from './AutopilotPostureControl';
import '../../views/settings/AutopilotPostureControl.css';

function formatRemaining(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return 'until restart';
  const minutes = Math.max(1, Math.ceil((expiresAt - now) / 60_000));
  if (minutes < 60) return `${minutes}m left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h left` : `${hours}h ${rest}m left`;
}

export default function ChatAutopilot({
  authority,
  targetId,
  rootId,
}: {
  authority: GrantAuthority;
  targetId: string;
  rootId: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const choiceSummaryId = useId();
  const publishChoiceSummary = useContext(ComposerChoiceSummary);
  const publishAutopilotStatus = useContext(ComposerAutopilotStatus);
  const inRunPanel = Boolean(publishChoiceSummary);

  const postureKey = [
    'autopilot-posture',
    authority.apiBase,
    authority.authorityKey,
    targetId,
  ] as const;

  const query = useQuery({
    queryKey: postureKey,
    queryFn: ({ signal }) =>
      readGrantPayload<AutopilotPosture>(
        'autopilot',
        authority,
        signal,
        targetId,
      ),
    retry: false,
    refetchInterval: 10_000,
  });

  const toggle = useMutation({
    mutationFn: async (
      action:
        | { kind: 'enable'; rootConversationId: string; seconds: number }
        | { kind: 'revoke'; grantId: string },
    ) => {
      const endpoint = grantEndpoint(authority, 'autopilot');
      const response = await authenticatedFetch(
        action.kind === 'revoke'
          ? `${endpoint}/${encodeURIComponent(action.grantId)}`
          : endpoint,
        {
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
        },
      );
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
  const visible = Boolean(
    !query.isError &&
      posture &&
      (posture.active || !query.data?.managedBlocked),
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
