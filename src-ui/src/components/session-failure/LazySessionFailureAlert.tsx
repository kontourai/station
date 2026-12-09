import type { ComponentProps } from 'react';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import type { SessionFailureAlert } from './SessionFailureAlert';

const loadFailure = () =>
  import('./SessionFailureAlert').then(({ SessionFailureAlert }) => ({
    default: SessionFailureAlert,
  }));

export function LazySessionFailureAlert(
  props: ComponentProps<typeof SessionFailureAlert>,
) {
  if (!props.failureText && !props.failureCode) return null;
  return (
    <LazyBoundary
      load={loadFailure}
      componentProps={props}
      shareAcrossMounts
      surface={{ id: 'session-failure', label: 'the session failure' }}
      pending={<SkeletonBlock count={1} label="Loading session failure" />}
    />
  );
}
