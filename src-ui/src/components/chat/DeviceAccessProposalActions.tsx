import type {
  DeviceAccessProposal,
  DeviceToolFailure,
} from '@kontourai/station-contracts/device-toolchain';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  DeviceToolchainRequestError,
  useDeviceAccessProposal,
  useDeviceToolchainAction,
} from '../../workspace-panes/device/deviceToolchainApi';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { ErrorState, SkeletonBlock } from '../state';
import { WarningNote } from '../state/WarningNote';

const FAILURE: Record<DeviceToolFailure, string> = {
  'package-manager-unavailable':
    'Station could not find a supported Node.js with npm.',
  'install-failed': 'npm did not finish the install.',
  'integrity-mismatch': 'The package did not match its pinned checksum.',
  'entry-missing': 'The installed package is missing its entry point.',
  'publish-failed': 'The verified install could not be moved into place.',
};

/**
 * An approval with the install it started. Access is on whatever the install
 * does; an install state this client does not know reads as plain approval.
 */
function ApprovedProposal({
  scope,
  proposal,
}: {
  scope: ApiRequestScope;
  proposal: DeviceAccessProposal;
}) {
  const retry = useDeviceToolchainAction(scope);
  const install = proposal.install;
  if (install?.state === 'installing')
    return (
      <p role="status">
        Device access approved. Installing agent-device {proposal.version}…
      </p>
    );
  if (install?.state === 'installed')
    return (
      <p>
        Device access approved. agent-device {install.version} is installed.
      </p>
    );
  if (install?.state !== 'failed') return <p>Device access approved</p>;
  const reason = FAILURE[install.reason] ?? 'The install did not finish.';
  const retryCode =
    retry.error instanceof DeviceToolchainRequestError
      ? retry.error.code
      : undefined;
  return (
    <section aria-label="Device access request" className="content-stack">
      <WarningNote
        onRetry={
          install.retryable
            ? () => retry.mutate({ kind: 'update', tool: 'agent-device' })
            : undefined
        }
        retrying={retry.isPending}
      >
        Device access approved, but installing agent-device {proposal.version}{' '}
        failed. {reason}
      </WarningNote>
      <p>Agents can still control devices through the device helper.</p>
      {retry.isError && (
        <ErrorState
          variant="compact"
          title={
            retryCode === 'not-set-up'
              ? 'Agent access is off now. The agent can ask again.'
              : 'Could not start the install again'
          }
        />
      )}
    </section>
  );
}

export default function DeviceAccessProposalActions({
  scope,
  id,
}: {
  scope: ApiRequestScope;
  id: string;
}) {
  const { proposal, decision } = useDeviceAccessProposal(scope, id);
  if (proposal.isPending)
    return <SkeletonBlock label="Loading device access request" count={1} />;
  if (proposal.error?.status === 403)
    return <p>The Station operator can decide this request.</p>;
  if (proposal.error?.status === 404)
    return <p>This device access request is unavailable.</p>;
  if (proposal.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load the device access request"
        action={<Button onClick={() => void proposal.refetch()}>Retry</Button>}
      />
    );
  if (proposal.data.state === 'approved')
    return <ApprovedProposal scope={scope} proposal={proposal.data} />;
  if (proposal.data.state !== 'pending') {
    const labels = {
      declined: 'Device access declined',
      expired: 'Device access request expired',
    };
    return <p>{labels[proposal.data.state]}</p>;
  }
  return (
    <section aria-label="Device access request" className="content-stack">
      <p>
        Allow agent sessions to control simulators and emulators. Approval
        installs agent-device {proposal.data.version} from npm.
      </p>
      {decision.isError && (
        <ErrorState variant="compact" title="Could not save your decision" />
      )}
      <ActionRow
        overflowLabel="More device access actions"
        secondary={
          <Button
            disabled={decision.isPending}
            onClick={() => decision.mutate('decline')}
          >
            Decline
          </Button>
        }
        primary={
          <Button
            variant="primary"
            disabled={decision.isPending}
            onClick={() => decision.mutate('approve')}
          >
            Allow and install
          </Button>
        }
      />
    </section>
  );
}
