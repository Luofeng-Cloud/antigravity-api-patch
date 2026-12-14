"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.install = install;
/** Custom-model integration installed alongside the current vendor desktop runtime. */
const electron_1 = require("electron");
const browserTranslate_1 = require("./browserTranslate");
const customIpc_1 = require("./customIpc");
const proxy_1 = require("./proxy");
let installed = false;
function resolveVendorLsCsrfToken() {
    for (const modPath of ['../languageServer', '../authBootstrap']) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
            const mod = require(modPath);
            const token = mod.getLsCsrfToken?.() || mod.getActiveLsCsrfToken?.();
            if (typeof token === 'string' && token.trim())
                return token.trim();
        }
        catch {
            /* ignore when vendor runtime module is not present (e.g. isolated unit tests) */
        }
    }
    return undefined;
}
function resolveVendorLsBaseUrl() {
    for (const modPath of ['../languageServer', '../authBootstrap']) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
            const mod = require(modPath);
            const baseUrl = mod.getLsBaseUrl?.() || mod.getActiveLsBaseUrl?.();
            if (typeof baseUrl === 'string' && baseUrl.trim())
                return baseUrl.trim();
        }
        catch {
            /* ignore when vendor runtime module is not present */
        }
    }
    return undefined;
}
function isVendorAuxWindow(win) {
    for (const modPath of ['../hubWindows']) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
            const mod = require(modPath);
            return Boolean(mod?.isAuxWindow?.(win));
        }
        catch {
            /* ignore when vendor runtime module is not present */
        }
    }
    return false;
}
function isNonHubFailureTarget(win, validatedUrl) {
    if (win?.__isWebviewPopupWindow) {
        return true;
    }
    if (isVendorAuxWindow(win)) {
        return true;
    }
    if (typeof validatedUrl === 'string' && validatedUrl.trim()) {
        try {
            const parsed = new URL(validatedUrl);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                const host = parsed.hostname.toLowerCase();
                if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
                    return true;
                }
            }
            else if (parsed.protocol !== 'file:') {
                return true;
            }
        }
        catch {
            /* unparseable URL: fall through to default error reporting */
        }
    }
    return false;
}
function install(getLanguageServerPort) {
    if (installed)
        return;
    installed = true;
    // Antigravity 2.33.0+ stopped appending --remote-debugging-port=0 by default and removes stale DevToolsActivePort on ready.
    if (electron_1.app.commandLine && !electron_1.app.commandLine.hasSwitch('remote-debugging-port')) {
        electron_1.app.commandLine.appendSwitch('remote-debugging-port', '0');
    }
    (0, proxy_1.setLanguageServerPortResolver)(getLanguageServerPort);
    if (typeof customIpc_1.configureLiveModelRefresh === 'function') {
        (0, customIpc_1.configureLiveModelRefresh)({
            getLsPort: getLanguageServerPort,
            getLsCsrfToken: resolveVendorLsCsrfToken,
            getLsBaseUrl: resolveVendorLsBaseUrl,
            markFastRefresh: typeof proxy_1.markLocalCatalogFastRefresh === 'function'
                ? (ttlMs) => (0, proxy_1.markLocalCatalogFastRefresh)(ttlMs)
                : undefined,
        });
    }
    (0, customIpc_1.registerCustomModelHandlers)();
    (0, browserTranslate_1.installBrowserTranslate)();
    // Registered before the vendor's ready callback, without replacing its startup,
    // updater, WSL integration, certificate policy, or window configuration.
    void electron_1.app.whenReady().then(() => {
        electron_1.session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
            const proxyPort = (0, proxy_1.getProxyPort)();
            const lsPort = getLanguageServerPort();
            if (!proxyPort || !lsPort)
                return callback({});
            let url;
            try {
                url = new URL(details.url);
            }
            catch {
                return callback({});
            }
            if (!['http:', 'https:'].includes(url.protocol) ||
                !['127.0.0.1', 'localhost'].includes(url.hostname) ||
                Number(url.port) !== lsPort) {
                return callback({});
            }
            if (/(?:\/|\.)LanguageServerService\/SetCloudCodeURL$/.test(url.pathname)) {
                callback({ cancel: true });
            }
            else if (/(?:\/|\.)LanguageServerService\/GetAvailableModels$/.test(url.pathname)) {
                callback({
                    redirectURL: `http://127.0.0.1:${proxyPort}/GetAvailableModels?ls=${encodeURIComponent(details.url)}`,
                });
            }
            else
                callback({});
        });
    });
    electron_1.app.on('browser-window-created', (_event, win) => {
        win.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
            if (!isMainFrame || code === -3 || win.isDestroyed())
                return;
            if (isNonHubFailureTarget(win, validatedUrl))
                return;
            console.error('[Model Patch] Desktop page failed to load:', code, description, validatedUrl || '');
            electron_1.dialog.showErrorBox('Antigravity could not load', `${description} (${code})\n\nCheck the Electron and language-server logs. ` +
                'If this began after an update, reinstall a clean vendor build and run the patch preflight again.');
        });
        win.webContents.on('preload-error', (_event, _preload, error) => {
            console.error('[Model Patch] Preload failed:', error);
        });
        win.webContents.on('did-finish-load', () => {
            if (win.isDestroyed() || isVendorAuxWindow(win))
                return;
            if (typeof customIpc_1.scheduleStartupOrchestratorRoleSync === 'function') {
                (0, customIpc_1.scheduleStartupOrchestratorRoleSync)(win.webContents);
            }
        });
    });
    electron_1.app.on('will-quit', () => {
        void (0, proxy_1.stopProxy)();
    });
}
//# sourceMappingURL=desktop.js.map