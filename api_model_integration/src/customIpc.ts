/** Hermes-style model configuration IPC channels (status, credentials, discovery, thinking levels, open config). */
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
import { nativeCatalogCapabilities, nativeModelExperiments } from './proxy/modelUtils';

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

  ipcMain.handle('hermes:reload-models', async () => buildStatusResponse(dataDir));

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

  ipcMain.handle('hermes:save-provider-credentials', async (_event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as SaveCredentialsInput;
      const provider = saveProviderCredentials(dataDir, input);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status: buildStatusResponse(dataDir),
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:save-custom-provider', async (_event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as SaveCustomProviderInput;
      const provider = saveCustomProvider(dataDir, input);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status: buildStatusResponse(dataDir),
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:delete-custom-provider', async (_event, rawScopeKey: unknown) => {
    try {
      const scopeKey = typeof rawScopeKey === 'string' ? rawScopeKey : String(asRecord(rawScopeKey).scopeKey || '');
      deleteCustomProvider(dataDir, scopeKey);
      return {
        success: true,
        providers: listProviderStates(dataDir),
        status: buildStatusResponse(dataDir),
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

  ipcMain.handle('hermes:toggle-model', async (_event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as ToggleModelInput;
      const provider = toggleProviderModel(dataDir, input);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status: buildStatusResponse(dataDir),
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('hermes:update-model-thinking', async (_event, rawInput: unknown) => {
    try {
      const input = asRecord(rawInput) as unknown as UpdateModelThinkingInput;
      const provider = updateModelConfig(dataDir, input);
      return {
        success: true,
        provider,
        providers: listProviderStates(dataDir),
        status: buildStatusResponse(dataDir),
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
