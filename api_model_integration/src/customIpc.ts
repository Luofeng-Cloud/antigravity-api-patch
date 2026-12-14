/** Hermes-style model configuration IPC channels (status, credentials, discovery, thinking levels, open config). */
import * as electron from 'electron';
import { app, ipcMain, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { allocateModelIdentities, NATIVE_MODEL_CAPACITY } from './modelIdentity';
import { loadHermesModels, type HermesConfigSnapshot } from './hermes/configLoader';
import {
  deleteCustomProvider,
  listProviderStates,
  maskSecret,
  resolveProviderSecretForDiscovery,
  saveCustomProvider,
  saveProviderCredentials,
  toggleProviderModel,
  updateModelConfig,
  type SaveCredentialsInput,
  type SaveCustomProviderInput,
  type ToggleModelInput,
  type UpdateModelThinkingInput,
} from './hermes/configWriter';
import { discoverProviderModels } from './hermes/modelDiscovery';
import { canonicalApiMode, type HermesApiMode } from './hermes/providerRegistry';
import type { OrchestratorRoleIds } from './proxy/modelCatalog';
import { nativeCatalogCapabilities, nativeModelExperiments } from './proxy/modelUtils';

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

const LS_REFRESH_TIMEOUT_MS = 8_000;
const UI_REFRESH_TIMEOUT_MS = 5_000;

let liveRefreshRuntime: LiveModelRefreshRuntime = {};
let activeLiveRefresh: Promise<LiveRefreshResult> | null = null;
let pendingLiveRefresh = false;
const pendingRefreshSenders = new Set<HubWebContentsLike>();

export function configureLiveModelRefresh(runtime: LiveModelRefreshRuntime): void {
  liveRefreshRuntime = { ...liveRefreshRuntime, ...runtime };
}

function getRuntimeLsPort(): number {
  try {
    const port = liveRefreshRuntime.getLsPort?.();
    if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535) return port;
  } catch {
    /* ignore */
  }
  return 0;
}

function getRuntimeLsCsrfToken(): string {
  try {
    const token = liveRefreshRuntime.getLsCsrfToken?.();
    if (typeof token === 'string' && token.trim()) return token.trim();
  } catch {
    /* ignore */
  }
  return '';
}

function getRuntimeLsProtocol(): 'http:' | 'https:' {
  try {
    const baseUrl = liveRefreshRuntime.getLsBaseUrl?.();
    if (typeof baseUrl === 'string' && baseUrl.startsWith('http://')) return 'http:';
  } catch {
    /* ignore */
  }
  return 'https:';
}

function markProxyFastRefresh(): void {
  try {
    if (typeof liveRefreshRuntime.markFastRefresh === 'function') {
      liveRefreshRuntime.markFastRefresh(10_000);
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
    const proxyMod = require('./proxy') as { markLocalCatalogFastRefresh?: (ttlMs?: number) => void };
    proxyMod.markLocalCatalogFastRefresh?.(10_000);
  } catch {
    /* Optional when loaded in isolated unit-test VMs without ./proxy */
  }
}

function forceRefreshLanguageServerModels(port: number, csrfToken: string, protocol: 'http:' | 'https:'): Promise<{
  ok: boolean;
  reason?: string;
}> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { ok: boolean; reason?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let transport: { request: typeof import('node:https').request } | undefined;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
      transport = require(protocol === 'http:' ? 'http' : 'https') as {
        request: typeof import('node:https').request;
      };
    } catch {
      done({ ok: false, reason: 'transport-unavailable' });
      return;
    }
    if (!transport || typeof transport.request !== 'function') {
      done({ ok: false, reason: 'transport-unavailable' });
      return;
    }

    const payload = JSON.stringify({ forceRefresh: true });
    let req: import('node:http').ClientRequest | undefined;
    const timer = setTimeout(() => {
      try {
        req?.destroy();
      } catch {
        /* ignore */
      }
      done({ ok: false, reason: 'ls-refresh-timeout' });
    }, LS_REFRESH_TIMEOUT_MS);
    timer.unref?.();

    try {
      req = transport.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/exa.language_server_pb.LanguageServerService/GetAvailableModels',
          method: 'POST',
          ...(protocol === 'https:' ? { rejectUnauthorized: false } : {}),
          agent: false,
          headers: {
            'content-type': 'application/json',
            'connect-protocol-version': '1',
            ...(csrfToken ? { 'x-codeium-csrf-token': csrfToken } : {}),
            'content-length': String(payload.length),
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          res.resume();
          if (status >= 200 && status < 300) {
            done({ ok: true });
          } else {
            done({ ok: false, reason: `ls-http-${status}` });
          }
        },
      );
      req.on('error', (err) => done({ ok: false, reason: err instanceof Error ? err.message : String(err) }));
      req.end(payload);
    } catch (err) {
      done({ ok: false, reason: err instanceof Error ? err.message : String(err) });
    }
  });
}

