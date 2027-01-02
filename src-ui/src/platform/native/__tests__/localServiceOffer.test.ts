import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  connectLocalService,
  readLocalServiceOffer,
} from '../localServiceOffer';
import { invokeTauri } from '../tauriInvoke';

vi.mock('../tauriInvoke', () => ({ invokeTauri: vi.fn() }));

describe('the running-Station offer adapter', () => {
  beforeEach(() => {
    vi.mocked(invokeTauri).mockReset();
  });

  test('accepts only the three states the shell sends', async () => {
    const answers: unknown[] = [
      { state: 'available' },
      { state: 'connected', profileName: 'this-computer' },
      { state: 'unavailable', reason: 'unverified-service' },
      { state: 'connected' },
      { state: 'adopted' },
      'available',
    ];
    const read: unknown[] = [];
    for (const answer of answers) {
      vi.mocked(invokeTauri).mockResolvedValueOnce(answer);
      read.push(await readLocalServiceOffer());
    }
    expect(read).toEqual([
      { state: 'available' },
      { state: 'connected', profileName: 'this-computer' },
      { state: 'unavailable', reason: 'unverified-service' },
      null,
      null,
      null,
    ]);
    expect(invokeTauri).toHaveBeenCalledWith('station_local_service_offer');
  });

  test('an older shell without the command offers nothing', async () => {
    vi.mocked(invokeTauri).mockRejectedValueOnce(
      'Command station_local_service_offer not found',
    );
    expect(await readLocalServiceOffer()).toBeNull();
  });

  const folder = '/Users/ada/.station/instances/nightly';
  test.each([
    {
      reason: 'home-unsafe',
      subject: { folder, services: ['nightly'] },
      says: `Other accounts can open or change private files in ${folder}. Limit it to your account, then try again.`,
    },
    {
      reason: 'ambiguous-service',
      subject: { folder, services: ['nightly', 'work'] },
      says: `More than one Station is using the same folder: nightly, work. Check “station service status --instance=<name> --base=${folder}” before stopping one. This stops anything running on that Station.`,
    },
    {
      reason: 'unverified-service',
      subject: { folder, services: ['default'], byHand: true },
      says: `Station couldn’t confirm the Station on this computer. If its last update failed, open the full Station app and choose which data to use. Otherwise, run “station stop --instance=default --base=${folder}”, then “station start --instance=default --base=${folder}”. This stops anything running on that Station.`,
    },
    {
      reason: 'identity-mismatch',
      subject: { folder, address: '127.0.0.1:52811', services: ['nightly'] },
      says: `Another program is using 127.0.0.1:52811. If its last update failed, open the full Station app and choose which data to use. Otherwise, to get a free one, run “station service stop --instance=nightly --base=${folder}”, then “station service start --instance=nightly --base=${folder}”. This stops anything running on that Station.`,
    },
    {
      reason: 'no-service',
      subject: { folder: 'C:\\Users\\Ada L\\.station', services: ['nightly'] },
      says: 'The Station on this computer stopped. If its last update failed, open the full Station app and choose which data to use. Otherwise, run “station service start --instance=nightly --base="C:\\Users\\Ada L\\.station"” in a terminal, then try again.',
    },
    {
      reason: 'no-service',
      subject: { folder: '/srv/a;b&c', services: ['work'] },
      says: 'The Station on this computer stopped. If its last update failed, open the full Station app and choose which data to use. Otherwise, run “station service start --instance=work --base="/srv/a;b&c"” in a terminal, then try again.',
    },
    {
      // Neither a name nor a folder a shell would act on reaches a command.
      reason: 'unverified-service',
      subject: { folder: '/tmp/$(touch x)', services: ['x; rm -rf ~'] },
      says: 'Station couldn’t confirm the Station on this computer. If its last update failed, open the full Station app and choose which data to use. Otherwise, run “station service stop”, then “station service start”. This stops anything running on that Station.',
    },
    {
      // A Station in another folder: the browser way names it with --home.
      reason: 'unreachable',
      subject: { folder, services: ['nightly'] },
      says: `The Station on this computer isn’t accepting the app yet. Run “station open --home=${folder}” in a terminal to use it in a browser, or turn on Settings → Host options → Private connection there for this app.`,
    },
    {
      // The usual folder: no folder reaches the command.
      reason: 'preview-disabled',
      subject: undefined,
      says: 'The Station on this computer has app connections off. Run “station open” in a terminal to use it in a browser, or turn on Settings → Host options → Private connection there for this app.',
    },
    {
      // An older shell names nothing.
      reason: 'ambiguous-service',
      subject: undefined,
      says: 'More than one Station is using the same folder. Check “station service status --instance=<name>” before stopping one. This stops anything running on that Station.',
    },
  ])(
    'a $reason refusal names what the shell knows',
    async ({ reason, subject, says }) => {
      vi.mocked(invokeTauri)
        .mockRejectedValueOnce({
          code: 'local_service_unavailable',
          message: `local-service:${reason}`,
        })
        .mockResolvedValueOnce({ state: 'unavailable', reason, subject });
      await expect(connectLocalService()).rejects.toBe(says);
    },
  );

  test.each(['registry-unavailable', 'home-unsafe', 'enrollment-refused'])(
    'a %s refusal does not send people to a command that cannot answer it',
    async (reason) => {
      vi.mocked(invokeTauri)
        .mockRejectedValueOnce({
          code: 'local_service_unavailable',
          message: `local-service:${reason}`,
        })
        .mockResolvedValue({ state: 'unavailable', reason });
      const message = await connectLocalService().catch(String);
      expect(message).not.toMatch(/station (doctor|service)/);
    },
  );

  test('connecting returns the saved Station and turns each refusal into a readable state', async () => {
    vi.mocked(invokeTauri).mockResolvedValueOnce('this-computer');
    expect(await connectLocalService()).toBe('this-computer');
    expect(invokeTauri).toHaveBeenLastCalledWith(
      'station_local_service_connect',
    );

    vi.mocked(invokeTauri).mockRejectedValueOnce({
      code: 'local_service_unavailable',
      message: 'local-service:identity-mismatch',
    });
    // The shell no longer sees the same problem, so nothing is named.
    vi.mocked(invokeTauri).mockResolvedValueOnce({ state: 'available' });
    await expect(connectLocalService()).rejects.toBe(
      'Another program is using this Station’s address. If its last update failed, open the full Station app and choose which data to use. Otherwise, to get a free one, run “station service stop”, then “station service start”. This stops anything running on that Station.',
    );
    // An unknown or uncoded refusal never echoes native text.
    vi.mocked(invokeTauri).mockRejectedValueOnce({
      code: 'internal',
      message: 'read OS credential store: /Users/someone/secret',
    });
    await expect(connectLocalService()).rejects.toBe(
      'Station could not connect. Try again.',
    );
    vi.mocked(invokeTauri).mockResolvedValueOnce('');
    await expect(connectLocalService()).rejects.toBe(
      'Station could not connect. Try again.',
    );
  });
});
