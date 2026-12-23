import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  DatumError,
  defaultSecretRunner,
  describeAuth,
  materializeAuthRef,
  parseAuthRef,
  type SecretRunner,
} from '@kontourai/station-contracts/datum-secret-reference';
import { principalIdMatchesKind } from '@kontourai/station-contracts/principal';
import {
  type CredentialOwner,
  type McpIntegrationOAuthClientGrant,
  type SecretBinding,
  type SecretBindingDocument,
  type SecretBindingGrant,
  type SecretBindingId,
  type SecretBindingView,
  type TelemetryDestinationGrant,
} from '@kontourai/station-contracts/secret-binding';
import {
  isSafeToolServerId,
  type ToolDef,
  toolServerOAuthResourceIdentity,
} from '@kontourai/station-contracts/tool';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import type { ConfigLoader } from '../../domain/config-loader.js';
import {
  IntegrationNotFoundError,
  readIntegrationInstanceId,
} from '../../domain/config-loader-storage.js';
import {
  publishJsonFileWithOwnedLock,
  readTextFileBounded,
} from '../../domain/file-storage-helpers.js';
import { materializeTelemetryCredential } from '../../domain/telemetry-credential-materialization.js';
import { secretBindingOperations } from '../../telemetry/metrics.js';

const FILE = 'secret-bindings.json';
const MAX_DOCUMENT_BYTES = 256 * 1024;
const MAX_BINDINGS = 512;
const MAX_GRANTS_PER_BINDING = 128;
const BINDING_ID = /^[a-z][a-z0-9-]{0,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SECRET_BINDING_METRIC_OPERATIONS = new Set([
  'create',
  'replace',
  'bind',
  'unbind',
  'revoke',
  'materialize',
  'resolve',
  'establish',
]);

/** Stable, non-Datum conflict copy shared by the operator route. */
export const SECRET_BINDING_CONFLICT_MESSAGE =
  'The secret binding has changed since you read it. Read it again, then repeat this with its current revision.';

export class SecretBindingConflictError extends Error {
  constructor() {
    super(SECRET_BINDING_CONFLICT_MESSAGE);
    this.name = 'SecretBindingConflictError';
  }
}

/** Stable not-found copy shared by the operator route. */
export const SECRET_BINDING_NOT_FOUND_MESSAGE = 'Secret binding not found.';

/**
 * #3279: one refusal for a binding that does not exist and one owned by
 * another person, so the two cannot be told apart by any route response.
 */
export class SecretBindingNotFoundError extends Error {
  constructor() {
    super(SECRET_BINDING_NOT_FOUND_MESSAGE);
    this.name = 'SecretBindingNotFoundError';
  }
}

/** Stable refusal copy for granting a person's binding to a shared consumer. */
export const SECRET_BINDING_PERSON_GRANT_MESSAGE =
  'A person-owned secret binding cannot be granted to a shared integration or provider.';

/**
 * #3279: stdio MCP children and ACP providers are shared and name no
 * principal, so resolution would refuse a person's binding for every caller.
 * Granting it would let one person lock a shared integration; refuse instead
 * until a child can serve exactly one principal.
 */
export class SecretBindingPersonGrantError extends Error {
  constructor() {
    super(SECRET_BINDING_PERSON_GRANT_MESSAGE);
    this.name = 'SecretBindingPersonGrantError';
  }
}

/** Stable refusal copy for creating a person-owned binding. */
export const SECRET_BINDING_PERSON_CREATE_MESSAGE =
  'Person-owned secret bindings are not available yet.';

/**
 * #3279: no consumer can use a person-owned binding yet (`grant` refuses
 * every shared child), so creating one would store a state nothing
 * computes. Reads, visibility and resolution still handle existing records.
 */
export class SecretBindingPersonCreateError extends Error {
  constructor() {
    super(SECRET_BINDING_PERSON_CREATE_MESSAGE);
    this.name = 'SecretBindingPersonCreateError';
  }
}

/**
 * Why a request was refused, in words that are safe to print anywhere: fixed
 * here, never built from the request, a store or an integration.
 */
export const SECRET_BINDING_REFUSALS = {
  id_invalid:
    'A secret binding id starts with a lowercase letter and has only lowercase letters, numbers and hyphens, up to 64.',
  id_taken:
    'This secret binding id is in use, or belonged to one that was withdrawn. Choose another.',
  name_invalid:
    'name must be text of 1 to 120 characters, without spaces at either end.',
  auth_ref_invalid:
    'authRef says where to find the secret, never the secret itself: {"env":"VARIABLE_NAME"}, {"keychain":{…}} or {"op":"op://vault/item/field"}. If you typed the secret, treat it as exposed and replace it.',
  revision_invalid:
    'expectedRevision must be the whole number in "revision" from station secret-bindings get <binding-id>.',
  integration_invalid: 'integrationId must be the id of a saved tool server.',
  integration_unknown:
    'No saved tool server has this integrationId. See station integrations list.',
  integration_not_local:
    'Only a tool server that starts a command can take a secret as an environment variable.',
  integration_not_remote:
    'Only a remote tool server can use an OAuth client secret.',
  integration_built_in: "Station's own tool servers can't take secrets.",
  env_name_invalid: 'envName must be the name of an environment variable.',
  env_name_undeclared:
    'The tool server does not list this environment variable. Add the variable to the tool server first.',
  bound_elsewhere:
    'This place is connected to a different secret binding. Unbind that one first.',
  issuer_missing:
    "Add the authorization server to the tool server's OAuth client before connecting its secret.",
  revoked: "This secret binding was withdrawn and can't be used again.",
  already_granted: 'This secret binding is already connected there.',
  not_granted: 'This secret binding is not connected there.',
  too_many_bindings:
    'This Station holds as many secret bindings as it can. Withdrawn ones count too.',
  too_many_grants:
    'This secret binding is connected to as many places as it can be.',
} as const;

export type SecretBindingRefusal = keyof typeof SECRET_BINDING_REFUSALS;

export class SecretBindingRefusedError extends Error {
  constructor(readonly reason: SecretBindingRefusal) {
    super(SECRET_BINDING_REFUSALS[reason]);
    this.name = 'SecretBindingRefusedError';
  }
}

/** Stable, non-Datum diagnostic that is safe to show outside the secret seam. */
export class SecretBindingResolutionError extends Error {
  constructor(
    readonly reason:
      | 'binding_missing'
      | 'binding_revoked'
      | 'grant_missing'
      | 'backend_unavailable'
      | 'secret_unavailable'
      | 'invalid_binding'
      | 'owner_mismatch'
      | 'binding_changed',
  ) {
    super('The integration secret binding cannot be established.');
    this.name = 'SecretBindingResolutionError';
  }
}

/** The single authorization predicate for every secret-binding consumer. */
function secretBindingHasGrant(
  binding: Pick<
    SecretBinding,
    | 'grants'
    | 'acpProviderHeaderGrants'
    | 'telemetryDestinationGrants'
    | 'oauthClientGrants'
  >,
  expected: SecretBindingGrant,
): boolean {
  const grants: SecretBindingGrant[] =
    expected.kind === 'mcp-integration-env'
      ? binding.grants
      : expected.kind === 'mcp-integration-oauth-client'
        ? (binding.oauthClientGrants ?? [])
        : expected.kind === 'acp-provider-header'
          ? (binding.acpProviderHeaderGrants ?? [])
          : (binding.telemetryDestinationGrants ?? []);
  return grants.some((grant) => grantKey(grant) === grantKey(expected));
}

/**
 * #3279: who is looking at or changing bindings. The principal id is the
 * request's own resolved principal, never request input. Without a viewer
 * (internal callers) only instance-owned bindings are visible, so a person's
 * binding is never listed, changed, or granted by a path that cannot say who
 * is asking.
 */
export interface SecretBindingViewer {
  principalId: string;
}

export interface SecretBindingAdministration {
  list(viewer?: SecretBindingViewer): Promise<SecretBindingView[]>;
  get(
    id: SecretBindingId,
    viewer?: SecretBindingViewer,
  ): Promise<SecretBindingView | null>;
  create(input: {
    id: string;
    name: string;
    authRef: unknown;
    /** Absent means `instance`; any other owner is refused for now (#3279). */
    owner?: CredentialOwner;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView>;
  replace(input: {
    id: SecretBindingId;
    name: string;
    authRef: unknown;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView>;
  grant(input: {
    id: SecretBindingId;
    grant: SecretBindingGrant;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView>;
  ungrant(input: {
    id: SecretBindingId;
    grant: SecretBindingGrant;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView>;
  revoke(input: {
    id: SecretBindingId;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView>;
}

/** The single visibility predicate for a binding's owner. */
function secretBindingVisibleTo(
  binding: Pick<SecretBinding, 'owner'>,
  viewer: SecretBindingViewer | undefined,
): boolean {
  const owner = binding.owner;
  if (!owner || owner.kind === 'instance') return true;
  return viewer?.principalId === owner.principalId;
}

function secretBindingPersonOwned(
  binding: Pick<SecretBinding, 'owner'>,
): boolean {
  return Boolean(binding.owner && binding.owner.kind !== 'instance');
}

/**
 * Materialization authority for an owner: an instance binding may serve any
 * consumer; a person's binding serves only that person's invocation (and,
 * when narrowed, only in that Project). Shared children pass no principal.
 */
function secretBindingUsableBy(
  binding: Pick<SecretBinding, 'owner'>,
  invocation: { principalId?: string; projectSlug?: string },
): boolean {
  const owner = binding.owner;
  if (!owner || owner.kind === 'instance') return true;
  if (invocation.principalId !== owner.principalId) return false;
  return (
    owner.kind === 'principal' || invocation.projectSlug === owner.projectSlug
  );
}

/** Narrow mutation authority for a legacy credential migration. */
export type IntegrationSecretBindingGranter = Pick<
  SecretBindingAdministration,
  'get' | 'grant'
>;

/**
 * The operator-facing half of a secret binding.  A grant and an integration
 * definition live in different durable stores, so this interface deliberately
 * makes the non-atomic outcome visible instead of pretending a rollback is
 * possible after one side has committed.
 */
export interface SecretBindingIntegrationAdministration {
  getIntegrationBindings(input: { integrationId: string }): Promise<{
    integrationId: string;
    secretEnvBindingIds: Record<string, string>;
    oauthClientSecretBindingId?: string;
  }>;
  bind(
    input: SecretBindingConsumerInput,
  ): Promise<SecretBindingIntegrationOutcome>;
  unbind(
    input: SecretBindingConsumerInput,
  ): Promise<SecretBindingIntegrationOutcome>;
  bindOAuthClientSecret(
    input: SecretBindingOAuthClientInput,
  ): Promise<SecretBindingOAuthClientOutcome>;
  unbindOAuthClientSecret(
    input: SecretBindingOAuthClientInput,
  ): Promise<SecretBindingOAuthClientOutcome>;
}

/** One remote integration's OAuth client secret: one binding, no env name. */
export interface SecretBindingOAuthClientInput {
  id: SecretBindingId;
  integrationId: string;
  expectedRevision: number;
  viewer?: SecretBindingViewer;
}

export type SecretBindingOAuthClientOutcome = {
  outcome: 'complete' | 'safe-partial';
  binding: SecretBindingView;
  integrationId: string;
  consumer: 'oauth-client';
  /** A stable diagnostic; never an AuthRef or credential material. */
  configurationError?: string;
};

export interface SecretBindingConsumerInput {
  id: SecretBindingId;
  integrationId: string;
  envName: string;
  expectedRevision: number;
  /** The request's resolved principal; every binding read and grant uses it. */
  viewer?: SecretBindingViewer;
}

export type SecretBindingIntegrationOutcome = {
  outcome: 'complete' | 'safe-partial';
  binding: SecretBindingView;
  integrationId: string;
  envName: string;
  /** A stable diagnostic; never an AuthRef or credential material. */
  configurationError?: string;
};

/**
 * Coordinates the two consumer records.  The binding authority owns CAS and
 * grants; ConfigLoader owns the integration document and its credential-store
 * boundary.  No raw integration route can author `secretEnvRefs`.
 */
export class SecretBindingIntegrationService
  implements SecretBindingIntegrationAdministration
{
  constructor(
    private readonly bindings: SecretBindingAdministration,
    private readonly configLoader: Pick<
      ConfigLoader,
      | 'loadIntegration'
      | 'updateIntegration'
      | 'isBuiltinIntegration'
      | 'integrationInstanceId'
    >,
    private readonly logger?: {
      info(message: string, attributes?: Record<string, unknown>): void;
    },
    private readonly mutateIntegration?: <T>(
      id: string,
      operation: () => Promise<T>,
    ) => Promise<T>,
  ) {}

  private updateIntegration(
    id: string,
    update: (current: ToolDef) => ToolDef,
  ): Promise<ToolDef> {
    const write = () => this.configLoader.updateIntegration(id, update);
    return this.mutateIntegration ? this.mutateIntegration(id, write) : write();
  }

  async getIntegrationBindings(input: { integrationId: string }): Promise<{
    integrationId: string;
    secretEnvBindingIds: Record<string, string>;
  }> {
    // Every reference, unfiltered: `grant` admits only instance bindings to
    // a shared consumer, so a reference never names a person's binding.
    const def = await this.configLoader.loadIntegration(input.integrationId);
    return {
      integrationId: input.integrationId,
      secretEnvBindingIds: { ...(def.secretEnvRefs ?? {}) },
      ...(def.oauthClient?.clientSecretRef
        ? { oauthClientSecretBindingId: def.oauthClient.clientSecretRef }
        : {}),
    };
  }

  /**
   * Grant first, then the integration reference, exactly as an environment
   * binding: a reference never becomes live without its grant.
   */
  async bindOAuthClientSecret(
    input: SecretBindingOAuthClientInput,
  ): Promise<SecretBindingOAuthClientOutcome> {
    const def = await this.assertOAuthClientConsumer(input.integrationId);
    // GHSA-6qxp-vccf-f47h: a secret is only ever presented to the issuer the
    // operator declared, so it cannot be bound before one is. The grant
    // records that issuer and the endpoint, so the secret materializes only
    // for a definition still naming both, whichever writer produced it.
    const issuer = def.oauthClient?.issuer;
    const resource = toolServerOAuthResourceIdentity(def);
    if (!issuer || !resource)
      throw new SecretBindingRefusedError('issuer_missing');
    const grant: McpIntegrationOAuthClientGrant = {
      kind: 'mcp-integration-oauth-client',
      integrationId: input.integrationId,
      issuer,
      resource,
      // This integration's existence: a delete retires it, so the grant does
      // not outlive the integration it was made for.
      instanceId: await this.configLoader.integrationInstanceId(
        input.integrationId,
      ),
    };
    const configured = def.oauthClient?.clientSecretRef;
    if (configured && configured !== input.id)
      throw new SecretBindingRefusedError('bound_elsewhere');
    const current = await this.requiredBindingAtRevision(
      input.id,
      input.expectedRevision,
      input.viewer,
    );
    const binding =
      !secretBindingPersonOwned(current) &&
      secretBindingHasGrant(current, grant)
        ? current
        : await this.bindings.grant({
            id: input.id,
            expectedRevision: input.expectedRevision,
            grant,
            ...(input.viewer ? { viewer: input.viewer } : {}),
          });
    try {
      await this.updateIntegration(input.integrationId, (latest) => ({
        ...latest,
        oauthClient: {
          ...(latest.oauthClient ?? {}),
          clientSecretRef: input.id,
        },
      }));
      return this.oauthClientOutcome(input, binding, 'complete');
    } catch {
      return {
        ...this.oauthClientOutcome(input, binding, 'safe-partial'),
        configurationError:
          'The grant was saved, but the integration reference was not updated. Review and retry the binding operation.',
      };
    }
  }

  /** Reference first: once removed, no connection can spend the secret. */
  async unbindOAuthClientSecret(
    input: SecretBindingOAuthClientInput,
  ): Promise<SecretBindingOAuthClientOutcome> {
    const def = await this.assertOAuthClientConsumer(input.integrationId);
    const configured = def.oauthClient?.clientSecretRef;
    if (configured && configured !== input.id)
      throw new SecretBindingRefusedError('bound_elsewhere');
    const current = await this.requiredBindingAtRevision(
      input.id,
      input.expectedRevision,
      input.viewer,
      { allowRevoked: true },
    );
    await this.updateIntegration(input.integrationId, (latest) => {
      const ref = latest.oauthClient?.clientSecretRef;
      if (ref && ref !== input.id)
        throw new SecretBindingRefusedError('bound_elsewhere');
      if (!ref || !latest.oauthClient) return latest;
      const { clientSecretRef: _removed, ...client } = latest.oauthClient;
      const next: ToolDef = { ...latest, oauthClient: client };
      if (Object.keys(client).length === 0) delete next.oauthClient;
      return next;
    });
    try {
      if (current.revokedAt)
        return this.oauthClientOutcome(input, current, 'complete');
      // Every client-secret grant this binding holds for the integration,
      // whatever issuer or endpoint it was bound at.
      let binding = current;
      for (const grant of current.oauthClientGrants ?? []) {
        if (grant.integrationId !== input.integrationId) continue;
        binding = await this.bindings.ungrant({
          id: input.id,
          expectedRevision: binding.revision,
          grant,
          ...(input.viewer ? { viewer: input.viewer } : {}),
        });
      }
      return this.oauthClientOutcome(input, binding, 'complete');
    } catch {
      const binding = await this.bindings.get(input.id, input.viewer);
      if (!binding)
        throw new Error('Secret binding not found after config update.');
      return {
        ...this.oauthClientOutcome(input, binding, 'safe-partial'),
        configurationError:
          'The integration reference was removed, but the grant could not be removed. Review and retry the unbind operation.',
      };
    }
  }

  private async savedIntegration(integrationId: string): Promise<ToolDef> {
    try {
      return await this.configLoader.loadIntegration(integrationId);
    } catch (error) {
      if (error instanceof IntegrationNotFoundError)
        throw new SecretBindingRefusedError('integration_unknown');
      throw error;
    }
  }

  private async assertOAuthClientConsumer(integrationId: string) {
    assertIntegrationId(integrationId);
    const def = await this.savedIntegration(integrationId);
    if (
      def.kind !== 'mcp' ||
      (def.transport !== 'sse' && def.transport !== 'streamable-http') ||
      def.builtinPolicy ||
      this.configLoader.isBuiltinIntegration(integrationId)
    )
      throw new SecretBindingRefusedError('integration_not_remote');
    return def;
  }

  private oauthClientOutcome(
    input: SecretBindingOAuthClientInput,
    binding: SecretBindingView,
    outcome: 'complete' | 'safe-partial',
  ): SecretBindingOAuthClientOutcome {
    return {
      binding,
      integrationId: input.integrationId,
      consumer: 'oauth-client',
      outcome,
    };
  }

  async bind(
    input: SecretBindingConsumerInput,
  ): Promise<SecretBindingIntegrationOutcome> {
    try {
      return await this.bindInternal(input);
    } catch (error) {
      this.auditConsumerRefusal('bind', input, error);
      throw error;
    }
  }

  private async bindInternal(
    input: SecretBindingConsumerInput,
  ): Promise<SecretBindingIntegrationOutcome> {
    const def = await this.assertConsumer(input.integrationId, input.envName);
    const configured = def.secretEnvRefs?.[input.envName];
    if (configured && configured !== input.id) {
      throw new SecretBindingRefusedError('bound_elsewhere');
    }
    const current = await this.requiredBindingAtRevision(
      input.id,
      input.expectedRevision,
      input.viewer,
    );
    // Grant FIRST: a config reference never becomes live unless the binding
    // authority has recorded permission for exactly this consumer/env pair.
    // A person's binding always goes through `grant`, which refuses it, even
    // if a grant was recorded before that refusal existed.
    const alreadyGranted =
      !secretBindingPersonOwned(current) &&
      secretBindingHasGrant(current, {
        kind: 'mcp-integration-env',
        integrationId: input.integrationId,
        envName: input.envName,
      });
    const binding = alreadyGranted
      ? current
      : await this.bindings.grant({
          id: input.id,
          expectedRevision: input.expectedRevision,
          grant: {
            kind: 'mcp-integration-env',
            integrationId: input.integrationId,
            envName: input.envName,
          },
          ...(input.viewer ? { viewer: input.viewer } : {}),
        });
    try {
      await this.updateIntegration(input.integrationId, (current) => ({
        ...current,
        secretEnvRefs: {
          ...(current.secretEnvRefs ?? {}),
          [input.envName]: input.id,
        },
      }));
      const result = this.outcome(input, binding, 'complete');
      this.auditConsumer('bind', result, 'success');
      return result;
    } catch {
      const result = {
        ...this.outcome(input, binding, 'safe-partial'),
        configurationError:
          'The grant was saved, but the integration reference was not updated. Review and retry the binding operation.',
      };
      this.auditConsumer('bind', result, 'configuration_update_failed');
      return result;
    }
  }

  async unbind(
    input: SecretBindingConsumerInput,
  ): Promise<SecretBindingIntegrationOutcome> {
    try {
      return await this.unbindInternal(input);
    } catch (error) {
      this.auditConsumerRefusal('unbind', input, error);
      throw error;
    }
  }

  private async unbindInternal(
    input: SecretBindingConsumerInput,
  ): Promise<SecretBindingIntegrationOutcome> {
    const def = await this.assertConsumer(input.integrationId, input.envName);
    const configured = def.secretEnvRefs?.[input.envName];
    if (configured && configured !== input.id) {
      throw new SecretBindingRefusedError('bound_elsewhere');
    }
    const current = await this.requiredBindingAtRevision(
      input.id,
      input.expectedRevision,
      input.viewer,
      { allowRevoked: true },
    );
    // Config FIRST: after this point the child cannot consume the binding,
    // even if the independent grant revocation fails.
    await this.updateIntegration(input.integrationId, (current) => {
      const refs = { ...(current.secretEnvRefs ?? {}) };
      if (refs[input.envName] && refs[input.envName] !== input.id)
        throw new SecretBindingRefusedError('bound_elsewhere');
      // Missing is an intentional retry state after config-first partial.
      if (!refs[input.envName]) return current;
      delete refs[input.envName];
      if (Object.keys(refs).length === 0)
        delete (current as ToolDef).secretEnvRefs;
      return Object.keys(refs).length > 0
        ? { ...current, secretEnvRefs: refs }
        : current;
    });
    try {
      // Revocation is terminal: the retained grant is historical evidence,
      // not a live authorization. Config-first removal has already prevented
      // future child establishment, so do not try to mutate the terminal
      // binding merely to erase that audit history.
      if (current.revokedAt) {
        const result = this.outcome(input, current, 'complete');
        this.auditConsumer('unbind', result, 'revoked_binding_preserved');
        return result;
      }
      const hasGrant = secretBindingHasGrant(current, {
        kind: 'mcp-integration-env',
        integrationId: input.integrationId,
        envName: input.envName,
      });
      const binding = hasGrant
        ? await this.bindings.ungrant({
            id: input.id,
            expectedRevision: input.expectedRevision,
            grant: {
              kind: 'mcp-integration-env',
              integrationId: input.integrationId,
              envName: input.envName,
            },
            ...(input.viewer ? { viewer: input.viewer } : {}),
          })
        : current;
      const result = this.outcome(input, binding, 'complete');
      this.auditConsumer('unbind', result, 'success');
      return result;
    } catch {
      const binding = await this.bindings.get(input.id, input.viewer);
      if (!binding)
        throw new Error('Secret binding not found after config update.');
      const result = {
        ...this.outcome(input, binding, 'safe-partial'),
        configurationError:
          'The integration reference was removed, but the grant could not be removed. Review and retry the unbind operation.',
      };
      this.auditConsumer('unbind', result, 'grant_update_failed');
      return result;
    }
  }

  private async assertConsumer(integrationId: string, envName: string) {
    assertIntegrationId(integrationId);
    assertEnvName(envName);
    const def = await this.savedIntegration(integrationId);
    const transport = def.transport ?? (def.command ? 'stdio' : undefined);
    if (def.kind !== 'mcp' || transport !== 'stdio') {
      throw new SecretBindingRefusedError('integration_not_local');
    }
    // Built-ins retain a runtime-owned spawn identity. The ConfigLoader gate
    // rejects refs too, but diagnosing before the grant keeps this operation
    // from creating a grant that can never be used.
    if (
      def.builtinPolicy ||
      this.configLoader.isBuiltinIntegration(integrationId)
    ) {
      throw new SecretBindingRefusedError('integration_built_in');
    }
    const declared = new Set([
      ...Object.keys(def.env ?? {}),
      ...(def.storedEnvNames ?? []),
      ...Object.keys(def.secretEnvRefs ?? {}),
    ]);
    if (!declared.has(envName)) {
      throw new SecretBindingRefusedError('env_name_undeclared');
    }
    return def;
  }

  private async requiredVisibleBinding(
    id: SecretBindingId,
    viewer: SecretBindingViewer | undefined,
  ): Promise<SecretBindingView> {
    const binding = await this.bindings.get(id, viewer);
    if (!binding) throw new SecretBindingNotFoundError();
    return binding;
  }

  private async requiredBindingAtRevision(
    id: SecretBindingId,
    expectedRevision: number,
    viewer: SecretBindingViewer | undefined,
    options: { allowRevoked?: boolean } = {},
  ): Promise<SecretBindingView> {
    assertRevision(expectedRevision);
    const binding = await this.requiredVisibleBinding(id, viewer);
    if (binding.revokedAt && !options.allowRevoked)
      throw new SecretBindingRefusedError('revoked');
    if (binding.revision !== expectedRevision)
      throw new SecretBindingConflictError();
    return binding;
  }

  private outcome(
    input: { integrationId: string; envName: string },
    binding: SecretBindingView,
    outcome: 'complete' | 'safe-partial',
  ): SecretBindingIntegrationOutcome {
    return {
      binding,
      integrationId: input.integrationId,
      envName: input.envName,
      outcome,
    };
  }

  private auditConsumer(
    operation: 'bind' | 'unbind',
    result: SecretBindingIntegrationOutcome,
    reason: string,
  ): void {
    this.logger?.info('Secret binding audit', {
      operation,
      bindingId: result.binding.id,
      revision: result.binding.revision,
      backend: result.binding.availability.backend,
      integrationId: result.integrationId,
      envName: result.envName,
      outcome: result.outcome,
      reason,
    });
  }

  private auditConsumerRefusal(
    operation: 'bind' | 'unbind',
    input: { id: string; integrationId: string; envName: string },
    error: unknown,
  ): void {
    this.logger?.info('Secret binding audit', {
      operation,
      bindingId: input.id,
      integrationId: input.integrationId,
      envName: input.envName,
      outcome: 'refused',
      reason:
        error instanceof SecretBindingConflictError
          ? 'conflict'
          : 'invalid_request',
    });
  }
}

/**
 * Deliberately narrow child-establishment capability. It does not expose list,
 * get, mutation, a Datum runner, or a secret value cache to its callers.
 */
export interface IntegrationSecretResolver {
  resolveForIntegration(input: {
    integrationId: string;
    secretEnvRefs: Record<string, SecretBindingId>;
    /**
     * #3279: the invoking principal, when the child serves exactly one
     * person. Shared integration children pass none, so a person-owned
     * binding is refused for them (`owner_mismatch`).
     */
    principalId?: string;
    projectSlug?: string;
  }): Promise<IntegrationSecretResolution>;
  /**
   * The OAuth client secret one integration's binding is granted for. A
   * remote integration's connection spends it at the token endpoint; it is
   * never written to integration JSON or the credential store. Optional for
   * narrow doubles; a configured secret with no resolver refuses.
   */
  resolveOAuthClientSecret?(input: {
    integrationId: string;
    bindingId: SecretBindingId;
    /** The issuer and resource the secret is about to be used with. */
    issuer: string;
    resource: string;
  }): Promise<string>;
}

/** Narrow, write-only materialization seam for one ACP provider mutation. */
export interface ACPProviderSecretResolver {
  resolveForAcpProvider(input: {
    connectionId: string;
    providerId: string;
    secretHeaderRefs: Record<string, SecretBindingId>;
  }): Promise<IntegrationSecretResolution>;
}

/** Material stays inside a server transport; each request rechecks revision and authority. */
export interface TelemetrySecretResolver {
  resolveForTelemetry(input: {
    id: SecretBindingId;
    transport: 'product' | 'otel';
    destination: string;
    signal?: AbortSignal;
  }): Promise<{ key: string; revision: number; assertCurrent: () => void }>;
}

/**
 * The only material-bearing result exposed to a fresh-child establishment.
 * Its settlement capability deliberately closes over a metadata snapshot;
 * callers cannot inspect or reconstruct a binding, AuthRef, or audit record.
 */
export interface IntegrationSecretResolution {
  environment: Record<string, string>;
  settlement: {
    settle(input: {
      outcome: 'success' | 'failure';
      reason?: 'child_establishment_failed';
    }): void;
  };
}

interface SecretBindingServiceOptions {
  now?: () => Date;
  secretRunner?: SecretRunner;
  environment?: Record<string, string | undefined>;
  /** Durable audit sink. Payloads are deliberately metadata-only. */
  logger?: {
    info(message: string, attributes?: Record<string, unknown>): void;
  };
  /** Tool servers connected before a value they were given changed. */
  onIntegrationValuesChanged?: (integrationIds: readonly string[]) => void;
}

/**
 * The sole Station authority for secret-binding metadata. Its private file
 * adapter accepts only a regular, private document under STATION_HOME and
 * validates every persisted AuthRef through Datum before returning it.
 */
export class FileSecretBindingAdministration
  implements
    SecretBindingAdministration,
    IntegrationSecretResolver,
    ACPProviderSecretResolver,
    TelemetrySecretResolver
{
  readonly #store: SecretBindingFileStore;
  readonly #homeDir: string;
  readonly #now: () => Date;
  readonly #runner: SecretRunner;
  readonly #environment: Record<string, string | undefined>;
  readonly #logger?: SecretBindingServiceOptions['logger'];
  readonly #onIntegrationValuesChanged?: SecretBindingServiceOptions['onIntegrationValuesChanged'];

  constructor(homeDir: string, options: SecretBindingServiceOptions = {}) {
    this.#store = new SecretBindingFileStore(homeDir);
    this.#homeDir = homeDir;
    this.#now = options.now ?? (() => new Date());
    this.#runner = options.secretRunner ?? defaultSecretRunner;
    this.#environment = options.environment ?? process.env;
    this.#logger = options.logger;
    this.#onIntegrationValuesChanged = options.onIntegrationValuesChanged;
  }

  #integrationValuesChanged(binding: SecretBinding): void {
    this.#onIntegrationValuesChanged?.([
      ...new Set(
        [...binding.grants, ...(binding.oauthClientGrants ?? [])].map(
          ({ integrationId }) => integrationId,
        ),
      ),
    ]);
  }

  async list(viewer?: SecretBindingViewer): Promise<SecretBindingView[]> {
    const document = this.#store.read();
    return Object.values(document.bindings)
      .filter((binding) => secretBindingVisibleTo(binding, viewer))
      .map((binding) => this.#view(binding))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async get(
    id: SecretBindingId,
    viewer?: SecretBindingViewer,
  ): Promise<SecretBindingView | null> {
    assertBindingId(id);
    const binding = this.#store.read().bindings[id];
    return binding && secretBindingVisibleTo(binding, viewer)
      ? this.#view(binding)
      : null;
  }

  async create(input: {
    id: string;
    name: string;
    authRef: unknown;
    owner?: CredentialOwner;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView> {
    return this.#adminOperation('create', { bindingId: input.id }, async () => {
      assertBindingId(input.id);
      const name = validName(input.name);
      const authRef = requestedAuthRef(input.authRef);
      // Only `instance` (or no owner) is accepted; see the error's comment.
      if (parseOwner(input.owner)) throw new SecretBindingPersonCreateError();
      const created = await this.#store.mutate((document) => {
        if (document.bindings[input.id]) {
          throw new SecretBindingRefusedError('id_taken');
        }
        if (Object.keys(document.bindings).length >= MAX_BINDINGS) {
          throw new SecretBindingRefusedError('too_many_bindings');
        }
        const timestamp = this.#now().toISOString();
        const binding: SecretBinding = {
          id: input.id,
          name,
          authRef,
          revision: 1,
          grants: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        return { document: withBinding(document, binding), result: binding };
      });
      this.#audit('create', {
        bindingId: created.id,
        revision: created.revision,
        backend: authBackend(created.authRef),
        outcome: 'success',
      });
      return this.#view(created);
    });
  }

  async replace(input: {
    id: SecretBindingId;
    name: string;
    authRef: unknown;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView> {
    return this.#adminOperation(
      'replace',
      { bindingId: input.id },
      async () => {
        assertBindingId(input.id);
        assertRevision(input.expectedRevision);
        const name = validName(input.name);
        const authRef = requestedAuthRef(input.authRef);
        const replaced = await this.#store.mutate((document) => {
          const current = requiredActiveBinding(
            document,
            input.id,
            input.expectedRevision,
            input.viewer,
          );
          const next = {
            ...current,
            name,
            authRef,
            revision: current.revision + 1,
            updatedAt: this.#now().toISOString(),
          };
          return { document: withBinding(document, next), result: next };
        });
        this.#integrationValuesChanged(replaced);
        this.#audit('replace', {
          bindingId: replaced.id,
          revision: replaced.revision,
          backend: authBackend(replaced.authRef),
          outcome: 'success',
        });
        return this.#view(replaced);
      },
    );
  }

  async grant(input: {
    id: SecretBindingId;
    grant: SecretBindingGrant;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView> {
    return this.#adminOperation(
      'bind',
      {
        bindingId: input.id,
        ...grantAuditIdentifiers(input.grant),
      },
      async () => {
        assertBindingId(input.id);
        assertRevision(input.expectedRevision);
        assertGrant(input.grant);
        const granted = await this.#store.mutate((document) => {
          const current = requiredActiveBinding(
            document,
            input.id,
            input.expectedRevision,
            input.viewer,
          );
          // After the visibility lookup, so another person's binding still
          // refuses as not found rather than revealing itself here.
          if (secretBindingPersonOwned(current))
            throw new SecretBindingPersonGrantError();
          const alreadyGranted = secretBindingHasGrant(current, input.grant);
          if (alreadyGranted)
            throw new SecretBindingRefusedError('already_granted');
          if (
            current.grants.length +
              (current.acpProviderHeaderGrants?.length ?? 0) +
              (current.telemetryDestinationGrants?.length ?? 0) +
              (current.oauthClientGrants?.length ?? 0) >=
            MAX_GRANTS_PER_BINDING
          ) {
            throw new SecretBindingRefusedError('too_many_grants');
          }
          const next: SecretBinding = {
            ...current,
            ...(input.grant.kind === 'mcp-integration-env'
              ? {
                  grants: [...current.grants, { ...input.grant }].sort(
                    compareGrant,
                  ),
                }
              : input.grant.kind === 'mcp-integration-oauth-client'
                ? {
                    oauthClientGrants: [
                      ...(current.oauthClientGrants ?? []),
                      { ...input.grant },
                    ].sort(compareGrant),
                  }
                : input.grant.kind === 'acp-provider-header'
                  ? {
                      acpProviderHeaderGrants: [
                        ...(current.acpProviderHeaderGrants ?? []),
                        { ...input.grant },
                      ].sort(compareGrant),
                    }
                  : {
                      telemetryDestinationGrants: [
                        ...(current.telemetryDestinationGrants ?? []),
                        { ...input.grant },
                      ].sort(compareGrant),
                    }),
            revision: current.revision + 1,
            updatedAt: this.#now().toISOString(),
          };
          return { document: withBinding(document, next), result: next };
        });
        this.#audit('bind', {
          bindingId: granted.id,
          ...grantAuditIdentifiers(input.grant),
          revision: granted.revision,
          backend: authBackend(granted.authRef),
          outcome: 'success',
        });
        return this.#view(granted);
      },
    );
  }

  async ungrant(input: {
    id: SecretBindingId;
    grant: SecretBindingGrant;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView> {
    return this.#adminOperation(
      'unbind',
      {
        bindingId: input.id,
        ...grantAuditIdentifiers(input.grant),
      },
      async () => {
        assertBindingId(input.id);
        assertRevision(input.expectedRevision);
        assertGrant(input.grant);
        const ungranted = await this.#store.mutate((document) => {
          const current = requiredActiveBinding(
            document,
            input.id,
            input.expectedRevision,
            input.viewer,
          );
          if (!secretBindingHasGrant(current, input.grant))
            throw new SecretBindingRefusedError('not_granted');
          const next: SecretBinding = {
            ...current,
            ...(input.grant.kind === 'mcp-integration-env'
              ? {
                  grants: current.grants.filter(
                    (grant) => grantKey(grant) !== grantKey(input.grant),
                  ),
                }
              : input.grant.kind === 'mcp-integration-oauth-client'
                ? (() => {
                    const retained = (current.oauthClientGrants ?? []).filter(
                      (grant) => grantKey(grant) !== grantKey(input.grant),
                    );
                    return retained.length > 0
                      ? { oauthClientGrants: retained }
                      : { oauthClientGrants: undefined };
                  })()
                : input.grant.kind === 'acp-provider-header'
                  ? (() => {
                      const retained = (
                        current.acpProviderHeaderGrants ?? []
                      ).filter(
                        (grant) => grantKey(grant) !== grantKey(input.grant),
                      );
                      return retained.length > 0
                        ? { acpProviderHeaderGrants: retained }
                        : { acpProviderHeaderGrants: undefined };
                    })()
                  : (() => {
                      const retained = (
                        current.telemetryDestinationGrants ?? []
                      ).filter(
                        (grant) => grantKey(grant) !== grantKey(input.grant),
                      );
                      return retained.length > 0
                        ? { telemetryDestinationGrants: retained }
                        : { telemetryDestinationGrants: undefined };
                    })()),
            revision: current.revision + 1,
            updatedAt: this.#now().toISOString(),
          };
          return { document: withBinding(document, next), result: next };
        });
        if ('integrationId' in input.grant)
          this.#onIntegrationValuesChanged?.([input.grant.integrationId]);
        this.#audit('unbind', {
          bindingId: ungranted.id,
          ...grantAuditIdentifiers(input.grant),
          revision: ungranted.revision,
          backend: authBackend(ungranted.authRef),
          outcome: 'success',
        });
        return this.#view(ungranted);
      },
    );
  }

  async revoke(input: {
    id: SecretBindingId;
    expectedRevision: number;
    viewer?: SecretBindingViewer;
  }): Promise<SecretBindingView> {
    return this.#adminOperation('revoke', { bindingId: input.id }, async () => {
      assertBindingId(input.id);
      assertRevision(input.expectedRevision);
      const revoked = await this.#store.mutate((document) => {
        const current = requiredActiveBinding(
          document,
          input.id,
          input.expectedRevision,
          input.viewer,
        );
        const timestamp = this.#now().toISOString();
        const next = {
          ...current,
          revision: current.revision + 1,
          revokedAt: timestamp,
          updatedAt: timestamp,
        };
        return { document: withBinding(document, next), result: next };
      });
      this.#integrationValuesChanged(revoked);
      this.#audit('revoke', {
        bindingId: revoked.id,
        revision: revoked.revision,
        backend: authBackend(revoked.authRef),
        outcome: 'success',
      });
      return this.#view(revoked);
    });
  }

  async resolveForIntegration(input: {
    integrationId: string;
    secretEnvRefs: Record<string, SecretBindingId>;
    principalId?: string;
    projectSlug?: string;
  }): Promise<IntegrationSecretResolution> {
    try {
      assertIntegrationId(input.integrationId);
      const entries = Object.entries(input.secretEnvRefs);
      if (entries.length > MAX_GRANTS_PER_BINDING) {
        throw new SecretBindingResolutionError('invalid_binding');
      }
      const document = this.#store.read();
      const values = new Map<string, string>();
      const resolved: Record<string, string> = Object.create(null);
      const consumers: Array<{
        bindingId: string;
        integrationId: string;
        envName: string;
        revision: number;
        backend: string;
      }> = [];
      for (const [envName, id] of entries) {
        try {
          assertEnvName(envName);
          assertBindingId(id);
        } catch {
          throw new SecretBindingResolutionError('invalid_binding');
        }
        const binding = document.bindings[id];
        if (!binding) throw new SecretBindingResolutionError('binding_missing');
        if (binding.revokedAt)
          throw new SecretBindingResolutionError('binding_revoked');
        if (!secretBindingUsableBy(binding, input))
          throw new SecretBindingResolutionError('owner_mismatch');
        if (
          !secretBindingHasGrant(binding, {
            kind: 'mcp-integration-env',
            integrationId: input.integrationId,
            envName,
          })
        ) {
          throw new SecretBindingResolutionError('grant_missing');
        }
        let value = values.get(id);
        if (value === undefined) {
          try {
            value = materializeAuthRef(binding.authRef, {
              env: this.#environment,
              secretRunner: this.#runner,
            });
          } catch (error) {
            if (error instanceof DatumError) {
              throw new SecretBindingResolutionError(
                error.code === 'SECRET_BACKEND_UNAVAILABLE'
                  ? 'backend_unavailable'
                  : 'secret_unavailable',
              );
            }
            throw new SecretBindingResolutionError('secret_unavailable');
          }
          values.set(id, value);
          this.#audit('materialize', {
            bindingId: id,
            integrationId: input.integrationId,
            envName,
            revision: binding.revision,
            backend: authBackend(binding.authRef),
            outcome: 'success',
          });
        }
        resolved[envName] = value;
        consumers.push({
          bindingId: id,
          integrationId: input.integrationId,
          envName,
          revision: binding.revision,
          backend: authBackend(binding.authRef),
        });
      }
      this.#audit('resolve', {
        integrationId: input.integrationId,
        consumers: new Set(Object.values(input.secretEnvRefs)).size,
        outcome: 'success',
      });
      let settled = false;
      return {
        environment: resolved,
        settlement: {
          settle: ({ outcome, reason }) => {
            if (settled) return;
            settled = true;
            for (const consumer of consumers) {
              this.#audit('establish', {
                ...consumer,
                outcome,
                ...(outcome === 'failure' && reason ? { reason } : {}),
              });
            }
          },
        },
      };
    } catch (error) {
      const reason =
        error instanceof SecretBindingResolutionError
          ? error.reason
          : 'secret_unavailable';
      this.#audit('auth-refusal', {
        integrationId: input.integrationId,
        outcome: 'refused',
        reason,
      });
      throw error instanceof SecretBindingResolutionError
        ? error
        : new SecretBindingResolutionError(reason);
    }
  }

  async resolveOAuthClientSecret(input: {
    integrationId: string;
    bindingId: SecretBindingId;
    issuer: string;
    resource: string;
  }): Promise<string> {
    try {
      assertIntegrationId(input.integrationId);
      // The authority reads the integration's current instance itself; a
      // caller cannot vouch for it.
      const instanceId = readIntegrationInstanceId(
        this.#homeDir,
        input.integrationId,
      );
      if (!instanceId) throw new SecretBindingResolutionError('grant_missing');
      const expected: McpIntegrationOAuthClientGrant = {
        kind: 'mcp-integration-oauth-client',
        integrationId: input.integrationId,
        issuer: input.issuer,
        resource: input.resource,
        instanceId,
      };
      assertBindingId(input.bindingId);
      assertGrant(expected);
      const binding = this.#store.read().bindings[input.bindingId];
      if (!binding) throw new SecretBindingResolutionError('binding_missing');
      if (binding.revokedAt)
        throw new SecretBindingResolutionError('binding_revoked');
      // The client is the integration's app for everyone who signs in, so
      // only a shared binding can serve it (grant refuses a person's anyway).
      if (!secretBindingUsableBy(binding, {}))
        throw new SecretBindingResolutionError('owner_mismatch');
      if (!secretBindingHasGrant(binding, expected))
        throw new SecretBindingResolutionError('grant_missing');
      let value: string;
      try {
        value = materializeAuthRef(binding.authRef, {
          env: this.#environment,
          secretRunner: this.#runner,
        });
      } catch (error) {
        throw new SecretBindingResolutionError(
          error instanceof DatumError &&
            error.code === 'SECRET_BACKEND_UNAVAILABLE'
            ? 'backend_unavailable'
            : 'secret_unavailable',
        );
      }
      this.#audit('materialize', {
        bindingId: binding.id,
        revision: binding.revision,
        backend: authBackend(binding.authRef),
        ...grantAuditIdentifiers(expected),
        outcome: 'success',
      });
      return value;
    } catch (error) {
      const reason =
        error instanceof SecretBindingResolutionError
          ? error.reason
          : 'invalid_binding';
      this.#audit('auth-refusal', {
        bindingId: input.bindingId,
        integrationId: input.integrationId,
        consumer: 'oauth-client',
        outcome: 'refused',
        reason,
      });
      throw new SecretBindingResolutionError(reason);
    }
  }

  async resolveForAcpProvider(input: {
    connectionId: string;
    providerId: string;
    secretHeaderRefs: Record<string, SecretBindingId>;
  }): Promise<IntegrationSecretResolution> {
    const consumerId = `acp-provider-${input.connectionId}`;
    try {
      assertProviderIdentifier(input.connectionId, 'ACP connection id');
      assertProviderIdentifier(input.providerId, 'ACP provider id');
      const entries = Object.entries(input.secretHeaderRefs);
      if (entries.length > MAX_GRANTS_PER_BINDING)
        throw new SecretBindingResolutionError('invalid_binding');
      const document = this.#store.read();
      const values = new Map<string, string>();
      const headers: Record<string, string> = Object.create(null);
      const consumers: Array<{
        bindingId: string;
        integrationId: string;
        envName: string;
        revision: number;
        backend: string;
      }> = [];
      for (const [headerName, id] of entries) {
        try {
          assertHeaderName(headerName);
          assertBindingId(id);
        } catch {
          throw new SecretBindingResolutionError('invalid_binding');
        }
        const binding = document.bindings[id];
        if (!binding) throw new SecretBindingResolutionError('binding_missing');
        if (binding.revokedAt)
          throw new SecretBindingResolutionError('binding_revoked');
        // ACP provider headers are spent by a shared connection.
        if (!secretBindingUsableBy(binding, {}))
          throw new SecretBindingResolutionError('owner_mismatch');
        if (
          !secretBindingHasGrant(binding, {
            kind: 'acp-provider-header',
            connectionId: input.connectionId,
            providerId: input.providerId,
            headerName,
          })
        ) {
          throw new SecretBindingResolutionError('grant_missing');
        }
        let value = values.get(id);
        if (value === undefined) {
          try {
            value = materializeAuthRef(binding.authRef, {
              env: this.#environment,
              secretRunner: this.#runner,
            });
          } catch (error) {
            if (error instanceof DatumError) {
              throw new SecretBindingResolutionError(
                error.code === 'SECRET_BACKEND_UNAVAILABLE'
                  ? 'backend_unavailable'
                  : 'secret_unavailable',
              );
            }
            throw new SecretBindingResolutionError('secret_unavailable');
          }
          values.set(id, value);
          this.#audit('materialize', {
            bindingId: id,
            integrationId: consumerId,
            envName: headerName,
            revision: binding.revision,
            backend: authBackend(binding.authRef),
            outcome: 'success',
          });
        }
        headers[headerName] = value;
        consumers.push({
          bindingId: id,
          integrationId: consumerId,
          envName: headerName,
          revision: binding.revision,
          backend: authBackend(binding.authRef),
        });
      }
      this.#audit('resolve', {
        integrationId: consumerId,
        providerId: input.providerId,
        consumers: new Set(Object.values(input.secretHeaderRefs)).size,
        outcome: 'success',
      });
      let settled = false;
      return {
        environment: headers,
        settlement: {
          settle: ({ outcome, reason }) => {
            if (settled) return;
            settled = true;
            for (const consumer of consumers) {
              this.#audit('establish', {
                ...consumer,
                providerId: input.providerId,
                outcome,
                ...(outcome === 'failure' && reason ? { reason } : {}),
              });
            }
          },
        },
      };
    } catch (error) {
      const reason =
        error instanceof SecretBindingResolutionError
          ? error.reason
          : 'secret_unavailable';
      this.#audit('auth-refusal', {
        integrationId: consumerId,
        providerId: input.providerId,
        outcome: 'refused',
        reason,
      });
      throw error instanceof SecretBindingResolutionError
        ? error
        : new SecretBindingResolutionError(reason);
    }
  }

  async resolveForTelemetry(input: {
    id: SecretBindingId;
    transport: 'product' | 'otel';
    destination: string;
    signal?: AbortSignal;
  }): ReturnType<TelemetrySecretResolver['resolveForTelemetry']> {
    const expected: TelemetryDestinationGrant = {
      kind: 'instance-telemetry-destination',
      transport: input.transport,
      destination: input.destination,
    };
    try {
      assertBindingId(input.id);
      assertGrant(expected);
      const binding = this.#store.read().bindings[input.id];
      if (!binding) throw new SecretBindingResolutionError('binding_missing');
      if (binding.revokedAt)
        throw new SecretBindingResolutionError('binding_revoked');
      if (!secretBindingUsableBy(binding, {}))
        throw new SecretBindingResolutionError('owner_mismatch');
      if (!secretBindingHasGrant(binding, expected))
        throw new SecretBindingResolutionError('grant_missing');
      const assertCurrent = () => {
        const current = this.#store.read().bindings[input.id];
        if (
          !current ||
          current.revokedAt ||
          current.revision !== binding.revision ||
          !secretBindingUsableBy(current, {}) ||
          !secretBindingHasGrant(current, expected)
        )
          throw new SecretBindingResolutionError('binding_changed');
      };
      let key: string;
      try {
        key =
          'env' in binding.authRef
            ? materializeAuthRef(binding.authRef, {
                env: this.#environment,
                secretRunner: this.#runner,
              })
            : await materializeTelemetryCredential(
                binding.authRef,
                this.#environment,
                input.signal,
              );
      } catch (error) {
        throw new SecretBindingResolutionError(
          error instanceof DatumError &&
            error.code === 'SECRET_BACKEND_UNAVAILABLE'
            ? 'backend_unavailable'
            : 'secret_unavailable',
        );
      }
      assertCurrent();
      this.#audit('materialize', {
        bindingId: binding.id,
        revision: binding.revision,
        backend: authBackend(binding.authRef),
        ...grantAuditIdentifiers(expected),
        outcome: 'success',
      });
      return { key, revision: binding.revision, assertCurrent };
    } catch (error) {
      const reason =
        error instanceof SecretBindingResolutionError
          ? error.reason
          : 'invalid_binding';
      this.#audit('auth-refusal', {
        bindingId: input.id,
        transport: input.transport,
        reason,
        outcome: 'refused',
      });
      throw new SecretBindingResolutionError(reason);
    }
  }

  async #adminOperation<T>(
    operation: string,
    identifiers: Record<string, unknown>,
    action: () => Promise<T>,
  ): Promise<T> {
    try {
      return await action();
    } catch (error) {
      this.#audit(operation, {
        ...safeAuditIdentifiers(identifiers),
        outcome: 'refused',
        reason:
          error instanceof SecretBindingConflictError
            ? 'conflict'
            : 'invalid_request',
      });
      throw error;
    }
  }

  #audit(operation: string, attributes: Record<string, unknown>): void {
    this.#logger?.info('Secret binding audit', { operation, ...attributes });
    const metricOperation =
      operation === 'auth-refusal'
        ? 'resolve'
        : SECRET_BINDING_METRIC_OPERATIONS.has(operation)
          ? operation
          : 'other';
    const metricOutcome =
      attributes.outcome === 'success' ||
      attributes.outcome === 'failure' ||
      attributes.outcome === 'refused'
        ? attributes.outcome
        : 'refused';
    secretBindingOperations.add(1, {
      operation: metricOperation,
      outcome: metricOutcome,
    });
  }

  #view(binding: SecretBinding): SecretBindingView {
    const availability = describeAuth(
      binding.authRef,
      this.#environment,
      this.#runner,
    );
    return {
      ...binding,
      owner: binding.owner ?? { kind: 'instance' },
      grants: binding.grants.map((grant) => ({ ...grant })),
      ...(binding.telemetryDestinationGrants
        ? {
            telemetryDestinationGrants: binding.telemetryDestinationGrants.map(
              (grant) => ({ ...grant }),
            ),
          }
        : {}),
      ...(binding.oauthClientGrants
        ? {
            oauthClientGrants: binding.oauthClientGrants.map((grant) => ({
              ...grant,
            })),
          }
        : {}),
      availability: {
        backend: availability.kind,
        available: availability.available,
      },
    };
  }
}

