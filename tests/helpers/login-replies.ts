export function loginReview(id = 'abc', expiresAt = Date.now() + 60_000) {
  return {
    status: 202,
    body: {
      status: 'step_up_required',
      transaction: {
        id,
        reviewUrl: `https://station.example.test:8443/consent/${id}`,
        expiresAt,
      },
    },
  };
}

export const loginApproved = (login: string, decision: 'mine' | 'keep') => ({
  status: 200,
  body: { status: 'approved', effect: { login, decision } },
});

export const loginDenied = { status: 200, body: { status: 'denied' } };
