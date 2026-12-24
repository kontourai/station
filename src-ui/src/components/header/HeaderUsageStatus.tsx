import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { LazyBoundary } from '../LazyBoundary';

const loadUsageStatus = () => import('./UsageStatusCapsule');

export function HeaderUsageStatus(props: {
  warningId?: string;
  onNavigate?: () => void;
}) {
  const { observation } = useAuthorityPersistence();
  // Graduated with the usage status capsule: it shows only with something to
  // say, after its reads, so it loads after the first view.
  return observation ? (
    <AfterFirstView>
      <ObservedUsageStatus {...props} />
    </AfterFirstView>
  ) : null;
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
