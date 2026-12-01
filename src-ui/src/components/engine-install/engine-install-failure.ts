/**
 * An installer that ended badly, in plain words: the cause and what to do
 * next. The server classifies what the installer printed
 * (`EngineInstallFailure`); this says it, naming the computer the installer ran
 * on, because a phone reading this is looking at a different one.
 */
import type {
  EngineInstallFailure,
  EngineInstallTool,
} from '@kontourai/station-contracts/acp';

export interface InstallFailureWords {
  title: string;
  body: string;
  /** Where to get Node.js, for a failure that Node.js fixes. */
  nodeDownload?: string;
}

const NODE_DOWNLOAD = 'https://nodejs.org/en/download';

/** `npm` and `npx` are named as themselves; anything else Node.js provides is Node.js. */
function nodeToolName(tool: EngineInstallTool | undefined): string {
  return tool === 'npm' || tool === 'npx' ? tool : 'Node.js';
}

export function describeInstallFailure({
  failure,
  engineName,
  hostName,
}: {
  failure: EngineInstallFailure;
  engineName: string;
  hostName: string;
}): InstallFailureWords {
  const lead = `${engineName} wasn’t installed`;
  switch (failure.kind) {
    case 'missing-node':
      return {
        title: `${lead}: ${hostName} doesn’t have ${nodeToolName(failure.tool)}`,
        body: 'The installer needs Node.js, which includes npm. Install Node.js, then try again, or choose another engine.',
        nodeDownload: NODE_DOWNLOAD,
      };
    case 'missing-tool':
      return {
        title: failure.tool
          ? `${lead}: ${hostName} doesn’t have ${failure.tool}`
          : `${lead}: the installer needs a program ${hostName} doesn’t have`,
        body: failure.tool
          ? `Install ${failure.tool}, then try again, or choose another engine.`
          : 'The output below names it. Install it, then try again, or choose another engine.',
      };
    case 'network':
      return {
        title: `${lead}: ${hostName} couldn’t reach the download`,
        body: `Check ${hostName}’s internet connection and proxy settings, then try again.`,
      };
    case 'permissions':
      return {
        title: `${lead}: the installer couldn’t write to its install folder`,
        body: `The account Station runs as on ${hostName} can’t change that folder. Give that account write access, then try again.`,
      };
    case 'stopped':
      return {
        title: `${lead}: ${
          failure.exitCode === null
            ? 'the installer stopped'
            : `the installer stopped (exit ${failure.exitCode})`
        }`,
        body: 'The output below shows where it stopped. Try again, or choose another engine.',
      };
  }
}
