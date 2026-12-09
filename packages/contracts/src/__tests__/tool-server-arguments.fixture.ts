import { vi } from 'vitest';

import type { ToolServerArgumentRule } from '../tool-server-arguments.js';

export const fixtureArgumentSecret = 'fx-0paque-Value-123';
export const unparsedFixtureUrlArgument =
  'https://example.test --transport sse';
const v = fixtureArgumentSecret;
const prefixed = 'ghp_fixtureprefix123';

type RefusalCase = {
  shape: string;
  rule: ToolServerArgumentRule;
  index: number;
  command?: string;
  args?: string[];
  secureEnvNames?: string[];
  sentinel?: string;
};

export const argumentRefusals: RefusalCase[] = [
  {
    shape: 'short environment assignment',
    rule: 'R5',
    index: 1,
    args: ['-e', 'REPORT_API_KEY=' + v],
  },
  {
    shape: 'long environment assignment',
    rule: 'R5',
    index: 1,
    args: ['--env', 'GITHUB_PERSONAL_ACCESS_TOKEN=' + v],
  },
  {
    shape: 'inline environment assignment in command',
    rule: 'R5',
    index: -1,
    command: 'env REPORT_API_KEY=' + v + ' fixture',
  },
  {
    shape: 'header after positional URL',
    rule: 'R3',
    index: 3,
    args: [
      'mcp-remote',
      'https://reports.example.test/mcp',
      '--header',
      'Authorization: Bearer ' + v,
    ],
  },
  {
    shape: 'inline Authorization header',
    rule: 'R3',
    index: 0,
    args: ['--header=Authorization: Bearer ' + v],
  },
  {
    shape: 'short API key header',
    rule: 'R3',
    index: 1,
    args: ['-H', 'X-API-Key: ' + v],
  },
  {
    shape: 'split lowercase header',
    rule: 'R3',
    index: 1,
    args: ['--HEADer', 'authorization: Bearer ' + v],
  },
  {
    shape: 'inline lowercase header',
    rule: 'R3',
    index: 0,
    args: ['--header=authorization:Bearer ' + v],
  },
  {
    shape: 'split colon and header value',
    rule: 'R3',
    index: 2,
    args: ['--header', 'Authorization:', 'Bearer ' + v],
  },
  {
    shape: 'split header name and value',
    rule: 'R3',
    index: 2,
    args: ['--header', 'Authorization', 'Bearer ' + v],
  },
  {
    shape: 'literal header after a secure header',
    rule: 'R3',
    index: 3,
    args: [
      '--header',
      'Authorization: Bearer ${T}',
      '--header',
      'x-api-key: ' + v,
    ],
    secureEnvNames: ['T'],
  },
  {
    shape: 'JSON header flag',
    rule: 'R3',
    index: 1,
    args: ['--headers', JSON.stringify({ Authorization: 'Bearer ' + v })],
  },
  {
    shape: 'bare proxy header',
    rule: 'R3',
    index: 0,
    args: ['proxy-authorization: Basic ' + v],
  },
  {
    shape: 'unbacked ambient reference in a header',
    rule: 'R3',
    index: 1,
    args: ['-H', 'Authorization: ${HOME}'],
    sentinel: '${HOME}',
  },
  {
    shape: 'unbacked Cookie reference',
    rule: 'R3',
    index: 0,
    args: ['Cookie: ${REVIEW_COOKIE}'],
    sentinel: '${REVIEW_COOKIE}',
  },
  {
    shape: 'quoted lowercase header in the command',
    rule: 'R3',
    index: -1,
    command: 'fixture --header "authorization: Bearer ' + v + '"',
  },
  {
    shape: 'split OAuth bearer flag',
    rule: 'R7',
    index: 1,
    args: ['--oauth2Bearer', v],
  },
  {
    shape: 'inline OAuth bearer flag',
    rule: 'R7',
    index: 0,
    args: ['--oauth2Bearer=' + v],
  },
  {
    shape: 'inline auth with a scheme',
    rule: 'R2',
    index: 0,
    args: ['--auth=Bearer ' + v],
  },
  {
    shape: 'split auth token flag',
    rule: 'R7',
    index: 1,
    args: ['--auth-token', v],
  },
  {
    shape: 'inline provider token flag',
    rule: 'R7',
    index: 0,
    args: ['--github-token=' + v],
  },
  {
    shape: 'JSON config with Authorization',
    rule: 'R6',
    index: 1,
    args: [
      '--config',
      JSON.stringify({ headers: { Authorization: 'Bearer ' + v } }),
    ],
  },
  {
    shape: 'inline JSON config with Authorization',
    rule: 'R6',
    index: 0,
    args: [
      '--config=' +
        JSON.stringify({ headers: { Authorization: 'Bearer ' + v } }),
    ],
  },
  {
    shape: 'prefixed access token flag',
    rule: 'R7',
    index: 1,
    args: ['--upstream-access-token', v],
  },
  {
    shape: 'underscored API key flag',
    rule: 'R7',
    index: 0,
    args: ['--api_key=' + v],
  },
  {
    shape: 'encoded scheme in an absolute URL',
    rule: 'R4',
    index: 0,
    args: ['https://example.test/mcp?authorization=Basic%20' + v],
  },
  {
    shape: 'plus-decoded relative query',
    rule: 'R4',
    index: 0,
    args: ['?auth=Basic+' + v],
  },
  {
    shape: 'relative URL token',
    rule: 'R4',
    index: 0,
    args: ['/sse?token=' + v],
  },
  {
    shape: 'relative URL API key',
    rule: 'R4',
    index: 0,
    args: ['/sse?x=1&api_key=' + v],
  },
  {
    shape: 'URL password',
    rule: 'R4',
    index: 0,
    args: ['https://fixture:' + v + '@example.test/sse'],
  },
  {
    shape: 'inline credential URL',
    rule: 'R4',
    index: 0,
    args: ['--url=https://example.test/sse?token=' + v],
  },
  {
    shape: 'API key JSON field',
    rule: 'R6',
    index: 1,
    args: ['--config', JSON.stringify({ apiKey: v })],
  },
  {
    shape: 'nested JSON environment token',
    rule: 'R6',
    index: 1,
    args: ['--config', JSON.stringify({ env: { GITHUB_TOKEN: v } })],
  },
  { shape: 'split Bearer value', rule: 'R2', index: 1, args: ['Bearer', v] },
  {
    shape: 'spaced credential JSON',
    rule: 'R6',
    index: 1,
    args: ['--config', '{"headers": {"X-API-Key": "' + v + '"}}'],
  },
  {
    shape: 'database password',
    rule: 'R4',
    index: 0,
    args: ['postgresql://app:' + v + '@localhost/db'],
  },
  {
    shape: 'URL bare key',
    rule: 'R4',
    index: 0,
    args: ['https://example.test/x?key=' + v],
  },
  {
    shape: 'signed URL',
    rule: 'R4',
    index: 0,
    args: ['https://example.test/x?X-Amz-Signature=' + v],
  },
  {
    shape: 'attached short proxy header',
    rule: 'R3',
    index: 0,
    args: ['-HProxy-Authorization: Basic ' + v],
  },
  {
    shape: 'embedded Basic value',
    rule: 'R2',
    index: 0,
    args: ['--note=Basic ' + v],
  },
  {
    shape: 'nested JSON cookie',
    rule: 'R6',
    index: 1,
    args: [
      '--config',
      JSON.stringify([{ request: { headers: { Cookie: v } } }]),
    ],
  },
  {
    shape: 'fragment credential',
    rule: 'R4',
    index: 0,
    args: ['redis://localhost/db#signature=' + v],
  },
  {
    shape: 'known token in a JSON string',
    rule: 'R1',
    index: 1,
    args: ['--config', '{"message":"contains ' + prefixed + '"}'],
    sentinel: prefixed,
  },
  {
    shape: 'known token in a decoded URL argument',
    rule: 'R1',
    index: 0,
    args: ['https://example.test/x?id=%41KIA12345678ABCDEF'],
    sentinel: 'AKIA12345678ABCDEF',
  },
  {
    shape: 'known ghp token in a decoded URL value',
    rule: 'R1',
    index: 0,
    args: ['https://example.test/x?id=%67hp_fixtureprefix123'],
    sentinel: prefixed,
  },
  {
    shape: 'known AKIA token in a JSON string',
    rule: 'R1',
    index: 1,
    args: ['--config', '{"message":"contains AKIA12345678ABCDEF"}'],
    sentinel: 'AKIA12345678ABCDEF',
  },
  {
    shape: 'inline long environment assignment',
    rule: 'R5',
    index: 0,
    args: ['--env=GITHUB_TOKEN=' + v],
  },
  {
    shape: 'inline short environment assignment',
    rule: 'R5',
    index: 0,
    args: ['-e=GITHUB_TOKEN=' + v],
  },
  {
    shape: 'MongoDB replica-set URL password',
    rule: 'R4',
    index: 0,
    args: [
      'mongodb://app:' +
        v +
        '@h1.example.test:27017,h2.example.test:27017/db?replicaSet=rs0',
    ],
  },
  {
    shape: 'MongoDB userinfo with an unparseable URL tail',
    rule: 'R4',
    index: 0,
    args: ['mongodb://app:' + v + '@h1:1,h2:2 x'],
  },
  {
    shape: 'credential header following an unparseable URL argument',
    rule: 'R3',
    index: 1,
    args: [unparsedFixtureUrlArgument, 'X-API-Key: ' + v],
  },
  {
    shape: 'percent-decoded MongoDB multi-host URL password in an inline flag',
    rule: 'R4',
    index: 0,
    args: ['--url=mongodb://app:%66x-0paque-Value-123@h1:27017,h2:27017/db'],
  },
];

