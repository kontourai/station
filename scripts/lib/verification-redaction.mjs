import { isSecretField } from '../../packages/shared/src/redaction.ts';

export const REDACTED = '[REDACTED]';
const MAX_ENCODED_JSON_DEPTH = 5;
const PATTERNS = [
  /(?:AKIA|ASIA)[0-9A-Z]{16}/g,
  /gh[pousr]_[A-Za-z0-9]{36,}/g,
  /github_pat_[A-Za-z0-9_]{22,}/g,
  /\bBearer\s+[^\s"'`,;]+/gi,
  /\bBasic\s+[A-Za-z0-9+/_=-]+/gi,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
];

function redactValue(value) {
  const quote = value[0];
  const quoted = (quote === '"' || quote === "'") && value.at(-1) === quote;
  const inner = quoted ? value.slice(1, -1) : value;
  const scheme = /^(Bearer|Basic)\s+/i.exec(inner)?.[1];
  const result = scheme ? `${scheme} ${REDACTED}` : REDACTED;
  return quoted ? `${quote}${result}${quote}` : result;
}

function redactCanonicalTokens(text) {
  let output = text.replace(
    /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g,
    REDACTED,
  );
  for (const pattern of PATTERNS)
    output = output.replace(
      pattern,
      pattern.source.includes('Bearer')
        ? `Bearer ${REDACTED}`
        : pattern.source.includes('Basic')
          ? `Basic ${REDACTED}`
          : REDACTED,
    );
  return output;
}

function redactTrailingCanonicalPrefix(text) {
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, REDACTED)
    .replace(/(?:AKIA|ASIA)[0-9A-Z]{0,15}$/g, REDACTED)
    .replace(/gh[pousr]_[A-Za-z0-9]{0,35}$/g, REDACTED)
    .replace(/github_pat_[A-Za-z0-9_]{0,21}$/g, REDACTED)
    .replace(/\bsk-[A-Za-z0-9_-]{0,19}$/g, REDACTED)
    .replace(/:\/\/[^\s/@:]+:[^\s/@]*$/g, `://${REDACTED}`);
}

// Advance past a value only when its key is secret. A harmless container or
// assignment must not hide another key inside its value from the scan.
function redactKeyValues(
  text,
  keys,
  values,
  render,
  key = (match) => match[1],
) {
  let output = '';
  let copied = 0;
  for (let match = keys.exec(text); match !== null; match = keys.exec(text)) {
    if (!isSecretField(key(match))) continue;
    values.lastIndex = keys.lastIndex;
    const value = values.exec(text);
    if (!value) continue;
    output += text.slice(copied, match.index) + render(match, value[0]);
    copied = values.lastIndex;
    keys.lastIndex = copied;
  }
  return output + text.slice(copied);
}

function redactPlainText(text) {
  // A password can contain both ':' and '@'. Strip userinfo before
  // interpreting any of its segments as assignments.
  const credentials = text
    .replace(/:\/\/[^\s"/:@]+:[^\s"/]+@/g, '://[REDACTED]@')
    .replace(/([?&]capability=)[^&;\s"'#]+/g, '$1[REDACTED]');
  const json = redactKeyValues(
    redactCanonicalTokens(credentials),
    /"([^"\\]+)"(\s*:\s*)/g,
    /\[REDACTED\]|"(?:\\.|[^"\\])*"|[^,\r\n}\]]+/y,
    (match, value) => `"${match[1]}"${match[2]}${redactValue(value.trim())}`,
  );
  // Match the entire quoted value before replacing anything. A capture
  // ending inside a quote must also hide the remainder of that line.
  const output = redactKeyValues(
    json,
    /(?:\b([A-Za-z][A-Za-z0-9_-]*)|"([^"\r\n]+)"(?=\s*=)|'([^'\r\n]+)')\s*([=:])\s*/g,
    /"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|(?:(?![&;][\w.-]+=)\S)+/y,
    (match, raw) => match[0] + redactValue(raw),
    assignmentKey,
  );
  return redactTrailingCanonicalPrefix(redactCanonicalTokens(output));
}

// This phase command has the same syntax as a credential assignment.
function assignmentKey(match) {
  const [, plain, double, single, separator] = match;
  return plain === 'credential-ledger-exclusive' &&
    separator === ':' &&
    match.input.slice(0, match.index).endsWith('npm run test:full:') &&
    /^raw(?=$|[\s"'])/.test(match.input.slice(match.index + match[0].length))
    ? ''
    : (plain ?? double ?? single);
}

function parseStructuredJson(value) {
  if (!/^\s*["[{]/.test(value)) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function redactStructuredValue(value, depth) {
  if (typeof value === 'string') {
    const nested = parseStructuredJson(value);
    if (nested === undefined) return redactPlainText(value);
    // A sixth encoded JSON layer is intentionally not interpreted. Keeping it
    // could retain a secret hidden beyond the bounded parser depth, so redact
    // the whole value rather than treating it as harmless text.
    if (depth >= MAX_ENCODED_JSON_DEPTH) return REDACTED;
    return JSON.stringify(redactStructuredValue(nested, depth + 1));
  }
  if (Array.isArray(value))
    return value.map((item) => redactStructuredValue(item, depth));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isSecretField(key) ? REDACTED : redactStructuredValue(item, depth),
    ]),
  );
}

function redactEncodedJsonStrings(text) {
  return text.replace(/"((?:\\.|[^"\\])*)"/g, (match, encoded) => {
    let decoded;
    try {
      decoded = JSON.parse(`"${encoded}"`);
    } catch {
      return match;
    }
    const nested = parseStructuredJson(decoded);
    if (nested === undefined) return match;
    // Preserve the outer JSON string layer, including on repeated passes.
    return JSON.stringify(redactStructuredValue(decoded, 0));
  });
}

/**
 * Canonical persistence redactor for stdout, stderr, and text attachments.
 * It redacts ordinary log forms and recursively encoded JSON strings through
 * five layers; deeper payloads are omitted fail-closed by redactStructuredValue.
 */
export function redactVerificationOutput(value) {
  const text = String(value);
  const structured = parseStructuredJson(text);
  if (structured !== undefined) {
    const redacted = redactStructuredValue(structured, 0);
    if (JSON.stringify(redacted) === JSON.stringify(structured)) return text;
    return `${JSON.stringify(redacted, null, text.includes('\n') ? 2 : undefined)}${text.endsWith('\n') ? '\n' : ''}`;
  }
  return redactPlainText(redactEncodedJsonStrings(text));
}

export function redactVerificationValue(value) {
  return redactStructuredValue(value, 0);
}
