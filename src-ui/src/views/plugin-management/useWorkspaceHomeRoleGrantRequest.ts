import {
  createWorkspaceHomeRoleRequest,
  fetchWorkspaceHomeRoleRequest,
  WORKSPACE_HOME_ROLE_QUERY_KEY,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useNativeConsentBroker } from '../../platform/native/useNativeConsentBroker';
import { describeStationFailure } from '../../utils/stationFailure';

const wait = (milliseconds: number) =>
  new Promise((resolve) => window.setTimeout(resolve, milliseconds));

/**
 * Opens a Home role request for one of `pluginName`'s panes and waits for its
 * isolated review (archive#3122): the popup review page, or native OS chrome
 * on a Tauri host. Same-origin code, this hook included, cannot approve
 * anything; it only opens the request and refreshes the role afterwards.
 * Shared by the plugin's Home role section and Home's own re-grant notice.
 */
export function useWorkspaceHomeRoleGrantRequest(pluginName: string) {
  const { apiBase } = useApiBase();
  const queryClient = useQueryClient();
  const [pendingPaneId, setPendingPaneId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const flightRef = useRef(0);
  // archive#3677: on a Tauri host the review happens in native OS
  // chrome instead of the popup — a WebView cannot open the distinct-origin
  // consent page at all on some targets (mobile decisively).
  const reviewNatively = useNativeConsentBroker();

  const requestGrant = useCallback(
    async (paneId: string) => {
      flightRef.current += 1;
      const flight = flightRef.current;
      setError(null);
      setPendingPaneId(paneId);
      // The popup opens BEFORE the network call: window.open must run inside
      // the click's transient activation, and a slow request can outlive that
      // window on strict browsers (archive#3720). On any later failure the
      // blank popup is closed rather than stranded. The native path opens no
      // popup at all — the review is an OS dialog the native host draws.
      const reviewWindow = reviewNatively
        ? null
        : window.open(
            'about:blank',
            'station-home-role-review',
            'popup,width=620,height=760',
          );
      try {
        if (!reviewNatively && !reviewWindow) {
          throw new Error('Allow pop-ups to open the Home role review page');
        }
        if (reviewWindow) reviewWindow.opener = null;
        const request = await createWorkspaceHomeRoleRequest({
          pluginName,
          paneId,
        });
        if (reviewNatively) {
          // The native host reviews and decides with its OWN local-grant
          // credential; the outcome is the server-settled status. Nothing in
          // this webview context can approve — the server refuses every
          // credential a JS context can hold.
          const outcome = await reviewNatively(request.id);
          if (outcome.status !== 'ok') {
            throw new Error(
              outcome.status === 'error' ? outcome.message : outcome.reason,
            );
          }
        } else if (reviewWindow) {
          if (!request.reviewUrl) {
            throw new Error('Could not open a Home role request');
          }
          const reviewTarget = new URL(request.reviewUrl, apiBase);
          // The server mints a fixed-scheme URL on the consent origin; this
          // check is the client refusing to navigate the popup anywhere else
          // if that invariant ever breaks (mirrors PermissionManager).
          if (
            reviewTarget.protocol !== 'http:' &&
            reviewTarget.protocol !== 'https:'
          ) {
            throw new Error('Unexpected consent review URL');
          }
          reviewWindow.location.replace(reviewTarget.toString());
          for (let attempt = 0; attempt < 600; attempt += 1) {
            await wait(500);
            if (flightRef.current !== flight) return;
            let current: Awaited<
              ReturnType<typeof fetchWorkspaceHomeRoleRequest>
            >;
            try {
              current = await fetchWorkspaceHomeRoleRequest(request.id);
            } catch {
              continue;
            }
            if (current.status !== 'pending') break;
            if (reviewWindow.closed) break;
          }
        }
      } catch (cause) {
        reviewWindow?.close();
        if (flightRef.current === flight) {
          setError(describeStationFailure(cause).body);
        }
      } finally {
        if (flightRef.current === flight) {
          setPendingPaneId(null);
          queryClient.invalidateQueries({
            queryKey: [...WORKSPACE_HOME_ROLE_QUERY_KEY],
          });
        }
      }
    },
    [apiBase, pluginName, queryClient, reviewNatively],
  );

  return { requestGrant, pendingPaneId, error };
}
