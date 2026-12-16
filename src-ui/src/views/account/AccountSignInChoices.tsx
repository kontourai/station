import type { ReactNode } from 'react';

/** A fresh local username cannot satisfy a verified-email invitation.
 * Existing accounts can still have a password or an enrolled passkey. */
export function AccountSignInChoices({
  requiresEmail,
  hasProvider,
  providers,
  children,
}: {
  requiresEmail: boolean;
  hasProvider: boolean;
  providers: ReactNode;
  children: ReactNode;
}) {
  if (!requiresEmail) return children;
  if (!hasProvider)
    return (
      <>
        <p className="account-entry__help">
          No verified account? Ask the sender which account to use.
        </p>
        {children}
      </>
    );
  return (
    <>
      <div className="account-entry__actions">{providers}</div>
      <details className="account-entry__account">
        <summary>Other sign-in methods</summary>
        {children}
      </details>
    </>
  );
}
