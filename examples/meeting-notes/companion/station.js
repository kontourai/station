(() => {
  if (
    globalThis.stationMeetingPort ||
    !document.querySelector('[data-station-meetings="watch"]')
  )
    return;
  const port = chrome.runtime.connect({ name: 'meeting-watch' });
  globalThis.stationMeetingPort = port;
  function disconnect() {
    window.removeEventListener('station:meetings-off', disconnect);
    window.removeEventListener('pagehide', disconnect);
    globalThis.stationMeetingPort = undefined;
    port.disconnect();
  }
  window.addEventListener('station:meetings-off', disconnect);
  window.addEventListener('pagehide', disconnect);
  port.onDisconnect.addListener(disconnect);
  port.onMessage.addListener((detail) => {
    if (!document.querySelector('[data-station-meetings="watch"]'))
      return disconnect();
    window.dispatchEvent(new CustomEvent('station:meeting', { detail }));
  });
})();
