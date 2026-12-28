export const operatorRequired = {
  status: 403,
  body: {
    error: { code: 'operator_credential_required' },
    message:
      'Group and token changes require the host operator credential or an operator passkey session with step-up.',
  },
} as const;

export const insufficientScope = {
  status: 403,
  body: { error: { code: 'insufficient_scope' } },
} as const;
