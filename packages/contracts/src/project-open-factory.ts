/**
 * What a Project's Open Factory declaration asks for, as Station shows it
 * (`GET /api/projects/:slug/open-factory`).
 *
 * Station reads `factory.yaml` at the Project's verified checkout root only
 * when a person asks, through the published Flow Agents inspector
 * (`@kontourai/flow-agents/open-factory-inspection`, Open Factory Spec 0.2.0).
 * The inspector runs nothing, resolves no secrets, fetches nothing and writes
 * nothing; neither does Station. `executionApproval` is always
 * `'not-granted'`: a complete inspection describes the declaration, it does
 * not authorize running it.
 *
 * This is Station's own projection of the inspector's result, not a copy of
 * it: names, references, digests and bounded verbatim text. The inspector
 * does not resolve secret names. Long verbatim text is cut
 * at {@link PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS} characters and ends in `…`.
 */

export const PROJECT_OPEN_FACTORY_VERSION = 'station.project-open-factory/v1';

/**
 * The catalog entry that offers the Project settings section: a graduated
 * Feature Preview, listed (always on) only by Stations that serve the read.
 */
export const PROJECT_OPEN_FACTORY_PREVIEW_ID = 'open-factory-inspection';

/** Longest verbatim text (prompts, conditions, commands) carried per field. */
export const PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS = 2000;

/** Diagnostics kept per inspection; the rest are counted in `droppedDiagnostics`. */
export const PROJECT_OPEN_FACTORY_MAX_DIAGNOSTICS = 200;

/** Blueprint stages Station asks the inspector to accept across all scopes. */
export const PROJECT_OPEN_FACTORY_MAX_STAGES = 200;

/**
 * - `complete`: every declared resource was read, validated and resolved locally.
 * - `incomplete`: nothing invalid, but something is unresolved, unsupported or refused.
 * - `invalid`: the declaration breaks a rule of the pinned spec or schemas.
 * - `unsupported`: `schemaVersion` is not the supported version; no inventory.
 */
export type ProjectOpenFactoryStatus =
  | 'complete'
  | 'incomplete'
  | 'invalid'
  | 'unsupported';

/**
 * - `invalid`: breaks the pinned spec or schemas.
 * - `unsupported`: valid Open Factory content this inspector does not support.
 * - `unresolved`: depends on something only a runtime can resolve (a hosted shared component).
 * - `refused`: not read (a link, special file, path outside the root, or a size or count limit).
 */
export type ProjectOpenFactoryDiagnosticCategory =
  | 'invalid'
  | 'unsupported'
  | 'unresolved'
  | 'refused';

export interface ProjectOpenFactoryDiagnostic {
  severity: 'error' | 'warning';
  category: ProjectOpenFactoryDiagnosticCategory;
  /** Stable machine-readable code, for example `reference.missing`. */
  code: string;
  message: string;
  /** What the author can do next. */
  hint: string;
  /** Factory-relative POSIX path. */
  file: string | null;
  /** JSON Pointer into the file's YAML document or frontmatter. */
  pointer: string | null;
  line: number | null;
  column: number | null;
  /** The SPEC.md section or pinned schema location that states the rule. */
  rule: string | null;
}

/** A setting resolved locally, or one only a runtime could resolve. */
export type ProjectOpenFactorySetting<T> =
  | { resolved: true; value: T }
  | { resolved: false; reason: string };

export interface ProjectOpenFactoryRepository {
  owner: string;
  name: string;
  codeForge: string | null;
}

export interface ProjectOpenFactoryMcpServer {
  name: string;
  transport: 'stdio' | 'remote';
  command: string | null;
  args: string[];
  /** Scheme, host and path only. */
  url: string | null;
  /** Names only; values are never read. */
  envNames: string[];
  /** Names only; values are never read. */
  headerNames: string[];
}

export interface ProjectOpenFactoryNetworkPolicy {
  /** `deny-all`: every non-platform host is denied. `none`: no policy applies. */
  mode: 'none' | 'deny-all' | 'hosts';
  allowedHosts: string[];
  deniedHosts: string[];
}

export interface ProjectOpenFactoryHook {
  format: string;
  path: string;
  repository: ProjectOpenFactoryRepository | null;
  /** Which declaration contributed it; `null` in the capabilities summary. */
  origin: 'worker' | 'workerDefaults' | 'factory' | null;
}

export type ProjectOpenFactoryModelSelection =
  | { kind: 'model'; model: string }
  | {
      kind: 'harness';
      /** `null`: the runtime's default harness. */
      type: string | null;
      /** `''` defers to the harness's own default; `null`: none was set. */
      model: string | null;
      reasoningLevel: string | null;
      /** The secret named for harness authentication, if any. */
      authSecret: string | null;
      /** A changed harness type inherits fields set for a different one. */
      mixesHarnessTypes: boolean;
    };

