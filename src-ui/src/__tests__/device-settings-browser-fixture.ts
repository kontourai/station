import type { Plugin } from 'esbuild';

const namespace = 'device-settings-fixture';

export const deviceSettingsStub: Plugin = {
  name: namespace,
  setup(builder) {
    builder.onResolve(
      { filter: /(^|\/)DeviceSettingsContext(\.tsx)?$/ },
      () => ({
        path: 'DeviceSettingsContext',
        namespace,
      }),
    );
    builder.onLoad({ filter: /^DeviceSettingsContext$/, namespace }, () => ({
      contents: `
        const settings = { chatReturnBehavior: 'newline' };
        const actions = { setDeviceSetting: () => {} };
        export const useDeviceSettings = () => settings;
        export const useDeviceSettingsActions = () => actions;
      `,
      loader: 'js',
    }));
  },
};
