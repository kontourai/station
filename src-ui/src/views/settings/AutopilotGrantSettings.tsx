import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  AUTOPILOT_MAX_DURATION_SECONDS,
  AUTOPILOT_PREVIEW_ID,
  type AutopilotGrant,
  type AutopilotPosture,
} from '@kontourai/station-contracts/autopilot';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { Empty, Select } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ArrowDownGlyph } from '../../components/icons/Glyph';
import { PageSection } from '../../components/PageSection';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../../components/ResponsiveDialogSurface';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import './AutopilotPostureControl.css';

const PATH = '/config/autopilot-grants';
type Authority = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

interface AutopilotListPayload {
  data: AutopilotGrant[];
  managedBlocked?: boolean;
  ignoredEntries?: number;
}

interface AutopilotSessionPosturePayload {
  data: AutopilotPosture;
  managedBlocked?: boolean;
}

async function readAutopilotPayload<T>(request: Promise<Response>): Promise<T> {
  const response = await request;
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.error ?? 'Unable to read autopilot grants.');
  }
  return result as T;
}

function useAutopilotPreviewEnabled(): boolean {
  const previews = useFeaturePreviewsQuery();
  return Boolean(
    previews.data?.some(
      ({ id, enabled }) => id === AUTOPILOT_PREVIEW_ID && enabled,
    ),
  );
}

export function useAutopilotStatus() {
  const authority = useHostRequestAuthorityScope();
  const grants = useQuery({
    enabled: Boolean(authority),
    queryKey: ['autopilot-grants', authority?.apiBase, authority?.authorityKey],
    queryFn: ({ signal }) =>
      readAutopilotPayload<AutopilotListPayload>(
        getJson(`${authority?.apiBase}${PATH}`, {
          requestScope: authority,
          signal,
        }),
      ),
    retry: false,
  });
  if (!authority || grants.isError) return 'Unavailable';
  if (!grants.data) return <SkeletonBlock label="Reading Autopilot status" />;
  if (grants.data.managedBlocked) return 'Managed';
  return grants.data.data.length > 0 ? 'On' : 'Off';
}

function formatExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Until restart';
  return `Ends ${new Date(expiresAt).toLocaleTimeString()}`;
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
      <strong>Autopilot</strong>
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
  inline = false,
}: {
  apiBase: string;
  sessionId?: string;
  conversationId?: string;
  inline?: boolean;
}) {
  const host = useHostRequestAuthorityScope();
  const previewEnabled = useAutopilotPreviewEnabled();
  const authority = host?.apiBase === apiBase ? host : undefined;
  const targetId = sessionId ?? conversationId;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();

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
          `${authority.apiBase}${PATH}/sessions/${encodeURIComponent(targetId)}`,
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
          ? `${authority.apiBase}${PATH}/${encodeURIComponent(action.grantId)}`
          : `${authority.apiBase}${PATH}`;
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

  if (!authority || !previewEnabled || !targetId) return null;
  if (query.isError) {
    return inline ? (
      <ErrorState
        variant="compact"
        title="Couldn’t read Autopilot"
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    ) : null;
  }
  if (!query.data)
    return inline ? <SkeletonBlock label="Reading Autopilot" /> : null;

  const posture = query.data.data;
  const rootId = conversationId ?? sessionId;
  if (!posture.active && query.data.managedBlocked) {
    return inline ? (
      <p className="composer-mode-sheet__notes">
        Managed policy blocks Autopilot.
      </p>
    ) : null;
  }

  const close = () => {
    setOpen(false);
    toggle.reset();
  };
  const remaining = posture.active
    ? formatRemaining(posture.expiresAt, Date.now())
    : undefined;
  const scopeLabel = posture.active
    ? posture.scope.kind === 'user'
      ? 'All chats'
      : 'This chat & spawned work'
    : undefined;

  const controls = (
    <>
      <div className="composer-mode-sheet__notes autopilot-menu__notes">
        {inline && (
          <strong>
            {posture.active ? `Autopilot · ${remaining}` : 'Autopilot'}
          </strong>
        )}
        {posture.active ? (
          <>
            <span>{scopeLabel}</span>
            <span>{`${formatExpiry(posture.expiresAt)} · ${remaining}`}</span>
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
    </>
  );
  if (inline) return controls;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="choice-trigger autopilot-chip"
        data-active={posture.active || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          posture.active ? `Autopilot on, ${remaining}` : 'Autopilot off'
        }
        title={
          posture.active
            ? `Autopilot · ${scopeLabel} · ${formatExpiry(posture.expiresAt)}`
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
          {controls}
        </ResponsiveDialogSurface>
      )}
    </>
  );
}

export function AutopilotGrantSettings() {
  const authority = useHostRequestAuthorityScope();
  const previewEnabled = useAutopilotPreviewEnabled();
  return authority ? (
    <AutopilotControls authority={authority} previewEnabled={previewEnabled} />
  ) : null;
}

