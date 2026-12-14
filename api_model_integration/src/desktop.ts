/** Custom-model integration installed alongside the current vendor desktop runtime. */
import { app, dialog, session } from 'electron';
import { installBrowserTranslate } from './browserTranslate';
import {
  configureLiveModelRefresh,
  registerCustomModelHandlers,
  scheduleStartupOrchestratorRoleSync,
} from './customIpc';
import { getProxyPort, markLocalCatalogFastRefresh, setLanguageServerPortResolver, stopProxy } from './proxy';

let installed = false;

function resolveVendorLsCsrfToken(): string | undefined {
  for (const modPath of ['../languageServer', '../authBootstrap']) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
      const mod = require(modPath) as {
        getLsCsrfToken?: () => string | undefined;
        getActiveLsCsrfToken?: () => string | undefined;
      };
      const token = mod.getLsCsrfToken?.() || mod.getActiveLsCsrfToken?.();
      if (typeof token === 'string' && token.trim()) return token.trim();
    } catch {
      /* ignore when vendor runtime module is not present (e.g. isolated unit tests) */
    }
  }
  return undefined;
}

function resolveVendorLsBaseUrl(): string | undefined {
  for (const modPath of ['../languageServer', '../authBootstrap']) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
      const mod = require(modPath) as {
        getLsBaseUrl?: () => string | undefined;
        getActiveLsBaseUrl?: () => string | undefined;
      };
      const baseUrl = mod.getLsBaseUrl?.() || mod.getActiveLsBaseUrl?.();
      if (typeof baseUrl === 'string' && baseUrl.trim()) return baseUrl.trim();
    } catch {
      /* ignore when vendor runtime module is not present */
    }
  }
  return undefined;
}

function isVendorAuxWindow(win: unknown): boolean {
  for (const modPath of ['../hubWindows']) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
      const mod = require(modPath) as { isAuxWindow?: (w: unknown) => boolean };
      return Boolean(mod?.isAuxWindow?.(win));
    } catch {
      /* ignore when vendor runtime module is not present */
    }
  }
  return false;
}

function isNonHubFailureTarget(win: unknown, validatedUrl: unknown): boolean {
  if ((win as { __isWebviewPopupWindow?: boolean } | null | undefined)?.__isWebviewPopupWindow) {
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
      } else if (parsed.protocol !== 'file:') {
        return true;
      }
    } catch {
      /* unparseable URL: fall through to default error reporting */
    }
  }
  return false;
}

export function install(getLanguageServerPort: () => number): void {
  if (installed) return;
  installed = true;
  // Antigravity 2.33.0+ stopped appending --remote-debugging-port=0 by default and removes stale DevToolsActivePort on ready.
  if (app.commandLine && !app.commandLine.hasSwitch('remote-debugging-port')) {
    app.commandLine.appendSwitch('remote-debugging-port', '0');
  }
  setLanguageServerPortResolver(getLanguageServerPort);
  if (typeof configureLiveModelRefresh === 'function') {
    configureLiveModelRefresh({
      getLsPort: getLanguageServerPort,
      getLsCsrfToken: resolveVendorLsCsrfToken,
      getLsBaseUrl: resolveVendorLsBaseUrl,
      markFastRefresh:
        typeof markLocalCatalogFastRefresh === 'function'
          ? (ttlMs?: number) => markLocalCatalogFastRefresh(ttlMs)
          : undefined,
    });
  }
  registerCustomModelHandlers();
  installBrowserTranslate();

  // Registered before the vendor's ready callback, without replacing its startup,
  // updater, WSL integration, certificate policy, or window configuration.
  void app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const proxyPort = getProxyPort();
      const lsPort = getLanguageServerPort();
      if (!proxyPort || !lsPort) return callback({});
      let url: URL;
      try {
        url = new URL(details.url);
      } catch {
        return callback({});
      }
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !['127.0.0.1', 'localhost'].includes(url.hostname) ||
        Number(url.port) !== lsPort
      ) {
        return callback({});
      }
      if (/(?:\/|\.)LanguageServerService\/SetCloudCodeURL$/.test(url.pathname)) {
        callback({ cancel: true });
      } else if (/(?:\/|\.)LanguageServerService\/GetAvailableModels$/.test(url.pathname)) {
        (callback as (value: { redirectURL: string }) => void)({
          redirectURL: `http://127.0.0.1:${proxyPort}/GetAvailableModels?ls=${encodeURIComponent(details.url)}`,
        });
      } else callback({});
    });
  });

  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || win.isDestroyed()) return;
      if (isNonHubFailureTarget(win, validatedUrl)) return;
      console.error('[Model Patch] Desktop page failed to load:', code, description, validatedUrl || '');
      dialog.showErrorBox(
        'Antigravity could not load',
        `${description} (${code})\n\nCheck the Electron and language-server logs. ` +
          'If this began after an update, reinstall a clean vendor build and run the patch preflight again.',
      );
    });
    win.webContents.on('preload-error', (_event, _preload, error) => {
      console.error('[Model Patch] Preload failed:', error);
    });
    win.webContents.on('did-finish-load', () => {
      if (win.isDestroyed() || isVendorAuxWindow(win)) return;
      if (typeof scheduleStartupOrchestratorRoleSync === 'function') {
        scheduleStartupOrchestratorRoleSync(win.webContents);
      }
    });
  });
  app.on('will-quit', () => {
    void stopProxy();
  });
}
