export function pairingLoginRefusal(code?: string): string | undefined {
  switch (code) {
    case 'owner_login_unconfirmed':
      return 'Station doesn’t know yet whether this device is yours. Answer that under Needs you on Station’s computer, then try again.';
    case 'login_answer_required':
      return 'Choose whose device this is. Reload this page, or approve it on the computer Station runs on.';
    case 'login_is_owners':
      return 'This sign-in is already yours. Reload to approve the device as yours.';
    case 'login_is_anothers':
      return 'This sign-in belongs to someone else. Reload to approve their device, or change the answer in Manage Station › Devices with access.';
    case 'login_save_failed':
      return 'Station couldn’t save your answer. The request is still waiting. Try again.';
  }
}

/**
 * Shown before "Somebody else’s" for the sign-in of Station’s own computer,
 * on the page and at the terminal (`station environment people not-mine`).
 */
export const ownLoginWarning = (login: string) =>
  `${login} is the sign-in of Station’s computer. Your own phones under it stop working until you change this answer on that computer.`;

export const pairingLoginCopy = {
  answerInApp: 'Approve this request in the Station app on Station’s computer.',
  answerElsewhere:
    'Only the Station owner can answer this: on Station’s computer, or on a phone of theirs with full access.',
};
