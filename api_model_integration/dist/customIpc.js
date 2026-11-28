"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerCustomModelHandlers = registerCustomModelHandlers;
/** Hermes-style model configuration IPC channels (status, credentials, discovery, thinking levels, open config). */
const electron_1 = require("electron");
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const modelIdentity_1 = require("./modelIdentity");
const configLoader_1 = require("./hermes/configLoader");
const configWriter_1 = require("./hermes/configWriter");
const modelDiscovery_1 = require("./hermes/modelDiscovery");
const providerRegistry_1 = require("./hermes/providerRegistry");
const modelUtils_1 = require("./proxy/modelUtils");
function getDataDirectory() {
    return path.join(electron_1.app.getPath('home'), '.gemini', 'antigravity');
}
function resolveEffortToThinkingLevel(effort) {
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
function readSlotUsage(dataDirectory, activeVariants) {
    let used = 0;
    try {
        const filename = path.join(dataDirectory, 'custom_model_identities.json');
        if (fs.existsSync(filename)) {
            const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
            const set = new Set();
            for (const idx of Object.values(parsed.assignments || {})) {
                if (Number.isInteger(idx))
                    set.add(idx);
            }
            for (const idx of parsed.reserved || []) {
                if (Number.isInteger(idx))
                    set.add(idx);
            }
            used = set.size;
        }
    }
    catch {
        used = activeVariants;
    }
    return {
        used,
        capacity: modelIdentity_1.NATIVE_MODEL_CAPACITY,
        remaining: Math.max(0, modelIdentity_1.NATIVE_MODEL_CAPACITY - used),
        activeVariants,
    };
}
function buildSnapshotPayload(dataDirectory) {
    const snapshot = (0, configLoader_1.loadHermesModels)(dataDirectory);
    let identities = new Map();
    let identitiesResolved = false;
    try {
        identities = new Map((0, modelIdentity_1.allocateModelIdentities)(dataDirectory, snapshot.models).map((id) => [id.name, id]));
        identitiesResolved = true;
    }
    catch {
        /* Non-fatal if identity lock is held; direct aliases still work. */
    }
    const fullModelMap = new Map(snapshot.models.map((item) => [item.name, item]));
    const enrichedModels = snapshot.redactedModels.map((m) => {
        const id = identities.get(m.name);
        const fullModel = fullModelMap.get(m.name);
        const caps = fullModel ? (0, modelUtils_1.nativeCatalogCapabilities)(fullModel) : undefined;
        const experiments = fullModel ? (0, modelUtils_1.nativeModelExperiments)(fullModel) : undefined;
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
function buildStatusResponse(dataDirectory) {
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
function asRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function registerCustomModelHandlers() {
    const dataDir = getDataDirectory();
    electron_1.ipcMain.handle('storage:get-custom-models', async () => {
        return buildSnapshotPayload(dataDir).enrichedModels;
    });
    electron_1.ipcMain.handle('hermes:get-status', async () => buildStatusResponse(dataDir));
    electron_1.ipcMain.handle('hermes:reload-models', async () => buildStatusResponse(dataDir));
    electron_1.ipcMain.handle('hermes:open-config-file', async (_event, target) => {
        const kind = target === 'env' ? 'env' : 'yaml';
        const snapshot = (0, configLoader_1.loadHermesModels)(dataDir);
        const filePath = kind === 'env' ? snapshot.envPath : snapshot.yamlPath;
        if (!fs.existsSync(filePath)) {
            return { success: false, error: `配置文件不存在: ${filePath}` };
        }
        const desktopShell = electron_1.shell;
        if (typeof desktopShell.openPath === 'function') {
            const err = await desktopShell.openPath(filePath);
            if (err)
                return { success: false, error: err };
        }
        else {
            desktopShell.showItemInFolder(filePath);
        }
        return { success: true, path: filePath };
    });
    electron_1.ipcMain.handle('hermes:get-providers', async () => {
        try {
            const status = buildStatusResponse(dataDir);
            const providers = (0, configWriter_1.listProviderStates)(dataDir);
            return { success: true, providers, status };
        }
        catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    });
    electron_1.ipcMain.handle('hermes:save-provider-credentials', async (_event, rawInput) => {
        try {
            const input = asRecord(rawInput);
            const provider = (0, configWriter_1.saveProviderCredentials)(dataDir, input);
            return {
                success: true,
                provider,
                providers: (0, configWriter_1.listProviderStates)(dataDir),
                status: buildStatusResponse(dataDir),
            };
        }
        catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    });
    electron_1.ipcMain.handle('hermes:save-custom-provider', async (_event, rawInput) => {
        try {
            const input = asRecord(rawInput);
            const provider = (0, configWriter_1.saveCustomProvider)(dataDir, input);
            return {
                success: true,
                provider,
                providers: (0, configWriter_1.listProviderStates)(dataDir),
                status: buildStatusResponse(dataDir),
            };
        }
        catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    });
    electron_1.ipcMain.handle('hermes:delete-custom-provider', async (_event, rawScopeKey) => {
        try {
            const scopeKey = typeof rawScopeKey === 'string' ? rawScopeKey : String(asRecord(rawScopeKey).scopeKey || '');
            (0, configWriter_1.deleteCustomProvider)(dataDir, scopeKey);
            return {
                success: true,
                providers: (0, configWriter_1.listProviderStates)(dataDir),
                status: buildStatusResponse(dataDir),
            };
        }
        catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    });
    electron_1.ipcMain.handle('hermes:discover-models', async (_event, rawInput) => {
        try {
            const input = asRecord(rawInput);
            const scopeKey = typeof input.scopeKey === 'string' ? input.scopeKey.trim() : '';
            const isCustom = input.isCustom === true;
            if (!scopeKey) {
                return { success: false, models: [], error: '缺少提供方标识 scopeKey。' };
            }
            const resolved = (0, configWriter_1.resolveProviderSecretForDiscovery)(dataDir, scopeKey, isCustom);
            const typedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
            const useTypedKey = Boolean(typedKey) && typedKey !== (0, configWriter_1.maskSecret)(resolved.apiKey) && !/^\*{4,}$/.test(typedKey);
            const apiKey = useTypedKey ? typedKey : resolved.apiKey;
            const baseUrl = typeof input.baseUrl === 'string' && input.baseUrl.trim() ? input.baseUrl.trim() : resolved.baseUrl;
            const rawInputMode = typeof input.apiMode === 'string' && input.apiMode.trim() ? input.apiMode.trim() : '';
            const apiMode = (rawInputMode ? (0, providerRegistry_1.canonicalApiMode)(rawInputMode) : undefined) || resolved.apiMode;
            const discovery = await (0, modelDiscovery_1.discoverProviderModels)({
                dataDirectory: dataDir,
                scopeKey,
                providerId: resolved.providerId,
                baseUrl,
                apiKey,
                apiMode,
                headers: resolved.headers,
                allowUnauthorized: typeof input.allowUnauthorized === 'boolean' ? input.allowUnauthorized : resolved.allowUnauthorized,
                forceRefresh: input.forceRefresh !== false,
            });
            return {
                ...discovery,
                providers: (0, configWriter_1.listProviderStates)(dataDir),
            };
        }
        catch (error) {
            return { success: false, models: [], error: error instanceof Error ? error.message : String(error) };
        }
    });
    electron_1.ipcMain.handle('hermes:toggle-model', async (_event, rawInput) => {
        try {
            const input = asRecord(rawInput);
            const provider = (0, configWriter_1.toggleProviderModel)(dataDir, input);
            return {
                success: true,
                provider,
                providers: (0, configWriter_1.listProviderStates)(dataDir),
                status: buildStatusResponse(dataDir),
            };
        }
        catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    });
    electron_1.ipcMain.handle('hermes:update-model-thinking', async (_event, rawInput) => {
        try {
            const input = asRecord(rawInput);
            const provider = (0, configWriter_1.updateModelConfig)(dataDir, input);
            return {
                success: true,
                provider,
                providers: (0, configWriter_1.listProviderStates)(dataDir),
                status: buildStatusResponse(dataDir),
            };
        }
        catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    });
}
//# sourceMappingURL=customIpc.js.map