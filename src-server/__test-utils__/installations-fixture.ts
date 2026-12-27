import { Installations } from '../services/engines/installations.js';

/** A Station's record of installations for a test that needs no terminal. */
export const installationsFixture = (home: string) =>
  new Installations({
    home,
    projectId: '.engine-install',
    terminals: () => undefined,
    describe: async () => ({ exitCode: null }),
    serverStart: 'fixture',
  });
