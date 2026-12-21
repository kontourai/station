import type {
  AnswerShareState,
  AnswerShareSummary,
} from '@kontourai/station-contracts/answer-share';
import {
  useAnswerSharesQuery,
  useRevokeAnswerShareMutation,
} from '@kontourai/station-sdk';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, Skeleton } from '../../components/state';
import { errorText } from '../../utils/errorText';
import { formatDateTime } from '../../utils/relativeTime';
import './AnswerSharesSection.css';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';

/**
 * Shared answers (archive#1423) — the operator's own list of the answer
 * permalinks they have minted, and the place they turn one off.
 *
 * Modelled on `PairedDevicesPanel`/`PairedDeviceList`, which is the repo's
 * existing surface for "credentials I granted, and how I take them back":
 * an inline two-click confirm rather than a native dialog. Each row owns its
 * mutation so concurrent revocations retain independent pending/error state.
 * Revoked entries stay visible instead of vanishing.
 *
 * The list never shows a token. The server keeps only a digest, so there is
 * nothing to show and nothing to recover — a lost permalink is re-minted from
 * the answer itself.
 */

const STATE_LABEL: Record<AnswerShareState, string> = {
  active: 'Live',
  revoked: 'Revoked',
  expired: 'Expired',
};

function formatDate(value: string): string {
  // An unparseable timestamp is named as one rather than rendered as an
  // epoch date; a wrong date on a capability record is a claim.
  return formatDateTime(value, 'date not recorded');
}

function ShareRow({ share }: { share: AnswerShareSummary }) {
  const consequenceId = useId();
  const [confirming, setConfirming] = useState(false);
  const revokeControl = useRef<HTMLButtonElement>(null);
  const cancelControl = useRef<HTMLButtonElement>(null);
  const restoreRevokeFocus = useRef(false);
  const revoke = useRevokeAnswerShareMutation();
  const busy = revoke.isPending;
  useLayoutEffect(() => {
    if (confirming) cancelControl.current?.focus();
    else if (restoreRevokeFocus.current) {
      restoreRevokeFocus.current = false;
      revokeControl.current?.focus();
    }
  }, [confirming]);
  const live = share.state === 'active';
  const link = `Link ${share.id.slice(-8)}`;
  return (
    <div className="answer-shares__row">
      <div className="answer-shares__body">
        <div className="answer-shares__heading">
          <StatusChip tone={live ? 'positive' : 'neutral'} role="status">
            {STATE_LABEL[share.state]}
          </StatusChip>
          <span className="answer-shares__name">
            {share.label ? `${share.label} · ${link}` : link}
          </span>
        </div>
        <div className="answer-shares__meta answer-shares__dates">
          <span>Created {formatDate(share.createdAt)}</span>
          <span>
            {share.revokedAt
              ? `Revoked ${formatDate(share.revokedAt)}`
              : `${live ? 'Expires' : 'Expired'} ${formatDate(share.expiresAt)}`}
          </span>
        </div>
        <details className="answer-shares__meta">
          <summary>Turn {share.turnId.slice(-8)}</summary>
          <code>{share.turnId}</code>
          {share.revokedAt && (
            <div>Original expiry {formatDate(share.expiresAt)}</div>
          )}
        </details>
        {live && confirming && (
          <div id={consequenceId} className="answer-shares__meta">
            Revoking this link won’t erase existing copies.
          </div>
        )}
        {revoke.isError && (
          <ErrorState
            variant="compact"
            title="This share could not be revoked"
            description={errorText(revoke.error)}
          />
        )}
      </div>
      {live && (
        <ActionRow
          className="answer-shares__actions"
          label={link}
          overflowLabel="More link actions"
          secondary={
            confirming && (
              <Button
                ref={cancelControl}
                aria-label={`Cancel revoking ${link}`}
                aria-describedby={consequenceId}
                variant="ghost"
                onClick={() => {
                  restoreRevokeFocus.current = true;
                  setConfirming(false);
                }}
              >
                Cancel
              </Button>
            )
          }
          primary={
            confirming ? (
              <Button
                aria-describedby={consequenceId}
                variant="danger"
                aria-label={`Revoke ${link} now`}
                onClick={() => {
                  setConfirming(false);
                  revoke.mutate(share.id);
                }}
              >
                Revoke link
              </Button>
            ) : (
              <Button
                ref={revokeControl}
                pending={busy}
                aria-label={`Revoke ${link}`}
                onClick={() => setConfirming(true)}
              >
                Revoke
              </Button>
            )
          }
        />
      )}
    </div>
  );
}

export function AnswerSharesSection() {
  const shares = useAnswerSharesQuery({
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  const { data, refetch, dataUpdatedAt, isError } = shares;
  // Ask Station for the actual state at the next expiry. Allow for clock
  // skew and cap long timers (the API accepts lifetimes up to 90 days).
  useEffect(() => {
    if (isError || !data || !dataUpdatedAt) return;
    let next = Infinity;
    for (const share of data) {
      if (share.state !== 'active') continue;
      const expiry = Date.parse(share.expiresAt);
      if (Number.isFinite(expiry)) next = Math.min(next, expiry);
    }
    if (!Number.isFinite(next)) return;
    const remaining = next - Date.now();
    const timer = window.setTimeout(
      () => void refetch({ cancelRefetch: false }),
      remaining > 0 ? Math.min(remaining + 100, 2_147_483_647) : 30_000,
    );
    return () => window.clearTimeout(timer);
  }, [data, refetch, dataUpdatedAt, isError]);

  return (
    <SettingsSection icon="⚯" title="Shared answers" id="section-answer-shares">
      <div {...settingsRow('shared-answers')} tabIndex={-1}>
        {!isError && data?.some((share) => share.state === 'active') && (
          <p className="answer-shares__intro">
            Anyone with a live link can read the answer.
          </p>
        )}

        {shares.isLoading && <Skeleton variant="line" />}

        {isError && (
          <ErrorState
            variant="compact"
            title="Couldn't load links"
            description={errorText(shares.error)}
            retrying={shares.isFetching}
            onRetry={() => void refetch()}
          />
        )}

        {!isError && data?.length === 0 && (
          <Empty
            variant="compact"
            label="Nothing shared yet"
            description="Open an answer’s actions, choose Answer details, then use “Share answer” to create a link."
          />
        )}

        {!isError &&
          data?.map((share) => <ShareRow key={share.id} share={share} />)}
      </div>
    </SettingsSection>
  );
}
