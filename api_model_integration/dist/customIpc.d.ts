import type { OrchestratorRoleIds } from './proxy/modelCatalog';
export interface LiveRefreshResult {
    attempted: boolean;
    refreshed: boolean;
    lsRefreshed: boolean;
    uiRefreshed: boolean;
    uiMethod?: string;
    reason?: string;
}
export interface LiveModelRefreshRuntime {
    getLsPort?: () => number | undefined;
    getLsCsrfToken?: () => string | undefined;
    getLsBaseUrl?: () => string | undefined;
    markFastRefresh?: (ttlMs?: number) => void;
}
interface HubWebContentsLike {
    id?: number;
    isDestroyed?: () => boolean;
    getType?: () => string;
    getURL?: () => string;
    executeJavaScript?: (code: string, userGesture?: boolean) => Promise<unknown>;
}
export declare function configureLiveModelRefresh(runtime: LiveModelRefreshRuntime): void;
export declare function buildRendererRefreshScript(roleIds?: OrchestratorRoleIds): string;
/**
 * Renderer-side probe that reports whether the native Orchestrator/Executor role
 * pickers are actually usable, plus whether the `enable-orchestrator-model-selection`
 * experiment gate is open in the live feature manager.
 *
 * `isVisible('orchestratorModel')` is the exact gate Antigravity uses to decide
 * whether to collapse the role pickers; when it is false the model menu falls back
 * to the raw, un-collapsed `Orchestrator (Neon) / (Carbon) / (Argon)` rows.
 */
export declare function buildOrchestratorRoleProbeScript(): string;
export declare const RENDERER_MODEL_REFRESH_SCRIPT: string;
export declare const ORCHESTRATOR_ROLE_PROBE_SCRIPT: string;
/**
 * Invoke any captured 300,000 ms Mendel poller callbacks in the Hub main world
 * so `MendelExperimentProvider` immediately re-fetches `GetMendelFlags`.
 */
export declare function buildMendelPollerTriggerScript(): string;
/**
 * Clean up the preload Mendel poller capture hooks and release captured references.
 */
export declare function buildMendelPollerCleanupScript(): string;
export declare const MENDEL_POLLER_TRIGGER_SCRIPT: string;
export declare const MENDEL_POLLER_CLEANUP_SCRIPT: string;
/**
 * On cold startup / window reload, proactively sync opted-in Orchestrator/Executor
 * custom role IDs into the Hub renderer once React mounts, so Settings and the model
 * menu display custom roles immediately even if `language_server` served a cached
 * Mendel snapshot before the first proxied `/v1internal:listExperiments` round-trip.
 */
export declare function scheduleStartupOrchestratorRoleSync(wc: HubWebContentsLike): void;
/**
 * Force-refresh Language Server's model catalog and push updated UserStatus into the
 * Antigravity Hub React/Redux store. Concurrent edits coalesce via single-flight + trailing rerun
 * so rapid checkbox toggling never races or drops the final state.
 */
export declare function refreshLiveAntigravityModels(sender?: HubWebContentsLike): Promise<LiveRefreshResult>;
export declare function registerCustomModelHandlers(): void;
export {};
//# sourceMappingURL=customIpc.d.ts.map