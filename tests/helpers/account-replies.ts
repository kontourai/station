/** Checked by runtime-routes-project-guest-admin for a paired browser. */
export const accountConflict = {
  status: 403,
  body: {
    error: { code: 'account_identity_conflict' },
    details: { accountSignOutHelps: true },
  },
} as const;

export const otherPersonsDevice = {
  status: 403,
  body: {
    error: { code: 'account_identity_conflict' },
    details: { connectedForSomeoneElse: true },
  },
} as const;

/** Checked by owner-after-update-startup with an account on the owner's phone. */
export const signedInOwnerDevice = {
  status: 403,
  body: {
    success: false,
    code: 'station_owner_only',
    error:
      "You're signed in to an account on this device. Sign out of it here to use Station as its owner.",
    details: { accountSignOutHelps: true },
  },
} as const;

/** Checked by owner-after-update-startup for a member's device. */
export const ownerOnly = {
  status: 403,
  body: {
    success: false,
    code: 'station_owner_only',
    error: "This is for this Station's owner.",
  },
} as const;
