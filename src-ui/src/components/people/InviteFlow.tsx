import type { ProjectMemberRole } from '@kontourai/station-contracts/project-membership';
import { Popover } from '@kontourai/ui/react';
import { type ReactNode, useState } from 'react';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { copyToClipboard } from '../../lib/clipboard';
import { formatDateTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import {
  ArrowDownGlyph,
  CopyGlyph,
  InfoGlyph,
  LockGlyph,
} from '../icons/Glyph';
import { ProjectRolePicker, TaskInvitationRoles } from './ProjectRolePicker';
import './people.css';
import { InvitationAccess } from './InvitationAccess';
import type { GrantableProjectRole } from './projectRoles';

export interface InviteRequest {
  /** Null makes a single-use link anyone signed in can accept. */
  email: string | null;
  role: GrantableProjectRole;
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
}: {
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
                This address only works on this computer. Change it for remote
                guests.
              </p>
            ))
          ) : (
            <p>
              Guests must be able to reach this address. Creating a link does
              not make this Station public.
            </p>
          )}
        </>
      ) : (
        <p>Configure account sign-in on this Station before creating a link.</p>
      )}
    </div>
  );
}

export function InviteFlow({
  invitationOrigin,
  fromTask = false,
  addressAction,
  busy,
  writeDisabledReason,
  canGrant,
  create,
}: {
  invitationOrigin?: string;
  fromTask?: boolean;
  addressAction?: ReactNode;
  busy: boolean;
  /** Disables every control and is each control's title. */
  writeDisabledReason?: string;
  canGrant: (role: ProjectMemberRole) => boolean;
  /** Resolves true when the invitation was created, which clears the draft. */
  create: (request: InviteRequest) => Promise<boolean>;
}) {
  const [email, setEmail] = useState('');
  const [restrictEmail, setRestrictEmail] = useState(false);
  const [role, setRole] = useState<GrantableProjectRole>(
    fromTask && canGrant('commenter') ? 'commenter' : 'viewer',
  );
  const { DiscardModal } = useUnsavedGuard(email.trim().length > 0);
  const readOnly = writeDisabledReason !== undefined;
  const unavailable = busy || readOnly || !invitationOrigin;
  const assignable = canGrant(role);
  const canInvite = !unavailable && assignable;

  const linkSettings = (
    <>
      <InvitationAddress
        invitationOrigin={invitationOrigin}
        addressAction={addressAction}
      />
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
        onSubmit={(event) => {
          event.preventDefault();
          if (canInvite)
            void create({
              email: restrictEmail ? email.trim() : null,
              role,
            }).then((created) => {
              if (created) setEmail('');
            });
        }}
      >
        {!fromTask && (
          <div className="invite-flow__heading">
            <h3>Invite a person</h3>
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
            className="invite-flow__settings"
            open={
              !invitationOrigin ||
              isLoopbackOrigin(invitationOrigin) ||
              undefined
            }
          >
            <summary>
              <LockGlyph />
              {restrictEmail ? 'Email required' : 'Link settings'}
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
          pending={busy}
          disabled={!canInvite || (restrictEmail && !email.trim())}
          title={readOnly ? writeDisabledReason : undefined}
          pendingLabel="Creating link…"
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
  onCopied,
  expiresAt,
}: {
  link: string;
  roleName: string;
  expiresAt?: string;
  onCopied: (copied: boolean) => void;
}) {
  return (
    <section className="invitation-link" aria-label="Share this invitation">
      <h3>Share this invitation</h3>
      <p role="status">
        <strong>{roleName}</strong> · Single-use
        {expiresAt && <> · Expires {formatDateTime(expiresAt)}</>}
      </p>
      {isLoopbackOrigin(link) && <strong>This computer only</strong>}
      <p>
        Send the link privately. They sign in, accept, then request browser
        access.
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
      <Button
        variant="primary"
        onClick={() => void copyToClipboard(link).then(onCopied)}
      >
        <CopyGlyph /> Copy link
      </Button>
    </section>
  );
}
