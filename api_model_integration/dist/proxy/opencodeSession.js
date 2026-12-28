"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_OPENCODE_SESSION_HOSTS = exports.OPENCODE_SESSION_HEADER = void 0;
exports.normalizeHost = normalizeHost;
exports.configuredSessionHosts = configuredSessionHosts;
exports.isOpenCodeSessionHost = isOpenCodeSessionHost;
exports.hasOpenCodeSessionHeader = hasOpenCodeSessionHeader;
exports.resolveConversationSeed = resolveConversationSeed;
exports.openCodeSessionId = openCodeSessionId;
exports.applyOpenCodeSessionHeaders = applyOpenCodeSessionHeaders;
exports.shouldLogOpenCodeSession = shouldLogOpenCodeSession;
const node_crypto_1 = require("node:crypto");
/**
 * Per-conversation routing identity for OpenCode Go gateways.
 *
 * OpenCode Go endpoints require an `x-opencode-session` header (returning
 * `400 MissingSessionID` when omitted) so gateways can perform session-scoped
 * routing, prompt-cache reuse, and coding-agent traffic validation. Injecting a
 * stable identifier per Antigravity conversation ensures concurrent chats and
 * subagents do not collide under a single shared placeholder header.
 */
exports.OPENCODE_SESSION_HEADER = 'x-opencode-session';
exports.DEFAULT_OPENCODE_SESSION_HOSTS = ['opencode.ai'];
const LOGGED_SESSION_LIMIT = 200;
const loggedSessionIds = new Set();
function asRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
function nonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}
/** Canonical host: lowercase, strip IPv6 brackets and trailing DNS root dots. */
function normalizeHost(value) {
    let host = String(value ?? '')
        .trim()
        .toLowerCase();
    if (host.startsWith('[') && host.endsWith(']'))
        host = host.slice(1, -1);
    while (host.endsWith('.'))
        host = host.slice(0, -1);
    return host;
}
/**
 * Hosts whose requests automatically receive `x-opencode-session`.
 * Defaults to `opencode.ai` (and its subdomains); extend or override with
 * comma-separated `AGY_OPENCODE_SESSION_HOSTS`.
 */
function configuredSessionHosts(env = process.env) {
    const raw = String(env.AGY_OPENCODE_SESSION_HOSTS ?? '').trim();
    const parsed = (raw ? raw.split(',') : [...exports.DEFAULT_OPENCODE_SESSION_HOSTS]).map(normalizeHost).filter(Boolean);
    return parsed.length > 0 ? parsed : [...exports.DEFAULT_OPENCODE_SESSION_HOSTS];
}
/** Whether a target hostname matches the configured OpenCode gateway hosts. */
function isOpenCodeSessionHost(hostname, env = process.env) {
    const host = normalizeHost(hostname);
    if (!host)
        return false;
    for (const allowed of configuredSessionHosts(env)) {
        if (host === allowed)
            return true;
        if (host.endsWith(`.${allowed}`))
            return true;
    }
    return false;
}
/** Whether outgoing headers already declare `x-opencode-session` (case-insensitive). */
function hasOpenCodeSessionHeader(headers) {
    return Object.keys(headers).some((key) => key.toLowerCase() === exports.OPENCODE_SESSION_HEADER);
}
/**
 * Resolve a stable seed for the conversation. Prefers Antigravity's native
 * `labels.cascade_id`, then `conversationId`/`sessionId`. If none are present,
 * falls back to a hash of the first user turn so distinct conversations still
 * receive distinct, stable identifiers.
 */
function resolveConversationSeed(body) {
    const record = asRecord(body);
    if (!record)
        return undefined;
    const labels = asRecord(record.labels);
    const explicit = nonEmptyString(labels?.cascade_id) ??
        nonEmptyString(labels?.cascadeId) ??
        nonEmptyString(record.conversationId) ??
        nonEmptyString(record.sessionId);
    if (explicit)
        return explicit;
    const contents = Array.isArray(record.contents) ? record.contents : undefined;
    if (contents && contents.length > 0) {
        const firstUser = contents.find((entry) => asRecord(entry)?.role === 'user') ?? contents[0];
        if (firstUser !== undefined) {
            const digest = (0, node_crypto_1.createHash)('sha256').update(JSON.stringify(firstUser).slice(0, 4096)).digest('hex').slice(0, 24);
            return `content:${digest}`;
        }
    }
    return undefined;
}
/** Convert a resolved conversation seed into the gateway's `session-…` form. */
function openCodeSessionId(body) {
    const seed = resolveConversationSeed(body);
    if (!seed)
        return undefined;
    if (/^session-[A-Za-z0-9._:-]{1,100}$/.test(seed))
        return seed;
    if (seed.startsWith('content:'))
        return `session-agy-${seed.slice('content:'.length)}`;
    if (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(seed))
        return `session-${seed}`;
    const digest = (0, node_crypto_1.createHash)('sha256').update(seed).digest('hex').slice(0, 32);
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
function applyOpenCodeSessionHeaders(headers, body, target, env = process.env) {
    const shouldInject = isOpenCodeSessionHost(target.hostname, env) || hasOpenCodeSessionHeader(headers);
    if (!shouldInject)
        return undefined;
    const sessionId = openCodeSessionId(body);
    if (!sessionId)
        return undefined;
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === exports.OPENCODE_SESSION_HEADER && key !== exports.OPENCODE_SESSION_HEADER) {
            delete headers[key];
        }
    }
    headers[exports.OPENCODE_SESSION_HEADER] = sessionId;
    return sessionId;
}
/** One-line diagnostic per distinct session id (bounded memory). */
function shouldLogOpenCodeSession(sessionId) {
    if (loggedSessionIds.has(sessionId))
        return false;
    if (loggedSessionIds.size >= LOGGED_SESSION_LIMIT)
        loggedSessionIds.clear();
    loggedSessionIds.add(sessionId);
    return true;
}
//# sourceMappingURL=opencodeSession.js.map