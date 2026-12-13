import { PERSONAL_BOARD_SURFACE } from '@kontourai/station-contracts/personal-board';
import {
  getPersonalBoard,
  listPersonalLayouts,
  proposePersonalBoard,
} from '@kontourai/station-sdk/client';
import {
  inspectPersonalBoardDefinition,
  personalBoardSlugSchema,
} from '@kontourai/station-sdk/personal-board';
import {
  fromJsonSchema,
  type JsonSchemaType,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { personalBoardProposalSchema } from '../routes/schemas/schema-definitions/personal-board.js';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import {
  controlRequestOptions,
  jsonToolResult,
  resolveControlApiBase,
  toToolEnvelope,
} from './station-control-shared.js';

export function registerPersonalBoardTools(server: StationControlToolRegistry) {
  server.tool(
    'list_personal_boards',
    'List your saved Personal Boards.',
    {},
    async () =>
      jsonToolResult(
        await toToolEnvelope(
          listPersonalLayouts(resolveControlApiBase(), controlRequestOptions()),
        ),
      ),
  );
  server.tool(
    'get_personal_board',
    'Read a Personal Board and its revision. Use inspectSurface for rules and issues, expectedRevision for staleness, or candidate to validate a draft.',
    {
      slug: z.string().min(1).optional(),
      inspectSurface: z.boolean().optional(),
      expectedRevision: z.string().length(64).optional(),
      candidate: z.unknown().optional(),
    },
    async ({ slug, inspectSurface, expectedRevision, candidate }) => {
      const dryRun =
        candidate === undefined
          ? undefined
          : inspectPersonalBoardDefinition(candidate);
      const candidateDiagnostics = dryRun && {
        valid: dryRun.definition !== null,
        issues: dryRun.issues,
      };
      if (!slug) {
        if (expectedRevision !== undefined || (!inspectSurface && !dryRun))
          return jsonToolResult({
            success: false,
            error:
              'Supply a Board slug for a revision check or read, or request surface rules or candidate validation.',
          });
        return jsonToolResult({
          success: true,
          data: {
            surface: PERSONAL_BOARD_SURFACE,
            candidate: candidateDiagnostics,
          },
        });
      }
      const result = await toToolEnvelope(
        getPersonalBoard(resolveControlApiBase(), slug, {
          ...controlRequestOptions(),
          inspectSurface:
            inspectSurface || expectedRevision !== undefined || dryRun
              ? true
              : undefined,
          expectedRevision,
        }),
      );
      return jsonToolResult(
        result.success && candidateDiagnostics
          ? {
              ...result,
              data: { ...result.data, candidate: candidateDiagnostics },
            }
          : result,
      );
    },
  );
  const proposalInput = personalBoardProposalSchema.extend({
    slug: personalBoardSlugSchema,
  });
  server.toolWithSchema(
    'propose_personal_board',
    'Draft a Personal Board. Use revision:null for a new slug or the current revision for an edit. Preserve untouched sections. Use live sections for live data. Share /boards/<slug> and ask the owner to Preview and Apply.',
    fromJsonSchema(zodToJsonSchema(proposalInput) as JsonSchemaType),
    async (raw) => {
      const { slug, ...input } = proposalInput.parse(raw);
      const result = await toToolEnvelope(
        proposePersonalBoard(
          resolveControlApiBase(),
          slug,
          input,
          controlRequestOptions(),
        ),
      );
      return jsonToolResult({
        ...result,
        openPath: `/boards/${encodeURIComponent(slug)}`,
        state: result.success
          ? 'proposed'
          : result.outcome === 'indeterminate'
            ? 'unconfirmed'
            : 'refused',
      });
    },
  );
}
