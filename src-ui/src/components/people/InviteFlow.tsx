import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { ProjectMemberRole } from '@kontourai/station-contracts/project-membership';
import { Popover } from '@kontourai/ui/react';
import {
  type ReactNode,
  type Ref,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { copyToClipboard } from '../../lib/clipboard';
import { formatDateTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { ChoiceMenu } from '../ChoiceMenu';
import {
  ArrowDownGlyph,
  CopyGlyph,
  InfoGlyph,
  LockGlyph,
} from '../icons/Glyph';
import { AttachedNotice, type AttachedNoticeMessage } from '../state';
import type { InvitationRoutes } from './InvitationRoutes';
import { ProjectRolePicker, TaskInvitationRoles } from './ProjectRolePicker';
import './people.css';
import { InvitationAccess } from './InvitationAccess';
import type { GrantableProjectRole } from './projectRoles';

export interface InviteRequest {
  /** Null makes a single-use link anyone signed in can accept. */
  email: string | null;
  role: GrantableProjectRole;
  /** Used only to build the link. */
  route?: string;
}

/** The link a recipient opens to accept `token`; the token rides in the hash. */
export function invitationLink(
  invitationOrigin: string,
  token: string,
  shareId?: string,
) {
  const invite = new URL('/account/join', invitationOrigin);
  invite.hash = new URLSearchParams({
    invitation: token,
    ...(shareId ? { share: shareId } : {}),
  }).toString();
  return invite.href;
}

function InvitationAddress({
  invitationOrigin,
  addressAction,
  notice,
}: {
  notice: AttachedNoticeMessage | null;
  invitationOrigin?: string;
  addressAction?: ReactNode;
}) {
  return (
    <div className="invite-flow__address">
      {invitationOrigin ? (
        <>
          <span>Recipients sign in at</span>
          <code>{invitationOrigin}</code>
          {isLoopbackOrigin(invitationOrigin) ? (
            (addressAction ?? (
              <p>
                {`This address only works ${currentDeviceNoun().onStationComputer}. Change it for remote guests.`}
              </p>
            ))
          ) : (
            <AttachedNotice notice={notice}>
              <p>
                Guests must be able to reach this address. Creating a link does
                not make this Station public.
              </p>
            </AttachedNotice>
          )}
        </>
      ) : (
        <p>Configure account sign-in on this Station before creating a link.</p>
      )}
    </div>
  );
}

export function InviteFlow({
  routes,
  invitationOrigin,
  fromTask = false,
  headingRef,
  addressAction,
  busy,
  writeDisabledReason,
  canGrant,
  create,
}: {
  invitationOrigin?: string;
  routes?: InvitationRoutes;
  fromTask?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  addressAction?: ReactNode;
  busy: boolean;
  /** Disables every control and is each control's title. */
  writeDisabledReason?: string;
  canGrant: (role: ProjectMemberRole) => boolean;
  /** Resolves true when the invitation was created, which clears the draft. */
  create: (request: InviteRequest) => Promise<boolean>;
}) {
  const addressId = useId();
  const focusAfterRetry = useRef(false);
  const settings = useRef<HTMLDetailsElement>(null);
  const [selected, setRoute] = useState<string>();
  // Turning the preview off also clears a draft's alternate address.
  const route = routes ? selected : undefined;
  if (selected && !routes) setRoute(undefined);
  const [checking, setChecking] = useState(false);
  const [routeFailed, setRouteFailed] = useState(false);
  const [email, setEmail] = useState('');
  const [restrictEmail, setRestrictEmail] = useState(false);
  const [role, setRole] = useState<GrantableProjectRole>(
    fromTask && canGrant('commenter') ? 'commenter' : 'viewer',
  );
  const { DiscardModal } = useUnsavedGuard(email.trim().length > 0);
  const readOnly = writeDisabledReason !== undefined;
  const loadFailed = !!routes?.failure;
  const removed = !!route && !routes?.origins.includes(route);
  const needsDefault = !!route && restrictEmail;
  const routeIssue = removed
    ? 'Choose another route.'
    : needsDefault
      ? 'Verified email needs the default address.'
      : route && routeFailed
        ? 'Couldn’t verify this route.'
        : undefined;
  useLayoutEffect(() => {
    if (routeIssue && settings.current) settings.current.open = true;
    if (!loadFailed && focusAfterRetry.current) {
      focusAfterRetry.current = false;
      if (document.activeElement === document.body)
        document.getElementById(addressId)?.focus();
    }
  }, [routeIssue, loadFailed, addressId]);
  const unavailable = busy || readOnly || !invitationOrigin || checking;
  const assignable = canGrant(role);
  const canInvite = !unavailable && assignable && !removed && !needsDefault;

  let notice: AttachedNoticeMessage | null = null;
  if (routes?.failure) {
    const { retryable, retrying, detail } = routes.failure;
    notice = {
      tone: retryable ? 'warning' : 'danger',
      text: "Couldn't load routes",
      detail,
      action: retryable
        ? {
            label: 'Retry',
            pending: retrying,
            onClick: () => {
              setRouteFailed(false);
              focusAfterRetry.current = true;
              routes.retry();
            },
          }
        : undefined,
    };
  } else if (routeIssue) {
    notice = {
      tone: 'warning',
      text: routeIssue,
      action: unavailable
        ? undefined
        : {
            label: 'Use default',
            onClick: () => {
              setRoute(undefined);
              setRouteFailed(false);
              document.getElementById(addressId)?.focus();
            },
          },
    };
  }

  const linkSettings = (
    <>
      {invitationOrigin && (route || routes?.origins.length) ? (
        <div className="invite-flow__route">
          <span className="invite-flow__caption">
            <label htmlFor={addressId}>Guest sign-in address</label>
            {route && !routeIssue && (
              <span className="invite-flow__method" id={`${addressId}-method`}>
                <LockGlyph /> Password only
              </span>
            )}
          </span>
          <ChoiceMenu
            fieldId={addressId}
            label="Guest sign-in address"
            describedBy={
              notice
                ? `${addressId}-issue`
                : route
                  ? `${addressId}-hint ${addressId}-method`
                  : `${addressId}-hint`
            }
            value={route ?? invitationOrigin}
            disabled={unavailable}
            options={[
              {
                id: invitationOrigin,
                label: `${new URL(invitationOrigin).host} · Default`,
              },
              ...(removed
                ? [
                    {
                      id: route,
                      label: loadFailed
                        ? new URL(route).host
                        : 'Route unavailable',
                      unavailable: routeIssue,
                    },
                  ]
                : []),
              ...(routes?.origins ?? []).map((id) => ({
                id,
                label: new URL(id).host,
              })),
            ]}
            onChange={(value) => {
              setRoute(value === invitationOrigin ? undefined : value);
              setRouteFailed(false);
            }}
          />
          <AttachedNotice notice={notice} id={`${addressId}-issue`}>
            <small id={`${addressId}-hint`}>
              Guests must be able to reach this address.
            </small>
          </AttachedNotice>
        </div>
      ) : (
        <InvitationAddress
          invitationOrigin={invitationOrigin}
          addressAction={addressAction}
          notice={notice}
        />
      )}
      <Checkbox
        checked={restrictEmail}
        disabled={unavailable}
        onChange={setRestrictEmail}
      >
        Require a verified email address
      </Checkbox>
      {restrictEmail && (
        <label>
          Email address
          <input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={unavailable}
            required
          />
        </label>
      )}
    </>
  );
  return (
    <>
      <form
        className="invite-flow"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canInvite) return;
          if (route) {
            const form = event.currentTarget;
            setChecking(true);
            const valid = await routes?.confirm(route).catch(() => false);
            if (!form.isConnected) return;
            setChecking(false);
            setRouteFailed(!valid);
            if (!valid) return;
          }
          const created = await create({
            email: restrictEmail ? email.trim() : null,
            role,
            ...(route ? { route } : {}),
          });
          if (created) setEmail('');
        }}
      >
        {!fromTask && (
          <div className="invite-flow__heading">
            <h3 ref={headingRef} tabIndex={-1}>
              Invite a person
            </h3>
            <Popover
              ariaLabel="About Project invitations"
              placement="bottom-end"
              trigger={
                <Button
                  variant="ghost"
                  className="invite-flow__help"
                  aria-label="About Project invitations"
                >
                  <InfoGlyph />
                </Button>
              }
            >
              <p>
                This invitation can be accepted once. It expires after seven
                days and can be cancelled here. On mobile, the recipient can
                paste the link into Station.
              </p>
            </Popover>
          </div>
        )}
        {fromTask ? (
          <TaskInvitationRoles
            role={role}
            onChange={setRole}
            canGrant={canGrant}
            disabled={unavailable}
          />
        ) : (
          <ProjectRolePicker
            label="Project role"
            value={role}
            onChange={setRole}
            canGrant={canGrant}
            disabled={unavailable}
            title={writeDisabledReason}
          />
        )}
        {assignable ? (
          <InvitationAccess role={role} />
        ) : (
          <p role="status">
            You cannot assign this role. Refresh the page to check your access.
          </p>
        )}
        {fromTask ? (
          <details
            ref={settings}
            className="invite-flow__settings"
            open={
              !invitationOrigin ||
              isLoopbackOrigin(invitationOrigin) ||
              undefined
            }
          >
            <summary>
              <LockGlyph />
              {route ? (
                <bdi>{new URL(route).host}</bdi>
              ) : restrictEmail ? (
                'Email required'
              ) : (
                'Link settings'
              )}
              <ArrowDownGlyph />
            </summary>
            <div>{linkSettings}</div>
          </details>
        ) : (
          linkSettings
        )}
        <Button
          type="submit"
          variant="primary"
          pending={busy || checking}
          disabled={!canInvite || (restrictEmail && !email.trim())}
          title={readOnly ? writeDisabledReason : undefined}
          pendingLabel={checking ? 'Checking route…' : 'Creating link…'}
        >
          Create link
        </Button>
      </form>
      <DiscardModal />
    </>
  );
}