class SecretBindingFileStore {
  readonly #directory: string;
  readonly #file: string;

  constructor(homeDir: string) {
    this.#directory = join(homeDir, 'security');
    this.#file = join(this.#directory, FILE);
  }

  read(): SecretBindingDocument {
    this.#assertDirectory(false);
    if (!existsSync(this.#file)) return emptyDocument();
    assertPrivateRegularFile(this.#file, 'secret binding store');
    try {
      // This opens and fstats the descriptor before allocating, then reads no
      // more than the bounded number of bytes even if a concurrent writer
      // grows the file after that first check.
      return validateDocument(
        JSON.parse(
          readTextFileBounded(
            this.#file,
            MAX_DOCUMENT_BYTES,
            'Secret binding store',
          ),
        ),
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Secret binding store exceeds the byte limit.'
      ) {
        throw error;
      }
      throw new Error('Secret binding store is invalid.');
    }
  }

  async mutate<T>(
    update: (document: SecretBindingDocument) => {
      document: SecretBindingDocument;
      result: T;
    },
  ): Promise<T> {
    // The lock file lives in the owned security directory, so establish and
    // validate that directory before asking the shared lock adapter to create
    // its temporary entry. Revalidate after ownership below.
    this.#assertDirectory(true);
    const release = await acquireFileMutationLockAsync(
      `${this.#file}.mutation`,
    );
    try {
      this.#assertDirectory(true);
      const current = this.read();
      const next = update(current);
      const validated = validateDocument(next.document);
      await publishJsonFileWithOwnedLock(this.#file, validated, {
        maxBytes: MAX_DOCUMENT_BYTES,
        label: 'Secret binding store',
        beforeCommit: () => this.#assertDirectory(true),
      });
      return next.result;
    } finally {
      await release();
    }
  }

  #assertDirectory(create: boolean): void {
    if (!existsSync(this.#directory)) {
      if (!create) return;
      mkdirSync(this.#directory, { recursive: true, mode: 0o700 });
    }
    const entry = lstatSync(this.#directory);
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      (process.platform !== 'win32' && (entry.mode & 0o077) !== 0)
    ) {
      throw new Error('Unsafe secret binding directory.');
    }
  }
}

function emptyDocument(): SecretBindingDocument {
  return { schemaVersion: 1, bindings: Object.create(null) };
}

function validateDocument(value: unknown): SecretBindingDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error();
  const raw = value as Partial<SecretBindingDocument>;
  assertOnlyKeys(raw, ['schemaVersion', 'bindings']);
  if (
    raw.schemaVersion !== 1 ||
    !raw.bindings ||
    typeof raw.bindings !== 'object' ||
    Array.isArray(raw.bindings)
  )
    throw new Error();
  const bindings: Record<string, SecretBinding> = Object.create(null);
  const entries = Object.entries(raw.bindings);
  if (entries.length > MAX_BINDINGS) throw new Error();
  for (const [id, candidate] of entries) {
    assertBindingId(id);
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
      throw new Error();
    const binding = candidate as Partial<SecretBinding>;
    assertOnlyKeys(binding, [
      'id',
      'name',
      'authRef',
      'owner',
      'revision',
      'grants',
      'acpProviderHeaderGrants',
      'telemetryDestinationGrants',
      'oauthClientGrants',
      'createdAt',
      'updatedAt',
      'revokedAt',
    ]);
    if (
      binding.id !== id ||
      typeof binding.name !== 'string' ||
      validName(binding.name) !== binding.name ||
      !Number.isSafeInteger(binding.revision) ||
      binding.revision! < 1 ||
      typeof binding.createdAt !== 'string' ||
      typeof binding.updatedAt !== 'string' ||
      !Array.isArray(binding.grants) ||
      (binding.acpProviderHeaderGrants !== undefined &&
        !Array.isArray(binding.acpProviderHeaderGrants)) ||
      (binding.telemetryDestinationGrants !== undefined &&
        !Array.isArray(binding.telemetryDestinationGrants)) ||
      (binding.oauthClientGrants !== undefined &&
        !Array.isArray(binding.oauthClientGrants))
    )
      throw new Error();
    assertTimestamp(binding.createdAt);
    assertTimestamp(binding.updatedAt);
    if (binding.revokedAt !== undefined) {
      if (typeof binding.revokedAt !== 'string') throw new Error();
      assertTimestamp(binding.revokedAt);
    }
    const grants = binding.grants.map((grant) => {
      assertExactGrant(grant);
      if (grant.kind !== 'mcp-integration-env') throw new Error();
      return { ...grant };
    });
    const acpProviderHeaderGrants = (binding.acpProviderHeaderGrants ?? []).map(
      (grant) => {
        assertExactGrant(grant);
        if (grant.kind !== 'acp-provider-header') throw new Error();
        return { ...grant };
      },
    );
    const telemetryDestinationGrants = (
      binding.telemetryDestinationGrants ?? []
    ).map((grant) => {
      assertExactGrant(grant);
      if (grant.kind !== 'instance-telemetry-destination') throw new Error();
      return { ...grant };
    });
    const oauthClientGrants = (binding.oauthClientGrants ?? []).map((grant) => {
      assertExactGrant(grant);
      if (grant.kind !== 'mcp-integration-oauth-client') throw new Error();
      return { ...grant };
    });
    const allGrants = [
      ...grants,
      ...acpProviderHeaderGrants,
      ...telemetryDestinationGrants,
      ...oauthClientGrants,
    ];
    if (
      allGrants.length > MAX_GRANTS_PER_BINDING ||
      new Set(allGrants.map(grantKey)).size !== allGrants.length
    )
      throw new Error();
    const owner = parseOwner(binding.owner);
    bindings[id] = {
      id,
      name: binding.name,
      authRef: parseAuthRef(binding.authRef),
      ...(owner ? { owner } : {}),
      revision: binding.revision!,
      grants: grants.sort(compareGrant),
      ...(acpProviderHeaderGrants.length > 0
        ? {
            acpProviderHeaderGrants: acpProviderHeaderGrants.sort(compareGrant),
          }
        : {}),
      ...(telemetryDestinationGrants.length > 0
        ? {
            telemetryDestinationGrants:
              telemetryDestinationGrants.sort(compareGrant),
          }
        : {}),
      ...(oauthClientGrants.length > 0
        ? { oauthClientGrants: oauthClientGrants.sort(compareGrant) }
        : {}),
      createdAt: binding.createdAt,
      updatedAt: binding.updatedAt,
      ...(binding.revokedAt ? { revokedAt: binding.revokedAt } : {}),
    };
  }
  return { schemaVersion: 1, bindings };
}

const OWNER_PRINCIPAL_MAX = 512;
const OWNER_PROJECT_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * Parses a persisted or requested owner. `instance` (and absence) normalize
 * to `undefined` so legacy records stay byte-identical; anything malformed is
 * refused rather than read as shared.
 */
function parseOwner(
  value: unknown,
): Exclude<CredentialOwner, { kind: 'instance' }> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid secret binding owner.');
  const owner = value as Record<string, unknown>;
  if (owner.kind === 'instance') {
    assertOnlyKeys(owner, ['kind']);
    return undefined;
  }
  const principalId = owner.principalId;
  if (
    typeof principalId !== 'string' ||
    principalId.length > OWNER_PRINCIPAL_MAX ||
    !principalIdMatchesKind(principalId, 'human')
  )
    throw new Error('Invalid secret binding owner.');
  if (owner.kind === 'principal') {
    assertOnlyKeys(owner, ['kind', 'principalId']);
    return { kind: 'principal', principalId };
  }
  if (
    owner.kind === 'principal-project' &&
    typeof owner.projectSlug === 'string' &&
    OWNER_PROJECT_SLUG.test(owner.projectSlug)
  ) {
    assertOnlyKeys(owner, ['kind', 'principalId', 'projectSlug']);
    return {
      kind: 'principal-project',
      principalId,
      projectSlug: owner.projectSlug,
    };
  }
  throw new Error('Invalid secret binding owner.');
}

function assertOnlyKeys(value: object, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error();
  }
}

