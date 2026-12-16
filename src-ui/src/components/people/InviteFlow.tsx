import type { ProjectMemberRole } from '@kontourai/station-contracts/project-membership';
import { Popover, Select } from '@kontourai/ui/react';
import {
  type ReactNode,
  type Ref,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { guestOrigin } from '../../lib/accountSharingOrigin';
import { copyToClipboard } from '../../lib/clipboard';
import { formatDateTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import {
  ArrowDownGlyph,
  CopyGlyph,
  GlobeGlyph,
  InfoGlyph,
  LinkGlyph,
  LockGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { ReadFailure } from '../state';
import { ProjectRolePicker, TaskInvitationRoles } from './ProjectRolePicker';
import './people.css';
import { InvitationAccess } from './InvitationAccess';
import type { InvitationRoutes } from './InvitationRoutes';
import type { GrantableProjectRole } from './projectRoles';

export interface InviteRequest {
  /** Null makes a single-use link anyone signed in can accept. */
  email: string | null;
  role: GrantableProjectRole;
  /** Link destination only. Never part of the membership mutation. */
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

export function InviteFlow({
  invitationOrigin: configuredOrigin,
  routes,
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
  const [route, setRoute] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [routeFailed, setRouteFailed] = useState(false);
  const [email, setEmail] = useState('');
  const [restrictEmail, setRestrictEmail] = useState(false);
  const [role, setRole] = useState<GrantableProjectRole>(
    fromTask && canGrant('commenter') ? 'commenter' : 'viewer',
  );
  const { DiscardModal } = useUnsavedGuard(email.trim().length > 0);
  const readOnly = writeDisabledReason !== undefined;
  const invitationOrigin = guestOrigin(configuredOrigin);
  const loadFailed = !!routes?.failure;
  const removed = !!route && !routes?.origins.includes(route);
  const needsDefault = !!route && restrictEmail;
  const routeIssue = removed
    ? 'Choose another route.'
    : needsDefault
      ? 'Verified email needs the default address.'
      : routeFailed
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
  if (!invitationOrigin)
    return (
      addressAction ?? (
        <p role="status">
          Ask the Station operator to set an HTTPS sign-in address.
        </p>
      )
    );
  const unavailable = busy || readOnly || checking;
  const assignable = canGrant(role);
  const canInvite = !unavailable && assignable && !removed && !needsDefault;

  const linkSettings = (
    <>
      {route || routes?.origins.length ? (
        <label className="invite-flow__route" htmlFor={addressId}>
          <span className="invite-flow__caption">
            <span id={`${addressId}-label`}>Guest sign-in address</span>
            {route && !routeIssue && (
              <span
                className="invite-flow__method"
                id={`${addressId}-method`}
                role="status"
              >
                <LockGlyph /> Password only
              </span>
            )}
          </span>
          <Select
            id={addressId}
            aria-labelledby={`${addressId}-label`}
            aria-describedby={
              routeIssue
                ? `${addressId}-issue`
                : route
                  ? `${addressId}-method`
                  : undefined
            }
            invalid={!!routeIssue}
            value={route ?? invitationOrigin}
            disabled={unavailable}
            onChange={(event) => {
              const value = event.target.value;
              setRoute(value === invitationOrigin ? undefined : value);
              setRouteFailed(false);
            }}
          >
            <option value={invitationOrigin}>
              {new URL(invitationOrigin).host} · Default
            </option>
            {removed && (
              <option disabled value={route}>
                {routes?.failure ? new URL(route).host : 'Route unavailable'}
              </option>
            )}
            {routes?.origins.map((origin) => (
              <option key={origin} value={origin}>
                {new URL(origin).host}
              </option>
            ))}
          </Select>
        </label>
      ) : (
        <div className="invite-flow__address">
          <GlobeGlyph />
          <div>
            <span>Guest sign-in address</span>
            <code>{invitationOrigin}</code>
          </div>
        </div>
      )}
      {routes?.failure && (
        <div id={`${addressId}-issue`}>
          <ReadFailure
            thing="routes"
            failure={routes.failure}
            onRetry={() => {
              setRouteFailed(false);
              focusAfterRetry.current = true;
              routes.retry();
            }}
          />
        </div>
      )}
      {!loadFailed && routeIssue && (
        <div className="invite-flow__issue">
          <span role="status" id={`${addressId}-issue`}>
            <WarningGlyph /> {routeIssue}
          </span>
          <Button
            type="button"
            disabled={unavailable}
            onClick={() => {
              setRoute(undefined);
              setRouteFailed(false);
              document.getElementById(addressId)?.focus();
            }}
          >
            Use default
          </Button>
        </div>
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
      {restrictEmail && (
        <small>A local username alone can’t verify this address.</small>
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
            <h3 className="page-section__title" ref={headingRef} tabIndex={-1}>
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
                days. The guest signs in and accepts, then the Station operator
                approves their browser.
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
          <details ref={settings} className="invite-flow__settings">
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
          <LinkGlyph /> Create link
        </Button>
      </form>
      <DiscardModal />
    </>
  );
}

export function InvitationLinkReveal({
  link,
  roleName,
  alternate,
  onAnother,
  expiresAt,
}: {
  link: string;
  roleName: string;
  alternate?: boolean;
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
      <h3 className="page-section__title">Share this invitation</h3>
      <p role="status">
        <strong>{roleName}</strong> · Single-use
        {expiresAt && <> · Expires {formatDateTime(expiresAt)}</>}
      </p>
      {alternate && (
        <p className="invite-flow__destination">
          <span>
            <GlobeGlyph /> <bdi>{new URL(link).host}</bdi>
          </span>
          <span className="invite-flow__method">Password only</span>
        </p>
      )}
      <p>
        {onAnother
          ? 'Copy before inviting another person.'
          : 'Send privately. The operator approves each browser.'}
      </p>
      <details>
        <summary>
          <LinkGlyph /> Invitation link <ArrowDownGlyph />
        </summary>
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
