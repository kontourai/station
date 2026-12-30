import { dismissInitialStartup } from './lib/startup-presentation';
import { restoreStartupStyles } from './lib/startup-styles';
import { lookAgain, missingFile, untilHere } from './lib/startup-wait';
import { observeInitialStartupVisibility } from './platform/native/startupPresentation';

observeInitialStartupVisibility();

// `rendered` settles after the first render, which can wait for a color-theme
// stylesheet; a render that throws then fails here like a module that did.
// From here on this file says what is missing; see `watchEntryFile`.
window.dispatchEvent(new Event('stationEntryRuns'));

let message: HTMLElement | undefined;
const openApp = () => restoreStartupStyles().then(() => import('./main'));
void untilHere(openApp)
  .catch((error) => {
    // Code that arrived and failed stays broken; a missing file may still come.
    if (!missingFile(error)) throw error;
    offerWayOut(error);
    return lookAgain(openApp, offerWayOut);
  })
  .then((main) => main.rendered)
  .catch(offerWayOut);

/** Takes the place of the start screen, and stays as it is on later calls. */
function offerWayOut(error: unknown) {
  if (!message?.isConnected) message = drawWayOut();
  const words =
    missingFile(error) === 'gone'
      ? 'Station was updated. Reload to go on.'
      : 'Station could not finish loading.';
  if (message && message.textContent !== words) message.textContent = words;
}

function drawWayOut() {
  dismissInitialStartup();
  const root = document.getElementById('root');
  if (!root) return undefined;
  const screen = document.createElement('div');
  screen.className = 'station-startup';
  root.replaceChildren(screen);
  screen.setAttribute('aria-busy', 'false');
  screen.setAttribute('role', 'alert');
  screen.setAttribute('aria-label', 'Station could not start');
  const recovery = document.createElement('div');
  recovery.className = 'station-startup__recovery';
  const words = document.createElement('p');
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload Station';
  reload.addEventListener('click', () => window.location.reload());
  recovery.append(words, reload);
  screen.append(recovery);
  return words;
}
