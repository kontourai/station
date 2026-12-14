import { useEffect, useSyncExternalStore } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { schedulerJobDialogStore } from '../../contexts/scheduler-job-dialog-store';
import { LazyBoundary } from '../LazyBoundary';

const loadJobDialog = () => import('./SchedulerJobDialog');

export function SchedulerJobDialogHost() {
  const request = useSyncExternalStore(
    schedulerJobDialogStore.subscribe,
    schedulerJobDialogStore.getSnapshot,
  );
  const authority = useHostRequestAuthorityScope();
  const current =
    request?.authority.isCurrent() &&
    authority?.authorityKey === request.authority.authorityKey &&
    authority.apiBase === request.authority.apiBase;
  useEffect(() => {
    if (request && !current) schedulerJobDialogStore.close(request);
  }, [current, request]);
  return request && current ? (
    <LazyBoundary
      key={request.epoch}
      load={loadJobDialog}
      surface={{ id: 'automation-form', label: 'automation form' }}
      pending={null}
      shareAcrossMounts
      componentProps={{ request }}
    />
  ) : null;
}
