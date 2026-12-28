import { lazy } from 'react';

export const LazySessionOutputInspector = lazy(() =>
  import('./SessionOutputInspector').then(({ SessionOutputInspector }) => ({
    default: SessionOutputInspector,
  })),
);
