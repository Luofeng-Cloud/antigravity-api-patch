/**
 * Per-conversation routing identity for OpenCode Go gateways.
 *
 * OpenCode Go endpoints require an `x-opencode-session` header (returning
 * `400 MissingSessionID` when omitted) so gateways can perform session-scoped
 * routing, prompt-cache reuse, and coding-agent traffic validation. Injecting a
 * stable identifier per Antigravity conversation ensures concurrent chats and
 * subagents do not collide under a single shared placeholder header.
 */
export declare const OPENCODE_SESSION_HEADER = "x-opencode-session";
export declare const DEFAULT_OPENCODE_SESSION_HOSTS: readonly string[];
/** Canonical host: lowercase, strip IPv6 brackets and trailing DNS root dots. */
export declare function normalizeHost(value: unknown): string;
/**
 * Hosts whose requests automatically receive `x-opencode-session`.
 * Defaults to `opencode.ai` (and its subdomains); extend or override with
 * comma-separated `AGY_OPENCODE_SESSION_HOSTS`.
 */
export declare function configuredSessionHosts(env?: NodeJS.ProcessEnv): string[];
/** Whether a target hostname matches the configured OpenCode gateway hosts. */
export declare function isOpenCodeSessionHost(hostname: unknown, env?: NodeJS.ProcessEnv): boolean;
/** Whether outgoing headers already declare `x-opencode-session` (case-insensitive). */
export declare function hasOpenCodeSessionHeader(headers: Record<string, string>): boolean;
/**
 * Resolve a stable seed for the conversation. Prefers Antigravity's native
 * `labels.cascade_id`, then `conversationId`/`sessionId`. If none are present,
 * falls back to a hash of the first user turn so distinct conversations still
 * receive distinct, stable identifiers.
 */
export declare function resolveConversationSeed(body: unknown): string | undefined;
/** Convert a resolved conversation seed into the gateway's `session-…` form. */
export declare function openCodeSessionId(body: unknown): string | undefined;
/**
 * Inject a per-conversation `x-opencode-session` header into an outgoing
 * custom-model request when the target host matches an OpenCode gateway host OR
 * when the user explicitly configured a static `x-opencode-session` header in
 * `extra_headers`. Called after static `model.customHeaders` are applied, so it
 * replaces any placeholder (regardless of casing) with the conversation's own
 * stable id. Returns the session id when injected, otherwise undefined.
 */
export declare function applyOpenCodeSessionHeaders(headers: Record<string, string>, body: unknown, target: URL, env?: NodeJS.ProcessEnv): string | undefined;
/** One-line diagnostic per distinct session id (bounded memory). */
export declare function shouldLogOpenCodeSession(sessionId: string): boolean;
//# sourceMappingURL=opencodeSession.d.ts.map