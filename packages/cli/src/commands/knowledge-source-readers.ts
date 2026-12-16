import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { KNOWLEDGE_SNAPSHOTS } from '@kontourai/station-contracts/knowledge-store';

type Provider = (typeof KNOWLEDGE_SNAPSHOTS)[number]['id'];
const limit = 1024 * 1024;
const invalid = 'The source returned incomplete or unsupported content.';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(invalid);
  return value as Record<string, unknown>;
}
function text(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new Error(invalid);
  return value;
}
function parse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(invalid);
  }
}
function setting(key: string) {
  const value = process.env[key]?.trim();
  if (!value) throw new Error(`Set ${key} before taking a snapshot.`);
  return value;
}
function endpoint(key: string) {
  const url = URL.parse(setting(key));
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      ))
  )
    throw new Error(
      'Use an HTTPS or local loopback endpoint without credentials, query or fragment.',
    );
  return url;
}

async function request(
  url: string | URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: unknown,
) {
  // Never route external requests through the Station credential resolver.
  const response = await fetch(url, {
    headers,
    signal,
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw new Error(
      'Could not reach the source directly. Check the endpoint and try again.',
    );
  });
  if (response.status === 202 && !response.body)
    return { headers: response.headers, body: '' };
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Source request failed (HTTP ${response.status}).`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Source response exceeds 1 MiB.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return {
    headers: response.headers,
    body: new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(chunks),
    ),
  };
}

async function mcpResource(uri: string, signal: AbortSignal) {
  const endpointUrl = endpoint('STATION_SNAPSHOT_MCP_URL');
  const protocolVersion = '2025-06-18';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  const key = credentialNames.mcp;
  if (process.env[key]) headers.Authorization = `Bearer ${setting(key)}`;
  async function rpc(id: number, method: string, params: unknown) {
    const reply = await request(endpointUrl, headers, signal, {
      jsonrpc: '2.0',
      id,
      method,
      params,
    });
    const envelope = object(parse(reply.body));
    if (envelope.jsonrpc !== '2.0' || envelope.id !== id || envelope.error)
      throw new Error(invalid);
    return { headers: reply.headers, result: object(envelope.result) };
  }
  const init = await rpc(1, 'initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'station-knowledge', version: '1' },
  });
  const session = init.headers.get('Mcp-Session-Id');
  if (session) headers['Mcp-Session-Id'] = session;
  headers['MCP-Protocol-Version'] = protocolVersion;
  try {
    if (
      init.result.protocolVersion !== protocolVersion ||
      !object(init.result.capabilities).resources
    )
      throw new Error('This MCP endpoint does not offer compatible resources.');
    await request(endpointUrl, headers, signal, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    const { result } = await rpc(2, 'resources/read', { uri });
    if (!Array.isArray(result.contents) || result.contents.length !== 1)
      throw new Error(invalid);
    const content = object(result.contents[0]);
    if (content.uri !== uri) throw new Error(invalid);
    return text(content.text);
  } finally {
    if (session)
      await fetch(endpointUrl, {
        method: 'DELETE',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
      })
        .then((response) => response.body?.cancel())
        .catch(() => {});
  }
}

function pageText(node: unknown, depth = 0): string {
  if (depth > 64) throw new Error(invalid);
  const { type, content, text: value } = object(node);
  if (type === 'text' && typeof value === 'string') return value;
  if (type === 'hardBreak') return '\n';
  if (!Array.isArray(content)) return '';
  return content
    .map((child) => pageText(child, depth + 1))
    .join(type === 'paragraph' || type === 'heading' ? '' : '\n');
}

async function fromJson(path: string) {
  if (!(await lstat(path)).isFile())
    throw new Error('Choose a regular JSON file.');
  const file = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NONBLOCK ?? 0) |
      (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit)
      throw new Error('Choose a JSON file up to 1 MiB.');
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== info.size) throw new Error(invalid);
    const record = object(
      parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          buffer.subarray(0, bytesRead),
        ),
      ),
    );
    return `${text(record.title)}\n\n${text(record.text)}`;
  } finally {
    await file.close();
  }
}

const credentialNames = {
  github: 'GITHUB_TOKEN',
  notion: 'NOTION_TOKEN',
  linear: 'LINEAR_API_KEY',
  confluence: 'CONFLUENCE_TOKEN',
  drive: 'GOOGLE_DRIVE_TOKEN',
  mcp: 'STATION_SNAPSHOT_MCP_TOKEN',
  qdrant: 'QDRANT_API_KEY',
} as const;

export async function readSnapshot(provider: Provider, ref: string) {
  if (provider === 'json') return fromJson(ref);
  const key = credentialNames[provider];
  const credential = process.env[key]?.trim();
  const value = await fetchSnapshot(provider, ref, key);
  if (credential && (value.includes(credential) || ref.includes(credential)))
    throw new Error(invalid);
  return value;
}

async function fetchSnapshot(
  provider: Exclude<Provider, 'json'>,
  ref: string,
  key: string,
) {
  const signal = AbortSignal.timeout(20000);
  const validate = (pattern: RegExp) => {
    if (!pattern.test(ref) || ref.length > 512)
      throw new Error('Invalid source reference.');
  };
  const bearer = (key: string) => ({ Authorization: `Bearer ${setting(key)}` });
  async function json(
    url: string | URL,
    headers: Record<string, string>,
    body?: unknown,
  ) {
    const response = await request(url, headers, signal, body);
    return object(parse(response.body));
  }
  switch (provider) {
    case 'github': {
      validate(/^[\w-]+\/[\w-][\w.-]*\/[1-9]\d*$/);
      const [owner, repo, id] = ref.split('/');
      const issue = await json(
        `https://api.github.com/repos/${owner}/${repo}/issues/${id}`,
        process.env[key] ? bearer(key) : {},
      );
      if (issue.number !== Number(id)) throw new Error(invalid);
      return text(issue.title) + (issue.body ? `\n\n${text(issue.body)}` : '');
    }
    case 'notion': {
      validate(
        /^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i,
      );
      const page = await json(
        `https://api.notion.com/v1/pages/${ref}/markdown`,
        { ...bearer(key), 'Notion-Version': '2026-12-01' },
      );
      if (
        text(page.id).replaceAll('-', '').toLowerCase() !==
          ref.replaceAll('-', '').toLowerCase() ||
        page.truncated !== false ||
        !Array.isArray(page.unknown_block_ids) ||
        page.unknown_block_ids.length
      )
        throw new Error(invalid);
      return text(page.markdown);
    }
    case 'drive': {
      validate(/^[\w-]+$/);
      const response = await request(
        'https://www.googleapis.com/drive/v3/files/' +
          ref +
          '/export?mimeType=text%2Fplain',
        bearer(key),
        signal,
      );
      if (response.headers.get('content-type')?.split(';')[0] !== 'text/plain')
        throw new Error(invalid);
      return text(response.body);
    }
    case 'linear': {
      validate(/^[\w-]+$/);
      const result = await json(
        'https://api.linear.app/graphql',
        {
          'Content-Type': 'application/json',
          Authorization: setting(key),
        },
        {
          query:
            'query Snapshot($id: String!) { issue(id: $id) { id identifier title description } }',
          variables: { id: ref },
        },
      );
      if (result.errors) throw new Error(invalid);
      const issue = object(object(result.data).issue);
      if (issue.id !== ref && issue.identifier !== ref.toUpperCase())
        throw new Error(invalid);
      return (
        text(issue.title) +
        (issue.description ? `\n\n${text(issue.description)}` : '')
      );
    }
    case 'confluence': {
      validate(/^[a-f0-9-]+\/[1-9]\d*$/i);
      const [cloud, id] = ref.split('/');
      const page = await json(
        'https://api.atlassian.com/ex/confluence/' +
          cloud +
          '/wiki/api/v2/pages/' +
          id +
          '?body-format=atlas_doc_format',
        bearer(key),
      );
      if (page.id !== id) throw new Error(invalid);
      const doc = parse(text(object(object(page.body).atlas_doc_format).value));
      return `${text(page.title)}\n\n${text(pageText(doc))}`;
    }
    case 'qdrant': {
      validate(/^[\w-]+\/[a-f0-9-]+$/i);
      const [collection, id] = ref.split('/');
      const url = endpoint('STATION_SNAPSHOT_QDRANT_URL');
      url.pathname =
        url.pathname.replace(/\/$/, '') +
        '/collections/' +
        collection +
        '/points/' +
        id;
      const point = await json(
        url,
        process.env[key] ? { 'api-key': setting(key) } : {},
      );
      const result = object(point.result);
      if (
        (typeof result.id !== 'string' && !Number.isSafeInteger(result.id)) ||
        String(result.id).toLowerCase() !== id.toLowerCase()
      )
        throw new Error(invalid);
      return text(object(result.payload).text);
    }
    case 'mcp': {
      validate(/^[\w+.-]+:[^\s?#]+$/);
      const uri = URL.parse(ref);
      if (!uri || uri.username || uri.password)
        throw new Error('Choose a resource URI without credentials.');
      return mcpResource(ref, signal);
    }
  }
}
