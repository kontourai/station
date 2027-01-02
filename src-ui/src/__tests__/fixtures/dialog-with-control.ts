import { screen, waitFor, within } from '@testing-library/react';

/** The loading dialog can have the same name. Query its replacement on each attempt. */
export function findDialogWithControl(
  name: string,
  role: string,
  controlName: string | RegExp,
) {
  return waitFor(() => {
    const dialog = screen.getByRole('dialog', { name });
    const control = within(dialog).getByRole(role, { name: controlName });
    return { dialog, control };
  });
}
