import type { Page } from '@playwright/test';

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
 * Opens the Stations dialog (the saved Stations, the connect steps).
 *
 * The Station menu's Manage Station opens the Station page, and Details and
 * Forget moved there with it, so the dialog is no longer one click from the
 * chip. This dispatches the app event the connection banners use to open it.
 * It is a seam for specs about what happens after the dialog opens, never a
 * way to prove a person can open it: on a phone that is More actions →
 * Connections, and a spec whose subject is the Station page drives that page.
 */
export async function openStationsDialog(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('station:open-connections-modal', {
        detail: { mode: 'list' },
      }),
    );
  });
}

/**
 * Opens the Station details dialog (the Station's notices), by the app event
 * the Review Station actions use. It is a seam for specs about what happens
 * after the dialog opens, never a way to prove a person can open it: that is
 * the menu's "Review N Station notices", the Station page's Review Station, or
 * the workspace's, each with a fixture that earns it.
 */
export async function openStationDetailsDialog(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('station:open-station-details'));
  });
}
