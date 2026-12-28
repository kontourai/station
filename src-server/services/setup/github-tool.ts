/**
 * GitHub's own tool, `gh`, for a computer without it. Station fetches exactly
 * the build pinned here from GitHub's release page, checks its length and
 * SHA-256, and keeps the one program in its own home. It writes nothing
 * anywhere else, and the person's own `gh` always comes first.
 *
 * A new version is a new pin in a reviewed change. A copy that is there and
 * older is replaced after the update that brought the pin.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { InstallationResult } from '@kontourai/station-contracts/acp';
import type { GitHubToolFailure } from '@kontourai/station-contracts/github-tool';
import { createLogger } from '../../utils/logger.js';
import type { Installations } from '../engines/installations.js';
import {
  defaultManagedInstallDeps,
  extractVetted,
  locateRuntime,
  type ManagedInstallDeps,
} from '../engines/managed-install.js';
import {
  downloadPinnedArtifact,
  PinnedArtifactError,
} from '../infra/pinned-artifact.js';
import { githubToolFolder } from './station-tools.js';

const logger = createLogger({ name: 'github-tool' });

interface Build {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * Read on 2026-12-27 from `gh_2.108.0_checksums.txt` and, again, from the
 * digests of the release's own files.
 */
const VERSION = '2.108.0';
const RELEASE = `https://github.com/cli/cli/releases/download/v${VERSION}/`;
/** Where GitHub keeps its releases' files; nothing else is followed. */
const FILES_HOST = 'release-assets.githubusercontent.com';
const BUILDS: Readonly<Record<string, Build>> = {
  'darwin-arm64': {
    file: `gh_${VERSION}_macOS_arm64.zip`,
    bytes: 14_320_655,
    sha256: '1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509',
  },
  'darwin-x64': {
    file: `gh_${VERSION}_macOS_amd64.zip`,
    bytes: 15_944_025,
    sha256: '6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4',
  },
  'linux-arm64': {
    file: `gh_${VERSION}_linux_arm64.tar.gz`,
    bytes: 13_866_349,
    sha256: '46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02',
  },
  'linux-x64': {
    file: `gh_${VERSION}_linux_amd64.tar.gz`,
    bytes: 15_257_291,
    sha256: '09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e',
  },
  'win32-arm64': {
    file: `gh_${VERSION}_windows_arm64.zip`,
    bytes: 13_839_077,
    sha256: 'b5c83ab9c836e89ebbe779902495565903b9eddf98688c7bf4af8898693c087e',
  },
  'win32-x64': {
    file: `gh_${VERSION}_windows_amd64.zip`,
    bytes: 15_420_133,
    sha256: 'fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7',
  },
};

export const GITHUB_TOOL = { id: 'gh', name: 'GitHub’s tool' } as const;

export interface GitHubToolDeps
  extends Pick<
    ManagedInstallDeps,
    'platform' | 'arch' | 'fetch' | 'listEntries' | 'extract'
  > {
  version: string;
  builds: Readonly<Record<string, Build>>;
}

const FAILURES: Readonly<Record<string, GitHubToolFailure>> = {
  'download-failed': 'unreachable',
  'size-mismatch': 'not-as-published',
  'integrity-mismatch': 'not-as-published',
  'unsafe-entry-name': 'not-as-published',
  'tree-verification-failed': 'not-as-published',
};

export class GitHubTool {
  readonly version: string;
  private readonly deps: GitHubToolDeps;
  private readonly program: string;
  private readonly record: string;
  private received: number | undefined;
  private lastFailure: GitHubToolFailure | undefined;

  constructor(
    private readonly home: string,
    deps: Partial<GitHubToolDeps> = {},
  ) {
    this.deps = {
      ...defaultManagedInstallDeps(),
      version: VERSION,
      builds: BUILDS,
      ...deps,
    };
    this.version = this.deps.version;
    const folder = githubToolFolder(home);
    this.program = join(
      folder,
      this.deps.platform === 'win32' ? 'gh.exe' : 'gh',
    );
    this.record = join(dirname(folder), 'version.json');
  }

