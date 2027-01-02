/**
 * The owner's answers that Needs you offers in place after an update: whose a
 * phone connected with a code is, and keeping waiting access tokens one by one.
 * Each is the same answer, second question and route as on its own page
 * (Devices with access, People), and is shown only where the Station says
 * this viewer may give it. Loaded only when such an entry is there.
 */
import { describeConnectedAccess } from '@kontourai/station-connect';
import {
  answerDeviceOwner,
  confirmOwnDevice,
  connectedWithCode,
  notMineQuestion,
  OWNER_ANSWER_FAILURE,
} from '@kontourai/station-connect/device-owner-card';
import type {
  AccessTokensWaitingAttentionItem,
  DeviceOwnerAttentionItem,
  WaitingTokenToKeep,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { useAttentionQuery, useQueryClient } from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useRecordInboxDecision } from '../../hooks/useRecordInboxDecision';
import { tokenAccessLabel } from '../../views/settings/PersonalTokens';
import { ConfirmWithPasskey } from '../../views/station/ConfirmWithPasskey';
import {
  DeviceAdminError,
  useDeviceAdmin,
} from '../../views/station/device-admin';
import { ConfirmModal } from '../modals/ConfirmModal';
import { NoticeAction } from '../notifications/NoticeAction';
import { AttachedNotice } from '../state/AttachedNotice';
import { useAttentionDraft } from './useAttentionDraft';
import './OwnerAnswerAttentionActions.css';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/**
 * Where Station can't say yet how an answer ended (a passkey confirmation left
 * pending, or its status unread), it may still be saved: "wasn't saved" would
 * be untrue there.
 */
const ANSWER_NOT_CONFIRMED_YET =
  'Station hasn’t confirmed your answer yet. Check the passkey page before you try again.';

type AnswerFailure = 'not-saved' | 'not-known';

const failureOf = (error: unknown): AnswerFailure =>
  error instanceof DeviceAdminError && error.outcomeUnknown
    ? 'not-known'
    : 'not-saved';

const failureText = (failure: AnswerFailure) =>
  failure === 'not-known' ? ANSWER_NOT_CONFIRMED_YET : OWNER_ANSWER_FAILURE;

/** "Is “<name>” your device?": This is my device, or Not mine. */
export function DeviceOwnerAttentionActions({
  item,
}: {
  item: DeviceOwnerAttentionItem;
}) {
  const scope = useHostRequestAuthorityScope();
  if (!scope?.isCurrent()) return <OpenDevices href={item.openHref} />;
  return <DeviceOwnerAnswer item={item} scope={scope} />;
}

