import { lstatSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { serve } from '@hono/node-server';
import {
  mutateJsonFileWithGuardedRead,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';
import { Hono } from 'hono';
import { createSelfHostedBrokerRoutes } from '../src-server/routes/connections/self-hosted-broker.js';
import { loadCloudflareBrokerIce } from '../src-server/services/connections/cloudflare-turn-provider.js';
import {
  assertSelfHostedBrokerPlatform,
  createBrokerCredentialBundle,
  inspectBrokerLease,
  SelfHostedBrokerService,
  validateBrokerScope,
} from '../src-server/services/connections/self-hosted-broker-service.js';

const closedFailure = (error: unknown) => {
  const code =
    error instanceof Error &&
    error.message ===
      'self_hosted_broker_private_custody_unavailable_on_windows'
      ? error.message
      : 'self_hosted_broker_refused';
  process.stderr.write(`${JSON.stringify({ error: code })}\n`);
  process.exitCode = 1;
};
process.once('uncaughtException', closedFailure);
process.once('unhandledRejection', closedFailure);

const mode = process.argv[2];
assertSelfHostedBrokerPlatform();
const configPath = process.argv[3];
if (
  !['init', 'serve', 'invite', 'inspect', 'grants', 'revoke'].includes(
    mode ?? '',
  )
)
  throw new Error(
    'Usage: station-self-hosted-broker <init|serve|invite|inspect|grants|revoke> /absolute/private-config.json',
  );
if (!configPath || !isAbsolute(configPath))
  throw new Error(
    'Usage: station-self-hosted-broker <init|serve> /absolute/private-config.json',
  );
const configInfo = lstatSync(configPath);
if (
  !configInfo.isFile() ||
  configInfo.isSymbolicLink() ||
  configInfo.nlink !== 1 ||
  configInfo.uid !== process.getuid!() ||
  (configInfo.mode & 0o077) !== 0 ||
  configInfo.size > 128 * 1024
)
  throw new Error('Broker config must be a private bounded file');
const input: unknown = readJsonFile(configPath, null, {
  maxBytes: 128 * 1024,
  label: 'Broker config',
});
if (!input || typeof input !== 'object' || Array.isArray(input))
  throw new Error('Invalid broker config');
const config = input as Record<string, unknown>;
if (
  Object.keys(config).sort().join(',') !==
    'credentialsPath,databasePath,port,provision,version' ||
  config.version !== 'station-self-hosted-broker/v1' ||
  typeof config.databasePath !== 'string' ||
  !isAbsolute(config.databasePath) ||
  typeof config.credentialsPath !== 'string' ||
  !isAbsolute(config.credentialsPath) ||
  !Number.isInteger(config.port) ||
  (config.port as number) < 0 ||
  (config.port as number) > 65535 ||
  config.port === 3000 ||
  config.port === 3141 ||
  !Array.isArray(config.provision)
)
  throw new Error('Invalid broker config');
const databasePath = config.databasePath as string;
const credentialsPath = config.credentialsPath as string;
const credentialsParent = lstatSync(dirname(credentialsPath));
if (
  !credentialsParent.isDirectory() ||
  credentialsParent.isSymbolicLink() ||
  credentialsParent.uid !== process.getuid!() ||
  (credentialsParent.mode & 0o077) !== 0
)
  throw new Error('Broker credentials parent must be private');
function readPrivateCredentials(scope: ReturnType<typeof validateBrokerScope>) {
  const info = lstatSync(credentialsPath);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.nlink !== 1 ||
    info.uid !== process.getuid!() ||
    (info.mode & 0o077) !== 0 ||
    info.size > 128 * 1024
  )
    throw new Error('Broker credentials must be private');
  const value: unknown = readJsonFile(credentialsPath, null, {
    maxBytes: 128 * 1024,
    label: 'Broker credentials',
  });
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid broker credentials');
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(',') !== 'bundle,scope,version' ||
    record.version !== 'station-self-hosted-broker-credentials/v1' ||
    JSON.stringify(record.scope) !== JSON.stringify(scope) ||
    !record.bundle ||
    typeof record.bundle !== 'object' ||
    Array.isArray(record.bundle)
  )
    throw new Error('Invalid broker credentials');
  const bundle = record.bundle as Record<string, unknown>;
  const credential = (candidate: unknown) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
      throw new Error('Invalid broker credentials');
    const value = candidate as Record<string, unknown>;
    if (
      Object.keys(value).sort().join(',') !== 'id,secret' ||
      typeof value.id !== 'string' ||
      !/^[A-Za-z0-9_-]{22}$/.test(value.id) ||
      typeof value.secret !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.secret)
    )
      throw new Error('Invalid broker credentials');
    return { id: value.id, secret: value.secret };
  };
  if (Object.keys(bundle).sort().join(',') !== 'connector,routing')
    throw new Error('Invalid broker credentials');
  return {
    connector: credential(bundle.connector),
    routing: credential(bundle.routing),
  };
}

