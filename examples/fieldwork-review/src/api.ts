export const PLUGIN_NAME = 'fieldwork-review';

export interface RunSummary {
  id: string;
  /** Absent on a review created before Station kept one. */
  name?: string;
  proposalCount: number;
  createdAt: string;
  open: boolean;
}

interface ApiErrorBody {
  error?: string;
  success?: boolean;
}

export function pluginUrl(apiBase: string, projectSlug: string, suffix = '') {
  return `${apiBase}/api/plugins/${PLUGIN_NAME}/projects/${encodeURIComponent(projectSlug)}${suffix}`;
}

export async function requestJson<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json()) as T & ApiErrorBody;
  if (!response.ok || body.success === false) {
    throw Object.assign(
      new Error(body.error || `Request failed (${response.status})`),
      { refused: response.status < 500 },
    );
  }
  return body;
}

/** The server's own reason for a refusal; a fault has none to give. */
export function refusalText(error: unknown) {
  return error instanceof Error && 'refused' in error && error.refused
    ? error.message
    : null;
}

export function errorText(error: unknown) {
  return error instanceof Error
    ? error.message
    : 'The Fieldwork request failed.';
}