const DEFAULT_RENDERER_ORCHESTRATOR_ROLES: OrchestratorRoleIds = {
  orchestrators: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'claude-opus-5-5'],
  executors: ['gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5'],
};

export function buildRendererRefreshScript(roleIds?: OrchestratorRoleIds): string {
  const serializedRoles = roleIds ? JSON.stringify(roleIds) : 'null';
  const defaultRoles = JSON.stringify(DEFAULT_RENDERER_ORCHESTRATOR_ROLES);
  return `(async function () {
  try {
    var rootEl = document.getElementById('root') || (document.body && document.body.firstElementChild) || document.body;
    if (!rootEl) return { ok: false, reason: 'no-root' };

    var customRoles = ${serializedRoles};
    var defaultNativeRoles = ${defaultRoles};

    var mergeRolesJson = function (rawStr) {
      var active = window.__agCustomOrchestratorRoles;
      if (!active || !Array.isArray(active.orchestrators) || !Array.isArray(active.executors)) {
        return rawStr;
      }
      var parsed = null;
      if (typeof rawStr === 'string' && rawStr.trim()) {
        try {
          var obj = JSON.parse(rawStr);
          if (obj && typeof obj === 'object' && Array.isArray(obj.orchestrators) && Array.isArray(obj.executors)) {
            parsed = obj;
          }
        } catch (_e) {}
      }
      var base = parsed || {
        orchestrators: defaultNativeRoles.orchestrators.slice(),
        executors: defaultNativeRoles.executors.slice(),
      };
      var mergeList = function (existing, additions) {
        var out = [];
        var seen = Object.create(null);
        for (var i = 0; i < existing.length; i++) {
          var id = existing[i];
          if (typeof id !== 'string' || !id) continue;
          if (id.indexOf('custom-') === 0) continue;
          if (!seen[id]) {
            seen[id] = true;
            out.push(id);
          }
        }
        for (var j = 0; j < additions.length; j++) {
          var cid = additions[j];
          if (typeof cid !== 'string' || !cid || seen[cid]) continue;
          seen[cid] = true;
          out.push(cid);
        }
        return out;
      };
      var nextObj = {};
      for (var k in base) {
        if (Object.prototype.hasOwnProperty.call(base, k)) nextObj[k] = base[k];
      }
      nextObj.orchestrators = mergeList(base.orchestrators, active.orchestrators);
      nextObj.executors = mergeList(base.executors, active.executors);
      return JSON.stringify(nextObj);
    };

    var isRoleProvider = function (val) {
      if (!val || typeof val !== 'object') return false;
      if (typeof val.getState !== 'function' || typeof val.onDidChange !== 'function') return false;
      if (val.__agRoleProviderPatched) return true;
      try {
        var st = val.getState();
        if (typeof st !== 'string' || st.indexOf('orchestrators') === -1) return false;
        var parsed = JSON.parse(st);
        return Boolean(parsed && typeof parsed === 'object' && Array.isArray(parsed.orchestrators) && Array.isArray(parsed.executors));
      } catch (_e) {
        return false;
      }
    };

    var findFiber = function (el) {
      if (!el) return null;
      var keys = Object.keys(el);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k.indexOf('__reactContainer$') === 0) {
          var v = el[k];
          if (v && v.stateNode && v.stateNode.current) return v.stateNode.current;
          if (v && (v.child || v.memoizedProps !== undefined)) return v;
        }
        if (k.indexOf('__reactFiber$') === 0) {
          return el[k];
        }
      }
      return null;
    };

    var startFiber = findFiber(rootEl) || findFiber(document.body);
    if (!startFiber && document.body && document.body.children) {
      for (var c = 0; c < document.body.children.length && !startFiber; c++) {
        startFiber = findFiber(document.body.children[c]);
      }
    }
    if (!startFiber) return { ok: false, reason: 'no-react-fiber' };
    while (startFiber.return) startFiber = startFiber.return;

    var refreshModelsFn = null;
    var agentService = null;
    var reduxStore = null;
    var lsClient = null;
    var roleProviders = [];
    var seenProviders = typeof Set === 'function' ? new Set() : null;
    var stack = [startFiber];
    var visited = 0;
    var MAX_NODES = 30000;

    while (stack.length > 0 && visited < MAX_NODES) {
      var fiber = stack.pop();
      if (!fiber) continue;
      visited++;

      var props = fiber.memoizedProps;
      if (props && typeof props === 'object') {
        if (
          !refreshModelsFn &&
          typeof props.refreshModels === 'function' &&
          ('modelOptions' in props || 'userStatus' in props)
        ) {
          refreshModelsFn = props.refreshModels;
        }
        var val = props.value;
        if (val && typeof val === 'object') {
          if (!agentService && typeof val.getUserStatus === 'function') {
            agentService = val;
          }
          if (!lsClient && typeof val.getMendelFlags === 'function') {
            lsClient = val;
          }
          if (
            !reduxStore &&
            val.store &&
            typeof val.store.dispatch === 'function' &&
            typeof val.store.getState === 'function'
          ) {
            try {
              var st = val.store.getState();
              if (st && typeof st === 'object' && 'userStatus' in st) {
                reduxStore = val.store;
              }
            } catch (_e) {}
          }
        }
      }

      if (customRoles) {
        var hook = fiber.memoizedState;
        var hDepth = 0;
        while (hook && hDepth < 40) {
          var ms = hook.memoizedState;
          var candidate = Array.isArray(ms) ? ms[0] : ms;
          if (isRoleProvider(candidate)) {
            if (!seenProviders || !seenProviders.has(candidate)) {
              if (seenProviders) seenProviders.add(candidate);
              roleProviders.push(candidate);
            }
          }
          hook = hook.next;
          hDepth++;
        }
      }

      if (!customRoles && refreshModelsFn) break;
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }

    if (customRoles) {
      window.__agCustomOrchestratorRoles = customRoles;
      for (var pIdx = 0; pIdx < roleProviders.length; pIdx++) {
        (function (rp) {
          if (!rp.__agRoleProviderPatched) {
            var origGetState = rp.getState.bind(rp);
            var origOnDidChange = rp.onDidChange.bind(rp);
            var listeners = typeof Set === 'function' ? new Set() : null;
            rp.__agRoleProviderPatched = true;
            rp.__agOrigGetState = origGetState;
            rp.__agRoleListeners = listeners;
            rp.getState = function () {
              return mergeRolesJson(origGetState());
            };
            rp.onDidChange = function (listener) {
              var wrapped =
                typeof listener === 'function'
                  ? function (arg) {
                      return listener(typeof arg === 'string' ? mergeRolesJson(arg) : arg);
                    }
                  : listener;
              var disp = origOnDidChange(wrapped);
              if (listeners && typeof listener === 'function') listeners.add(listener);
              return {
                dispose: function () {
                  if (listeners && typeof listener === 'function') listeners.delete(listener);
                  if (disp && typeof disp.dispose === 'function') return disp.dispose();
                },
              };
            };
          }
          var nextJson = rp.getState();
          if (rp.__agRoleListeners && typeof rp.__agRoleListeners.forEach === 'function') {
            rp.__agRoleListeners.forEach(function (cb) {
              try {
                cb(nextJson);
              } catch (_e) {}
            });
          }
        })(roleProviders[pIdx]);
      }
      if (lsClient && !lsClient.__agMendelPatched && typeof lsClient.getMendelFlags === 'function') {
        var origGetMendel = lsClient.getMendelFlags.bind(lsClient);
        lsClient.__agMendelPatched = true;
        lsClient.getMendelFlags = async function () {
          var resp = await origGetMendel.apply(this, arguments);
          try {
            var exps = resp && resp.experimentConfig && resp.experimentConfig.experiments;
            if (Array.isArray(exps)) {
              var found = null;
              for (var eIdx = 0; eIdx < exps.length; eIdx++) {
                if (exps[eIdx] && exps[eIdx].keyString === 'orchestrator-model-roles') {
                  found = exps[eIdx];
                  break;
                }
              }
              if (found && found.payload && found.payload.case === 'string') {
                found.payload = { case: 'string', value: mergeRolesJson(found.payload.value) };
              } else if (!found) {
                var curActive = window.__agCustomOrchestratorRoles;
                if (
                  curActive &&
                  ((Array.isArray(curActive.orchestrators) && curActive.orchestrators.length > 0) ||
                    (Array.isArray(curActive.executors) && curActive.executors.length > 0))
                ) {
                  exps.push({
                    keyString: 'orchestrator-model-roles',
                    payload: { case: 'string', value: mergeRolesJson('') },
                  });
                }
              }
            }
          } catch (_e) {}
          return resp;
        };
      }
    }

    if (typeof refreshModelsFn === 'function') {
      await refreshModelsFn();
      return { ok: true, method: 'refreshModels' };
    }
    if (agentService && reduxStore) {
      var res = await agentService.getUserStatus();
      if (res && res.userStatus) {
        reduxStore.dispatch({ type: 'userStatus/setUserStatus', payload: res.userStatus });
        return { ok: true, method: 'agentService+redux' };
      }
      return { ok: false, reason: 'empty-user-status' };
    }
    return { ok: false, reason: 'no-refresh-hook' };
  } catch (err) {
    return { ok: false, reason: err && err.message ? String(err.message) : String(err) };
  }
})()`;
}

