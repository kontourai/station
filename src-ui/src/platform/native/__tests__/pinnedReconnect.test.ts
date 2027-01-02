import { beforeEach, describe, expect, test, vi } from 'vitest';
import { reconnectPinnedStation, savedStationName } from '../pinnedReconnect';
import { invokeTauri } from '../tauriInvoke';

vi.mock('../tauriInvoke', () => ({ invokeTauri: vi.fn() }));

const refusal = (
  message: string,
  code = 'local_service_reconnect_refused',
) => ({
  code,
  message,
});

describe('the pinned reconnect adapter (#6019)', () => {
  beforeEach(() => {
    vi.mocked(invokeTauri).mockReset();
  });

  test('names only the saved Station, never a trust decision', async () => {
    vi.mocked(invokeTauri).mockResolvedValueOnce('This-Computer');
    await expect(
      reconnectPinnedStation('station-profile:this-computer'),
    ).resolves.toBe('reconnected');
    expect(invokeTauri).toHaveBeenCalledExactlyOnceWith(
      'station_local_service_reconnect',
      { profileName: 'this-computer' },
    );
  });

  test('a connection that is not a saved Station is refused without asking the shell', async () => {
    expect(savedStationName('tailnet-station')).toBeUndefined();
    expect(savedStationName('station-profile:')).toBeUndefined();
    await expect(reconnectPinnedStation('tailnet-station')).rejects.toBe(
      'This saved Station is not a local Station the app connected to.',
    );
    expect(invokeTauri).not.toHaveBeenCalled();
  });

  test('a cancelled native confirmation is not an error', async () => {
    vi.mocked(invokeTauri).mockRejectedValueOnce(refusal('reconnect:declined'));
    await expect(
      reconnectPinnedStation('station-profile:this-computer'),
    ).resolves.toBe('declined');
  });

  test.each([
    ['reconnect:environment-changed', /no longer the one this entry/],
    ['reconnect:credential-current', /still has access/],
    ['reconnect:unreachable', /isn’t responding/],
    ['reconnect:identity-mismatch', /Something else answered/],
    [
      'reconnect:preview-disabled',
      /Private connection for the Station app.*Host options/,
    ],
    ['reconnect:something-new', /could not reconnect/],
    ['not a reconnect refusal', /could not reconnect/],
  ])('%s is shown with its remedy', async (message, sentence) => {
    vi.mocked(invokeTauri).mockRejectedValueOnce(refusal(message));
    await expect(
      reconnectPinnedStation('station-profile:this-computer'),
    ).rejects.toMatch(sentence);
  });

  test('a connection Station could not remove tells the person where to remove it', async () => {
    vi.mocked(invokeTauri).mockRejectedValueOnce(
      refusal('reconnect:unrevoked', 'local_service_reconnect_unrevoked'),
    );
    await expect(
      reconnectPinnedStation('station-profile:this-computer'),
    ).rejects.toMatch(/Remove the newest Station app entry from Devices/);
  });

  test('a locked credential store says so', async () => {
    vi.mocked(invokeTauri).mockRejectedValueOnce(
      refusal('anything', 'credential_replacement_write_failed'),
    );
    await expect(
      reconnectPinnedStation('station-profile:this-computer'),
    ).rejects.toMatch(/Unlock your keychain/);
  });

  test('a credential stored but not saved says the new connection was removed', async () => {
    vi.mocked(invokeTauri).mockRejectedValueOnce(
      refusal('anything', 'credential_replacement_publish_failed'),
    );
    await expect(
      reconnectPinnedStation('station-profile:this-computer'),
    ).rejects.toMatch(/could not finish saving .* removed the new connection/);
  });

  test('an unexpected answer is a refusal', async () => {
    vi.mocked(invokeTauri).mockResolvedValueOnce(undefined);
    await expect(
      reconnectPinnedStation('station-profile:this-computer'),
    ).rejects.toMatch(/could not reconnect/);
  });
});