/** Effective execution after `workerDefaults` → worker → automation. */
export interface ProjectOpenFactoryExecution {
  selection: ProjectOpenFactorySetting<ProjectOpenFactoryModelSelection>;
  runner: ProjectOpenFactorySetting<string | null>;
  secrets: ProjectOpenFactorySetting<string[]>;
  mcpServers: ProjectOpenFactorySetting<ProjectOpenFactoryMcpServer[]>;
  requiredRepos: ProjectOpenFactorySetting<ProjectOpenFactoryRepository[]>;
  networkPolicy: ProjectOpenFactorySetting<ProjectOpenFactoryNetworkPolicy>;
  hooks: ProjectOpenFactoryHook[];
}

export interface ProjectOpenFactoryDigest {
  sha256: string;
  bytes: number;
}

export type ProjectOpenFactoryWorkerRole =
  | 'foreman'
  | 'triage'
  | 'spec'
  | 'implement'
  | 'review'
  | 'verify'
  | 'custom';

export interface ProjectOpenFactorySkill {
  name: string;
  file: string;
  /** `factory`: every worker sees it; `worker`: only `worker` does. */
  scope: 'factory' | 'worker';
  worker: string | null;
  description: string | null;
}

export interface ProjectOpenFactoryWorker {
  name: string;
  file: string;
  description: string | null;
  /** A shared worker it extends, which is never fetched. */
  extends: string | null;
  role: ProjectOpenFactorySetting<ProjectOpenFactoryWorkerRole>;
  spawnableBy: ProjectOpenFactorySetting<{
    mode: 'foreman-only' | 'none' | 'allowlist' | 'blueprint';
    workers: string[];
  }>;
  execution: ProjectOpenFactoryExecution;
  /** What this worker sees: its own skills take precedence over Factory-wide ones. */
  skills: Array<ProjectOpenFactorySkill & { shadows: string | null }>;
  /** The Markdown body, as a digest. */
  prompt: ProjectOpenFactoryDigest & {
    role: 'prompt' | 'additional-instructions' | 'empty';
  };
}

export type ProjectOpenFactoryWorkerReference =
  | { kind: 'local'; name: string }
  | { kind: 'shared'; reference: string };

export interface ProjectOpenFactoryEdge {
  target: string;
  /** The natural-language condition, verbatim; `null` when unconditional. */
  when: string | null;
}

/** A checkpoint where the run pauses for an answer. Text stays verbatim. */
export interface ProjectOpenFactoryGate {
  name: string;
  when: string | null;
  prompt: string;
  outputs: string;
}

export interface ProjectOpenFactoryStage {
  name: string;
  displayName: string | null;
  description: string | null;
  kind: 'leaf' | 'scope' | 'import';
  /** `null` for an imported scope, staffed by the shared blueprint. */
  worker: ProjectOpenFactoryWorkerReference | null;
  /** `inline`: the scope's own worker; `child-run`: handed to another worker. */
  execution: 'inline' | 'child-run' | 'imported';
  inputs: string | null;
  outputs: string | null;
  prompt:
    | { source: 'inline'; text: string }
    | { source: 'file'; file: string }
    | null;
  gates: ProjectOpenFactoryGate[];
  /** Transitions in authored order; more than one is a branch. */
  edges: ProjectOpenFactoryEdge[];
  /** Whether the scope's entry reaches this stage. */
  reachable: boolean;
  scope: ProjectOpenFactoryScope | null;
  /** The shared blueprint an imported scope names. */
  importReference: string | null;
}

export interface ProjectOpenFactoryScope {
  /** Stage names from the root to this scope; empty for the root. */
  path: string[];
  worker: ProjectOpenFactoryWorkerReference;
  entry: ProjectOpenFactoryEdge[];
  /** Declaration order. */
  stages: ProjectOpenFactoryStage[];
  endReachable: boolean;
}

/** A stage whose worker differs from its scope's worker. */
export interface ProjectOpenFactoryHandoff {
  stage: string;
  scopePath: string[];
  from: ProjectOpenFactoryWorkerReference;
  to: ProjectOpenFactoryWorkerReference;
  inputs: string | null;
  outputs: string | null;
}

export interface ProjectOpenFactoryBlueprint {
  /** `shared`: the whole graph comes from a blueprint that is never fetched. */
  source: 'inline' | 'shared';
  importReference: string | null;
  root: ProjectOpenFactoryScope | null;
  handoffs: ProjectOpenFactoryHandoff[];
  hasUnresolvedImports: boolean;
}

export interface ProjectOpenFactoryTrigger {
  provider: string;
  event: string;
  /** The declared filter as JSON text, verbatim and never interpreted. */
  filter: string | null;
  schedule: { name: string | null; cron: string } | null;
}

export interface ProjectOpenFactoryAutomation {
  name: string;
  file: string;
  displayName: string | null;
  enabled: boolean;
  target:
    | { kind: 'worker'; worker: string | null; defaulted: boolean }
    | { kind: 'stage'; stage: string };
  triggers: ProjectOpenFactoryTrigger[];
  /** `null` for a stage target, and when the target worker is not inspectable. */
  execution: ProjectOpenFactoryExecution | null;
}

