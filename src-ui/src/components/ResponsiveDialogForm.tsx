import type { ComponentPropsWithRef } from 'react';
import { dismissOnEscape } from '../hooks/useMenuFocus';

/** An alert dialog in a pane whose content, including the form, stays in place. */
export function ResponsiveDialogForm({
  onCancel,
  ...props
}: Omit<ComponentPropsWithRef<'form'>, 'role' | 'onKeyDown'> & {
  onCancel?: () => void;
}) {
  return (
    <form
      {...props}
      role="alertdialog"
      onKeyDown={(event) => {
        if (onCancel) dismissOnEscape(event, onCancel);
      }}
    />
  );
}
