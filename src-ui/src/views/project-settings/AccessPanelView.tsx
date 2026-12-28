import '../page-layout.css';
import './project-access.css';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type {
  ProjectAccessAdministrationView,
  ProjectInvitationView,
  ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import type {
  ProjectAccessCommand,
  ProjectAccessCommandResult,
} from '@kontourai/station-sdk/project-access';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import {
  LinkGlyph,
  PeopleGlyph,
  ShieldGlyph,
} from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { InvitationScope } from '../../components/people/InvitationScope';
import {
  InvitationLinkReveal,
  InviteFlow,
  invitationLink,
} from '../../components/people/InviteFlow';
import { PersonList } from '../../components/people/PersonList';
import { PersonRow } from '../../components/people/PersonRow';
import { ProjectRolePicker } from '../../components/people/ProjectRolePicker';
import {
  type GrantableProjectRole,
  ROLE_NAMES,
  canGrant as roleGrantable,
} from '../../components/people/projectRoles';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { StatusChip } from '../../components/StatusChip';
import { formatDateTime } from '../../utils/relativeTime';
import { projectAccessErrorMessage } from './projectAccessErrorText';

/**
 * What stays open after a removal, named in its question. A link that the
 * removed person sent lets nobody in while they are out, and works again with
 * their access.
 */
function OpenLinks({
  person,
  invitations,
  cancelLinks,
  onCancelLinksChange,
  busy,
}: {
  person: PrincipalRef;
  invitations: readonly ProjectInvitationView[];
  cancelLinks: boolean;
  onCancelLinksChange: (checked: boolean) => void;
  busy: boolean;
}) {
  const one = invitations.length === 1;
  const usable = invitations.some(
    ({ invitedBy }) => invitedBy.id !== person.id,
  );
  return (
    <div className="project-access__open-links">
      <p>
        {one
          ? '1 invitation link is still open.'
          : `${invitations.length} invitation links are still open.`}{' '}
        {usable
          ? `${person.display} can’t use ${one ? 'it' : 'them'}, but others can.`
          : `Nobody can use ${one ? 'it' : 'them'} until ${person.display} has access again.`}
      </p>
      <Checkbox
        checked={cancelLinks}
        onChange={onCancelLinksChange}
        disabled={busy}
      >
        {one ? 'Cancel this link too' : 'Cancel these links too'}
      </Checkbox>
      <ul>
        {invitations.map((invitation) => (
          <li key={invitation.id}>
            <LinkGlyph />
            <span>
              <strong>
                {invitation.recipientEmail
                  ? `For ${invitation.recipientEmail}`
                  : 'For whoever has the link'}
              </strong>
              <span>
                {ROLE_NAMES[invitation.role]} · Sent by{' '}
                {invitation.invitedBy.display} · Expires{' '}
                {formatDateTime(invitation.expiresAt)}
                {usable &&
                  invitation.invitedBy.id === person.id &&
                  ' · Works again only with their access'}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Shares the authorized administration view; enablement stays with the caller. */
export function AccessPanelView({
  view,
  busy,
  apply,
  writeDisabledReason,
  expectedActor,
  stationActions,
  addressAction,
  invitationShareId,
}: {
  view: ProjectAccessAdministrationView;
  busy: boolean;
  apply: (command: ProjectAccessCommand) => Promise<ProjectAccessCommandResult>;
  writeDisabledReason?: string;
  /** Captured with the rendered action or confirmation; never replaced by a refresh. */
  expectedActor?: string;
  stationActions?: ReactNode;
  addressAction?: ReactNode;
  invitationShareId?: string;
}) {
  const returnToInvite = useRef(false);
  const [notice, setNotice] = useState<string>();
  const [link, setLink] = useState<{
    url: string;
    expiresAt: string;
    role: string;
  }>();
  const [error, setError] = useState<string>();
  const [cancelLinks, setCancelLinks] = useState(true);
  const [confirmation, setConfirmation] = useState<{
    title: string;
    message: string;
    command: ProjectAccessCommand;
    /** A removal that also cancels these; `command` is the removal alone. */
    openLinks?: {
      person: PrincipalRef;
      invitations: readonly ProjectInvitationView[];
      command: ProjectAccessCommand;
    };
  }>();
  // Capture the actor with the action; refreshing must not restamp stale intent.
  const stamp = (
    command: Exclude<ProjectAccessCommand, { kind: 'enable' }>,
  ): ProjectAccessCommand => ({
    ...command,
    scope: { ...command.scope },
    ...(expectedActor === undefined ? {} : { expectedActor }),
  });
  const actor = view.members.find(
    (member) =>
      member.principal.id === view.actingPrincipal.id &&
      member.status === 'active',
  );
  const canGrant = (candidate: ProjectMemberView['role']) =>
    roleGrantable(actor, candidate);
  const readOnly = writeDisabledReason !== undefined;

  /** Sends `command`; resolves whether it created an invitation. */
  async function submit(command: ProjectAccessCommand): Promise<boolean> {
    setError(undefined);
    setNotice(undefined);
    setLink(undefined);
    try {
      const outcome = await apply(command);
      if (outcome.kind === 'invited') {
        if (view.invitationOrigin)
          setLink({
            url: invitationLink(
              view.invitationOrigin,
              outcome.token,
              invitationShareId,
            ),
            expiresAt: outcome.invitation.expiresAt,
            role: ROLE_NAMES[outcome.invitation.role],
          });
        else
          setNotice('Invitation created. Check the Station sign-in address.');
      } else setNotice('Access updated.');
      setConfirmation(undefined);
      return outcome.kind === 'invited';
    } catch (cause) {
      setError(projectAccessErrorMessage(cause));
      return false;
    }
  }

  /** The removal, and what would still let somebody in after it. */
  function askToRevoke(member: ProjectMemberView) {
    const command = {
      kind: 'change-member' as const,
      scope: view.scope,
      principalId: member.principal.id,
      revision: member.revision,
      role: member.role as GrantableProjectRole,
      status: 'revoked' as const,
    };
    // A link without an address works for whoever has it, under any account.
    const invitations = view.invitations.filter(
      (invitation) =>
        invitation.status === 'pending' &&
        (invitation.recipientEmail === null ||
          invitation.invitedBy.id === member.principal.id),
    );
    setCancelLinks(true);
    setConfirmation({
      title: `Revoke ${member.principal.display}’s access?`,
      message:
        'They won’t be able to open this Project any more. Their account and their devices stay as they are.',
      command: stamp(command),
      ...(invitations.length > 0
        ? {
            openLinks: {
              person: member.principal,
              invitations,
              command: stamp({ ...command, cancelInvitations: true }),
            },
          }
        : {}),
    });
  }

  function memberRow(member: ProjectMemberView) {
    if (member.role === 'owner')
      return (
        <PersonRow
          className="project-access__member-row"
          principalId={member.principal.id}
          name={member.principal.display}
          meta={ROLE_NAMES[member.role]}
        />
      );
    return (
      <PersonRow
        className="project-access__member-row"
        principalId={member.principal.id}
        name={member.principal.display}
        meta={
          member.status === 'revoked'
            ? 'Access revoked'
            : ROLE_NAMES[member.role]
        }
        actions={
          <ResponsiveSurfaceActions className="project-access__actions">
            <ProjectRolePicker
              label="Role"
              aria-label={`Role for ${member.principal.display}`}
              disabled={busy || readOnly || !canGrant(member.role)}
              title={readOnly ? writeDisabledReason : undefined}
              value={member.role as GrantableProjectRole}
              canGrant={canGrant}
              onChange={(role) =>
                void submit(
                  stamp({
                    kind: 'change-member',
                    scope: view.scope,
                    principalId: member.principal.id,
                    revision: member.revision,
                    role,
                    status: member.status,
                  }),
                )
              }
            />
            <Button
              disabled={busy || readOnly || !canGrant(member.role)}
              title={readOnly ? writeDisabledReason : undefined}
              onClick={() => {
                if (member.status === 'active') return askToRevoke(member);
                setConfirmation({
                  title: 'Restore Project access?',
                  message: `${member.principal.display}’s account and Device access stay the same.`,
                  command: stamp({
                    kind: 'change-member',
                    scope: view.scope,
                    principalId: member.principal.id,
                    revision: member.revision,
                    role: member.role as GrantableProjectRole,
                    status: 'active',
                  }),
                });
              }}
            >
              {member.status === 'active' ? 'Revoke access' : 'Restore access'}
            </Button>
            {actor?.role === 'owner' && member.status === 'active' && (
              <Button
                disabled={busy || readOnly}
                title={readOnly ? writeDisabledReason : undefined}
                onClick={() =>
                  setConfirmation({
                    title: 'Transfer Project ownership?',
                    message: `${member.principal.display} will become the owner. You will become a Project admin.`,
                    command: stamp({
                      kind: 'transfer',
                      scope: view.scope,
                      recipientId: member.principal.id,
                    }),
                  })
                }
              >
                Make owner
              </Button>
            )}
          </ResponsiveSurfaceActions>
        }
      />
    );
  }

  const invitationForm = (review?: {
    blocked: boolean;
    confirm: () => Promise<boolean>;
  }) => (
    <>
      {!link && (
        <InviteFlow
          headingRef={(heading) => {
            if (heading && returnToInvite.current) {
              returnToInvite.current = false;
              heading.focus();
            }
          }}
          fromTask={!!invitationShareId}
          addressAction={addressAction}
          {...(view.invitationOrigin
            ? { invitationOrigin: view.invitationOrigin }
            : {})}
          busy={busy}
          writeDisabledReason={
            review?.blocked
              ? 'Check published Tasks before inviting.'
              : writeDisabledReason
          }
          canGrant={canGrant}
          create={async ({ email, role }) => {
            if (review && !(await review.confirm())) return false;
            return submit(
              stamp({
                kind: 'invite',
                scope: view.scope,
                email,
                role,
                expiresAt: new Date(
                  Date.now() + 7 * 86400_000 - 60_000,
                ).toISOString(),
              }),
            );
          }}
        />
      )}
      {link && (
        <InvitationLinkReveal
          link={link.url}
          roleName={link.role}
          expiresAt={link.expiresAt}
          onAnother={
            invitationShareId || readOnly
              ? undefined
              : () => {
                  returnToInvite.current = true;
                  setLink(undefined);
                }
          }
        />
      )}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="project-access__error">
          {error}
        </p>
      )}
    </>
  );
  if (invitationShareId && !link)
    return (
      <InvitationScope view={view} shareId={invitationShareId}>
        {invitationForm}
      </InvitationScope>
    );
  if (invitationShareId) return invitationForm();

  return (
    <PageSection
      id="section-access"
      className="project-access"
      title="People and access"
    >
      {readOnly && (
        <p role="note" className="project-access__read-only">
          {writeDisabledReason}
        </p>
      )}
      <ol className="project-access__journey" aria-label="Invitation steps">
        <li>
          <LinkGlyph />
          <span>Send a private link.</span>
        </li>
        <li>
          <PeopleGlyph />
          <span>Guest signs in and accepts.</span>
        </li>
        <li>
          <ShieldGlyph />
          <span>Operator approves the browser.</span>
        </li>
      </ol>
      {stationActions}
      {invitationForm()}
      <h3>Project members</h3>
      <PersonList
        items={view.members}
        itemKey={(member) => member.principal.id}
        renderItem={memberRow}
        busy={busy}
      />
      <p className="project-access__hint">
        Project roles cover shared work. Each browser needs separate approval.
      </p>
      <h3>Invitations</h3>
      {view.invitations.length === 0 ? (
        <p>No invitations yet.</p>
      ) : (
        view.invitations.map((invitation) => (
          <div className="project-access__member" key={invitation.id}>
            <div>
              <strong>
                {invitation.recipientEmail ?? 'Single-use invitation link'}
              </strong>
              <p>
                {ROLE_NAMES[invitation.role]} ·{' '}
                <StatusChip>{invitation.status}</StatusChip> · Expires{' '}
                {formatDateTime(invitation.expiresAt)}
              </p>
            </div>
            {invitation.status === 'pending' && (
              <Button
                disabled={busy || readOnly || !canGrant(invitation.role)}
                title={readOnly ? writeDisabledReason : undefined}
                onClick={() =>
                  void submit(
                    stamp({
                      kind: 'revoke-invitation',
                      scope: view.scope,
                      invitationId: invitation.id,
                    }),
                  )
                }
              >
                Cancel invitation
              </Button>
            )}
          </div>
        ))
      )}
      <ConfirmModal
        isOpen={!!confirmation}
        title={confirmation?.title ?? ''}
        message={confirmation?.message ?? ''}
        pending={busy}
        error={error}
        onCancel={() => setConfirmation(undefined)}
        onConfirm={() => {
          if (confirmation)
            void submit(
              cancelLinks && confirmation.openLinks
                ? confirmation.openLinks.command
                : confirmation.command,
            );
        }}
        {...(confirmation?.openLinks && {
          confirmLabel: 'Revoke access',
          cancelLabel: 'Keep access',
          details: (
            <OpenLinks
              {...confirmation.openLinks}
              cancelLinks={cancelLinks}
              onCancelLinksChange={setCancelLinks}
              busy={busy}
            />
          ),
        })}
      />
    </PageSection>
  );
}
