import type { ComponentProps } from 'react';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import type { ChildWorkInstructionPanel } from './ChildWorkInstructionPanel';

const loadInstructions = () =>
  import('./ChildWorkInstructionPanel').then((module) => ({
    default: module.ChildWorkInstructionPanel,
  }));

/** Only an expanded subagent card or an open child chat needs instruction history. */
export function LazyChildWorkInstructionPanel(
  props: ComponentProps<typeof ChildWorkInstructionPanel>,
) {
  return (
    <LazyBoundary
      load={loadInstructions}
      componentProps={props}
      shareAcrossMounts
      pending={<SkeletonBlock count={1} label="Loading instructions" />}
      surface={{ id: 'child-instructions', label: 'subagent instructions' }}
    />
  );
}
