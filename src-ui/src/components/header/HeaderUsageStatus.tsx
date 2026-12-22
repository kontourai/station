import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { LazyBoundary } from '../LazyBoundary';

const loadUsageStatus = () =>
  import('./UsageStatusCapsule').then(({ HeaderAllowanceStatus }) => ({
    default: HeaderAllowanceStatus,
  }));

export function HeaderUsageStatus(props: {
  warningId?: string;
  onNavigate?: () => void;
}) {
  const { observation } = useAuthorityPersistence();
  return observation ? <ObservedUsageStatus {...props} /> : null;
}

function ObservedUsageStatus(props: {
  warningId?: string;
  onNavigate?: () => void;
}) {
  const scope = useHostRequestAuthorityScope();
  if (!scope?.isCurrent()) return null;
  return (
    <LazyBoundary
      key={scope.authorityKey}
      load={loadUsageStatus}
      componentProps={{ scope, ...props }}
      pending={null}
    />
  );
}