export function InvitationLinkReveal({
  link,
  roleName,
  onAnother,
  expiresAt,
}: {
  link: string;
  roleName: string;
  expiresAt?: string;
  onAnother?: () => void;
}) {
  const [copied, setCopied] = useState<boolean>();
  const copy = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    copy.current?.focus();
  }, []);
  return (
    <section className="invitation-link" aria-label="Share this invitation">
      <h3>Share this invitation</h3>
      <p role="status">
        <strong>{roleName}</strong> · Single-use
        {expiresAt && <> · Expires {formatDateTime(expiresAt)}</>}
      </p>
      {isLoopbackOrigin(link) && (
        <strong>{`${currentDeviceNoun().stationComputerStart} only`}</strong>
      )}
      <p>
        {onAnother
          ? 'Copy this private link before starting another invitation.'
          : 'Send privately. Your guest signs in, accepts and requests browser access.'}
      </p>
      <details>
        <summary>Invitation link</summary>
        <input
          aria-label="Invitation link"
          readOnly
          value={link}
          onFocus={(event) => event.target.select()}
        />
      </details>
      <div className="invitation-link__actions">
        {onAnother && (
          <Button variant="ghost" onClick={onAnother}>
            Invite another
          </Button>
        )}
        <Button
          ref={copy}
          variant="primary"
          onClick={() => void copyToClipboard(link).then(setCopied)}
        >
          <CopyGlyph /> Copy link
        </Button>
      </div>
      {copied !== undefined && (
        <p role="status">
          {copied
            ? 'Invitation copied.'
            : 'Open the invitation link to copy it manually.'}
        </p>
      )}
    </section>
  );
}
