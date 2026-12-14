// Exercise the unpacked extension in a temporary Chromium profile. No real
// meeting site, native host, account or media device participates in this test.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('.', import.meta.url));
const browser = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
  ],
});
try {
  await browser.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main>Lobby</main>' }),
  );
  const worker =
    browser.serviceWorkers()[0] ??
    (await browser.waitForEvent('serviceworker'));
  const station = await browser.newPage();
  // Use an already permitted fixture origin to exercise the action's script
  // injection without granting activeTab or automating browser chrome.
  await station.goto('https://app.slack.com/station-fixture');
  await station.evaluate(() => {
    document.querySelector('main').dataset.stationMeetings = 'watch';
    window.addEventListener('station:meeting', (e) => {
      window.lastPresence = e.detail;
    });
  });
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({
      url: 'https://app.slack.com/station-fixture',
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['station.js'],
    });
  });
  await station.waitForFunction(() => window.lastPresence?.call === null);
  const meeting = await browser.newPage();
  for (const [host, button, service] of [
    ['meet.google.com', 'Leave call', 'Google Meet'],
    ['us02web.zoom.us', 'Leave Meeting', 'Zoom'],
    ['teams.microsoft.com', 'Hang up', 'Teams'],
    ['app.slack.com', 'Leave huddle', 'Slack'],
    ['company.webex.com', 'Leave meeting', 'Webex'],
    ['discord.com', 'Disconnect', 'Discord'],
  ]) {
    await meeting.goto(`https://${host}/room`);
    await meeting.setContent(`<button aria-label="${button}"></button>`);
    await station.waitForFunction(
      (expected) => window.lastPresence?.call?.service === expected,
      service,
      { timeout: 12000 },
    );
    const call = await station.evaluate(() => window.lastPresence.call);
    assert.deepEqual(Object.keys(call).sort(), ['id', 'service']);
    await meeting.setContent(
      `<button>Join meeting</button><button style="display:none" aria-label="${button}"></button>`,
    );
    await station.waitForFunction(
      () => window.lastPresence.call === null,
      null,
      { timeout: 12000 },
    );
    console.log(`${service} joined and left`);
  }
  await station.evaluate(() =>
    window.dispatchEvent(new Event('station:meetings-off')),
  );
  await meeting.close();
} finally {
  await browser.close();
}
