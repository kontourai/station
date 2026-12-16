// Keep plugin-only imports and their preload lists out of the startup module.
export async function installPluginSharedModules(
  shared: Record<string, unknown>,
) {
  const [sdk, components, agentSdk, sdkClient, voiceSdk, zod, dompurify] =
    await Promise.all([
      import('@kontourai/station-sdk'),
      import('../components/modals/UserDetailModal'),
      import('@kontourai/station-sdk/agent'),
      import('@kontourai/station-sdk/client'),
      import('@kontourai/station-sdk/voice'),
      import('zod/v3'),
      import('dompurify'),
    ]);
  const DOMPurify = dompurify.default;
  shared['@kontourai/station-sdk'] = sdk;
  shared['@kontourai/station-components'] = {
    UserDetailModal: components.UserDetailModal,
  };
  shared['@kontourai/station-sdk/agent'] = agentSdk;
  shared['@kontourai/station-sdk/client'] = sdkClient;
  shared['@kontourai/station-sdk/voice'] = voiceSdk;
  shared.zod = zod;
  // Plugins call `require('dompurify')` as a function *and* reach for its
  // named members, so the bridge value keeps both shapes.
  shared.dompurify = Object.assign(
    (dirty: string, cfg?: Parameters<typeof DOMPurify.sanitize>[1]) =>
      DOMPurify.sanitize(dirty, cfg),
    {
      ...DOMPurify,
      default: DOMPurify,
      __esModule: true,
    },
  );
}
