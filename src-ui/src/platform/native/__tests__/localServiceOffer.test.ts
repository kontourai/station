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
    await expect(connectLocalService()).rejects.toBe(
      'Something other than your Station answered, and Station sent it nothing. Run “station service stop”, then “station service start” in a terminal, and try again.',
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
