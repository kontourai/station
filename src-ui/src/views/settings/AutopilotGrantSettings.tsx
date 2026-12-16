import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  type AutopilotGrant,
} from '@kontourai/station-contracts/autopilot';
import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { Empty, Select } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { InfoTip } from '../../components/InfoTip';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  AUTOPILOT_GRANTS_PATH,
  formatAutopilotExpiry,
  readAutopilotPayload,
  useAutopilotPreviewEnabled,
} from './AutopilotPostureControl';

type Authority = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

interface AutopilotListPayload {
  data: AutopilotGrant[];
  managedBlocked?: boolean;
  ignoredEntries?: number;
}

export function useAutopilotStatus(canRead: boolean) {
  const authority = useHostRequestAuthorityScope();
  const grants = useQuery({
    enabled: Boolean(canRead && authority),
    queryKey: ['autopilot-grants', authority?.apiBase, authority?.authorityKey],
    queryFn: ({ signal }) =>
      readAutopilotPayload<AutopilotListPayload>(
        getJson(`${authority?.apiBase}${AUTOPILOT_GRANTS_PATH}`, {
          requestScope: authority,
          signal,
        }),
      ),
    retry: false,
  });
  if (!canRead) return 'Owner only';
  if (!authority || grants.isError) return 'Unavailable';
  if (!grants.data) return <SkeletonBlock label="Reading Autopilot status" />;
  if (grants.data.managedBlocked) return 'Managed';
  return grants.data.data.length > 0 ? 'On' : 'Off';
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
  const endpoint = `${authority.apiBase}${AUTOPILOT_GRANTS_PATH}`;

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
    <PageSection
      headingAs="h5"
      title={
        <>
          Autopilot{' '}
          <InfoTip label="Autopilot">Grant full access for a set time.</InfoTip>
        </>
      }
    >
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
            {formatAutopilotExpiry(grant.expiresAt)}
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
