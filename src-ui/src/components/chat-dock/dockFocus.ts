import { resolveViewFromPath } from '../../app-shell/routing';

/** Leave page focus free for a linked run while its history is loading. */
export function dockMayClaimPageFocus(): boolean {
  if (!new URLSearchParams(window.location.search).get('run')?.trim())
    return true;
  const view = resolveViewFromPath(window.location.pathname);
  return view.type !== 'automation' && view.type !== 'schedule';
}
