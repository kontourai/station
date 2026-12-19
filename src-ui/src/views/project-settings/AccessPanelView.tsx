import '../page-layout.css';
import './project-access.css';
import type {
  ProjectAccessAdministrationView,
  ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import type {
  ProjectAccessCommand,
  ProjectAccessCommandResult,
} from '@kontourai/station-sdk/project-access';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import {
  LinkGlyph,
  PeopleGlyph,
  ShieldGlyph,
} from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import type { InvitationRoutes } from '../../components/people/InvitationRoutes';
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
import { guestOrigin } from '../../lib/accountSharingOrigin';
import { formatDateTime } from '../../utils/relativeTime';
import { projectAccessErrorMessage } from './projectAccessErrorText';

/** Shares the authorized administration view; enablement stays with the caller. */
interface AccessPanelProps {
  view: ProjectAccessAdministrationView;
  busy: boolean;
  apply: (command: ProjectAccessCommand) => Promise<ProjectAccessCommandResult>;
  writeDisabledReason?: string;
  /** Captured with the rendered action or confirmation; never replaced by a refresh. */
  expectedActor?: string;
  routes?: InvitationRoutes;
  embedded?: boolean;
  actions?: ReactNode;
  stationActions?: ReactNode;
  reviewRequests?: ReactNode;
  addressAction?: ReactNode;
  invitationShareId?: string;
}

export function AccessPanelView(props: AccessPanelProps) {
  // Retire drafts, confirmations and revealed links when the destination changes.
  const { view, invitationShareId } = props;
  const key = JSON.stringify([
    view.actingPrincipal.id,
    view.scope.stationId,
    view.scope.localProjectId,
    invitationShareId,
    view.invitationOrigin,
  ]);
  return <AccessPanelContent key={key} {...props} />;
}

function AccessPanelContent({
  view,
  busy,
  apply,
  writeDisabledReason,
  expectedActor,
  routes,
  embedded,
  actions,
  stationActions,
  reviewRequests,
  addressAction,
  invitationShareId,
}: AccessPanelProps) {
  const configured = guestOrigin(view.invitationOrigin);
  const returnToInvite = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [link, setLink] = useState<{
    url: string;
    expiresAt: string;
    role: string;
  }>();
  const [error, setError] = useState<string>();
  const [confirmation, setConfirmation] = useState<{
    title: string;
    message: string;
    command: ProjectAccessCommand;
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
  async function submit(
    command: ProjectAccessCommand,
    origin = configured,
  ): Promise<boolean> {
    setError(undefined);
    setNotice(undefined);
    setLink(undefined);
    try {
      const outcome = await apply(command);
      if (outcome.kind === 'invited') {
        if (origin)
          setLink({
            url: invitationLink(origin, outcome.token, invitationShareId),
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
              onClick={() =>
                setConfirmation({
                  title:
                    member.status === 'active'
                      ? 'Revoke Project access?'
                      : 'Restore Project access?',
                  message: `${member.principal.display}’s account and Device access stay the same.`,
                  command: stamp({
                    kind: 'change-member',
                    scope: view.scope,
                    principalId: member.principal.id,
                    revision: member.revision,
                    role: member.role as GrantableProjectRole,
                    status: member.status === 'active' ? 'revoked' : 'active',
                  }),
                })
              }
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
          invitationOrigin={configured}
          routes={routes}
          busy={busy}
          writeDisabledReason={
            review?.blocked
              ? 'Check published Tasks before inviting.'
              : writeDisabledReason
          }
          canGrant={canGrant}
          create={async ({ email, role, route }) => {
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
              route,
            );
          }}
        />
      )}
      {link && (
        <InvitationLinkReveal
          link={link.url}
          alternate={new URL(link.url).origin !== configured}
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
  if (invitationShareId && configured && !link)
    return (
      <InvitationScope view={view} shareId={invitationShareId}>
        {invitationForm}
      </InvitationScope>
    );
  if (invitationShareId) return invitationForm();

  const pending = view.invitations
    .filter((item) => item.status === 'pending')
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  const history = view.invitations.filter((item) => item.status !== 'pending');
  const invitationRow = (invitation: (typeof view.invitations)[number]) => (
    <div className="project-access__member" key={invitation.id}>
      <div>
        <strong>
          <bdi>{invitation.recipientEmail ?? 'Single-use link'}</bdi>
        </strong>
        <p>
          {ROLE_NAMES[invitation.role]} ·{' '}
          {invitation.status === 'pending' ? (
            <>Expires {formatDateTime(invitation.expiresAt)}</>
          ) : (
            <>
              <StatusChip>{invitation.status}</StatusChip> · Created{' '}
              {formatDateTime(invitation.createdAt)}
            </>
          )}
        </p>
      </div>
      {invitation.status === 'pending' && (
        <Button
          aria-label="Cancel invitation"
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
          Cancel
        </Button>
      )}
    </div>
  );

  return (
    <PageSection
      id="section-access"
      className={
        embedded ? 'project-access page-section--embedded' : 'project-access'
      }
      title="People and access"
      actions={actions}
    >
      {readOnly && (
        <p role="note" className="project-access__read-only">
          {writeDisabledReason}
        </p>
      )}
      {reviewRequests}
      {configured && (
        <ol
          className="page-section__steps project-access__journey"
          aria-label="Invitation steps"
        >
          <li>
            <LinkGlyph />
            <span>Send privately</span>
          </li>
          <li>
            <PeopleGlyph />
            <span>Guest accepts</span>
          </li>
          <li>
            <ShieldGlyph />
            <span>Browser approval</span>
          </li>
        </ol>
      )}
      {invitationForm()}
      {stationActions && (
        <div className="project-access__approval">{stationActions}</div>
      )}
      {pending.length > 0 && (
        <div>
          <h3 className="page-section__title">Pending invitations</h3>
          {pending.map(invitationRow)}
        </div>
      )}
      <h3>Project members</h3>
      <PersonList
        items={view.members}
        itemKey={(member) => member.principal.id}
        renderItem={memberRow}
        busy={busy}
      />
      {history.length > 0 && (
        <div>
          <DisclosureToggle
            className="project-access__history"
            expanded={historyOpen}
            onToggle={() => setHistoryOpen(!historyOpen)}
          >
            Invitation history · {history.length}
          </DisclosureToggle>
          {historyOpen && history.map(invitationRow)}
        </div>
      )}
      <ConfirmModal
        isOpen={!!confirmation}
        title={confirmation?.title ?? ''}
        message={confirmation?.message ?? ''}
        pending={busy}
        error={error}
        onCancel={() => setConfirmation(undefined)}
        onConfirm={() => {
          if (confirmation) void submit(confirmation.command);
        }}
      />
    </PageSection>
  );
}