function DeviceOwnerAnswer({
  item,
  scope,
}: {
  item: DeviceOwnerAttentionItem;
  scope: Scope;
}) {
  const stationName = useThisStationName() ?? 'This Station';
  const admin = useDeviceAdmin(scope);
  const queryClient = useQueryClient();
  const recordDecision = useRecordInboxDecision();
  const [asking, setAsking] = useState<'mine' | 'remove' | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<AnswerFailure | null>(null);
  useAttentionDraft(false, busy);
  const {
    deviceId,
    deviceName,
    addedAt,
    approvedBy,
    scope: given,
    lastUsedOverTailscale,
  } = item.source;
  // What Devices with access asks at "Not mine": only what really waits.
  const others = useAttentionQuery(scope.apiBase).data?.items ?? [];
  const waits = (kind: string) => others.some((entry) => entry.kind === kind);
  const notMine = notMineQuestion(
    deviceName,
    {
      devices: others.some(
        (entry) => entry.kind === 'device-owner' && entry.id !== item.id,
      ),
      automations: waits('automations-held'),
      tokens: waits('access-tokens-waiting'),
    },
    ', from the list of removed devices',
  );
  const access = describeConnectedAccess({ grantedScope: given });
  const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
  // What a yes gives, in full: for the owner's own phone no person's group
  // narrows it, so what it may also do is said without that condition.
  const also = access.mayAlso?.replace(
    /, if its person’s group allows it$/,
    '',
  );
  const mayDo = access.can
    ? ` Once it’s yours, it can: ${lower(access.can)}${also ? `; also ${lower(also)}` : ''}.`
    : ` Its access: ${access.level.toLowerCase()}.`;
  // The same facts as the card on Devices with access, so the phones can be
  // told apart before anything is answered.
  const facts = (
    <>
      <span>
        {connectedWithCode(lastUsedOverTailscale === true)} Added{' '}
        {new Date(addedAt).toLocaleDateString()}
        {approvedBy && (
          <>
            {' · Approved by '}
            <bdi>{approvedBy}</bdi>
          </>
        )}
        .
      </span>
      <span>{mayDo}</span>
    </>
  );

  async function send(decision: 'mine' | 'remove') {
    setAsking(null);
    setBusy(true);
    setFailed(null);
    const record = recordDecision(
      requestInstanceKey(item),
      decision === 'mine'
        ? `“${deviceName}” is your device.`
        : `“${deviceName}” was removed.`,
      item,
    );
    try {
      const response =
        decision === 'mine'
          ? await answerDeviceOwner(admin.request, deviceId, 'mine')
          : await admin.request(
              `/api/pairing/devices/${encodeURIComponent(deviceId)}`,
              { method: 'DELETE' },
            );
      if (!response.ok) throw new Error('not saved');
      record();
    } catch (error) {
      // One fixed sentence for an answer that wasn't saved, and one for an
      // answer whose outcome isn't known yet.
      setFailed(failureOf(error));
    } finally {
      setBusy(false);
      if (scope.isCurrent()) void queryClient.invalidateQueries();
    }
  }

  return (
    <>
      <div className="attention-item__detail" data-testid="device-to-answer">
        {facts}
      </div>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          disabled={busy || admin.review !== null}
          onClick={() => setAsking('mine')}
        >
          This is my device
        </NoticeAction>
        <NoticeAction
          type="button"
          className="notice-action--secondary"
          disabled={busy || admin.review !== null}
          onClick={() => setAsking('remove')}
        >
          Not mine
        </NoticeAction>
      </div>
      {failed && (
        <AttachedNotice
          className="owner-answer-notice"
          notice={{ tone: 'warning', text: failureText(failed) }}
        />
      )}
      <ConfirmModal
        isOpen={asking !== null}
        role="alertdialog"
        variant={asking === 'remove' ? 'danger' : 'warning'}
        title={
          asking === 'remove'
            ? notMine.title
            : `Is “${deviceName}” your device?`
        }
        message={
          asking === 'remove' ? notMine.message : confirmOwnDevice(deviceName)
        }
        details={
          <p className="attention-item__detail" data-testid="device-facts">
            {facts}
          </p>
        }
        confirmLabel={
          asking === 'remove' ? 'Not mine' : 'Yes, this device is mine'
        }
        overlayClassName="responsive-sheet"
        onConfirm={() => asking && void send(asking)}
        onCancel={() => setAsking(null)}
      />
      {admin.review && (
        <ConfirmWithPasskey
          stationName={stationName}
          reviewUrl={admin.review.reviewUrl}
          onClose={admin.review.close}
        />
      )}
    </>
  );
}

function OpenDevices({ href }: { href: string }) {
  return (
    <a className="attention-open-link" href={href}>
      See the device list
    </a>
  );
}

/** How long Keep holds after an answer, so a second press can't keep the next. */
export const KEEP_HOLD_MS = 1_000;

/** Who anything that holds a token acts as, in words. */
function actsAs(principalId: string): string {
  if (principalId === 'human:local:operator') return 'you';
  const login = /^human:tailscale-serve:(.+)$/.exec(principalId)?.[1];
  return login ?? 'the person it belongs to';
}

/**
 * Waiting access tokens, one at a time: its name, the device that made it if
 * Station knows, and what it may do. After an answer the next one stands in
 * its place, and Keep holds for a moment. Never several with one press.
 */
export function KeepWaitingTokenAction({
  item,
}: {
  item: AccessTokensWaitingAttentionItem;
}) {
  const scope = useHostRequestAuthorityScope();
  // Held here, outside the token's own part, so it lasts while the next one
  // takes that place.
  const [holding, setHolding] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hold.current), []);
  // The token an open question is about, and one that was answered elsewhere
  // while its question stood open here.
  const [asked, setAsked] = useState<{ id: string; name: string } | null>(null);
  const [elsewhere, setElsewhere] = useState<string | null>(null);
  const token = item.nextToKeep;
  const waitingIds = item.source.tokenIds;
  useEffect(() => {
    if (!asked || asked.id === token?.id) return;
    setElsewhere(
      waitingIds.includes(asked.id)
        ? `A newer token now comes first, so the question about “${asked.name}” closed. Nothing was kept.`
        : `“${asked.name}” was answered elsewhere, so its question closed. Nothing was kept here.`,
    );
    setAsked(null);
  }, [asked, token?.id, waitingIds]);
  const note = elsewhere && (
    <AttachedNotice
      className="owner-answer-notice"
      notice={{ tone: 'info', text: elsewhere }}
    />
  );
  if (!token || !scope?.isCurrent())
    return (
      <>
        {note}
        <OpenPeople href={item.openHref} />
      </>
    );
  // One part per token: when the one asked about goes (kept or revoked
  // elsewhere, or a newer one comes first), its question goes with it and
  // never asks about the next one.
  return (
    <>
      {note}
      <KeepOneToken
        key={token.id}
        item={item}
        token={token}
        scope={scope}
        holding={holding}
        onAsking={(open) => {
          setElsewhere(null);
          setAsked(open ? { id: token.id, name: token.name } : null);
        }}
        onKept={() => {
          setHolding(true);
          clearTimeout(hold.current);
          hold.current = setTimeout(() => setHolding(false), KEEP_HOLD_MS);
        }}
      />
    </>
  );
}

