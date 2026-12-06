import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The Station chip's accessible name ends with "Station menu": the Station's
 * name, then a state word only while it is not connected, then "Station menu".
 * Specs name the chip by this, not by the Station's name or its state.
 */
export const STATION_CHIP_NAME = /Station menu$/;

/**
 * The chip's accessible name while the Station is connected: the name alone,
 * then "Station menu". Every chip state ends in "Station menu", so a spec that
 * asserts a recovery matches this, which a state word between the two breaks.
 */
export const STATION_CHIP_CONNECTED_NAME = /^[^,]+, Station menu$/;

/**
 * Sends an app event until the dialog it opens is on screen. The listeners
 * mount with the app shell, so a single dispatch straight after a reload or a
 * navigation can land before one exists and be lost. Dispatching again is safe:
 * each of these events opens the same dialog in the same state. (The app's own
 * `openConnectionsModal` keeps an early request; a raw event does not.)
 */
async function dispatchUntilDialog(
  page: Page,
  dispatch: () => void,
  dialog: Locator,
): Promise<void> {
  await expect(async () => {
    await page.evaluate(dispatch);
    await expect(dialog.first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/**
 * Opens the Stations dialog (the saved Stations, the connect steps).
 *
 * The Station menu's Manage Station opens the Station page, and Details and
 * Forget moved there with it, so the dialog is no longer one click from the
 * chip. This dispatches the app event the connection banners use to open it.
 * It is a seam for specs about what happens after the dialog opens, never a
 * way to prove a person can open it: on a phone that is More actions →
 * Connections, and a spec whose subject is the Station page drives that page.
 *
 * It waits for the dialog named "Stations", not for any dialog. While the app
 * starts, a "Starting Station" `<dialog>` covers the page and is also a
 * dialog; a loop that stopped at the first dialog it saw stopped on that one
 * after a reload, before the shell's listener existed, and never sent the event
 * again.
 */
export async function openStationsDialog(page: Page): Promise<void> {
  await dispatchUntilDialog(
    page,
    () => {
      window.dispatchEvent(
        new CustomEvent('station:open-connections-modal', {
          detail: { mode: 'list' },
        }),
      );
    },
    page.getByRole('dialog', { name: 'Stations', exact: true }),
  );
}

/**
 * Opens the Station details dialog (the Station's notices), by the app event
 * the Review Station actions use. It is a seam for specs about what happens
 * after the dialog opens, never a way to prove a person can open it: that is
 * the menu's "Review N Station notices", the Station page's Review Station, or
 * the workspace's, each with a fixture that earns it.
 */
export async function openStationDetailsDialog(page: Page): Promise<void> {
  await dispatchUntilDialog(
    page,
    () => {
      window.dispatchEvent(new Event('station:open-station-details'));
    },
    page.getByRole('dialog', { name: 'Station details', exact: true }),
  );
}
