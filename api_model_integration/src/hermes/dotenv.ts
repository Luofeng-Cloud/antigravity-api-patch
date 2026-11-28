import * as fs from 'node:fs';
import * as path from 'node:path';

const PLACEHOLDER_SECRET_VALUES = new Set([
  '*',
  '**',
  '***',
  'changeme',
  'your_api_key',
  'your_api_key_here',
  'your-api-key',
  'placeholder',
  'example',
  'dummy',
  'null',
  'none',
]);

const PLACEHOLDER_KEY_PREFIXES = ['sk-', 'ghp_', 'hf_'];

function isPlaceholderShape(value: string): boolean {
  const lowered = value.toLowerCase();
  if (lowered.startsWith('your_') && lowered.endsWith('_here')) return true;
  if (lowered.startsWith('your-') && lowered.endsWith('-here')) return true;
  for (const prefix of PLACEHOLDER_KEY_PREFIXES) {
    if (lowered.startsWith(prefix)) {
      const tail = lowered.slice(prefix.length);
      if (tail.length > 0 && /^x+$/.test(tail)) return true;
    }
  }
  const stripped = lowered.replace(/[\s_-]+/g, '');
  return stripped.length > 0 && /^x+$/.test(stripped);
}

/** Matches Hermes `hermes_cli.auth.has_usable_secret` validation. */
export function hasUsableSecret(value: unknown, minLength = 4): boolean {
  if (typeof value !== 'string') return false;
  const cleaned = value.trim();
  return (
    cleaned.length >= minLength &&
    !PLACEHOLDER_SECRET_VALUES.has(cleaned.toLowerCase()) &&
    !isPlaceholderShape(cleaned)
  );
}

function unescapeDoubleQuoted(raw: string): string {
  return raw.replace(/\\([nrt"\\])/g, (_match, ch: string) =>
    ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch,
  );
}

function parseEnvValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('"')) {
    let end = -1;
    for (let i = 1; i < trimmed.length; i++) {
      if (trimmed[i] === '\\') {
        i++;
        continue;
      }
      if (trimmed[i] === '"') {
        end = i;
        break;
      }
    }
    const inner = end >= 0 ? trimmed.slice(1, end) : trimmed.slice(1);
    return unescapeDoubleQuoted(inner);
  }
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end >= 0 ? trimmed.slice(1, end) : trimmed.slice(1);
  }
  const commentIndex = trimmed.search(/\s+#/);
  return (commentIndex >= 0 ? trimmed.slice(0, commentIndex) : trimmed).trim();
}

export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  for (const rawLine of normalized.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trimStart() : trimmed;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const value = parseEnvValue(withoutExport.slice(eqIndex + 1));
    result[key] = value;
  }
  return result;
}

export function loadHermesDotEnv(dataDirectory: string): Record<string, string> {
  const envPath = path.join(dataDirectory, '.env');
  try {
    const content = fs.readFileSync(envPath, 'utf8');
    return parseDotEnv(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

/** Prefer `.env` over `process.env` so key updates are not shadowed by stale shell exports. */
export function getEnvPreferDotEnv(
  key: string,
  dotEnv: Record<string, string>,
  processEnv: NodeJS.ProcessEnv = process.env,
): string {
  const trimmedKey = key.trim();
  if (!trimmedKey) return '';
  if (Object.prototype.hasOwnProperty.call(dotEnv, trimmedKey)) {
    const val = dotEnv[trimmedKey]?.trim();
    if (val) return val;
  }
  return (processEnv[trimmedKey] || '').trim();
}
