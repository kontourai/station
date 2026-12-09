import { z } from 'zod';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type {
  LspOperation,
  LspPoolService,
} from '../../services/lsp/lsp-pool-service.js';
import { LspFailure } from '../../services/lsp/lsp-stdio.js';
import { currentNativeExecutionWorkspace } from '../conversation/native-execution-workspace.js';
import { currentNativeForegroundRelay } from '../conversation/native-foreground-invocation.js';
import type { ITool } from '../types.js';

const LSP_OPERATIONS: readonly LspOperation[] = [
  'definition',
  'references',
  'hover',
  'diagnostics',
];
const descriptions = {
  definition: 'Find the definition of a symbol in the current workspace.',
  references: 'Find references to a symbol in the current workspace.',
  hover: 'Read the language server’s information about a symbol.',
  diagnostics: 'Read the language server’s diagnostics for a workspace file.',
} satisfies Record<LspOperation, string>;
const coordinate = z.number().int().min(0).max(1_000_000);
const coordinateSchema = { type: 'integer', minimum: 0, maximum: 1_000_000 };
const fileInput = z.object({ path: z.string().min(1).max(1024) }).strict();
const symbolInput = fileInput.extend({
  line: coordinate,
  character: coordinate,
});

function currentWorkspace() {
  return currentNativeExecutionWorkspace() ?? currentNativeForegroundRelay();
}

export function loadLspTools(
  preview: FeaturePreviewSelector,
  pool: LspPoolService,
): ITool[] {
  if (!currentWorkspace()?.workspaceRoot) return [];
  return preview.select({
    disabled: () => [],
    enabled: () =>
      LSP_OPERATIONS.map((operation) => ({
        name: `lsp_${operation}`,
        description: descriptions[operation],
        replay: 'safe' as const,
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              maxLength: 1024,
              description: 'File path relative to the session workspace.',
            },
            ...(operation === 'diagnostics'
              ? {}
              : {
                  line: {
                    ...coordinateSchema,
                    description: 'Zero-based line.',
                  },
                  character: {
                    ...coordinateSchema,
                    description: 'Zero-based UTF-16 character offset.',
                  },
                }),
          },
          required:
            operation === 'diagnostics'
              ? ['path']
              : ['path', 'line', 'character'],
          additionalProperties: false,
        },
        execute: (input: unknown) =>
          preview.select({
            disabled: async () => ({
              isError: true,
              ...new FeaturePreviewDisabledError(
                'lsp-code-intelligence',
                'LSP code intelligence',
              ).refusal,
            }),
            enabled: async () => {
              try {
                const root = currentWorkspace()?.workspaceRoot;
                if (!root)
                  throw new LspFailure(
                    'lsp_workspace_unavailable',
                    'A current authorized workspace is required.',
                  );
                if (operation === 'diagnostics') {
                  const parsed = fileInput.safeParse(input);
                  if (!parsed.success) throw invalidInput();
                  return {
                    result: await pool.query(root, operation, parsed.data),
                  };
                }
                const parsed = symbolInput.safeParse(input);
                if (!parsed.success) throw invalidInput();
                const { path, line, character } = parsed.data;
                return {
                  result: await pool.query(root, operation, {
                    path,
                    position: { line, character },
                  }),
                };
              } catch (error) {
                return {
                  isError: true,
                  code:
                    error instanceof LspFailure
                      ? error.code
                      : 'lsp_workspace_unavailable',
                  error:
                    error instanceof LspFailure
                      ? error.message
                      : 'The language server is unavailable.',
                };
              }
            },
          }),
      })),
  });
}

function invalidInput(): LspFailure {
  return new LspFailure(
    'lsp_input_invalid',
    'Supply a workspace-relative path and, for symbol queries, a zero-based line and character.',
  );
}
