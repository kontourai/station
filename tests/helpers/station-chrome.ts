import type { Page } from '@playwright/test';

/**
 * The Station chip's accessible name ends with "Station menu": the Station's
 * name, then a state word only while it is not connected, then "Station menu".
 * Specs name the chip by this, not by the Station's name or its state.
 */
export const STATION_CHIP_NAME = /Station menu$/;

/**
 * Opens the Stations dialog (the saved Stations, the connect steps).
 *
 * The Station menu's Manage Station opens the Station page, and Details and
 * Forget moved there with it, so the dialog is no longer one click from the
 * chip. This dispatches the app event the connection banners use to open it.
 * It is a named seam, not a user journey: a spec whose subject is the Station
 * page drives that page instead.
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
 * the workspace's Review Station action uses. The chip's menu no longer
 * carries a Details entry; its address, version, build and health are on the
 * Station page.
 */
export async function openStationDetailsDialog(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('station:open-station-details'));
  });
}