function KeepOneToken({
  item,
  token,
  scope,
  holding,
  onAsking,
  onKept,
}: {
  item: AccessTokensWaitingAttentionItem;
  token: WaitingTokenToKeep;
  scope: Scope;
  holding: boolean;
  /** Whether this token's question stands open. */
  onAsking: (open: boolean) => void;
  onKept: () => void;
}) {
  const stationName = useThisStationName() ?? 'This Station';
  const admin = useDeviceAdmin(scope);
  const queryClient = useQueryClient();
  const recordDecision = useRecordInboxDecision();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AnswerFailure | null>(null);
  useAttentionDraft(false, busy);
  const access = tokenAccessLabel(token.scope);
  const person = actsAs(token.ownerPrincipalId);
  const last = item.source.tokenIds.length === 1;

  async function keep() {
    setBusy(true);
    setError(null);
    const record = last
      ? recordDecision(requestInstanceKey(item), `Kept “${token.name}”.`, item)
      : undefined;
    try {
      const response = await admin.request(
        `/api/pairing/people/${encodeURIComponent(token.ownerPrincipalId)}/tokens/${encodeURIComponent(token.id)}/keep`,
        { method: 'POST' },
      );
      if (!response.ok) throw new Error('not kept');
      setAsking(false);
      onAsking(false);
      record?.();
      // The next one now stands where this one was.
      onKept();
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setBusy(false);
      if (scope.isCurrent()) void queryClient.invalidateQueries();
    }
  }

  return (
    <>
      <div className="attention-item__detail" data-testid="token-to-keep">
        <strong>
          <bdi>{token.name}</bdi>
        </strong>
        {` · ${access} · Made ${day(token.createdAt)} · ${
          token.lastUsedAt === null
            ? 'Never used'
            : `Last used ${day(token.lastUsedAt)}`
        } · ${
          token.expiresAt === null
            ? 'Never expires'
            : `${token.expiresAt <= Date.now() ? 'Expired' : 'Expires'} ${day(token.expiresAt)}`
        }`}
      </div>
      {token.madeBy && (
        <div className="attention-item__detail">
          Station has <bdi>{token.madeBy}</bdi> on record as where it was made,
          but can’t confirm it.
        </div>
      )}
      <div className="attention-item__detail">
        It stays off until you keep it. To end it instead, revoke it in People.
      </div>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          disabled={busy || holding || admin.review !== null}
          onClick={() => {
            setError(null);
            setAsking(true);
            onAsking(true);
          }}
          aria-label={`Keep token ${token.name}`}
        >
          Keep
        </NoticeAction>
        <a className="attention-open-link" href={item.openHref}>
          See people
        </a>
      </div>
      {error && !asking && (
        <AttachedNotice
          className="owner-answer-notice"
          notice={{ tone: 'warning', text: failureText(error) }}
        />
      )}
      <ConfirmModal
        isOpen={asking}
        title={`Keep “${token.name}”?`}
        message={`It works again, with ${access.toLowerCase()} access, and anything that has it acts as ${person}. Keep it only if you know what uses it.`}
        confirmLabel="Keep"
        pending={busy}
        error={error ? failureText(error) : null}
        overlayClassName="responsive-sheet"
        onConfirm={() => void keep()}
        onCancel={() => {
          setAsking(false);
          onAsking(false);
        }}
      />
      {admin.review && (
        <ConfirmWithPasskey
          stationName={stationName}
          reviewUrl={admin.review.reviewUrl}
          onClose={admin.review.close}
        />
      )}
    </>
  );
}

const day = (at: number) => new Date(at).toLocaleDateString();

function OpenPeople({ href }: { href: string }) {
  return (
    <a className="attention-open-link" href={href}>
      See people
    </a>
  );
}
