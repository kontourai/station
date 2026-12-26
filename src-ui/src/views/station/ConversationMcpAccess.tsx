import { useState } from 'react';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import ConversationMcpSetup from './ConversationMcpSetup';

export default function ConversationMcpAccess({ local }: { local: boolean }) {
  const { apiBase } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  if (!scope?.isCurrent() || scope.apiBase !== apiBase) return null;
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
  const [open, setOpen] = useState<boolean>();
  return (
    <section className="station-access-editor station-mcp">
      <DisclosureToggle
        className="station-mcp__toggle"
        expanded={open === true}
        onToggle={() => setOpen(!open)}
      >
        Use Station in another app (MCP)
      </DisclosureToggle>
      {open !== undefined && (
        <ConversationMcpSetup origin={origin} open={open} />
      )}
    </section>
  );
}
