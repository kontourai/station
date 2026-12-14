import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { LazyBoundary } from '../../components/LazyBoundary';
import { SkeletonBlock } from '../../components/state';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';

const loadConversationMcpSetup = () => import('./ConversationMcpSetup');
const mcpSurface = { id: 'conversation-mcp', label: 'Station in other apps' };

export function ConversationMcpAccess({ local }: { local: boolean }) {
  const { apiBase } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery(
    apiBase,
    { enabled: !!scope },
    scope,
  );
  if (
    !scope ||
    scope.apiBase !== apiBase ||
    previews.isError ||
    !previews.data?.some((p) => p.id === 'conversation-mcp' && p.enabled)
  )
    return null;
  let url: URL;
  try {
    url = new URL(apiBase);
  } catch {
    return null;
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    ((!local || !['127.0.0.1', '[::1]'].includes(url.hostname)) &&
      (url.protocol !== 'https:' ||
        !/^[a-z0-9.-]+$/i.test(url.hostname) ||
        /^(localhost|127\.)/.test(url.hostname))) ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  return (
    <McpDisclosure
      key={JSON.stringify([scope.authorityKey, url.origin])}
      origin={url.origin}
    />
  );
}

function McpDisclosure({ origin }: { origin: string }) {
  // Defer the form until the first expansion and keep its draft on collapse.
  const [open, setOpen] = useState<boolean>();
  return (
    <section className="station-access-editor">
      <DisclosureToggle
        className="station-mcp__toggle"
        expanded={open === true}
        onToggle={() => setOpen(!open)}
      >
        Use Station in another app (MCP)
      </DisclosureToggle>
      {open !== undefined && (
        <LazyBoundary
          load={loadConversationMcpSetup}
          componentProps={{ origin, open }}
          surface={mcpSurface}
          pending={open ? <SkeletonBlock label="Loading MCP setup" /> : null}
          shareAcrossMounts
        />
      )}
    </section>
  );
}
