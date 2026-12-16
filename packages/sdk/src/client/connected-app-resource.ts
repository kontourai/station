import {
  type ClientRequestOptions,
  getClientRawEgressPolicy,
  mutateJson,
  readEnvelopeOrThrow,
} from './http';
import { createIntegration } from './integrations';

type Result =
  | {
      state:
        | 'unsupported'
        | 'preview-off'
        | 'unconfigured'
        | 'disabled'
        | 'sign-in'
        | 'connected'
        | 'mismatch'
        | 'forbidden';
    }
  | { state: 'ready'; text: string };

/** Capture one host selection for the entire sign-in and refresh lifetime. */
export function createConnectedAppResource({
  id,
  displayName,
  endpoint,
  uri,
}: {
  id: string;
  displayName: string;
  endpoint: string;
  uri: string;
}) {
  const host = getClientRawEgressPolicy();
  if (!host || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(id))
    throw new Error('A current Station and source are required.');
  const { apiBase, authorityKey } = host;
  const url = `${apiBase}/integrations/${id}`;
  const options: ClientRequestOptions = {
    ...(authorityKey ? { requestScope: { apiBase, authorityKey } } : {}),
    redirect: 'error',
    timeoutMs: 30000,
  };
  function current() {
    if (!host?.isCurrent()) throw new Error('The active Station changed.');
  }
  async function request<T>(operation: () => Promise<T>) {
    current();
    const result = await operation();
    current();
    return result;
  }
  async function resource(
    action: 'read' | 'status',
    signal?: AbortSignal,
  ): Promise<Result> {
    return request(async (): Promise<Result> => {
      const response = await mutateJson(
        `${url}/app-resource`,
        'POST',
        {
          ...options,
          signal,
          readOnly: true,
          maxResponseBytes: 17 * 1024 * 1024,
        },
        { endpoint, uri, action },
      );
      if (response.status === 404) {
        const error = await response.json().catch(() => null);
        return {
          state:
            error &&
            typeof error === 'object' &&
            'code' in error &&
            error.code === 'feature_preview_disabled'
              ? 'preview-off'
              : 'unsupported',
        };
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        return { state: 'forbidden' };
      }
      const result = await readEnvelopeOrThrow<Result>(response);
      if (!result) throw new Error('Missing resource status');
      return result;
    });
  }
  async function account<T>(path: string, body?: Record<string, unknown>) {
    return request(async () =>
      readEnvelopeOrThrow<T>(
        await mutateJson(url + path, body ? 'POST' : 'DELETE', options, body),
      ),
    );
  }
  return {
    isCurrent: () => host.isCurrent(),
    status: (signal?: AbortSignal) => resource('status', signal),
    read: (signal?: AbortSignal) => resource('read', signal),
    /** Call only after displaying the destination and obtaining approval. Never overwrite a saved definition. */
    async connect() {
      let status = await resource('status');
      if (status.state === 'unconfigured') {
        await request(() =>
          createIntegration(
            apiBase,
            {
              id,
              displayName,
              kind: 'mcp',
              transport: 'streamable-http',
              endpoint,
              appResourceUri: uri,
              credentialOwnership: { owner: 'principal' },
              contentTrust: 'untrusted',
            },
            options,
          ),
        );
        status = await resource('status');
        if (status.state === 'disabled') {
          await account('/enabled', { enabled: true });
          status = await resource('status');
        }
      }
      if (status.state !== 'sign-in') return status;
      const auth = await account<{ authorizationUrl: string }>(
        '/oauth/authorize',
        { mode: 'remote' },
      );
      if (!auth || new URL(auth.authorizationUrl).protocol !== 'https:')
        throw new Error('Secure sign-in is unavailable');
      return {
        state: 'authorize' as const,
        authorizationUrl: auth.authorizationUrl,
      };
    },
    async finish(callbackUrl: string) {
      await account('/oauth/callback', { callbackUrl });
      return resource('status');
    },
    async disconnect() {
      const status = await resource('status');
      if (status.state !== 'connected' && status.state !== 'sign-in')
        throw new Error('The connected source has changed.');
      await account('/account');
    },
  };
}
