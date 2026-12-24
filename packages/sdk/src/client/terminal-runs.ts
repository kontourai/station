/**
 * Commands an agent asked to run in a terminal (#3994, `terminal_run`) and
 * the person's answer to each. Every run is approved or declined on its own;
 * approving one never approves the next. Then the Project's own terminal
 * sessions and package scripts, apart from `projects.ts`, which Home loads.
 */
import { type ClientRequestOptions, getJson, mutateJson } from './http';
import { unwrapProjectResponse as unwrapOrThrow } from './project-response';

export type TerminalRunState =
  | 'needs_approval'
  | 'declined'
  | 'expired'
  | 'starting'
  | 'running'
  | 'exited'
  | 'failed';

export interface TerminalRun {
  runId: string;
  state: TerminalRunState;
  /** Exactly what runs. */
  command: string;
  /** The absolute directory it runs in. */
  cwd: string;
  conversationId: string;
  projectSlug: string;
  /** The terminal session binding it runs in (`thread:<session id>`). */
  bindingKey: string;
  createdAt: string;
  /** An unanswered request expires then. */
  expiresAt: string;
  terminalId?: string;
  exitCode?: number | null;
  signal?: number;
  failure?: string;
}

/**
 * `GET /api/terminal/runs?conversationId=` — the conversation's runs that
 * wait for an answer or are still starting or running. Empty when this
 * Station has no terminal runs (404).
 */
export async function listConversationTerminalRuns(
  apiBase: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<TerminalRun[]> {
  const response = await getJson(
    `${apiBase}/api/terminal/runs?conversationId=${encodeURIComponent(conversationId)}`,
    opts,
  );
  if (response.status === 404) return [];
  return (
    await unwrapOrThrow<{ runs: TerminalRun[] }>(
      response,
      'Failed to list terminal runs',
    )
  ).runs;
}

/** `POST /api/terminal/runs/:runId/approve` — runs this one command once. */
export async function approveTerminalRun(
  apiBase: string,
  runId: string,
  opts?: ClientRequestOptions,
): Promise<TerminalRun> {
  return unwrapOrThrow<TerminalRun>(
    await mutateJson(
      `${apiBase}/api/terminal/runs/${encodeURIComponent(runId)}/approve`,
      'POST',
      opts,
    ),
    'Failed to approve the command',
  );
}

/** `POST /api/terminal/runs/:runId/decline` — the command never runs. */
export async function declineTerminalRun(
  apiBase: string,
  runId: string,
  opts?: ClientRequestOptions,
): Promise<TerminalRun> {
  return unwrapOrThrow<TerminalRun>(
    await mutateJson(
      `${apiBase}/api/terminal/runs/${encodeURIComponent(runId)}/decline`,
      'POST',
      opts,
    ),
    'Failed to decline the command',
  );
}

/** Exact terminal identity confirmed terminated by a project-bound request. */
export interface ProjectTerminalCloseResult {
  sessionId: string;
  projectSlug: string;
  terminalId: string;
}

/** `DELETE /api/projects/:slug/terminals/:terminalId` — terminate one Project terminal. */
export async function closeProjectTerminal(
  apiBase: string,
  projectSlug: string,
  terminalId: string,
  opts?: ClientRequestOptions,
): Promise<ProjectTerminalCloseResult> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminals/${encodeURIComponent(terminalId)}`,
    'DELETE',
    opts,
  );
  return unwrapOrThrow<ProjectTerminalCloseResult>(
    response,
    'Failed to close terminal',
  );
}

/**
 * `POST /api/projects/:slug/terminal-sessions` with `adopt` — a binding's
 * (the Project's, unless `bindingKey` names another) running shell, or a new
 * one when it has none. The server
 * serializes opens, so two views opening an empty binding at once get the
 * same shell. Null when this Station predates `adopt` (404 or the strict
 * schema's 400); the caller then opens through the terminal socket.
 */
export async function openOrAdoptProjectShell(
  apiBase: string,
  projectSlug: string,
  size: { cols: number; rows: number; bindingKey?: string },
  opts?: ClientRequestOptions,
): Promise<{ terminalId: string; ordinal?: number; adopted: boolean } | null> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-sessions`,
    'POST',
    opts,
    { bindingKey: 'project', ...size, adopt: true },
  );
  if (response.status === 404 || response.status === 400) return null;
  const record = await unwrapOrThrow<{
    terminalId: string;
    ordinal?: number;
    adopted?: boolean;
  }>(response, 'Failed to open terminal');
  return {
    terminalId: record.terminalId,
    ...(record.ordinal !== undefined && { ordinal: record.ordinal }),
    adopted: record.adopted === true,
  };
}

/**
 * `DELETE /api/projects/:slug/terminal-sessions/:id?bindingKey=` — ends a
 * terminal session in any binding the caller may operate (a thread's agent
 * command, say); its output stays readable.
 */
export async function closeProjectTerminalSession(
  apiBase: string,
  projectSlug: string,
  terminalId: string,
  bindingKey: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-sessions/${encodeURIComponent(terminalId)}?bindingKey=${encodeURIComponent(bindingKey)}`,
    'DELETE',
    opts,
  );
  await unwrapOrThrow(response, 'Failed to stop the command');
}

/** A package script the script runner can start, by name. */
export interface ProjectTerminalScript {
  name: string;
  /** The script's command line, for display. */
  command: string;
}

/**
 * `GET /api/projects/:slug/terminal-scripts` — the Project binding's package
 * scripts and the package manager that runs them. Null when this Station
 * predates the script runner (404).
 */
export async function listProjectTerminalScripts(
  apiBase: string,
  projectSlug: string,
  opts?: ClientRequestOptions,
  bindingKey = 'project',
): Promise<{
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  scripts: ProjectTerminalScript[];
} | null> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-scripts?bindingKey=${encodeURIComponent(bindingKey)}`,
    opts,
  );
  if (response.status === 404) return null;
  return unwrapOrThrow(response, 'Failed to list scripts');
}

/**
 * `POST /api/projects/:slug/terminal-scripts` — runs one package script by
 * name as a command terminal session in the Project binding.
 */
export async function runProjectTerminalScript(
  apiBase: string,
  projectSlug: string,
  script: string,
  opts?: ClientRequestOptions,
  bindingKey = 'project',
): Promise<{ terminalId: string }> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-scripts`,
    'POST',
    opts,
    { bindingKey, script },
  );
  const record = await unwrapOrThrow<{ terminalId: string }>(
    response,
    'Failed to run script',
  );
  return { terminalId: record.terminalId };
}
