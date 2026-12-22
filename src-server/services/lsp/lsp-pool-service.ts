import { statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { isRecord } from '../../utils/is-record.js';
import { createLogger } from '../../utils/logger.js';
import {
  canonicalPath,
  isCanonicalPathStrictlyWithin,
} from '../../utils/path-containment.js';
import { FileTreeService } from '../projects/file-tree-service.js';
import { LspFailure, LspStdio } from './lsp-stdio.js';

const MAX_SERVERS = 4;
const IDLE_TIMEOUT_MS = 60_000;
const MAX_RESULTS = 100;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_RESULT_TEXT = 4096;
const logger = createLogger({ name: 'lsp-pool' });

const serverSchema = z
  .object({
    workspaceRoot: z.string().min(1).refine(isAbsolute),
    extensions: z
      .array(z.string().regex(/^\.[a-z0-9]{1,20}$/i))
      .min(1)
      .max(32),
    languageId: z.string().regex(/^[a-z0-9_-]{1,64}$/i),
    command: z.string().min(1).refine(isAbsolute),
    args: z.array(z.string().max(1024)).max(32).default([]),
  })
  .strict();

type ServerConfig = z.infer<typeof serverSchema>;
type Position = { line: number; character: number };
const positionSchema = z.object({
  line: z.number().int().nonnegative(),
  character: z.number().int().nonnegative(),
});
const rangeSchema = z.object({ start: positionSchema, end: positionSchema });
const diagnosticSchema = z.object({
  range: rangeSchema,
  severity: z.number().int().min(1).max(4).optional(),
  code: z.union([z.number().int(), z.string().max(256)]).optional(),
  message: z.string().transform((text) => text.slice(0, MAX_RESULT_TEXT)),
});
const hoverText = z
  .string()
  .transform((text) => text.slice(0, MAX_RESULT_TEXT));
const markedString = z.union([
  hoverText,
  z.object({ language: z.string().max(64), value: hoverText }),
]);
const hoverSchema = z.object({
  range: rangeSchema.optional(),
  contents: z.union([
    markedString,
    z.array(markedString).max(16),
    z.object({ kind: z.enum(['plaintext', 'markdown']), value: hoverText }),
  ]),
});
export type LspOperation =
  | 'definition'
  | 'references'
  | 'hover'
  | 'diagnostics';
type LspQuery = { path: string; position?: Position };
type Entry = {
  rpc: LspStdio;
  capabilities: Promise<Record<string, unknown>>;
  busy: boolean;
  idle?: NodeJS.Timeout;
  closing?: Promise<void>;
};
const capability = {
  definition: 'definitionProvider',
  references: 'referencesProvider',
  hover: 'hoverProvider',
  diagnostics: 'diagnosticProvider',
} as const;

function confinedPath(root: string, filename: string): string {
  if (!isCanonicalPathStrictlyWithin(root, filename)) {
    throw new LspFailure(
      'lsp_workspace_path_refused',
      'The file is outside the authorized workspace.',
    );
  }
  const file = canonicalPath(filename);
  if (!isCanonicalPathStrictlyWithin(root, file) || !statSync(file).isFile()) {
    throw new LspFailure(
      'lsp_workspace_path_refused',
      'The file is outside the authorized workspace or is unavailable.',
    );
  }
  return file;
}

function resultLocation(root: string, value: unknown) {
  if (!isRecord(value)) return undefined;
  const uri = value.uri ?? value.targetUri;
  const range = rangeSchema.safeParse(
    value.range ?? value.targetSelectionRange,
  );
  if (typeof uri !== 'string' || !range.success) return undefined;
  try {
    const path = relative(root, confinedPath(root, fileURLToPath(uri)));
    return { path, range: range.data };
  } catch {
    return undefined;
  }
}

function projectResult(operation: LspOperation, root: string, result: unknown) {
  if (operation === 'definition' || operation === 'references') {
    const locations = Array.isArray(result)
      ? result.slice(0, MAX_RESULTS)
      : [result];
    return locations.flatMap((value) => resultLocation(root, value) ?? []);
  }
  if (operation === 'hover') {
    if (result === null) return null;
    const hover = hoverSchema.safeParse(result);
    if (hover.success) return hover.data;
  } else if (isRecord(result) && Array.isArray(result.items)) {
    return result.items.slice(0, MAX_RESULTS).flatMap((item: unknown) => {
      const diagnostic = diagnosticSchema.safeParse(item);
      return diagnostic.success ? [diagnostic.data] : [];
    });
  }
  throw new LspFailure(
    'lsp_protocol_error',
    'The language server returned an invalid result.',
  );
}

export class LspPoolService {
  private readonly fileTree = new FileTreeService();
  private readonly servers = new Map<string, Entry>();
  private closed = false;

  constructor(private readonly config: string | undefined) {}

  /** Whether the operator configured any language server (`STATION_LSP_SERVERS`). */
  configured(): boolean {
    return Boolean(this.config?.trim());
  }

  private serverFor(root: string, extension: string): ServerConfig {
    if (!this.config || this.config.length > 32_768) {
      throw new LspFailure(
        'lsp_server_unconfigured',
        'No language server is configured for this workspace.',
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.config);
    } catch {
      throw new LspFailure(
        'lsp_configuration_invalid',
        'The Station language server configuration is invalid.',
      );
    }
    const servers = z.array(serverSchema).max(32).safeParse(parsed);
    if (!servers.success)
      throw new LspFailure(
        'lsp_configuration_invalid',
        'The Station language server configuration is invalid.',
      );
    const matches = servers.data.filter((entry) => {
      if (!entry.extensions.includes(extension)) return false;
      try {
        return relative(canonicalPath(entry.workspaceRoot), root) === '';
      } catch {
        return false;
      }
    });
    if (matches.length !== 1)
      throw new LspFailure(
        'lsp_server_unconfigured',
        'No unique language server is configured for this workspace and file type.',
      );
    return matches[0];
  }

  async query(workspaceRoot: string, operation: LspOperation, input: LspQuery) {
    if (this.closed)
      throw new LspFailure(
        'lsp_pool_closed',
        'The language server pool has stopped.',
      );
    let root: string;
    let filename: string;
    let text: string;
    try {
      if (
        isAbsolute(input.path) ||
        win32.isAbsolute(input.path) ||
        input.path.split(/[\\/]/).includes('..') ||
        /[:\0]/.test(input.path)
      )
        throw new Error('Invalid path');
      root = canonicalPath(workspaceRoot);
      filename = confinedPath(root, resolve(root, input.path));
      if (statSync(filename).size > MAX_FILE_BYTES)
        throw new Error('File too large');
      text = await this.fileTree.readFilePreviewWithin(
        root,
        relative(root, filename),
      );
      if (Buffer.byteLength(text) > MAX_FILE_BYTES)
        throw new Error('File too large');
    } catch {
      throw new LspFailure(
        'lsp_workspace_path_refused',
        'Use a readable workspace-relative file of at most 512 KiB.',
      );
    }
    const config = this.serverFor(root, extname(filename).toLowerCase());
    const key = JSON.stringify([
      root,
      config.command,
      config.args,
      config.languageId,
    ]);
    const entry = this.acquire(key, root, config);
    const uri = pathToFileURL(filename).href;
    const textDocument = { uri };
    let opened = false;
    let initialized = false;
    try {
      const capabilities = await entry.capabilities;
      initialized = true;
      if (this.closed)
        throw new LspFailure(
          'lsp_pool_closed',
          'The language server pool has stopped.',
        );
      if (!capabilities[capability[operation]]) {
        throw new LspFailure(
          'lsp_capability_unavailable',
          'The language server does not advertise this operation.',
        );
      }
      entry.rpc.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: config.languageId, version: 1, text },
      });
      opened = true;
      const params =
        operation === 'diagnostics'
          ? { textDocument }
          : {
              textDocument,
              position: input.position,
              ...(operation === 'references'
                ? { context: { includeDeclaration: true } }
                : {}),
            };
      const response = await entry.rpc.request(
        'textDocument/' +
          (operation === 'diagnostics' ? 'diagnostic' : operation),
        params,
      );
      return projectResult(operation, root, response);
    } finally {
      if (opened && !entry.rpc.failed && !entry.closing)
        entry.rpc.notify('textDocument/didClose', { textDocument });
      if (entry.rpc.failed || !initialized) void this.retire(key, entry);
      else if (!entry.closing) {
        entry.busy = false;
        entry.idle = setTimeout(() => {
          void this.retire(key, entry);
        }, IDLE_TIMEOUT_MS);
        entry.idle.unref();
      }
    }
  }

  private acquire(key: string, root: string, config: ServerConfig): Entry {
    if (this.closed)
      throw new LspFailure(
        'lsp_pool_closed',
        'The language server pool has stopped.',
      );
    const existing = this.servers.get(key);
    if (existing?.busy || existing?.closing)
      throw new LspFailure(
        'lsp_server_busy',
        'The language server is busy. Try again shortly.',
      );
    if (existing) {
      clearTimeout(existing.idle);
      existing.busy = true;
      return existing;
    }
    if (this.servers.size >= MAX_SERVERS)
      throw new LspFailure(
        'lsp_capacity',
        'The Station language server pool is full.',
      );
    const rpc = new LspStdio(config.command, config.args, root);
    const entry = { rpc, capabilities: this.initialize(root, rpc), busy: true };
    this.servers.set(key, entry);
    return entry;
  }

  private async initialize(root: string, rpc: LspStdio) {
    const rootUri = pathToFileURL(root).href;
    const response = await rpc.request('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        textDocument: { diagnostic: {} },
      },
    });
    if (
      !isRecord(response) ||
      !isRecord(response.capabilities) ||
      (response.capabilities.positionEncoding &&
        response.capabilities.positionEncoding !== 'utf-16')
    ) {
      throw new LspFailure(
        'lsp_initialization_failed',
        'The language server returned incompatible capabilities.',
      );
    }
    rpc.notify('initialized', {});
    return response.capabilities;
  }

  private retire(key: string, entry: Entry): Promise<void> {
    clearTimeout(entry.idle);
    entry.closing ??= entry.rpc
      .close()
      .catch(() => {
        logger.warn('Language server process tree did not confirm exit.');
      })
      .finally(() => {
        this.servers.delete(key);
      });
    return entry.closing;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all(
      [...this.servers].map(([key, entry]) => this.retire(key, entry)),
    );
  }
}