const DURATION_OPTIONS = [
  { value: '3600', label: '1 hour' },
  { value: '14400', label: '4 hours' },
  { value: '21600', label: '6 hours' },
  { value: '86400', label: '24 hours' },
  { value: 'until-restart', label: 'Until restart' },
] as const;

function AutopilotControls({
  authority,
  previewEnabled,
}: {
  authority: Authority;
  previewEnabled: boolean;
}) {
  const [duration, setDuration] = useState<string>(
    String(AUTOPILOT_DEFAULT_DURATION_SECONDS),
  );
  const [confirmingUser, setConfirmingUser] = useState(false);
  const durationId = useId();
  const client = useQueryClient();
  const key = [
    'autopilot-grants',
    authority.apiBase,
    authority.authorityKey,
  ] as const;
  const endpoint = `${authority.apiBase}${PATH}`;

  const grants = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      readAutopilotPayload<AutopilotListPayload>(
        getJson(endpoint, { requestScope: authority, signal }),
      ),
    retry: false,
    refetchInterval: 10_000,
  });

  const mutate = useMutation({
    mutationFn: async (
      action:
        | { kind: 'enable-user'; selection: string }
        | { kind: 'revoke'; id: string }
        | { kind: 'revoke-all' },
    ) => {
      const targetUrl =
        action.kind === 'revoke'
          ? `${endpoint}/${encodeURIComponent(action.id)}`
          : endpoint;
      const options: RequestInit =
        action.kind === 'enable-user'
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                scope: { kind: 'user' },
                expiry:
                  action.selection === 'until-restart'
                    ? { kind: 'until-restart' }
                    : { kind: 'duration', seconds: Number(action.selection) },
              }),
            }
          : { method: 'DELETE' };
      const response = await authenticatedFetch(targetUrl, {
        ...options,
        requestScope: authority,
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.error ?? 'Unable to update autopilot grants.');
      }
    },
    onSuccess: () => {
      setConfirmingUser(false);
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: ['autopilot-posture'] });
    },
  });

  const activeGrants = grants.data?.data ?? [];

  // When the preview is off, stay hidden unless stored active grants remain
  // to inspect and revoke.
  if (!previewEnabled && activeGrants.length === 0) {
    return null;
  }

  return (
    <PageSection title="Autopilot mode">
      {grants.isPending && <SkeletonBlock />}
      {grants.isError && previewEnabled && (
        <ErrorState
          title="Couldn't load autopilot grants"
          description={userFacingErrorMessage(grants.error)}
          action={<Button onClick={() => void grants.refetch()}>Retry</Button>}
        />
      )}
      {grants.data?.managedBlocked && (
        <StatusChip tone="caution">Blocked by managed policy</StatusChip>
      )}
      {Boolean(grants.data?.ignoredEntries) && (
        <p role="status">
          Station ignored unsigned autopilot entries. Recreate any grant you
          still need.
        </p>
      )}
      {previewEnabled && grants.isSuccess && activeGrants.length === 0 && (
        <Empty variant="compact" label="Autopilot is off" />
      )}
      {activeGrants.map((grant) => (
        <section key={grant.id} className="content-stack">
          <h4>
            {grant.scope.kind === 'user'
              ? 'All chats'
              : `Chat tree · ${grant.scope.rootConversationId}`}
          </h4>
          <StatusChip tone="caution">
            {formatExpiry(grant.expiresAt)}
          </StatusChip>
          <Button
            disabled={mutate.isPending}
            onClick={() => mutate.mutate({ kind: 'revoke', id: grant.id })}
          >
            Stop
          </Button>
        </section>
      ))}
      {activeGrants.length > 0 && (
        <div>
          <Button
            disabled={mutate.isPending}
            onClick={() => mutate.mutate({ kind: 'revoke-all' })}
          >
            Stop all autopilot
          </Button>
        </div>
      )}
      {previewEnabled && grants.isSuccess && !grants.data?.managedBlocked && (
        <form
          className="content-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!confirmingUser) {
              setConfirmingUser(true);
              return;
            }
            mutate.mutate({ kind: 'enable-user', selection: duration });
          }}
        >
          <label htmlFor={durationId}>
            Duration{' '}
            <Select
              id={durationId}
              name="duration"
              value={duration}
              onChange={(event) => {
                setDuration(event.target.value);
                setConfirmingUser(false);
              }}
            >
              {DURATION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </label>
          {confirmingUser ? (
            <>
              <StatusChip tone="caution">
                Auto-allows routine prompts across your chats; workspace sandbox
                stays on
              </StatusChip>
              <Button type="submit" disabled={mutate.isPending}>
                Confirm autopilot for all chats
              </Button>
              <Button
                disabled={mutate.isPending}
                onClick={() => setConfirmingUser(false)}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button type="submit" disabled={mutate.isPending}>
              Start autopilot for all chats
            </Button>
          )}
        </form>
      )}
      {mutate.isError && (
        <ErrorState
          title="Unable to update autopilot mode"
          description={userFacingErrorMessage(mutate.error)}
        />
      )}
    </PageSection>
  );
}
