import { LazyBoundary } from '../../components/LazyBoundary';
import type { WorkScope } from './WorkFollowUpEntry';

const loadWorkMap = () => import('./WorkFollowUpEntry');

export function LazyWorkMap(props: WorkScope) {
  return (
    <LazyBoundary
      load={loadWorkMap}
      componentProps={props}
      surface={{ id: 'work-map', label: 'the work map' }}
      pending={null}
    />
  );
}
