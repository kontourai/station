/**
 * `declare_pull_request` (#3161, epic #3167) and `declare_file`: an agent on
 * ANY engine tells Station "this session's turn produced this pull request",
 * or this file.
 *
 * Station's own engine declares an output with its native `declare_output`
 * tool. Claude Code, Codex and ACP agents have no such call, so their pull
 * requests never reached the Task, and their files stayed behind in a folder.
 * These tools write the same declared-output
 * record that native call writes, for the verified caller's own session and
 * the turn it is running now. The declaration lands when that turn completes
 * and is dropped if the turn aborts; a person then keeps it onto a Task.
 *
 * Authority never comes from arguments: the REST side
 * (`routes/orchestration/declare-pull-request.ts`) derives the session from
 * the verified caller. The arguments are the pull request's identity, in the
 * exact shape the conversation link routes accept, or a file's path.
 *
 * Loaded by the stdio station-control child too, so it imports nothing from
 * Station's services: it speaks REST (`api`).
 */
import { z } from 'zod';

import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

/** Where Station serves the tool's REST side. */
const DECLARE_PULL_REQUEST_API_PATH =
  '/api/orchestration/station-control/declare-pull-request';

const DECLARATION_RESULT =
  '`declared` is pending until this turn succeeds. Retry after abort, interruption, error or restart. `already-declared` needs no action. `no-active-turn` means no turn is running.';

const DECLARE_PULL_REQUEST_DESCRIPTION = `Declare each PR this session opened or updated in its own repo by exact forge identity. Only a person keeps it on a Task. This call never links, keeps or closes a PR. ${DECLARATION_RESULT}`;

const DECLARE_FILE_API_PATH = '/api/orchestration/station-control/declare-file';

const DECLARE_FILE_DESCRIPTION = `Hand over each finished file for the person (report, image, export). Exclude code, tests, config, logs and merely edited files. Use a regular file up to 5 MB in this session's folder, no links. The chat keeps the version at call time, even if the folder disappears. Declare again after edits. ${DECLARATION_RESULT}`;

const declareFileShape = {
  path: z.string().min(1).max(4096).describe('Relative or absolute path.'),
  mediaType: z.string().min(1).max(160).optional().describe('MIME type.'),
  label: z.string().min(1).max(240).optional().describe('Display name.'),
};

const declarePullRequestShape = {
  provider: z.string().min(1).max(255).describe('github or gitlab'),
  host: z.string().min(1).max(255).describe('Forge host, e.g. github.com'),
  repository: z
    .object({
      owner: z.string().min(1).max(255),
      name: z.string().min(1).max(255),
    })
    .strict(),
  ref: z
    .string()
    .regex(/^[1-9]\d*$/)
    .max(32)
    .describe('PR number.'),
  label: z.string().min(1).max(240).optional().describe('Display label.'),
};

async function declarePullRequest(args: {
  provider: string;
  host: string;
  repository: { owner: string; name: string };
  ref: string;
  label?: string;
}): Promise<unknown> {
  // `api` forwards this call's caller credential; the route re-verifies it.
  return api(DECLARE_PULL_REQUEST_API_PATH, {
    method: 'POST',
    body: JSON.stringify(args),
  });
}

export function registerDeclareTools(registry: StationControlToolRegistry) {
  registry.tool(
    'declare_pull_request',
    DECLARE_PULL_REQUEST_DESCRIPTION,
    declarePullRequestShape,
    async (args) => jsonToolResult(await declarePullRequest(args)),
  );
  registry.tool(
    'declare_file',
    DECLARE_FILE_DESCRIPTION,
    declareFileShape,
    async (args) =>
      jsonToolResult(
        await api(DECLARE_FILE_API_PATH, {
          method: 'POST',
          body: JSON.stringify(args),
        }),
      ),
  );
}