export const RENDERER_MODEL_REFRESH_SCRIPT = buildRendererRefreshScript();

function isSameOriginHubWebContents(wc: HubWebContentsLike, lsPort: number): boolean {
  try {
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false;
    if (typeof wc.executeJavaScript !== 'function') return false;
    const type = typeof wc.getType === 'function' ? wc.getType() : '';
    if (type === 'webview' || type === 'devtools' || type === 'backgroundPage') return false;
    const rawUrl = typeof wc.getURL === 'function' ? wc.getURL() : '';
    if (!rawUrl) return false;
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) return false;
    return Number(parsed.port) === lsPort;
  } catch {
    return false;
  }
}

function collectTargetHubWebContents(senders: Set<HubWebContentsLike>, lsPort: number): HubWebContentsLike[] {
  const targets = new Map<number | HubWebContentsLike, HubWebContentsLike>();
  const add = (wc: HubWebContentsLike | undefined) => {
    if (!wc) return;
    if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return;
    if (typeof wc.executeJavaScript !== 'function') return;
    const key = typeof wc.id === 'number' ? wc.id : wc;
    if (!targets.has(key)) targets.set(key, wc);
  };
  for (const sender of senders) add(sender);
  try {
    const wcApi = (electron as unknown as { webContents?: { getAllWebContents?: () => HubWebContentsLike[] } })
      .webContents;
    const all = typeof wcApi?.getAllWebContents === 'function' ? wcApi.getAllWebContents() : [];
    for (const wc of all) {
      if (isSameOriginHubWebContents(wc, lsPort)) add(wc);
    }
  } catch {
    /* ignore */
  }
  return [...targets.values()];
}

