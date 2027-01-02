/** @vitest-environment jsdom */
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  clearAccountEntryContinuation,
  INVITATION_STATE_KEY,
  readAccountEntryContinuation,
  rememberSharedWork,
  saveSignInDestination,
} from '../account-entry-continuation';

afterEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('account entry continuation', () => {
  test('an older completion cannot clear a newer invitation', () => {
    sessionStorage.setItem(
      INVITATION_STATE_KEY,
      JSON.stringify({ token: 'b'.repeat(43), until: Date.now() + 3600_000 }),
    );
    clearAccountEntryContinuation('a'.repeat(43));
    expect(
      JSON.parse(sessionStorage.getItem(INVITATION_STATE_KEY)!),
    ).toMatchObject({ token: 'b'.repeat(43) });
    clearAccountEntryContinuation('b'.repeat(43));
    expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
  });
  test('removes the invitation from the visible URL and retains a bounded tab continuation', () => {
    const token = 'a'.repeat(43);
    window.history.replaceState(null, '', `/account/join#invitation=${token}`);
    expect(readAccountEntryContinuation()).toEqual({
      invitation: token,
      resetToken: undefined,
    });
    expect(window.location.hash).toBe('');
    const stored = JSON.parse(
      sessionStorage.getItem(INVITATION_STATE_KEY) ?? 'null',
    );
    expect(stored.token).toBe(token);
    expect(stored.until).toBeGreaterThan(Date.now());
    expect(stored.until).toBeLessThanOrEqual(Date.now() + 3600_000);
    // A provider redirect back to the account page keeps the invitation, not a login credential.
    window.history.replaceState(null, '', '/account');
    expect(readAccountEntryContinuation().invitation).toBe(token);
  });

  test('a member link replaces a pending invitation and keeps the exact publication on reload', () => {
    window.history.replaceState(
      null,
      '',
      `/account/join#invitation=${'j'.repeat(43)}&share=old`,
    );
    expect(readAccountEntryContinuation().invitationShareId).toBe('old');
    window.history.replaceState(
      null,
      '',
      '/account#project=project%2Fone&share=second',
    );
    const selected = readAccountEntryContinuation();
    expect(selected.destination).toEqual({
      projectId: 'project/one',
      shareId: 'second',
    });
    expect(selected.invitation).toBeUndefined();
    expect(selected.invitationShareId).toBeUndefined();
    expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
    expect(readAccountEntryContinuation()).toEqual(selected);
  });

  test('round-trips a discussion only on the exact member publication', () => {
    const destination = {
      projectId: 'p/a',
      shareId: 's',
      discussion: 'd'.repeat(64),
    };
    rememberSharedWork(destination);
    expect(readAccountEntryContinuation().destination).toEqual(destination);
    rememberSharedWork({ projectId: 'p/a', shareId: 'other' });
    expect(window.location.hash).toBe('#project=p%2Fa&share=other');
  });

  test.each([
    `discussion=${'d'.repeat(64)}`,
    `project=p&discussion=${'d'.repeat(64)}`,
    'project=p&share=s&discussion=bad',
    `project=p&share=s&discussion=${'D'.repeat(64)}`,
    'project=p&share=s&discussion=' +
      'd'.repeat(64) +
      '&discussion=' +
      'd'.repeat(64),
    'project=p&share=s&discussion=' +
      'd'.repeat(64) +
      '&invitation=' +
      'i'.repeat(43),
    `project=p&share=s&discussion=${'d'.repeat(64)}&token=secret`,
    `project=p&share=s&discussion=${'d'.repeat(64)}&accepted=${'a'.repeat(64)}`,
  ])(
    'rejects an ambiguous discussion and clears old invitation state (%s)',
    (fragment) => {
      sessionStorage.setItem(
        INVITATION_STATE_KEY,
        JSON.stringify({ token: 'i'.repeat(43), until: Date.now() + 60_000 }),
      );
      window.history.replaceState(null, '', `/account#${fragment}`);
      const flow = readAccountEntryContinuation();
      expect(flow.invalidDiscussion).toBe(true);
      expect(flow.destination).toBeUndefined();
      expect(flow.invitation).toBeUndefined();
      expect(window.location.hash).toBe('');
      expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
    },
  );

  test('returns to the exact accepted publication without a query or invitation token', () => {
    const destination = {
      projectId: 'project/one',
      shareId: 'second',
      accepted: 'a'.repeat(64),
    };
    rememberSharedWork(destination);
    expect(window.location.search).toBe('');
    expect(readAccountEntryContinuation().destination).toEqual(destination);
    expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
    rememberSharedWork({ projectId: 'project/one', shareId: 'third' });
    expect(window.location.hash).not.toContain('accepted');
  });
  test.each([
    'accepted=orphan',
    `project=one&accepted=${'a'.repeat(64)}`,
    'project=one&share=a&accepted=invalid',
    `project=one&share=a&accepted=${'a'.repeat(64)}&accepted=${'b'.repeat(64)}`,
    'share=orphan',
    'project=one&project=two',
    'project=one&share=',
    'project=one&share=a&share=b',
  ])(
    'ambiguous member links never select a previous invitation or a different publication (%s)',
    (fragment) => {
      sessionStorage.setItem(
        INVITATION_STATE_KEY,
        JSON.stringify({ token: 'a'.repeat(43), until: Date.now() + 3600_000 }),
      );
      window.history.replaceState(null, '', `/account#${fragment}`);
      const flow = readAccountEntryContinuation();
      expect(flow.invitation).toBeUndefined();
      expect(flow.destination).toBeUndefined();
      expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
    },
  );

  test('a malformed new invitation cannot select the previous invitation', () => {
    sessionStorage.setItem(
      INVITATION_STATE_KEY,
      JSON.stringify({ token: 'a'.repeat(43), until: Date.now() + 3600_000 }),
    );
    window.history.replaceState(null, '', '/account/join#invitation=invalid');
    expect(readAccountEntryContinuation().invitation).toBeUndefined();
    expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
  });

  test('expired continuation is removed, and reset proof remains only in page memory', () => {
    sessionStorage.setItem(
      INVITATION_STATE_KEY,
      JSON.stringify({ token: 'a'.repeat(43), until: Date.now() - 1 }),
    );
    window.history.replaceState(
      null,
      '',
      '/account/reset#token=reset-proof-1234567890',
    );
    expect(readAccountEntryContinuation()).toEqual({
      invitation: undefined,
      resetToken: 'reset-proof-1234567890',
    });
    expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
    expect(window.location.hash).toBe('');
    expect(readAccountEntryContinuation().resetToken).toBeUndefined();
  });

  test('denied browser storage does not lose the invitation in the current page', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });
    window.history.replaceState(
      null,
      '',
      `/account/join#invitation=${'b'.repeat(43)}`,
    );
    expect(readAccountEntryContinuation().invitation).toBe('b'.repeat(43));
    expect(window.location.hash).toBe('');
  });
});

