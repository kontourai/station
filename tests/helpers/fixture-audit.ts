import { FOCUS_PRESENCE_REPORT_PATH } from '@kontourai/station-contracts/presence';
import type { UsageRollup } from '@kontourai/station-contracts/usage-rollup';
import { test as base, expect, type Page, type Route } from '@playwright/test';

const MANAGED_POLICY_STATUS_PATH = '/api/settings/managed-policy';
const SESSION_CONTINUITY_PATH =
  /^\/api\/orchestration\/sessions\/[^/]+\/continuity$/;
const AUTOMATION_HOLD_PATH =
  /^\/api\/orchestration\/sessions\/[^/]+\/automation-hold$/;

const AGENT_STATION_TOOLS_PATH = /^\/agents\/[^/]+\/station-tools$/;

const USAGE_ROLLUP_PATH = '/api/analytics/usage-rollup';
const SCHEDULER_JOBS_PATH = '/scheduler/jobs';
const PERSON_NOTIFICATIONS_PATH = '/api/me/notifications';

const unexpected = new WeakMap<Page, Set<string>>();

/** An omitted fixture response is a test defect, never an authoritative empty inventory. */
export async function rejectUnexpectedFixtureRequest(
  route: Route,
): Promise<void> {
  const url = new URL(route.request().url());
  // Every mounted App reports its document focus (#2585). The route's real
  // answer is an empty 204, so this is its declared model, not a guessed
  // empty inventory; journeys that assert on focus route it themselves.
  if (
    route.request().method() === 'POST' &&
    url.pathname === FOCUS_PRESENCE_REPORT_PATH
  ) {
    await route.fulfill({ status: 204 });
    return;
  }
  // Every mounted App also reads the machine's managed policy once (#4518).
  // With no policy installed the route answers `{ state: 'none' }`, so that
  // is its declared model; journeys that assert on a policy route it
  // themselves.
  if (
    route.request().method() === 'GET' &&
    url.pathname === MANAGED_POLICY_STATUS_PATH
  ) {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { state: 'none' } }),
    });
    return;
  }
  // Every open conversation reads its live Session's continuity, to decide
  // whether to offer an engine rewind. A fixture models no engine process,
  // so the route's answer is "no engine holds it"; journeys that exercise a
  // rewind route it themselves.
  if (
    route.request().method() === 'GET' &&
    SESSION_CONTINUITY_PATH.test(url.pathname)
  ) {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { live: false, rewind: 'none', fork: 'none' },
      }),
    });
    return;
  }
  // Every open chat asks its Station whether an automation rule holds it
  // (#5869). A fixture models no rule's start, so the route's answer is
  // "not held"; journeys that show a held chat route it themselves.
  if (
    route.request().method() === 'GET' &&
    AUTOMATION_HOLD_PATH.test(url.pathname)
  ) {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { held: false } }),
    });
    return;
  }
  // Every Agent editor Tools tab asks what a chat on the Agent gets from its
  // Station tools server (#6067). A fixture models no session resolver, so
  // the route's answer is the one a Station without the read gives: a 404,
  // which the tab reads as "cannot answer" and shows no row for. Journeys
  // that show the row route it themselves.
  if (
    route.request().method() === 'GET' &&
    AGENT_STATION_TOOLS_PATH.test(url.pathname)
  ) {
    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'Not found' }),
    });
    return;
  }
  // Home with work on it reads the last two weeks' usage and the automations
  // for its figures. A fixture that models neither has run nothing, and this
  // is the route's own answer for that window: an unknown one, never a zero.
  // Journeys that assert on either route it themselves.
  if (
    route.request().method() === 'GET' &&
    url.pathname === USAGE_ROLLUP_PATH
  ) {
    const window = { from: '2026-07-01', to: '2026-07-14' };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          window,
          rows: [],
          receipts: [],
          coverage: [
            {
              stationId: 'fixture',
              state: 'unknown',
              reason: 'no terminal turns observed in this window',
              window,
              observedTurnCount: 0,
              usageReportedTurnCount: 0,
            },
          ],
        } satisfies UsageRollup,
      }),
    });
    return;
  }
  if (
    route.request().method() === 'GET' &&
    url.pathname === SCHEDULER_JOBS_PATH
  ) {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
    return;
  }
  // Every mounted App reads what others sent this person, for the bell's dot.
  // A fixture models no other person, so nobody sent anything; journeys that
  // show such an entry route it themselves.
  if (
    route.request().method() === 'GET' &&
    url.pathname === PERSON_NOTIFICATIONS_PATH
  ) {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
    return;
  }
  const page = route.request().frame().page();
  const failures = unexpected.get(page) ?? new Set<string>();
  failures.add(`${route.request().method()} ${url.pathname}`);
  unexpected.set(page, failures);
  await route.fulfill({
    status: 501,
    contentType: 'application/json',
    body: JSON.stringify({
      success: false,
      error: 'Unmodeled fixture request',
    }),
  });
}

export const test = base.extend<{ fixtureAudit: undefined }>({
  fixtureAudit: [
    async ({ page }, use) => {
      try {
        await use(undefined);
      } finally {
        const failures = [...(unexpected.get(page) ?? [])].sort();
        unexpected.delete(page);
        expect(
          failures,
          'Declare the method and response shape for these fixture requests',
        ).toEqual([]);
      }
    },
    { auto: true },
  ],
});