interface RendererRefreshScriptResult {
  ok?: boolean;
  method?: string;
  reason?: string;
}

function resolveCurrentOrchestratorRoleIds(): OrchestratorRoleIds | undefined {
  try {
    if (!app || typeof app.getPath !== 'function') return undefined;
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
    const catalogMod = require('./proxy/modelCatalog') as {
      collectOptedInOrchestratorRoleIds?: typeof import('./proxy/modelCatalog').collectOptedInOrchestratorRoleIds;
    };
    if (typeof catalogMod.collectOptedInOrchestratorRoleIds !== 'function') return undefined;
    const dataDirectory = getDataDirectory();
    const snapshot = loadHermesModels(dataDirectory);
    const hasOptIn = snapshot.models.some(
      (model) => model.enabled !== false && Array.isArray(model.nativeRoles) && model.nativeRoles.length > 0,
    );
    if (!hasOptIn) return { orchestrators: [], executors: [] };
    const identities = new Map(allocateModelIdentities(dataDirectory, snapshot.models).map((id) => [id.name, id]));
    return catalogMod.collectOptedInOrchestratorRoleIds(snapshot.models, identities);
  } catch {
    return undefined;
  }
}

async function runRendererRefreshOnTarget(
  wc: HubWebContentsLike,
  roleIds?: OrchestratorRoleIds,
): Promise<{ ok: boolean; method?: string; reason?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const script = roleIds ? buildRendererRefreshScript(roleIds) : RENDERER_MODEL_REFRESH_SCRIPT;
    const res = await Promise.race<RendererRefreshScriptResult>([
      wc.executeJavaScript!(script, false) as Promise<RendererRefreshScriptResult>,
      new Promise<RendererRefreshScriptResult>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, reason: 'ui-refresh-timeout' }), UI_REFRESH_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    return {
      ok: Boolean(res && res.ok),
      ...(res?.method ? { method: res.method } : {}),
      ...(res?.reason ? { reason: res.reason } : {}),
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * On cold startup / window reload, proactively sync opted-in Orchestrator/Executor
 * custom role IDs into the Hub renderer once React mounts, so Settings and the model
 * menu display custom roles immediately even if `language_server` served a cached
 * Mendel snapshot before the first proxied `/v1internal:listExperiments` round-trip.
 */
export function scheduleStartupOrchestratorRoleSync(wc: HubWebContentsLike): void {
  const lsPort = getRuntimeLsPort();
  if (!lsPort || !isSameOriginHubWebContents(wc, lsPort)) return;
  const roleIds = resolveCurrentOrchestratorRoleIds();
  if (!roleIds || (!roleIds.orchestrators.length && !roleIds.executors.length)) return;

  for (const delayMs of [1500, 5000]) {
    const timer = setTimeout(() => {
      if (!isSameOriginHubWebContents(wc, getRuntimeLsPort())) return;
      const latestRoles = resolveCurrentOrchestratorRoleIds();
      if (!latestRoles || (!latestRoles.orchestrators.length && !latestRoles.executors.length)) return;
      void runRendererRefreshOnTarget(wc, latestRoles);
    }, delayMs);
    timer.unref?.();
  }
}

async function performLiveModelRefresh(senders: Set<HubWebContentsLike>): Promise<LiveRefreshResult> {
  const lsPort = getRuntimeLsPort();
  if (!lsPort) {
    return {
      attempted: false,
      refreshed: false,
      lsRefreshed: false,
      uiRefreshed: false,
      reason: 'ls-port-unavailable',
    };
  }

  markProxyFastRefresh();
  const lsResult = await forceRefreshLanguageServerModels(lsPort, getRuntimeLsCsrfToken(), getRuntimeLsProtocol());
  if (!lsResult.ok) {
    return {
      attempted: true,
      refreshed: false,
      lsRefreshed: false,
      uiRefreshed: false,
      reason: lsResult.reason || 'ls-refresh-failed',
    };
  }

  const targets = collectTargetHubWebContents(senders, lsPort);
  if (!targets.length) {
    return {
      attempted: true,
      refreshed: false,
      lsRefreshed: true,
      uiRefreshed: false,
      reason: 'no-hub-webcontents',
    };
  }

  const roleIds = resolveCurrentOrchestratorRoleIds();
  const results = await Promise.all(targets.map((wc) => runRendererRefreshOnTarget(wc, roleIds)));
  const succeeded = results.find((r) => r.ok);
  if (succeeded) {
    return {
      attempted: true,
      refreshed: true,
      lsRefreshed: true,
      uiRefreshed: true,
      ...(succeeded.method ? { uiMethod: succeeded.method } : {}),
    };
  }
  return {
    attempted: true,
    refreshed: false,
    lsRefreshed: true,
    uiRefreshed: false,
    reason: results.find((r) => r.reason)?.reason || 'ui-refresh-failed',
  };
}

/**
 * Force-refresh Language Server's model catalog and push updated UserStatus into the
 * Antigravity Hub React/Redux store. Concurrent edits coalesce via single-flight + trailing rerun
 * so rapid checkbox toggling never races or drops the final state.
 */
export async function refreshLiveAntigravityModels(sender?: HubWebContentsLike): Promise<LiveRefreshResult> {
  if (sender) pendingRefreshSenders.add(sender);
  if (activeLiveRefresh) {
    pendingLiveRefresh = true;
    return activeLiveRefresh;
  }

  let lastResult: LiveRefreshResult = {
    attempted: false,
    refreshed: false,
    lsRefreshed: false,
    uiRefreshed: false,
  };
  const run = (async (): Promise<LiveRefreshResult> => {
    try {
      do {
        pendingLiveRefresh = false;
        const batch = new Set(pendingRefreshSenders);
        pendingRefreshSenders.clear();
        lastResult = await performLiveModelRefresh(batch);
      } while (pendingLiveRefresh);
      return lastResult;
    } finally {
      if (activeLiveRefresh === run) activeLiveRefresh = null;
    }
  })();

  activeLiveRefresh = run;
  return run;
}

function getDataDirectory(): string {
  return path.join(app.getPath('home'), '.gemini', 'antigravity');
}

function resolveEffortToThinkingLevel(effort?: string): number | undefined {
  switch (effort) {
    case 'low':
      return 1;
    case 'medium':
      return 2;
    case 'high':
      return 3;
    case 'xhigh':
    case 'max':
      return 100;
    default:
      return undefined;
  }
}

function readSlotUsage(dataDirectory: string, activeVariants: number): {
  used: number;
  capacity: number;
  remaining: number;
  activeVariants: number;
} {
  let used = 0;
  try {
    const filename = path.join(dataDirectory, 'custom_model_identities.json');
    if (fs.existsSync(filename)) {
      const parsed = JSON.parse(fs.readFileSync(filename, 'utf8')) as {
        assignments?: Record<string, number>;
        reserved?: number[];
      };
      const set = new Set<number>();
      for (const idx of Object.values(parsed.assignments || {})) {
        if (Number.isInteger(idx)) set.add(idx);
      }
      for (const idx of parsed.reserved || []) {
        if (Number.isInteger(idx)) set.add(idx);
      }
      used = set.size;
    }
  } catch {
    used = activeVariants;
  }
  return {
    used,
    capacity: NATIVE_MODEL_CAPACITY,
    remaining: Math.max(0, NATIVE_MODEL_CAPACITY - used),
    activeVariants,
  };
}

function buildSnapshotPayload(dataDirectory: string): HermesConfigSnapshot & {
  enrichedModels: Record<string, unknown>[];
  slotUsage: ReturnType<typeof readSlotUsage>;
} {
  const snapshot = loadHermesModels(dataDirectory);
  let identities = new Map<string, { catalogId: string; placeholderId?: string }>();
  let identitiesResolved = false;
  try {
    identities = new Map(
      allocateModelIdentities(dataDirectory, snapshot.models).map((id) => [id.name, id]),
    );
    identitiesResolved = true;
  } catch {
    /* Non-fatal if identity lock is held; direct aliases still work. */
  }
  const fullModelMap = new Map(snapshot.models.map((item) => [item.name, item]));
  const enrichedModels = snapshot.redactedModels.map((m) => {
    const id = identities.get(m.name);
    const fullModel = fullModelMap.get(m.name);
    const caps = fullModel ? nativeCatalogCapabilities(fullModel) : undefined;
    const experiments = fullModel ? nativeModelExperiments(fullModel) : undefined;
    const thinkingLevel = m.nativeThinkingLevel ?? resolveEffortToThinkingLevel(m.reasoningEffort);
    return {
      ...m,
      enabled: true,
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      ...(id ? { nativeCatalogId: id.catalogId } : {}),
      ...(id?.placeholderId ? { nativeModelId: id.placeholderId } : {}),
      ...(identitiesResolved && id ? { nativePickerAvailable: Boolean(id.placeholderId) } : {}),
      ...(caps ? { nativeContextWindow: caps.maxTokens, nativeMaxOutputTokens: caps.maxOutputTokens } : {}),
      ...(experiments ? { nativeModelExperiments: experiments } : {}),
    };
  });
  return {
    ...snapshot,
    enrichedModels,
    slotUsage: readSlotUsage(dataDirectory, enrichedModels.length),
  };
}

function buildStatusResponse(dataDirectory: string) {
  const payload = buildSnapshotPayload(dataDirectory);
  return {
    success: true,
    dataDirectory: payload.dataDirectory,
    yamlPath: payload.yamlPath,
    envPath: payload.envPath,
    yamlExists: payload.yamlExists,
    envExists: payload.envExists,
    models: payload.enrichedModels,
    warnings: payload.warnings,
    slotUsage: payload.slotUsage,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function registerCustomModelHandlers(): void {
  const dataDir = getDataDirectory();

  ipcMain.handle('storage:get-custom-models', async () => {
    return buildSnapshotPayload(dataDir).enrichedModels;
  });

  ipcMain.handle('hermes:get-status', async () => buildStatusResponse(dataDir));

  ipcMain.handle('hermes:reload-models', async (event) => {
    const status = buildStatusResponse(dataDir);
    const liveRefresh = await refreshLiveAntigravityModels(event?.sender);
    return { ...status, liveRefresh };
  });

  ipcMain.handle('hermes:sync-live-models', async (event) => {
    const liveRefresh = await refreshLiveAntigravityModels(event?.sender);
    return { success: liveRefresh.refreshed, liveRefresh };
  });

  ipcMain.handle('hermes:open-config-file', async (_event, target: unknown) => {
    const kind = target === 'env' ? 'env' : 'yaml';
    const snapshot = loadHermesModels(dataDir);
    const filePath = kind === 'env' ? snapshot.envPath : snapshot.yamlPath;
    if (!fs.existsSync(filePath)) {
      return { success: false, error: `配置文件不存在: ${filePath}` };
    }
    const desktopShell = shell as typeof shell & { openPath?: (targetPath: string) => Promise<string> };
    if (typeof desktopShell.openPath === 'function') {
      const err = await desktopShell.openPath(filePath);
      if (err) return { success: false, error: err };
    } else {
      desktopShell.showItemInFolder(filePath);
    }
    return { success: true, path: filePath };
  });

  ipcMain.handle('hermes:get-providers', async () => {
    try {
      const status = buildStatusResponse(dataDir);
      const providers = listProviderStates(dataDir);
      return { success: true, providers, status };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:save-provider-credentials', async (event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as SaveCredentialsInput;
      const provider = saveProviderCredentials(dataDir, input);
      const status = buildStatusResponse(dataDir);
      const liveRefresh = await refreshLiveAntigravityModels(event?.sender);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status,
        liveRefresh,
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:save-custom-provider', async (event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as SaveCustomProviderInput;
      const provider = saveCustomProvider(dataDir, input);
      const status = buildStatusResponse(dataDir);
      const liveRefresh = await refreshLiveAntigravityModels(event?.sender);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status,
        liveRefresh,
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:delete-custom-provider', async (event, rawScopeKey: unknown) => {
    try {
      const scopeKey = typeof rawScopeKey === 'string' ? rawScopeKey : String(asRecord(rawScopeKey).scopeKey || '');
      deleteCustomProvider(dataDir, scopeKey);
      const status = buildStatusResponse(dataDir);
      const liveRefresh = await refreshLiveAntigravityModels(event?.sender);
      return {
        success: true,
        providers: listProviderStates(dataDir),
        status,
        liveRefresh,
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:discover-models', async (_event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput);
      const scopeKey = typeof input.scopeKey === 'string' ? input.scopeKey.trim() : '';
      const isCustom = input.isCustom === true;
      if (!scopeKey) {
        return { success: false, models: [], error: '缺少提供方标识 scopeKey。' };
      }
      const resolved = resolveProviderSecretForDiscovery(dataDir, scopeKey, isCustom);
      const typedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
      const useTypedKey =
        Boolean(typedKey) && typedKey !== maskSecret(resolved.apiKey) && !/^\*{4,}$/.test(typedKey);
      const apiKey = useTypedKey ? typedKey : resolved.apiKey;
      const baseUrl =
        typeof input.baseUrl === 'string' && input.baseUrl.trim() ? input.baseUrl.trim() : resolved.baseUrl;
      const rawInputMode = typeof input.apiMode === 'string' && input.apiMode.trim() ? input.apiMode.trim() : '';
      const apiMode: HermesApiMode = (rawInputMode ? canonicalApiMode(rawInputMode) : undefined) || resolved.apiMode;

      const discovery = await discoverProviderModels({
        dataDirectory: dataDir,
        scopeKey,
        providerId: resolved.providerId,
        baseUrl,
        apiKey,
        apiMode,
        headers: resolved.headers,
        allowUnauthorized:
          typeof input.allowUnauthorized === 'boolean' ? input.allowUnauthorized : resolved.allowUnauthorized,
        forceRefresh: input.forceRefresh !== false,
      });
      return {
        ...discovery,
        providers: listProviderStates(dataDir),
      };
    } catch (error) {
      return { success: false, models: [], error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:toggle-model', async (event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as ToggleModelInput;
      const provider = toggleProviderModel(dataDir, input);
      const status = buildStatusResponse(dataDir);
      const liveRefresh = await refreshLiveAntigravityModels(event?.sender);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status,
        liveRefresh,
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:update-model-thinking', async (event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as UpdateModelThinkingInput;
      const provider = updateModelConfig(dataDir, input);
      const status = buildStatusResponse(dataDir);
      const liveRefresh = await refreshLiveAntigravityModels(event?.sender);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status,
        liveRefresh,
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
