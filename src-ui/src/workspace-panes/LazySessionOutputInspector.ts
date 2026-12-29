import { createElement } from 'react';
import { inItsPlace, latePart } from '../components/LazyBoundary';
import { SkeletonBlock } from '../components/state';

export const LazySessionOutputInspector = latePart(
  () =>
    import('./SessionOutputInspector').then(({ SessionOutputInspector }) => ({
      default: SessionOutputInspector,
    })),
  inItsPlace(
    'the output',
    createElement(SkeletonBlock, { count: 2, label: 'Loading output' }),
  ),
);
