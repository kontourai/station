import { detectCall } from './meeting.js';

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined || !tab.url) return;
  const url = new URL(tab.url);
  if (
    url.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    return;
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['station.js'],
  });
});

async function browserCalls() {
  const tabs = await chrome.tabs.query({
    url: chrome.runtime.getManifest().host_permissions,
  });
  return Promise.all(
    tabs.map(async (tab) => {
      try {
        const [frame] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: detectCall,
        });
        return frame?.result
          ? { service: frame.result, key: frame.documentId }
          : null;
      } catch {
        // Tabs can close or navigate between the query and execution.
        return null;
      }
    }),
  );
}

let watcher;
chrome.runtime.onConnect.addListener((port) => {
  if (
    port.name !== 'meeting-watch' ||
    !port.sender.tab ||
    port.sender.frameId !== 0
  )
    return;
  watcher?.close();
  watcher = { port, close };
  const tabId = port.sender.tab.id;
  let native;
  let desktop = [];
  let timer;
  let current;
  let absentSince;
  function close() {
    clearTimeout(timer);
    native?.disconnect();
    port.disconnect();
    if (watcher?.port === port) watcher = undefined;
    void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
  port.onDisconnect.addListener(close);
  // Native messaging fails closed when the optional host isn't installed.
  native = chrome.runtime.connectNative('ai.kontour.station_meetings');
  native.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    native = undefined;
    desktop = [];
  });
  native.onMessage.addListener((services) => {
    desktop = Array.isArray(services)
      ? services.map((service) => ({ service, key: service }))
      : [];
  });
  void chrome.action.setBadgeText({ tabId, text: 'ON' });
  async function scan() {
    if (watcher?.port !== port) return;
    native?.postMessage('presence');
    const calls = [...(await browserCalls()), ...desktop].filter(Boolean);
    if (watcher?.port !== port) return;
    const present = calls.some((call) => call.key === current?.key);
    if (!present && calls.length)
      current = { ...calls[0], id: crypto.randomUUID() };
    if (calls.length) absentSince = undefined;
    else {
      absentSince ??= Date.now();
      // Preserve the session id across a transient hidden toolbar or mic mute.
      if (Date.now() - absentSince >= 12000) current = undefined;
    }
    port.postMessage({
      call:
        current && calls.length
          ? { service: current.service, id: current.id }
          : null,
      native: !!native,
    });
    timer = setTimeout(scan, 3000);
  }
  void scan();
});