if (mode === 'init') {
  if (config.provision.length !== 1)
    throw new Error('Broker init provisions exactly one generation');
  const scope = validateBrokerScope(config.provision[0]);
  const bundle = createBrokerCredentialBundle();
  const record = {
    version: 'station-self-hosted-broker-credentials/v1',
    scope,
    bundle,
  };
  const committed = await mutateJsonFileWithGuardedRead<typeof record | null>(
    credentialsPath,
    null,
    async () => {
      const info = lstatSync(credentialsPath);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.uid !== process.getuid!() ||
        (info.mode & 0o077) !== 0
      )
        throw new Error('Existing broker credentials are not private');
      return readJsonFile<typeof record>(credentialsPath, record, {
        maxBytes: 128 * 1024,
        label: 'Broker credentials',
      });
    },
    (prior) => {
      if (prior === null) return record;
      const credential = (value: unknown) => {
        const candidate = value as Record<string, unknown>;
        return Boolean(
          value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            Object.keys(value).sort().join(',') === 'id,secret' &&
            /^[A-Za-z0-9_-]{22}$/.test(String(candidate.id)) &&
            /^[A-Za-z0-9_-]{43}$/.test(String(candidate.secret)),
        );
      };
      if (
        !prior ||
        typeof prior !== 'object' ||
        Object.keys(prior).sort().join(',') !== 'bundle,scope,version' ||
        prior.version !== record.version ||
        JSON.stringify(prior.scope) !== JSON.stringify(scope) ||
        !prior.bundle ||
        Object.keys(prior.bundle).sort().join(',') !== 'connector,routing' ||
        !credential(prior.bundle.connector) ||
        !credential(prior.bundle.routing)
      )
        throw new Error('Existing broker credentials name another operation');
      return prior;
    },
    {
      maxBytes: 128 * 1024,
      label: 'Broker credentials',
      beforeCommit: () => {
        const current = lstatSync(dirname(credentialsPath));
        if (
          current.dev !== credentialsParent.dev ||
          current.ino !== credentialsParent.ino ||
          current.isSymbolicLink() ||
          (current.mode & 0o077) !== 0
        )
          throw new Error('Broker credentials parent changed');
      },
    },
  );
  if (!committed) throw new Error('Broker credential publication failed');
  const service = new SelfHostedBrokerService(databasePath);
  try {
    service.provision(scope, 60_000, committed.bundle);
  } catch (error) {
    service.close();
    throw error;
  }
  service.close();
  process.exit(0);
}
if (
  mode === 'inspect' ||
  mode === 'invite' ||
  mode === 'grants' ||
  mode === 'revoke'
) {
  if (config.provision.length !== 1)
    throw new Error('Broker operator command requires one exact scope');
  const scope = validateBrokerScope(config.provision[0]);
  const bundle = readPrivateCredentials(scope);
  if (mode === 'inspect') {
    if (process.argv.length !== 4)
      throw new Error('Usage: inspect config.json');
    process.stdout.write(
      `STATION_BROKER_LEASE ${JSON.stringify(inspectBrokerLease(databasePath, scope, bundle.routing))}\n`,
    );
    process.exit(0);
  }
  const service = new SelfHostedBrokerService(databasePath);
  try {
    if (mode === 'grants') {
      if (process.argv.length !== 4)
        throw new Error('Usage: grants config.json');
      process.stdout.write(
        `STATION_BROKER_GRANTS ${JSON.stringify(service.listClientGrants(scope, bundle.routing))}\n`,
      );
    } else if (mode === 'revoke') {
      const grantId = process.argv[4];
      if (!grantId || process.argv.length !== 5)
        throw new Error('Usage: revoke config.json grant-id');
      service.revokeClientGrant(scope, bundle.routing, grantId);
      process.stdout.write('STATION_BROKER_GRANT_REVOKED\n');
    } else {
      const requestPath = process.argv[4];
      const outputPath = process.argv[5];
      if (
        !requestPath ||
        !outputPath ||
        process.argv.length !== 6 ||
        !isAbsolute(requestPath) ||
        !isAbsolute(outputPath)
      )
        throw new Error(
          'Usage: invite config.json private-request.json private-output.json',
        );
      const requestInfo = lstatSync(requestPath);
      if (
        !requestInfo.isFile() ||
        requestInfo.isSymbolicLink() ||
        requestInfo.nlink !== 1 ||
        requestInfo.uid !== process.getuid!() ||
        (requestInfo.mode & 0o077) !== 0 ||
        requestInfo.size > 4096
      )
        throw new Error('Broker invitation request must be private');
      const request: unknown = readJsonFile(requestPath, null, {
        maxBytes: 4096,
        label: 'Broker invitation request',
      });
      if (!request || typeof request !== 'object' || Array.isArray(request))
        throw new Error('Invalid broker invitation request');
      const details = request as Record<string, unknown>;
      if (
        Object.keys(details).sort().join(',') !==
          'brokerOrigin,clientOrigin,stationSigningGeneration,stationSigningKeyId,version' ||
        details.version !== 'station-broker-invitation-request/v1' ||
        typeof details.brokerOrigin !== 'string' ||
        typeof details.clientOrigin !== 'string' ||
        typeof details.stationSigningKeyId !== 'string' ||
        !Number.isSafeInteger(details.stationSigningGeneration)
      )
        throw new Error('Invalid broker invitation request');
      const outputParent = lstatSync(dirname(outputPath));
      if (
        !outputParent.isDirectory() ||
        outputParent.isSymbolicLink() ||
        outputParent.uid !== process.getuid!() ||
        (outputParent.mode & 0o077) !== 0
      )
        throw new Error('Broker invitation output parent must be private');
      const invitation = service.issueInvitation({
        scope,
        routingCredential: bundle.routing,
        brokerOrigin: details.brokerOrigin,
        clientOrigin: details.clientOrigin,
        stationSigningKeyId: details.stationSigningKeyId,
        stationSigningGeneration: details.stationSigningGeneration as number,
      });
      writeFileSync(outputPath, JSON.stringify(invitation), {
        flag: 'wx',
        mode: 0o600,
      });
      process.stdout.write('STATION_BROKER_INVITATION_WRITTEN\n');
    }
  } finally {
    service.close();
  }
  process.exit(0);
}
if (config.provision.length !== 0)
  throw new Error('Broker serve does not provision credentials');
const app = new Hono();
const service = new SelfHostedBrokerService(databasePath);
const iceConfigPath = process.env.STATION_BROKER_ICE_CONFIG_FILE;
const ice =
  iceConfigPath === undefined
    ? undefined
    : loadCloudflareBrokerIce(iceConfigPath);
app.route(
  '/broker/v1',
  createSelfHostedBrokerRoutes(service, {
    ice,
    brokerOrigin: process.env.STATION_BROKER_PUBLIC_ORIGIN,
  }),
);
const server = serve({
  fetch: app.fetch,
  hostname: '127.0.0.1',
  port: config.port as number,
});
server.once('listening', () => {
  const address = server.address();
  if (address && typeof address !== 'string')
    process.stdout.write(
      `STATION_SELF_HOSTED_BROKER ${JSON.stringify({ host: '127.0.0.1', port: address.port })}\n`,
    );
});
const stop = () =>
  server.close(() => {
    ice?.close();
    service.close();
    process.exitCode = 0;
  });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
