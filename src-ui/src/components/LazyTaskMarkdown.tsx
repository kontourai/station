import { lazy, type ReactNode, Suspense } from 'react';

const TaskMarkdown = lazy(() => import('./TaskMarkdown'));

export function LazyTaskMarkdown({
  children,
  loadingProjection,
}: {
  children: string;
  loadingProjection?: ReactNode;
}) {
  return (
    <Suspense fallback={loadingProjection ?? <div>{children}</div>}>
      <TaskMarkdown>{children}</TaskMarkdown>
    </Suspense>
  );
}
