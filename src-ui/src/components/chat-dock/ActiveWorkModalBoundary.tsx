import type { ReactNode } from 'react';

export function ActiveWorkModalBoundary({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="chat-dock__modal-background"
      inert={active ? true : undefined}
      aria-hidden={active ? true : undefined}
    >
      {children}
    </div>
  );
}
