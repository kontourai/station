import { useCredentialRecoveryQuery } from '@kontourai/station-sdk';
import { InlineLink } from '../../components/InlineLink';
import { PageSection } from '../../components/PageSection';
import './EngineAccountsRunOut.css';

/**
 * What happens when the account in use runs out: Station asks, or switches to
 * another. The control itself lives on the subscription's page, so there is one
 * place to change it; this says where it stands. Only an engine that can switch
 * accounts shows it.
 */
export function EngineAccountsRunOut({
  connectionId,
}: {
  connectionId: string;
}) {
  const recovery = useCredentialRecoveryQuery(connectionId);
  if (
    recovery.isError ||
    recovery.data?.application?.capability !== 'restart_resume'
  )
    return null;
  const automatic = recovery.data.policy?.automatic === true;
  return (
    <PageSection title="When an account runs out" headingAs="h2">
      <p className="engine-runs-out">
        {automatic
          ? 'Switch to another account · switching is on'
          : 'Ask me · switching is off'}{' '}
        <InlineLink
          to={`/customize/providers/signed-in/${encodeURIComponent(connectionId)}`}
        >
          Change
        </InlineLink>
      </p>
    </PageSection>
  );
}
