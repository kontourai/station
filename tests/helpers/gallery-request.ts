import {
  type AuthenticatedE2ERequest,
  createAuthenticatedE2ERequest as createRequest,
} from './authenticated-request';
import { writePreviewFixture } from './preview-write';

/**
 * The Gallery sets up and cleans up hundreds of screens as one signed-in user.
 * On a fast runner that passes Station's 300 writes a minute, so a write the
 * budget refused waits as long as Station asks and runs once more.
 */
export function createAuthenticatedE2ERequest(
  ...args: Parameters<typeof createRequest>
): AuthenticatedE2ERequest {
  const request = createRequest(...args);
  return {
    get: request.get,
    delete: (url, options) =>
      writePreviewFixture(() => request.delete(url, options)),
    patch: (url, options) =>
      writePreviewFixture(() => request.patch(url, options)),
    post: (url, options) =>
      writePreviewFixture(() => request.post(url, options)),
    put: (url, options) => writePreviewFixture(() => request.put(url, options)),
  };
}
