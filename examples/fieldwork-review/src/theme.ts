import { useSyncExternalStore } from 'react';

export type HostTheme = 'light' | 'dark';

/** Station resolves its appearance to `light` or `dark` on the root element. */
export function hostTheme(): HostTheme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ['data-theme'],
  });
  return () => observer.disconnect();
}

export function useHostTheme() {
  return useSyncExternalStore(subscribe, hostTheme);
}