export const argumentRuleRepresentatives = [
  { rule: 'R1', args: ['one ' + prefixed], sentinel: prefixed },
  { rule: 'R2', args: ['Bearer ' + v], sentinel: v },
  { rule: 'R3', args: ['--header', 'PRIVATE-TOKEN: ' + v], sentinel: v },
  { rule: 'R4', args: ['https://example.test/mcp?sig=' + v], sentinel: v },
  { rule: 'R5', args: ['-e', 'REPORT_API_KEY=' + v], sentinel: v },
  { rule: 'R6', args: ['--config', '{"apiKey":"' + v + '"}'], sentinel: v },
  { rule: 'R7', args: ['--client-secret', v], sentinel: v },
];

export const acceptedArguments: {
  args: string[];
  secureEnvNames?: string[];
}[] = [
  ...[
    ['--region', 'asia-southeast1'],
    ['--region', 'asia-northeast1'],
    ['-e', 'HF_DATASETS_CACHE=/data'],
    ['-e', 'HF_HUB_OFFLINE=1'],
    ['-e', 'NPM_CONFIG_REGISTRY=https://r.example.test'],
    ['--sku', 'SK-ABCDEFGH1'],
    ['--env=PASSWORD_FILE=/run/secrets/x'],
    ['mongodb://h1:27017,h2:27017/db?replicaSet=rs0'],
    [unparsedFixtureUrlArgument],
    ['https://exa mple.test'],
    ['mongodb://h1:1,h2:2 x'],
    ['--url=https://example.test --x'],
    ['{"u":"https://example.test x"}'],
    ['--max-tokens', '1000'],
    ['--maxTokens=1000'],
    ['--token-limit', '4000'],
    ['--no-auth', '--port', '8080'],
    ['--password-stdin'],
    ['--auth', 'none'],
    ['--auth-mode', 'oauth'],
    ['--auth-type', 'basic'],
    ['--auth-type=bearer'],
    ['--auth-server-url', 'https://issuer.example.test/'],
    ['--secret-name', 'prod/db'],
    ['--primary-key', 'id'],
    ['--sort-key', 'date'],
    ['--keys', 'a,b'],
    ['--cookie-jar', './jar'],
    ['--token-env', 'GITHUB_TOKEN'],
    ['--secret-file', './path'],
    ['--token-file', './path'],
    ['--key-file', './k.pem'],
    ['--credentials', './c.json'],
    ['--credentials', '/etc/app/c.json'],
    ['--credentials', 'C:\\folder\\c.json'],
    ['--mode', 'Basic mode'],
    ['--header', 'Accept: application/json'],
    ['--header', 'X-Custom: fixture-opaque-value'],
    ['-H', 'X-Org-Id: 42'],
    ['--author'],
    ['--keyboard=standard'],
    ['--monkey'],
    ['--oauth'],
    ['--tokenizer', 'cl100k'],
    ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
    ['https://example.test/mcp'],
    ['https://example.test/sse?transport=sse'],
    ['{"maxTokens":1000}'],
    ['{"headers":{"Accept":"application/json"}}'],
    ['-e', 'PASSWORD_FILE=/run/secrets/x'],
    ['report:summary'],
  ].map((args) => ({ args })),
  { args: ['--env=GITHUB_TOKEN=${T}'], secureEnvNames: ['T'] },
  {
    args: ['mongodb://app:${T}@h1:27017,h2:27017/db?replicaSet=rs0'],
    secureEnvNames: ['T'],
  },
  {
    args: ['--github-token', '${GITHUB_TOKEN}'],
    secureEnvNames: ['GITHUB_TOKEN'],
  },
  { args: ['--header', 'Authorization: Bearer ${T}'], secureEnvNames: ['T'] },
  { args: ['Authorization:${AUTH_HEADER}'], secureEnvNames: ['AUTH_HEADER'] },
  {
    args: ['postgresql://app:${PGPASSWORD}@localhost/db'],
    secureEnvNames: ['PGPASSWORD'],
  },
  { args: ['https://example.test/sse?token=${T}'], secureEnvNames: ['T'] },
  { args: ['--config', '{"apiKey":"${KEY}"}'], secureEnvNames: ['KEY'] },
  {
    args: ['--auth=Bearer ${T}', '--api-key=${KEY}'],
    secureEnvNames: ['T', 'KEY'],
  },
];

export const legacyArgumentCases = [
  {
    shape: 'a numeric port beside a split credential header',
    args: ['--port', 8080, '--header', 'Authorization: Bearer ' + v],
    hiddenIndexes: [1, 3],
  },
  {
    shape: 'a null entry beside a credential header',
    args: [null, 'X-API-Key: ' + v],
    hiddenIndexes: [0, 1],
  },
  {
    shape: 'an unexpected URL iteration error beside a credential header',
    args: [
      'before',
      'https://example.test/?fixture-fault=1',
      'X-API-Key: ' + v,
    ],
    hiddenIndexes: [0, 1, 2],
    throws: true,
  },
];

export function failFixtureArgumentUrlIteration() {
  const iterate = URLSearchParams.prototype[Symbol.iterator];
  return vi
    .spyOn(URLSearchParams.prototype, Symbol.iterator)
    .mockImplementation(function (this: URLSearchParams) {
      if (this.has('fixture-fault')) throw new Error(fixtureArgumentSecret);
      return iterate.call(this);
    });
}
