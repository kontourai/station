import commands from './nativeCommandContract.json';
import { invokeTauri } from './tauriInvoke';

export interface CheckoutDestination {
  id: string;
  label: string;
}

function request(station: string, open?: { folder: string; target: string }) {
  const command = commands.checkoutOpen;
  return invokeTauri<unknown>(command.name, {
    [command.keys[0]]: {
      action: open ? 'open' : 'list',
      station: new URL(station).origin,
      ...open,
    },
  });
}

export async function checkoutDestinations(
  station: string,
): Promise<CheckoutDestination[]> {
  const choices = await request(station);
  if (
    !Array.isArray(choices) ||
    !choices.every(
      (item) =>
        typeof item?.id === 'string' &&
        item.id &&
        typeof item.label === 'string' &&
        item.label,
    )
  )
    throw new Error('Unexpected checkout destinations');
  return choices;
}

export async function openCheckout(
  station: string,
  folder: string,
  target: string,
) {
  const opened = await request(station, { folder, target });
  if (typeof opened !== 'boolean')
    throw new Error('Unexpected checkout response');
  return opened;
}
