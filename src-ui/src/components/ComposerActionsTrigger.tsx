import { type ReactNode, type RefObject, useState } from 'react';

export function ComposerActionsTrigger({
  triggerRef,
  disabled,
  disabledReason,
  className = '',
  children,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (open && disabled) setOpen(false);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`composer-actions-menu__trigger ${className}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Composer actions"
        title="Composer actions"
        disabled={disabled}
        aria-describedby={disabled ? disabledReason : undefined}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">+</span>
      </button>
      {open && children(() => setOpen(false))}
    </>
  );
}
