import { hideRefusedArguments } from '@kontourai/station-contracts/tool-server-arguments';
import type { IntegrationViewModel } from '@kontourai/station-sdk';

export function secureFieldNames(
  form: IntegrationViewModel | undefined,
): string[] {
  return [
    ...(form?.secureArgumentNames ?? form?.secretEnvKeys ?? []),
    ...(form?.requiredEnvNames ?? []),
    ...Object.entries(form?.secretEnv ?? {})
      .filter(([, value]) => value !== '')
      .map(([name]) => name),
  ].filter((name) => !form?.removeSecretEnvKeys?.includes(name));
}

export function fields(form: IntegrationViewModel | undefined) {
  return {
    displayName: form?.displayName,
    description: form?.description,
    transport: form?.transport,
    command: form?.command,
    args: form?.args,
    endpoint: form?.endpoint,
    env: form?.env,
    secretEnv: form?.secretEnv,
    removeSecretEnvKeys: form?.removeSecretEnvKeys,
    oauthClient: form?.oauthClient,
    contentTrust: form?.contentTrust,
    trustReadOnlyHints: form?.trustReadOnlyHints,
    untrustedContentPermissions: form?.untrustedContentPermissions,
  };
}

export const EDITED_FIELDS = Object.keys(
  fields(undefined),
) as (keyof ReturnType<typeof fields>)[];

export const FIELD_LABEL: Record<(typeof EDITED_FIELDS)[number], string> = {
  displayName: 'Display name',
  description: 'Description',
  transport: 'Type',
  command: 'Command',
  args: 'Arguments',
  endpoint: 'Endpoint URL',
  env: 'Environment',
  secretEnv: 'Secrets',
  removeSecretEnvKeys: 'Secrets to remove',
  oauthClient: 'Sign-in client',
  contentTrust: 'Content classification',
  trustReadOnlyHints: 'Trust read-only hints',
  untrustedContentPermissions: 'Tools after untrusted content',
};

export function fieldText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) return value.join('\n');
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/** A saved tool server as the form shows it, without what it must not show. */
export function editableVersion(
  saved: IntegrationViewModel,
): IntegrationViewModel {
  const launch = hideRefusedArguments(
    saved.args ?? [],
    secureFieldNames(saved),
    saved.command,
  );
  return {
    ...saved,
    env: undefined,
    secretEnv: undefined,
    ...(launch.hideCommand ? { command: undefined } : {}),
    ...(saved.args && { args: launch.args }),
    ...(launch.hiddenIndexes.length > 0 && {
      hiddenArgumentIndexes: [
        ...new Set([
          ...(saved.hiddenArgumentIndexes ?? []),
          ...launch.hiddenIndexes,
        ]),
      ],
    }),
  };
}