function requiredActiveBinding(
  document: SecretBindingDocument,
  id: string,
  expectedRevision: number,
  viewer: SecretBindingViewer | undefined,
): SecretBinding {
  const binding = document.bindings[id];
  // Another person's binding is indistinguishable from a missing one.
  if (!binding || !secretBindingVisibleTo(binding, viewer))
    throw new SecretBindingNotFoundError();
  if (binding.revokedAt) throw new SecretBindingRefusedError('revoked');
  if (binding.revision !== expectedRevision)
    throw new SecretBindingConflictError();
  return binding;
}

function withBinding(
  document: SecretBindingDocument,
  binding: SecretBinding,
): SecretBindingDocument {
  return {
    ...document,
    bindings: { ...document.bindings, [binding.id]: binding },
  };
}

function assertPrivateRegularFile(path: string, label: string): void {
  const entry = lstatSync(path);
  if (
    !entry.isFile() ||
    entry.isSymbolicLink() ||
    (process.platform !== 'win32' && (entry.mode & 0o077) !== 0)
  )
    throw new Error(`Unsafe ${label}.`);
}

function authBackend(
  authRef: { env: string } | { keychain: unknown } | { op: string },
): string {
  if ('env' in authRef) return 'env';
  if ('keychain' in authRef) return 'keychain';
  return 'op';
}

