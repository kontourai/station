import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  AUTOPILOT_PREVIEW_ID,
  type AutopilotGrant,
  type AutopilotPosture,
} from '@kontourai/station-contracts/autopilot';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { Empty } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../../utils/errorText';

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

function formatExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Until restart';
  return `Ends ${new Date(expiresAt).toLocaleTimeString()}`;
}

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
  const [confirming, setConfirming] = useState(false);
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
        | { kind: 'enable'; rootConversationId: string }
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
                expiry: {
                  kind: 'duration',
                  seconds: AUTOPILOT_DEFAULT_DURATION_SECONDS,
                },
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
      setConfirming(false);
      void client.invalidateQueries({ queryKey: postureKey });
      void client.invalidateQueries({ queryKey: ['autopilot-grants'] });
    },
  });

  if (
    !authority ||
    !previewEnabled ||
    !targetId ||
    query.isError ||
    !query.data
  )
    return null;

  const posture = query.data.data;

  if (posture.active) {
    const scopeLabel =
      posture.scope.kind === 'user' ? 'All chats' : 'This chat & spawned work';
    const grantId = posture.grantId;
    return (
      <div className="content-stack">
        <StatusChip tone="caution">
          {`Autopilot · ${scopeLabel} · ${formatExpiry(posture.expiresAt)}`}
        </StatusChip>
        <Button
          size="sm"
          disabled={toggle.isPending}
          onClick={() => toggle.mutate({ kind: 'revoke', grantId })}
        >
          Stop autopilot
        </Button>
        {toggle.isError && (
          <StatusChip tone="negative">
            {userFacingErrorMessage(toggle.error)}
          </StatusChip>
        )}
      </div>
    );
  }

  if (query.data.managedBlocked) return null;

  const rootId = conversationId ?? sessionId;
  if (!rootId) return null;

  return (
    <div className="content-stack">
      {confirming ? (
        <>
          <StatusChip tone="caution">
            Auto-allows routine prompts for 6h; workspace sandbox stays on
          </StatusChip>
          <Button
            size="sm"
            disabled={toggle.isPending}
            onClick={() =>
              toggle.mutate({ kind: 'enable', rootConversationId: rootId })
            }
          >
            Confirm 6h autopilot
          </Button>
          <Button
            size="sm"
            disabled={toggle.isPending}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </Button>
        </>
      ) : (
        <Button
          size="sm"
          disabled={toggle.isPending}
          onClick={() => setConfirming(true)}
        >
          Autopilot chat tree
        </Button>
      )}
      {toggle.isError && (
        <StatusChip tone="negative">
          {userFacingErrorMessage(toggle.error)}
        </StatusChip>
      )}
    </div>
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
          title="Unable to load autopilot grants"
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
      {!previewEnabled && activeGrants.length > 0 && (
        <Button
          disabled={mutate.isPending}
          onClick={() => mutate.mutate({ kind: 'revoke-all' })}
        >
          Stop all autopilot
        </Button>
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
          <label>
            Duration{' '}
            <select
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
            </select>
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
          {activeGrants.length > 0 && (
            <Button
              disabled={mutate.isPending}
              onClick={() => mutate.mutate({ kind: 'revoke-all' })}
            >
              Stop all autopilot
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
