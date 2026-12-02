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
export declare const RENDERER_MODEL_REFRESH_SCRIPT = "(async function () {\n  try {\n    var rootEl = document.getElementById('root') || (document.body && document.body.firstElementChild) || document.body;\n    if (!rootEl) return { ok: false, reason: 'no-root' };\n\n    var findFiber = function (el) {\n      if (!el) return null;\n      var keys = Object.keys(el);\n      for (var i = 0; i < keys.length; i++) {\n        var k = keys[i];\n        if (k.indexOf('__reactContainer$') === 0) {\n          var v = el[k];\n          if (v && v.stateNode && v.stateNode.current) return v.stateNode.current;\n          if (v && (v.child || v.memoizedProps !== undefined)) return v;\n        }\n        if (k.indexOf('__reactFiber$') === 0) {\n          return el[k];\n        }\n      }\n      return null;\n    };\n\n    var startFiber = findFiber(rootEl) || findFiber(document.body);\n    if (!startFiber && document.body && document.body.children) {\n      for (var c = 0; c < document.body.children.length && !startFiber; c++) {\n        startFiber = findFiber(document.body.children[c]);\n      }\n    }\n    if (!startFiber) return { ok: false, reason: 'no-react-fiber' };\n    while (startFiber.return) startFiber = startFiber.return;\n\n    var refreshModelsFn = null;\n    var agentService = null;\n    var reduxStore = null;\n    var stack = [startFiber];\n    var visited = 0;\n    var MAX_NODES = 25000;\n\n    while (stack.length > 0 && visited < MAX_NODES) {\n      var fiber = stack.pop();\n      if (!fiber) continue;\n      visited++;\n\n      var props = fiber.memoizedProps;\n      if (props && typeof props === 'object') {\n        if (\n          !refreshModelsFn &&\n          typeof props.refreshModels === 'function' &&\n          ('modelOptions' in props || 'userStatus' in props)\n        ) {\n          refreshModelsFn = props.refreshModels;\n        }\n        var val = props.value;\n        if (val && typeof val === 'object') {\n          if (!agentService && typeof val.getUserStatus === 'function') {\n            agentService = val;\n          }\n          if (\n            !reduxStore &&\n            val.store &&\n            typeof val.store.dispatch === 'function' &&\n            typeof val.store.getState === 'function'\n          ) {\n            try {\n              var st = val.store.getState();\n              if (st && typeof st === 'object' && 'userStatus' in st) {\n                reduxStore = val.store;\n              }\n            } catch (_e) {}\n          }\n        }\n      }\n\n      if (refreshModelsFn) break;\n      if (fiber.sibling) stack.push(fiber.sibling);\n      if (fiber.child) stack.push(fiber.child);\n    }\n\n    if (typeof refreshModelsFn === 'function') {\n      await refreshModelsFn();\n      return { ok: true, method: 'refreshModels' };\n    }\n    if (agentService && reduxStore) {\n      var res = await agentService.getUserStatus();\n      if (res && res.userStatus) {\n        reduxStore.dispatch({ type: 'userStatus/setUserStatus', payload: res.userStatus });\n        return { ok: true, method: 'agentService+redux' };\n      }\n      return { ok: false, reason: 'empty-user-status' };\n    }\n    return { ok: false, reason: 'no-refresh-hook' };\n  } catch (err) {\n    return { ok: false, reason: err && err.message ? String(err.message) : String(err) };\n  }\n})()";
/**
 * Force-refresh Language Server's model catalog and push updated UserStatus into the
 * Antigravity Hub React/Redux store. Concurrent edits coalesce via single-flight + trailing rerun
 * so rapid checkbox toggling never races or drops the final state.
 */
export declare function refreshLiveAntigravityModels(sender?: HubWebContentsLike): Promise<LiveRefreshResult>;
export declare function registerCustomModelHandlers(): void;
export {};
//# sourceMappingURL=customIpc.d.ts.map