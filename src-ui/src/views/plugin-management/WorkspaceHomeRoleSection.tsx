import {
  useRevokeWorkspaceHomeRoleMutation,
  useWorkspaceHomeRoleCandidatesQuery,
  useWorkspaceHomeRoleQuery,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { useWorkspaceHomeRoleGrantRequest } from './useWorkspaceHomeRoleGrantRequest';

/**
 * The Home role's production grant surface (archive#3122), following
 * `PermissionManager.requestTrustedApproval`'s isolated-review-page flow:
 * this button only OPENS a request — the consent itself happens on a
 * server-rendered page (which names the pane, the plugin, its version, and
 * the full Home projection, field by field), and only a user-activated
 * navigation from that page can decide it. Same-origin code, this component
 * included, cannot approve anything.
 */
export function WorkspaceHomeRoleSection({
  pluginName,
}: {
  pluginName: string;
}) {
  const status = useWorkspaceHomeRoleQuery();
  const candidates = useWorkspaceHomeRoleCandidatesQuery();
  const revoke = useRevokeWorkspaceHomeRoleMutation();
  const { requestGrant, pendingPaneId, error } =
    useWorkspaceHomeRoleGrantRequest(pluginName);

  const pluginCandidates = (candidates.data ?? []).filter(
    (candidate) => candidate.pluginName === pluginName,
  );

  if (pluginCandidates.length === 0 && status.data?.state !== 'granted') {
    return null;
  }

  const granted = status.data?.state === 'granted' ? status.data.grant : null;
  const grantedHere =
    granted !== null && granted.descriptor.provenance.pluginId === pluginName;

  if (pluginCandidates.length === 0 && !grantedHere) {
    return null;
  }

  return (
    <div className="detail-panel__section">
      <div className="plugins__settings-header">Home role</div>
      <div className="plugins__home-role">
        {pluginCandidates.map((candidate) => {
          const holdsRole =
            grantedHere && granted.descriptor.id === candidate.paneId;
          return (
            <div key={candidate.paneId} className="plugins__home-role-row">
              <span className="plugins__home-role-name">
                {candidate.name}
                {candidate.version ? (
                  <span className="plugins__home-role-version">
                    {' '}
                    v{candidate.version}
                  </span>
                ) : null}
              </span>
              {holdsRole ? (
                <Button
                  size="sm"
                  onClick={() => revoke.mutate()}
                  pending={revoke.isPending}
                >
                  Use built-in Home
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => requestGrant(candidate.paneId)}
                  disabled={pendingPaneId !== null}
                  pending={pendingPaneId === candidate.paneId}
                  pendingLabel="Waiting for review…"
                >
                  Use as Home…
                </Button>
              )}
            </div>
          );
        })}
        {grantedHere &&
          !pluginCandidates.some(
            (candidate) => candidate.paneId === granted.descriptor.id,
          ) && (
            <div className="plugins__home-role-row">
              <span className="plugins__home-role-name">
                “{granted.descriptor.name}” currently holds the Home role.
              </span>
              <Button
                size="sm"
                onClick={() => revoke.mutate()}
                pending={revoke.isPending}
              >
                Use built-in Home
              </Button>
            </div>
          )}
        {error && <div className="plugins__home-role-error">{error}</div>}
        <p className="plugins__home-role-hint">
          Granting opens a separate review page that lists everything Home shows
          before anything changes. The built-in Home always remains available.
        </p>
      </div>
    </div>
  );
}
