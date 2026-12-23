import { expect, test, vi } from 'vitest';
import { checkoutDestinations, openCheckout } from '../checkoutOpen';
import { invokeTauri } from '../tauriInvoke';

vi.mock('../tauriInvoke', () => ({ invokeTauri: vi.fn() }));
const station = 'http://127.0.0.1:4219';
test('discovery sends only the Station origin and opening uses an opaque target with the exact folder', async () => {
  const choices = [{ id: 'code', label: 'Visual Studio Code' }];
  vi.mocked(invokeTauri)
    .mockResolvedValueOnce(choices)
    .mockResolvedValueOnce(false);
  expect(await checkoutDestinations(`${station}/api?extra=1`)).toEqual(choices);
  expect(invokeTauri).toHaveBeenCalledWith('station_checkout_open', {
    request: { station, action: 'list' },
  });
  expect(await openCheckout(station, '/repo/My Project', 'code')).toBe(false);
  expect(invokeTauri).toHaveBeenCalledWith('station_checkout_open', {
    request: {
      station,
      action: 'open',
      target: 'code',
      folder: '/repo/My Project',
    },
  });
});
test('older shells and malformed replies cannot report successful launch or invent choices', async () => {
  vi.mocked(invokeTauri)
    .mockRejectedValueOnce(new Error('unknown command'))
    .mockResolvedValueOnce([{ id: 2 }])
    .mockResolvedValueOnce(null);
  await expect(checkoutDestinations(station)).rejects.toThrow(
    'unknown command',
  );
  await expect(checkoutDestinations(station)).rejects.toThrow('Unexpected');
  await expect(openCheckout(station, '/repo', 'code')).rejects.toThrow(
    'Unexpected',
  );
});
