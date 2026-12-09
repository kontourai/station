import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import { StationHttpError } from '../client/api-error-message';
import { updateFeaturePreview } from '../query-domains/featurePreviews';

describe('updateFeaturePreview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('a refusal the route marked as made before storing carries its status and persisted: false', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({
        success: false,
        error: 'That preview is not offered',
        persisted: false,
      }),
    } as Response);
    const error = await updateFeaturePreview({
      id: 'gone',
      enabled: true,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StationHttpError);
    expect(error).toMatchObject({
      status: 404,
      persisted: false,
      message: 'That preview is not offered',
    });
  });

  it('a failure without the marker is not believed to have stored nothing', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ success: false, error: 'Something broke' }),
    } as Response);
    const error = await updateFeaturePreview({
      id: 'x',
      enabled: true,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StationHttpError);
    expect((error as StationHttpError).persisted).toBeUndefined();
  });
});
