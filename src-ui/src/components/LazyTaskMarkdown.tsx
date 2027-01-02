import type { ReactNode } from 'react';
import { LazyBoundary } from './LazyBoundary';

const loadTaskMarkdown = () => import('./TaskMarkdown');

export function LazyTaskMarkdown({
  children,
  loadingProjection,
}: {
  children: string;
  loadingProjection?: ReactNode;
}) {
  // The words are readable before, and without, the code that formats them.
  const plain = loadingProjection ?? <div>{children}</div>;
  return (
    <LazyBoundary
      load={loadTaskMarkdown}
      componentProps={{ children }}
      pending={plain}
      unavailable={() => plain}
      shareAcrossMounts
    />
  );
}