function safeAuditIdentifiers(
  input: Record<string, unknown>,
): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 128 &&
      /^[A-Za-z0-9_.-]+$/.test(value)
    ) {
      output[key] = value;
    }
  }
  return output;
}

function assertBindingId(value: string): asserts value is SecretBindingId {
  if (typeof value !== 'string' || !BINDING_ID.test(value))
    throw new SecretBindingRefusedError('id_invalid');
}
/** Datum's own message can repeat what was typed, so it is never passed on. */
function requestedAuthRef(value: unknown): ReturnType<typeof parseAuthRef> {
  try {
    return parseAuthRef(value);
  } catch {
    throw new SecretBindingRefusedError('auth_ref_invalid');
  }
}
function validName(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 120 ||
    value.trim() !== value
  )
    throw new SecretBindingRefusedError('name_invalid');
  return value;
}
function assertIntegrationId(value: string): void {
  if (
    typeof value !== 'string' ||
    !isSafeToolServerId(value) ||
    value.length > 128
  )
    throw new SecretBindingRefusedError('integration_invalid');
}
function assertEnvName(value: string): void {
  if (typeof value !== 'string' || !ENV_NAME.test(value))
    throw new SecretBindingRefusedError('env_name_invalid');
}
function assertProviderIdentifier(value: string, label: string): void {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 128 ||
    value.trim() !== value ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f;
    })
  )
    throw new Error(`Invalid ${label}.`);
}
function assertHeaderName(value: string): void {
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(value))
    throw new Error('Invalid ACP provider header name.');
}
function assertGrant(grant: SecretBindingGrant): void {
  if (grant?.kind === 'mcp-integration-env') {
    assertIntegrationId(grant.integrationId);
    assertEnvName(grant.envName);
    return;
  }
  if (grant?.kind === 'mcp-integration-oauth-client') {
    assertIntegrationId(grant.integrationId);
    assertOAuthGrantUrl(grant.issuer, 'https:');
    assertOAuthGrantUrl(grant.resource);
    if (
      typeof grant.instanceId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(grant.instanceId)
    )
      throw new Error('Invalid OAuth client secret grant.');
    return;
  }
  if (grant?.kind === 'acp-provider-header') {
    assertProviderIdentifier(grant.connectionId, 'ACP connection id');
    assertProviderIdentifier(grant.providerId, 'ACP provider id');
    assertHeaderName(grant.headerName);
    return;
  }
  if (grant?.kind === 'instance-telemetry-destination') {
    telemetryDestinationKey(grant);
    return;
  }
  throw new Error('Invalid secret binding grant.');
}
function assertExactGrant(grant: unknown): asserts grant is SecretBindingGrant {
  if (!grant || typeof grant !== 'object' || Array.isArray(grant))
    throw new Error('Invalid secret binding grant.');
  if ((grant as { kind?: unknown }).kind === 'mcp-integration-env') {
    assertOnlyKeys(grant, ['kind', 'integrationId', 'envName']);
  } else if (
    (grant as { kind?: unknown }).kind === 'mcp-integration-oauth-client'
  ) {
    assertOnlyKeys(grant, [
      'kind',
      'integrationId',
      'issuer',
      'resource',
      'instanceId',
    ]);
  } else if ((grant as { kind?: unknown }).kind === 'acp-provider-header') {
    assertOnlyKeys(grant, ['kind', 'connectionId', 'providerId', 'headerName']);
  } else if (
    (grant as { kind?: unknown }).kind === 'instance-telemetry-destination'
  ) {
    assertOnlyKeys(grant, ['kind', 'transport', 'destination']);
  } else {
    throw new Error('Invalid secret binding grant.');
  }
  assertGrant(grant as SecretBindingGrant);
}
function assertRevision(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new SecretBindingRefusedError('revision_invalid');
}
function assertTimestamp(value: string): void {
  if (!Number.isFinite(Date.parse(value)))
    throw new Error('Invalid secret binding timestamp.');
}
function grantKey(grant: SecretBindingGrant): string {
  return grant.kind === 'mcp-integration-env'
    ? `${grant.kind}\u0000${grant.integrationId}\u0000${grant.envName}`
    : grant.kind === 'mcp-integration-oauth-client'
      ? `${grant.kind}\u0000${grant.integrationId}\u0000${grant.issuer}\u0000${grant.resource}\u0000${grant.instanceId}`
      : grant.kind === 'acp-provider-header'
        ? `${grant.kind}\u0000${grant.connectionId}\u0000${grant.providerId}\u0000${grant.headerName.toLowerCase()}`
        : `${grant.kind}\u0000${telemetryDestinationKey(grant)}`;
}
function telemetryDestinationKey(grant: TelemetryDestinationGrant): string {
  if (
    !['product', 'otel'].includes(grant.transport) ||
    typeof grant.destination !== 'string' ||
    grant.destination.length > 2048 ||
    grant.destination !== grant.destination.trim()
  )
    throw new Error('Invalid telemetry destination grant.');
  let destination: URL;
  try {
    destination = new URL(grant.destination);
  } catch {
    throw new Error('Invalid telemetry destination grant.');
  }
  if (
    !['http:', 'https:'].includes(destination.protocol) ||
    destination.username ||
    destination.password ||
    destination.search ||
    destination.hash
  )
    throw new Error('Invalid telemetry destination grant.');
  return `${grant.transport}\u0000${destination.href}`;
}
function auditDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
/** An issuer or resource URL recorded in an OAuth client-secret grant. */
function assertOAuthGrantUrl(value: unknown, protocol?: 'https:'): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048)
    throw new Error('Invalid OAuth client secret grant.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid OAuth client secret grant.');
  }
  if (
    (protocol && url.protocol !== protocol) ||
    (!protocol && url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error('Invalid OAuth client secret grant.');
}
function grantAuditIdentifiers(
  grant: SecretBindingGrant,
): Record<string, string> {
  return grant.kind === 'mcp-integration-env'
    ? { integrationId: grant.integrationId, envName: grant.envName }
    : grant.kind === 'mcp-integration-oauth-client'
      ? {
          integrationId: grant.integrationId,
          consumer: 'oauth-client',
          issuerDigest: auditDigest(grant.issuer),
          resourceDigest: auditDigest(grant.resource),
          instanceId: grant.instanceId,
        }
      : grant.kind === 'acp-provider-header'
        ? {
            connectionId: grant.connectionId,
            providerId: grant.providerId,
            headerName: grant.headerName,
          }
        : {
            transport: grant.transport,
            destinationDigest: createHash('sha256')
              .update(telemetryDestinationKey(grant))
              .digest('hex'),
          };
}
function compareGrant(a: SecretBindingGrant, b: SecretBindingGrant): number {
  return grantKey(a).localeCompare(grantKey(b));
}
