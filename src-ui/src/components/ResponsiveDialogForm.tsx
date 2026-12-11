import type { ComponentPropsWithRef } from 'react';
import { consumeEscape } from './ResponsiveDialogSurface';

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
        if (onCancel && consumeEscape(event)) onCancel();
      }}
    />
  );
}
