import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { DevicePairingService } from '../device-pairing-service.js';
import { devicePrincipal } from '../paired-device-record.js';

const homes: string[] = [];
const environmentId = '11111111-1111-4111-8111-111111111111';
const approver = { principalId: 'human:local:operator' };
afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});
function setup() {
  const homeDir = mkdtempSync(join(tmpdir(), 'station-person-binding-'));
  homes.push(homeDir);
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  const options = { homeDir, environmentId };
  return {
    service: new DevicePairingService(options),
    options,
    file: join(homeDir, 'security', 'paired-devices.json'),
  };
}
function request(service: DevicePairingService, verified = true) {
  const offer = service.createOffer({
    endpoint: 'https://station.example.test',
  });
  const pending = service.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Collaborator device',
    requesterPosition: 'off-box',
    ...(verified
      ? {
          source: 'tailnet' as const,
          requester: {
            provider: 'tailscale-serve' as const,
            login: 'collaborator@example.test',
          },
        }
      : { source: 'pairing-code' as const }),
  });
  return {
    pending,
    exchange: {
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    },
  };
}

test('a chat is the operator’s when they or a device tied to no person started it', () => {
  const { service } = setup();
  const pair = (verified: boolean) => {
    const { pending, exchange } = request(service, verified);
    service.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      // Only a verified login can be tied to a person.
      verified ? approver : undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const { device } = service.exchange(exchange);
    return { id: device.id, person: devicePrincipal(device as never).id };
  };
  const own = pair(false);
  const collaborator = pair(true);
  expect(service.isOperatorsConversationOwner(approver.principalId)).toBe(true);
  expect(service.isOperatorsConversationOwner(own.person)).toBe(true);
  expect(service.isOperatorsConversationOwner(collaborator.person)).toBe(false);
  expect(service.isOperatorsConversationOwner('human:device:unknown')).toBe(
    false,
  );
  // What a lost phone started is still theirs.
  service.revokeDevice(own.id, 'operator-credential');
  expect(service.isOperatorsConversationOwner(own.person)).toBe(true);
});

test('explicit approval persists two independently revocable devices for one verified person', () => {
  const { service, options } = setup();
  const first = request(service);
  const second = request(service);
  for (const item of [first, second])
    service.confirmRequest(
      item.pending.requestId,
      { kind: 'presented-credential' },
      approver,
      { matchNumber: item.pending.matchNumber, mayDeny: true },
    );
  const a = service.exchange(first.exchange);
  const b = service.exchange(second.exchange);
  expect(a.device.id).not.toBe(b.device.id);
  expect(a.device.principalBinding).toMatchObject({
    provider: 'tailscale-serve',
    subject: 'collaborator@example.test',
    approvedBy: approver.principalId,
  });
  expect(a.device.principalBinding?.approvalId).not.toBe(
    b.device.principalBinding?.approvalId,
  );
  const reopened = new DevicePairingService(options);
  expect(reopened.identifyDevice(a.credential)?.principalBinding).toEqual(
    a.device.principalBinding,
  );
  reopened.revokeDevice(a.device.id, 'operator-credential');
  expect(reopened.identifyDevice(a.credential)).toBeNull();
  expect(reopened.identifyDevice(b.credential)?.principalBinding?.subject).toBe(
    'collaborator@example.test',
  );
  expect(
    new DevicePairingService(options).identifyDevice(a.credential),
  ).toBeNull();
});

test('verified provenance alone does not bind a device and old grants are not silently migrated', () => {
  const { service, options } = setup();
  const item = request(service);
  service.confirmRequest(
    item.pending.requestId,
    {
      kind: 'presented-credential',
    },
    undefined,
    { matchNumber: item.pending.matchNumber, mayDeny: true },
  );
  const result = service.exchange(item.exchange);
  expect(result.device.requester?.login).toBe('collaborator@example.test');
  expect(result.device.principalBinding).toBeUndefined();
  expect(
    new DevicePairingService(options).identifyDevice(result.credential)
      ?.principalBinding,
  ).toBeUndefined();
});

test('explicit account approval persists only the provider-verified candidate', () => {
  const { service, options } = setup();
  const offer = service.createOffer({
    endpoint: 'https://station.example.test',
  });
  const pending = service.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Account collaborator',
    requesterPosition: 'off-box',
    source: 'pairing-code',
    accountCandidate: {
      issuer: 'station-local:environment',
      subject: 'account-123',
      displayName: 'Collaborator',
    },
    accountCandidateSessionId: 'session-123',
  });
  expect(service.accountCandidateForRequest(pending.requestId)).toEqual({
    candidate: pending.accountCandidate,
    sessionId: 'session-123',
  });
  expect(
    service.approvedAccountBindingForRequest(pending.requestId),
  ).toBeUndefined();
  service.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    { ...approver, kind: 'account' },
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  expect(service.approvedAccountBindingForRequest(pending.requestId)).toEqual({
    candidate: pending.accountCandidate,
    sessionId: 'session-123',
  });
  const result = service.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  });
  expect(result.device.principalBinding).toMatchObject({
    kind: 'account',
    issuer: 'station-local:environment',
    subject: 'account-123',
    approvedBy: approver.principalId,
  });
  expect(
    new DevicePairingService(options).identifyDevice(result.credential)
      ?.principalBinding,
  ).toEqual(result.device.principalBinding);
});

