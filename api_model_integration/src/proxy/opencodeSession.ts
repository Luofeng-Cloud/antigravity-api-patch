import { createHash } from 'node:crypto';

/**
 * Per-conversation routing identity for OpenCode Go gateways.
 *
 * OpenCode Go endpoints require an `x-opencode-session` header (returning
 * `400 MissingSessionID` when omitted) so gateways can perform session-scoped
 * routing, prompt-cache reuse, and coding-agent traffic validation. Injecting a
 * stable identifier per Antigravity conversation ensures concurrent chats and
 * subagents do not collide under a single shared placeholder header.
 */
export const OPENCODE_SESSION_HEADER = 'x-opencode-session';
export const DEFAULT_OPENCODE_SESSION_HOSTS: readonly string[] = ['opencode.ai'];

const LOGGED_SESSION_LIMIT = 200;
const loggedSessionIds = new Set<string>();

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Canonical host: lowercase, strip IPv6 brackets and trailing DNS root dots. */
export function normalizeHost(value: unknown): string {
  let host = String(value ?? '')
    .trim()
    .toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

/**
 * Hosts whose requests automatically receive `x-opencode-session`.
 * Defaults to `opencode.ai` (and its subdomains); extend or override with
 * comma-separated `AGY_OPENCODE_SESSION_HOSTS`.
 */
export function configuredSessionHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = String(env.AGY_OPENCODE_SESSION_HOSTS ?? '').trim();
  const parsed = (raw ? raw.split(',') : [...DEFAULT_OPENCODE_SESSION_HOSTS]).map(normalizeHost).filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_OPENCODE_SESSION_HOSTS];
}

/** Whether a target hostname matches the configured OpenCode gateway hosts. */
export function isOpenCodeSessionHost(hostname: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const host = normalizeHost(hostname);
  if (!host) return false;
  for (const allowed of configuredSessionHosts(env)) {
    if (host === allowed) return true;
    if (host.endsWith(`.${allowed}`)) return true;
  }
  return false;
}

/** Whether outgoing headers already declare `x-opencode-session` (case-insensitive). */
export function hasOpenCodeSessionHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === OPENCODE_SESSION_HEADER);
}

/**
 * Resolve a stable seed for the conversation. Prefers Antigravity's native
 * `labels.cascade_id`, then `conversationId`/`sessionId`. If none are present,
 * falls back to a hash of the first user turn so distinct conversations still
 * receive distinct, stable identifiers.
 */
export function resolveConversationSeed(body: unknown): string | undefined {
  const record = asRecord(body);
  if (!record) return undefined;
  const labels = asRecord(record.labels);
  const explicit =
    nonEmptyString(labels?.cascade_id) ??
    nonEmptyString(labels?.cascadeId) ??
    nonEmptyString(record.conversationId) ??
    nonEmptyString(record.sessionId);
  if (explicit) return explicit;

  const contents = Array.isArray(record.contents) ? record.contents : undefined;
  if (contents && contents.length > 0) {
    const firstUser = contents.find((entry) => asRecord(entry)?.role === 'user') ?? contents[0];
    if (firstUser !== undefined) {
      const digest = createHash('sha256').update(JSON.stringify(firstUser).slice(0, 4096)).digest('hex').slice(0, 24);
      return `content:${digest}`;
    }
  }
  return undefined;
}

/** Convert a resolved conversation seed into the gateway's `session-…` form. */
export function openCodeSessionId(body: unknown): string | undefined {
  const seed = resolveConversationSeed(body);
  if (!seed) return undefined;
  if (/^session-[A-Za-z0-9._:-]{1,100}$/.test(seed)) return seed;
  if (seed.startsWith('content:')) return `session-agy-${seed.slice('content:'.length)}`;
  if (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(seed)) return `session-${seed}`;
  const digest = createHash('sha256').update(seed).digest('hex').slice(0, 32);
  return `session-agy-${digest}`;
}

/**
 * Inject a per-conversation `x-opencode-session` header into an outgoing
 * custom-model request when the target host matches an OpenCode gateway host OR
 * when the user explicitly configured a static `x-opencode-session` header in
 * `extra_headers`. Called after static `model.customHeaders` are applied, so it
 * replaces any placeholder (regardless of casing) with the conversation's own
 * stable id. Returns the session id when injected, otherwise undefined.
 */
export function applyOpenCodeSessionHeaders(
  headers: Record<string, string>,
  body: unknown,
  target: URL,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const shouldInject = isOpenCodeSessionHost(target.hostname, env) || hasOpenCodeSessionHeader(headers);
  if (!shouldInject) return undefined;
  const sessionId = openCodeSessionId(body);
  if (!sessionId) return undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === OPENCODE_SESSION_HEADER && key !== OPENCODE_SESSION_HEADER) {
      delete headers[key];
    }
  }
  headers[OPENCODE_SESSION_HEADER] = sessionId;
  return sessionId;
}

/** One-line diagnostic per distinct session id (bounded memory). */
export function shouldLogOpenCodeSession(sessionId: string): boolean {
  if (loggedSessionIds.has(sessionId)) return false;
  if (loggedSessionIds.size >= LOGGED_SESSION_LIMIT) loggedSessionIds.clear();
  loggedSessionIds.add(sessionId);
  return true;
}