test('reports a callback failure without reflecting provider text or losing the pending invitation', () => {
  const token = 'z'.repeat(43);
  sessionStorage.setItem(
    INVITATION_STATE_KEY,
    JSON.stringify({ token, until: Date.now() + 3600_000 }),
  );
  window.history.replaceState(
    null,
    '',
    '/account?error=access_denied&error_description=untrusted-text',
  );
  expect(readAccountEntryContinuation()).toMatchObject({
    invitation: token,
    authenticationError: true,
  });
  expect(window.location.search).toBe('');
  expect(readAccountEntryContinuation()).not.toHaveProperty(
    'authenticationError',
  );
});

describe('external sign-in returns', () => {
  const marker = '05086c7c-eca0-433c-b941-939320ba9217';
  const callback = `/account?signInReturn=${marker}`;
  const task = { projectId: 'p/a', shareId: 's&b', discussion: 'e'.repeat(64) };
  const open = (url: string) => {
    window.history.replaceState(null, '', url);
    return readAccountEntryContinuation();
  };

  test.each(['', '&error=access_denied&error_description=private'])(
    'restores the exact discussion for success or retry and consumes the marker (%s)',
    (suffix) => {
      saveSignInDestination(marker, task);
      const flow = open(callback + suffix);
      expect(flow.destination).toEqual(task);
      expect(Boolean(flow.authenticationError)).toBe(Boolean(suffix));
      expect(window.location.search).toBe('');
      expect(window.location.hash).toBe(
        `#project=p%2Fa&share=s%26b&discussion=${task.discussion}`,
      );
      expect(readAccountEntryContinuation().destination).toEqual(task);
      expect(open(callback).destination).toBeUndefined();
    },
  );

  test.each([
    '/account',
    `${callback}0`,
    `${callback}&signInReturn=${marker}`,
    `/account/reset?signInReturn=${marker}#token=reset-proof-1234567890`,
    `${callback}#project=second&share=other`,
    `/account/join#invitation=${'a'.repeat(43)}`,
  ])('a different visit or new link cancels the return (%s)', (url) => {
    saveSignInDestination(marker, task);
    const flow = open(url);
    expect(flow.destination?.projectId).toBe(
      url.includes('second') ? 'second' : undefined,
    );
    if (url.includes('invitation='))
      expect(flow.invitation).toBe('a'.repeat(43));
    if (url.includes('token='))
      expect(flow.resetToken).toBe('reset-proof-1234567890');
    const old = open(callback);
    expect(old.destination).toBeUndefined();
    expect(old.invitation).toBeUndefined();
  });

  test('restores only Station account links and refuses outside addresses', () => {
    for (const path of [
      'https://other.example.test/account#project=p&share=s',
      '//other.example.test/account#project=p&share=s',
      '/account#project=p&share=s&redirect=https://other.example.test',
      '/settings#project=p&share=s',
    ]) {
      sessionStorage.setItem(
        'station-sign-in-destination',
        JSON.stringify({ marker, path, started: Date.now() }),
      );
      expect(open(callback).destination).toBeUndefined();
      expect(
        window.location.pathname +
          window.location.search +
          window.location.hash,
      ).toBe('/account');
    }
  });

  test('abandoning ordinary sign-in and reopening the account page needs no link', () => {
    saveSignInDestination(marker);
    const flow = open('/account');
    expect(flow.lostSignInLink).toBeUndefined();
    expect(flow.destination).toBeUndefined();
    expect(sessionStorage.getItem('station-sign-in-destination')).toBeNull();
  });

  test('a missing marker asks to reopen the link only when a member return was pending', () => {
    saveSignInDestination(marker, task);
    expect(open('/account').lostSignInLink).toBe(true);
    expect(open('/account').lostSignInLink).toBeUndefined();
    saveSignInDestination(marker);
    expect(open(callback).lostSignInLink).toBeUndefined();
    saveSignInDestination(marker, task);
    expect(open('/account#project=another').lostSignInLink).toBeUndefined();
  });

  test('drops stale and malformed returns, and keeps login usable without storage', () => {
    saveSignInDestination(marker, task);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    const expired = open(callback);
    expect(expired.destination).toBeUndefined();
    expect(expired.lostSignInLink).toBe(true);
    saveSignInDestination(marker, { ...task, discussion: 'bad' });
    expect(open(callback).destination).toBeUndefined();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });
    saveSignInDestination(marker, task);
    expect(open(callback).destination).toBeUndefined();
    expect(window.location.search).toBe('');
  });
});
