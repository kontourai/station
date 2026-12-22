import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  AUTOPILOT_PREVIEW_ID,
  type AutopilotGrant,
} from '@kontourai/station-contracts/autopilot';
import { authenticatedFetch } from '@kontourai/station-sdk/client';
import { Empty, Select } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import {
  CHAT_DURATION_OPTIONS,
  formatAutopilotExpiry,
} from '../../components/conversation/AutopilotPostureControl';
import { InfoTip } from '../../components/InfoTip';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  type GrantAuthority,
  grantEndpoint,
  grantListQuery,
  useGrantPreviewEnabled,
} from '../../hooks/useGrantAuthority';
import { useUiMessages } from '../../i18n/UiMessages';
import { userFacingErrorMessage } from '../../utils/errorText';

export const AUTOPILOT_DESCRIPTION =
  'Automatically approves routine requests for a limited time. Workspace and policy limits still apply.';

export function useAutopilotStatus(canRead: boolean) {
  const authority = useHostRequestAuthorityScope();
  const grants = useQuery(
    grantListQuery<AutopilotGrant>(
      'autopilot',
      canRead ? authority : undefined,
    ),
  );
  const text = useUiMessages();
  if (!canRead) return text('Owner only');
  if (!authority || grants.isError) return text('Unavailable');
  if (!grants.data) return <SkeletonBlock label="Reading Autopilot status" />;
  if (grants.data.managedBlocked) return text('Managed');
  return grants.data.data.length > 0 ? text('On') : text('Off');
}

export function AutopilotGrantSettings() {
  const authority = useHostRequestAuthorityScope();
  const previewEnabled = useGrantPreviewEnabled(AUTOPILOT_PREVIEW_ID);
  return authority ? (
    <AutopilotControls
      key={JSON.stringify([authority.apiBase, authority.authorityKey])}
      authority={authority}
      previewEnabled={previewEnabled}
    />
  ) : null;
}

const DURATION_OPTIONS = [
  ...CHAT_DURATION_OPTIONS.map(({ seconds, label }) => ({
    value: String(seconds),
    label,
  })),
  { value: 'until-restart', label: 'Until restart' },
];

function AutopilotControls({
  authority,
  previewEnabled,
}: {
  authority: GrantAuthority;
  previewEnabled: boolean;
}) {
  const [duration, setDuration] = useState<string>(
    String(AUTOPILOT_DEFAULT_DURATION_SECONDS),
  );
  const [confirmingUser, setConfirmingUser] = useState(false);
  const durationId = useId();
  const warningId = useId();
  const client = useQueryClient();
  const endpoint = grantEndpoint(authority, 'autopilot');
  const list = grantListQuery<AutopilotGrant>('autopilot', authority);
  const grants = useQuery({ ...list, refetchInterval: 10_000 });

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
      void client.invalidateQueries({ queryKey: list.queryKey });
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
      className="page-section--embedded"
      bodyClassName="content-stack"
      title={
        <>
          Autopilot <InfoTip label="Autopilot">{AUTOPILOT_DESCRIPTION}</InfoTip>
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
              <p id={warningId}>
                Autopilot approves routine requests across your chats. Workspace
                and policy limits still apply.
              </p>
              <Button
                type="submit"
                aria-describedby={warningId}
                disabled={mutate.isPending}
              >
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
