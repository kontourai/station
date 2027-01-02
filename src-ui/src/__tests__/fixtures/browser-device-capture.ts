import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ApiBaseProvider,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { KeyboardShortcutsProvider } from '../../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../../contexts/NavigationContext';
import { ToastProvider } from '../../contexts/ToastContext';
import BrowserPane from '../../workspace-panes/browser-pane/BrowserPane';
import { DeviceWorkspacePane } from '../../workspace-panes/DeviceWorkspacePane';
import '../../components/chat/chat.css';
import '../../components/control-surfaces.css';
import '../../index.css';

// This is a controlled HTTP component fixture, not a Station boot or device host.
// Authority comes from the real same-origin ConnectionsProvider and SDK bridge.
const params = new URLSearchParams(location.search);
const theme = params.get('theme');
if (theme !== 'dark' && theme !== 'light') throw new Error('Missing theme');
document.documentElement.dataset.theme = theme;
const container = document.getElementById('root');
if (!container) throw new Error('Missing fixture root');
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function Fixture() {
  const [pane, setPane] = useState<'browser' | 'device'>('browser');
  const scope = useHostRequestAuthorityScope();
  return createElement(
    'main',
    {
      'data-authority-current': scope?.isCurrent() === true,
      'data-authority-origin': scope?.apiBase,
      style: { display: 'flex', flexDirection: 'column', height: '100dvh' },
    },
    createElement(
      'nav',
      { 'aria-label': 'Controlled fixture surfaces' },
      createElement(
        'button',
        { type: 'button', onClick: () => setPane('browser') },
        'Show browser',
      ),
      createElement(
        'button',
        { type: 'button', onClick: () => setPane('device') },
        'Show device',
      ),
    ),
    createElement(
      'section',
      { style: { flex: 1, minHeight: 0 }, 'aria-label': 'Production pane' },
      pane === 'browser'
        ? createElement(BrowserPane, {
            paneKey: 'capture',
            projectSlug: 'alpha',
            target: {
              kind: 'session',
              browserSessionId: 'bs_11111111-1111-4111-8111-111111111111',
            },
            onAttach: () => {
              throw new Error('Unexpected browser attachment');
            },
          })
        : createElement(DeviceWorkspacePane),
    ),
  );
}

const root = createRoot(container);
root.render(
  createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(
      ApiBaseProvider,
      null,
      createElement(
        NavigationProvider,
        null,
        createElement(
          KeyboardShortcutsProvider,
          null,
          createElement(ToastProvider, null, createElement(Fixture)),
        ),
      ),
    ),
  ),
);

// Fixture lifetime only: unmount real providers before closing the owned page.
window.addEventListener(
  'browser-device-fixture-dispose',
  () => {
    root.unmount();
    queryClient.clear();
    document.documentElement.dataset.fixtureDisposed = 'true';
  },
  { once: true },
);