test('account approval refuses an unverified or incomplete candidate', () => {
  const { service } = setup();
  const item = request(service, false);
  expect(() =>
    service.confirmRequest(
      item.pending.requestId,
      { kind: 'presented-credential' },
      { ...approver, kind: 'account' },
      { matchNumber: item.pending.matchNumber, mayDeny: true },
    ),
  ).toThrow('invalid_request');
});

test('required account access intent survives request through exchange and refuses broader approval', () => {
  const { service } = setup();
  const candidate = {
    issuer: 'station-local:environment',
    subject: 'account-123',
    displayName: 'Collaborator',
  };
  const access = service.requestAccess({
    endpoint: 'https://station.example.test',
    deviceName: 'Guest browser',
    requesterPosition: 'off-box',
    source: 'pairing-code',
    requireAccountBinding: true,
    accountCandidate: candidate,
    accountCandidateSessionId: 'session-123',
  });
  expect(access).toMatchObject({
    requireAccountBinding: true,
    accountCandidate: candidate,
  });
  expect(service.listRequests()[0]).toMatchObject({
    requireAccountBinding: true,
    accountCandidate: candidate,
  });
  expect(() =>
    service.confirmRequest(
      access.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: access.matchNumber, mayDeny: true },
    ),
  ).toThrow('invalid_request');
  expect(() =>
    service.confirmRequest(
      access.requestId,
      { kind: 'presented-credential' },
      approver,
      { matchNumber: access.matchNumber, mayDeny: true },
    ),
  ).toThrow('invalid_request');
  service.confirmRequest(
    access.requestId,
    { kind: 'presented-credential' },
    { ...approver, kind: 'account' },
    { matchNumber: access.matchNumber, mayDeny: true },
  );
  const exchanged = service.exchange({
    offerId: access.offerId,
    proof: access.proof,
    requestId: access.requestId,
  });
  expect(exchanged.device.principalBinding).toMatchObject({
    kind: 'account',
    issuer: candidate.issuer,
    subject: candidate.subject,
  });
});

test('unverified requests and non-credential approval cannot acquire person identity', () => {
  const { service } = setup();
  const unknown = request(service, false);
  const verified = request(service);
  expect(() =>
    service.confirmRequest(
      unknown.pending.requestId,
      { kind: 'presented-credential' },
      approver,
      { matchNumber: unknown.pending.matchNumber, mayDeny: true },
    ),
  ).toThrow('invalid_request');
  expect(() =>
    service.confirmRequest(
      verified.pending.requestId,
      { kind: 'ui-bootstrap' },
      approver,
      { matchNumber: verified.pending.matchNumber, mayDeny: true },
    ),
  ).toThrow('approval_requires_operator');
  expect(() => service.exchange(unknown.exchange)).toThrow(
    'request_not_confirmed',
  );
  expect(() => service.exchange(verified.exchange)).toThrow(
    'request_not_confirmed',
  );
});

test('public binding projections cannot mutate authoritative identity', () => {
  const { service } = setup();
  const item = request(service);
  service.confirmRequest(
    item.pending.requestId,
    { kind: 'presented-credential' },
    approver,
    { matchNumber: item.pending.matchNumber, mayDeny: true },
  );
  const result = service.exchange(item.exchange);
  Object.assign(result.device.principalBinding!, {
    subject: 'attacker@example.test',
  });
  const listed = service.listDevices()[0]!;
  Object.assign(listed.principalBinding!, { subject: 'another@example.test' });
  Object.assign(listed.requester!, { login: 'changed@example.test' });
  expect(service.identifyDevice(result.credential)?.requester?.login).toBe(
    'collaborator@example.test',
  );
  expect(
    service.identifyDevice(result.credential)?.principalBinding?.subject,
  ).toBe('collaborator@example.test');
});

test('a persistence failure exposes neither a credential nor a partially stored binding and permits exact retry', () => {
  const { service, file, options } = setup();
  const first = request(service);
  service.confirmRequest(
    first.pending.requestId,
    {
      kind: 'presented-credential',
    },
    undefined,
    { matchNumber: first.pending.matchNumber, mayDeny: true },
  );
  const active = service.exchange(first.exchange);
  const next = request(service);
  service.confirmRequest(
    next.pending.requestId,
    { kind: 'presented-credential' },
    approver,
    { matchNumber: next.pending.matchNumber, mayDeny: true },
  );
  renameSync(file, `${file}.retained`);
  mkdirSync(file);
  expect(() => service.exchange(next.exchange)).toThrow();
  expect(service.listDevices()).toHaveLength(1);
  expect(service.identifyDevice(active.credential)).not.toBeNull();
  rmSync(file, { recursive: true });
  renameSync(`${file}.retained`, file);
  const result = service.exchange(next.exchange);
  expect(
    new DevicePairingService(options).identifyDevice(result.credential)
      ?.principalBinding,
  ).toEqual(result.device.principalBinding);
  expect(() => service.exchange(next.exchange)).toThrow();
});

test('a binding that no longer matches its verified requester fails closed on reopen', () => {
  const { service, file, options } = setup();
  const item = request(service);
  service.confirmRequest(
    item.pending.requestId,
    { kind: 'presented-credential' },
    approver,
    { matchNumber: item.pending.matchNumber, mayDeny: true },
  );
  service.exchange(item.exchange);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.devices[0].principalBinding.subject = 'attacker@example.test';
  writeFileSync(file, JSON.stringify(data));
  expect(() => new DevicePairingService(options)).toThrow();
});