  /** The build for this computer, or undefined when GitHub publishes none. */
  get build(): Build | undefined {
    return this.deps.builds[`${this.deps.platform}-${this.deps.arch}`];
  }

  /** How far the download is, while one runs. */
  get progress(): number | undefined {
    return this.received;
  }

  get failure(): GitHubToolFailure | undefined {
    return this.lastFailure;
  }

  /** The version Station fetched earlier, or undefined. */
  installed(): string | undefined {
    try {
      const { version } = JSON.parse(readFileSync(this.record, 'utf8')) as {
        version?: unknown;
      };
      return typeof version === 'string' && statSync(this.program).isFile()
        ? version
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Fetches it and puts it in place; what happened is in the result. */
  async fetch(signal?: AbortSignal): Promise<InstallationResult> {
    this.lastFailure = undefined;
    this.received = 0;
    try {
      await this.place(signal);
      return { exitCode: 0 };
    } catch (error) {
      if (signal?.aborted) return { exitCode: null };
      const { reason } = error as { reason?: string };
      this.lastFailure = FAILURES[reason ?? ''] ?? 'not-saved';
      logger.warn('GitHub’s tool was not fetched', { error });
      return { exitCode: null, reason: this.lastFailure };
    } finally {
      this.received = undefined;
    }
  }

  private async place(signal: AbortSignal | undefined): Promise<void> {
    const { build, deps } = this;
    if (!build) throw new PinnedArtifactError('download-failed', 'No build');
    const tools = join(this.home, 'tools');
    mkdirSync(tools, { recursive: true, mode: 0o700 });
    // Whatever a hard stop left of an earlier one.
    for (const name of readdirSync(tools))
      if (name.startsWith('.gh-'))
        rmSync(join(tools, name), { recursive: true, force: true });
    const staging = join(tools, `.gh-${randomUUID().slice(0, 8)}`);
    mkdirSync(staging, { mode: 0o700 });
    try {
      const archive = join(staging, 'archive');
      await downloadPinnedArtifact({
        fetch: deps.fetch,
        url: `${RELEASE}${build.file}`,
        dest: archive,
        bytes: build.bytes,
        sha256: build.sha256,
        sourceName: 'GitHub',
        forwardsTo: FILES_HOST,
        ...(signal ? { signal } : {}),
        onProgress: (received) => {
          this.received = received;
        },
      });
      const unpacked = join(staging, 'unpacked');
      await extractVetted(deps, archive, unpacked);
      signal?.throwIfAborted();
      const fresh = locateRuntime(unpacked, 'gh', deps.platform);
      chmodSync(fresh, 0o755);
      const next = join(staging, 'version.json');
      const sha256 = createHash('sha256')
        .update(readFileSync(fresh))
        .digest('hex');
      writeFileSync(next, JSON.stringify({ version: this.version, sha256 }));
      mkdirSync(dirname(this.program), { recursive: true, mode: 0o700 });
      // Windows can't write over a program that runs, but it can move it away.
      if (deps.platform === 'win32')
        try {
          renameSync(this.program, join(staging, 'before.exe'));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      renameSync(fresh, this.program);
      renameSync(next, this.record);
    } finally {
      try {
        rmSync(staging, { recursive: true, force: true });
      } catch {
        // One that still runs on Windows; the next fetch clears it away.
      }
    }
  }
}

/**
 * After an update of Station: a copy it fetched earlier becomes the version
 * this Station pins. The person agreed to the tool once; it takes the ordinary
 * place of an installation, and a failure leaves the old copy in use.
 */
export async function renewGitHubTool(
  tool: GitHubTool,
  installations: Installations,
): Promise<boolean> {
  const installed = tool.installed();
  if (!installed || installed === tool.version || !tool.build) return false;
  const { number } = await installations.read();
  return installations.download(number, {
    tool: GITHUB_TOOL,
    allowed: () => true,
    run: (signal) => tool.fetch(signal),
  });
}