export interface ProjectOpenFactoryRunner {
  name: string;
  file: string;
  description: string | null;
  os: 'linux' | 'macos' | 'windows';
  arch: 'x86_64' | 'aarch64' | null;
  dockerImage: string | null;
  registryCredentialSecretName: string | null;
  macVersion: string | null;
  instanceShape: { vcpus: number; memoryGb: number } | null;
  computerUse: boolean;
  /** Declared setup commands, verbatim. Never run. */
  setupCommands: string[];
}

export interface ProjectOpenFactoryWebhook {
  name: string;
  file: string;
  authMode: 'token' | 'url-token' | 'signature';
  secretName: string;
  enabled: boolean;
}

export interface ProjectOpenFactoryScorer {
  name: string;
  file: string;
  description: string | null;
  target:
    | { kind: 'workers'; workers: string[] }
    | { kind: 'stages'; stages: string[] }
    | { kind: 'task' };
  labels: Array<{ value: string; passing: boolean }>;
  passingScore: number;
  samplingRate: number;
  model: ProjectOpenFactorySetting<string | null>;
}

export interface ProjectOpenFactoryBenchmark {
  name: string;
  file: string;
  description: string | null;
  target:
    | { kind: 'worker'; worker: string }
    | { kind: 'stage'; stage: string }
    | { kind: 'task' };
  configurations: string[];
  tasks: number;
}

/** Everything the declaration asks a host to grant, and who asks. */
export interface ProjectOpenFactoryCapabilities {
  repositories: Array<
    ProjectOpenFactoryRepository & { deferred: boolean; requiredBy: string[] }
  >;
  secrets: Array<{ name: string; requestedBy: string[] }>;
  mcpServers: Array<ProjectOpenFactoryMcpServer & { declaredBy: string }>;
  hooks: Array<ProjectOpenFactoryHook & { declaredBy: string }>;
  networkPolicies: Array<
    ProjectOpenFactoryNetworkPolicy & { declaredBy: string }
  >;
  cloudProviders: {
    gcp: {
      projectNumber: string;
      serviceAccountEmail: string | null;
      workloadIdentityFederationPoolId: string;
      workloadIdentityFederationProviderId: string;
    } | null;
    aws: { roleArn: string } | null;
  };
  integrations: string[];
  computerUseRunners: string[];
  inboundWebhooks: string[];
}

export interface ProjectOpenFactoryInventory {
  factory: { name: string; description: string | null; codeForges: string[] };
  workers: ProjectOpenFactoryWorker[];
  skills: ProjectOpenFactorySkill[];
  blueprint: ProjectOpenFactoryBlueprint | null;
  automations: ProjectOpenFactoryAutomation[];
  runners: ProjectOpenFactoryRunner[];
  webhooks: ProjectOpenFactoryWebhook[];
  scorers: ProjectOpenFactoryScorer[];
  benchmarks: ProjectOpenFactoryBenchmark[];
  capabilities: ProjectOpenFactoryCapabilities;
  /** Layout files left out of the inventory because of an error. */
  rejectedFiles: Array<{ file: string; kind: string }>;
}

/**
 * Which commit the inspected files came from, from local refs only.
 * - `git`: `commit` is HEAD (`null` before the first commit); `changed` says
 *   the Factory's files differ from it, so the inspection describes the
 *   working tree rather than that commit.
 * - `not-a-repository`: the checkout is not a git work tree.
 * - `unknown`: git could not be read safely (refused config, changing, timed out).
 */
export type ProjectOpenFactorySource =
  | { kind: 'git'; commit: string | null; changed: boolean }
  | { kind: 'not-a-repository' }
  | { kind: 'unknown' };

interface ProjectOpenFactoryViewBase {
  version: typeof PROJECT_OPEN_FACTORY_VERSION;
  projectId: string;
  checkedAt: string;
}

export type ProjectOpenFactoryView =
  | (ProjectOpenFactoryViewBase & {
      state: 'absent';
      /**
       * - `no-checkout`: the Project has no verified checkout on this Station.
       * - `no-factory`: the checkout root has no `factory.yaml`.
       */
      reason: 'no-checkout' | 'no-factory';
    })
  | (ProjectOpenFactoryViewBase & {
      state: 'inspected';
      status: ProjectOpenFactoryStatus;
      executionApproval: 'not-granted';
      spec: {
        /** `schemaVersion` as declared, or `null` when absent or not a string. */
        declaredVersion: string | null;
        supportedVersion: string;
        /** The pinned upstream revision of the spec and its schemas. */
        revision: string;
        specUrl: string;
      };
      source: ProjectOpenFactorySource;
      /** SHA-256 of the redacted inspection result. Source bytes and grants are tracked separately. */
      digest: string;
      summary: {
        errors: number;
        warnings: number;
        byCategory: Record<ProjectOpenFactoryDiagnosticCategory, number>;
        droppedDiagnostics: number;
        filesRead: number;
        bytesRead: number;
      };
      diagnostics: ProjectOpenFactoryDiagnostic[];
      /** `null` for `unsupported`, and when `factory.yaml` itself was refused. */
      inventory: ProjectOpenFactoryInventory | null;
    });

export type ProjectOpenFactoryInspectedView = Extract<
  ProjectOpenFactoryView,
  { state: 'inspected' }
>;
