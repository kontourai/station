import { inItsPlace, latePart } from '../components/LazyBoundary';

export const LazySessionOutputInspector = latePart(
  () =>
    import('./SessionOutputInspector').then(({ SessionOutputInspector }) => ({
      default: SessionOutputInspector,
    })),
  { ...inItsPlace('the output'), pending: ({ pending }) => pending },
);
