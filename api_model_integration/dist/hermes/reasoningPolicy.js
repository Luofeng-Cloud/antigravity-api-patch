"use strict";
/**
 * Unified 5-level reasoning effort routing policy (Hermes clamp_effort parity)
 * plus runtime HTTP 400/422 downgrade cache for unknown / relay endpoints.
 */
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
exports.EFFORT_DISPLAY_LABEL = exports.UI_THINKING_LEVELS = exports.EFFORT_LADDER = void 0;
exports.normalizeEffortToken = normalizeEffortToken;
exports.clampEffort = clampEffort;
exports.configureReasoningPolicyStorage = configureReasoningPolicyStorage;
exports.setDiscoveredModelEfforts = setDiscoveredModelEfforts;
exports.syncDiscoveredModelEfforts = syncDiscoveredModelEfforts;
exports.getDiscoveredModelEfforts = getDiscoveredModelEfforts;
exports.getRuntimeEffortCap = getRuntimeEffortCap;
exports.recordRuntimeEffortCap = recordRuntimeEffortCap;
exports.clearRuntimeEffortCapsForUrl = clearRuntimeEffortCapsForUrl;
exports.clearRuntimeEffortCaps = clearRuntimeEffortCaps;
exports.levelsUpTo = levelsUpTo;
exports.resolveEffectiveEffort = resolveEffectiveEffort;
exports.getProviderEffortRouteMap = getProviderEffortRouteMap;
exports.isReasoningRejectionError = isReasoningRejectionError;
exports.parseAllowedEffortsFromError = parseAllowedEffortsFromError;
exports.computeNextDowngradeAttempt = computeNextDowngradeAttempt;
exports.extractStreamErrorInfo = extractStreamErrorInfo;
exports.isAmbiguousGenericBadRequest = isAmbiguousGenericBadRequest;
exports.computeGenericBadRequestDowngrade = computeGenericBadRequestDowngrade;
exports.formatEffortRouteNotice = formatEffortRouteNotice;
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const providerRegistry_1 = require("./providerRegistry");
exports.EFFORT_LADDER = [
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
];
exports.UI_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const STEP_DOWN_LADDER = ['low', 'medium', 'high', 'xhigh', 'max'];
exports.EFFORT_DISPLAY_LABEL = {
    none: 'Off',
    minimal: 'Minimal',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra',
    max: 'Max',
};
function normalizeEffortToken(raw) {
    const cleaned = (raw || '').trim().toLowerCase();
    if (!cleaned)
        return undefined;
    if (cleaned === 'off' || cleaned === 'disabled' || cleaned === 'false')
        return 'none';
    if (cleaned === 'extra')
        return 'xhigh';
    if (cleaned === 'ultra')
        return 'max';
    if (exports.EFFORT_LADDER.includes(cleaned))
        return cleaned;
    return undefined;
}
/** Clamp a requested effort onto the target model's supported ladder. */
function clampEffort(requested, supported, overrides) {
    const override = overrides?.[requested];
    if (override)
        return override;
    if (supported.includes(requested))
        return requested;
    const idx = exports.EFFORT_LADDER.indexOf(requested);
    const hasNonNone = supported.some((lvl) => lvl !== 'none');
    for (let i = idx - 1; i >= 0; i -= 1) {
        const candidate = exports.EFFORT_LADDER[i];
        if (requested !== 'none' && candidate === 'none' && hasNonNone)
            continue;
        if (supported.includes(candidate))
            return candidate;
    }
    for (let i = idx + 1; i < exports.EFFORT_LADDER.length; i += 1) {
        const candidate = exports.EFFORT_LADDER[i];
        if (supported.includes(candidate))
            return candidate;
    }
    return supported[0] ?? requested;
}
// ─── Runtime Learned Downgrade Registry (with optional disk persistence) ──
const MAX_RUNTIME_CAP_ENTRIES = 512;
const RUNTIME_CAP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RUNTIME_CAPS_FILENAME = 'runtime_effort_caps.json';
const DISCOVERY_CACHE_FILENAME = 'provider_models_cache.json';
const runtimeEffortCaps = new Map();
const discoveredModelEfforts = new Map();
let runtimeCapsStorageDir;
function normalizeBaseUrlForKey(apiUrl) {
    return (apiUrl || '')
        .trim()
        .replace(/\/+$/, '')
        .replace(/\/v1$/i, '')
        .toLowerCase();
}
function normalizeCapKey(apiUrl, modelName) {
    const cleanUrl = normalizeBaseUrlForKey(apiUrl);
    const bareModel = (modelName || '').trim().replace(/^models\//i, '').toLowerCase();
    return `${cleanUrl}::${bareModel}`;
}
function normalizeEffortList(levels) {
    if (!Array.isArray(levels))
        return [];
    const found = new Set();
    for (const raw of levels) {
        if (typeof raw !== 'string')
            continue;
        const token = normalizeEffortToken(raw);
        if (token)
            found.add(token);
    }
    return exports.EFFORT_LADDER.filter((lvl) => found.has(lvl));
}
function isRuntimeCapExpired(cap, now = Date.now()) {
    return typeof cap.updatedAt !== 'number' || now - cap.updatedAt > RUNTIME_CAP_TTL_MS;
}
function persistRuntimeCapsToDisk() {
    if (!runtimeCapsStorageDir)
        return;
    try {
        const now = Date.now();
        const entries = {};
        for (const [key, cap] of runtimeEffortCaps.entries()) {
            if (!isRuntimeCapExpired(cap, now)) {
                entries[key] = cap;
            }
        }
        const payload = { version: 1, entries };
        fs.mkdirSync(runtimeCapsStorageDir, { recursive: true, mode: 0o700 });
        const filename = path.join(runtimeCapsStorageDir, RUNTIME_CAPS_FILENAME);
        const temp = `${filename}.${(0, node_crypto_1.randomUUID)()}.tmp`;
        try {
            fs.writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', {
                encoding: 'utf8',
                mode: 0o600,
                flag: 'wx',
            });
            fs.renameSync(temp, filename);
        }
        finally {
            if (fs.existsSync(temp))
                fs.unlinkSync(temp);
        }
    }
    catch {
        /* non-fatal disk persistence failure */
    }
}
function hydrateDiscoveredEffortsFromCache(dataDirectory) {
    try {
        const filename = path.join(dataDirectory, DISCOVERY_CACHE_FILENAME);
        if (!fs.existsSync(filename))
            return;
        const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
        const entries = Object.values(parsed?.entries || {}).sort((a, b) => (a?.fetchedAt || 0) - (b?.fetchedAt || 0));
        for (const entry of entries) {
            if (!entry?.resolvedBaseUrl || !Array.isArray(entry.models))
                continue;
            for (const model of entry.models) {
                if (!model?.id || !Array.isArray(model.supportedEfforts))
                    continue;
                const normalized = normalizeEffortList(model.supportedEfforts);
                if (normalized.length > 0) {
                    discoveredModelEfforts.set(normalizeCapKey(entry.resolvedBaseUrl, model.id), normalized);
                }
            }
        }
    }
    catch {
        /* ignore missing or malformed discovery cache */
    }
}
function configureReasoningPolicyStorage(dataDirectory) {
    const normalized = (dataDirectory || '').trim() || undefined;
    if (!normalized) {
        runtimeCapsStorageDir = undefined;
        return;
    }
    if (runtimeCapsStorageDir === normalized)
        return;
    runtimeCapsStorageDir = normalized;
    try {
        const filename = path.join(normalized, RUNTIME_CAPS_FILENAME);
        if (fs.existsSync(filename)) {
            const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
            if (parsed?.version === 1 && parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) {
                const now = Date.now();
                let pruned = false;
                for (const [rawKey, cap] of Object.entries(parsed.entries)) {
                    if (!cap || typeof cap !== 'object')
                        continue;
                    if (isRuntimeCapExpired(cap, now)) {
                        pruned = true;
                        continue;
                    }
                    const sep = rawKey.indexOf('::');
                    const key = sep >= 0 ? normalizeCapKey(rawKey.slice(0, sep), rawKey.slice(sep + 2)) : rawKey.toLowerCase();
                    const normalizedAllowed = normalizeEffortList(cap.allowedLevels);
                    if (!cap.unsupported && normalizedAllowed.length === 0)
                        continue;
                    runtimeEffortCaps.set(key, {
                        ...(cap.unsupported ? { unsupported: true } : { allowedLevels: normalizedAllowed }),
                        ...(typeof cap.reason === 'string' ? { reason: cap.reason } : {}),
                        updatedAt: cap.updatedAt,
                    });
                }
                if (pruned)
                    persistRuntimeCapsToDisk();
            }
        }
    }
    catch {
        /* ignore malformed or unreadable persistence file */
    }
    hydrateDiscoveredEffortsFromCache(normalized);
}
function setDiscoveredModelEfforts(apiUrl, modelName, levels) {
    if (!apiUrl?.trim() || !modelName?.trim())
        return;
    const normalized = normalizeEffortList(levels);
    const key = normalizeCapKey(apiUrl, modelName);
    if (normalized.length === 0) {
        discoveredModelEfforts.delete(key);
        return;
    }
    discoveredModelEfforts.set(key, normalized);
}
function syncDiscoveredModelEfforts(apiUrl, models) {
    if (!apiUrl?.trim())
        return;
    for (const model of models) {
        if (model.supportedEfforts && model.supportedEfforts.length > 0) {
            setDiscoveredModelEfforts(apiUrl, model.id, model.supportedEfforts);
        }
    }
}
function getDiscoveredModelEfforts(apiUrl, modelName) {
    if (!apiUrl?.trim() || !modelName?.trim())
        return undefined;
    return discoveredModelEfforts.get(normalizeCapKey(apiUrl, modelName));
}
function getRuntimeEffortCap(apiUrl, modelName) {
    const key = normalizeCapKey(apiUrl, modelName);
    const cap = runtimeEffortCaps.get(key);
    if (!cap)
        return undefined;
    if (isRuntimeCapExpired(cap)) {
        runtimeEffortCaps.delete(key);
        persistRuntimeCapsToDisk();
        return undefined;
    }
    return cap;
}
function recordRuntimeEffortCap(apiUrl, modelName, cap) {
    if (!modelName?.trim())
        return;
    const key = normalizeCapKey(apiUrl, modelName);
    if (runtimeEffortCaps.has(key))
        runtimeEffortCaps.delete(key);
    while (runtimeEffortCaps.size >= MAX_RUNTIME_CAP_ENTRIES) {
        const oldest = runtimeEffortCaps.keys().next().value;
        if (oldest === undefined)
            break;
        runtimeEffortCaps.delete(oldest);
    }
    runtimeEffortCaps.set(key, {
        ...cap,
        ...(cap.allowedLevels ? { allowedLevels: exports.EFFORT_LADDER.filter((lvl) => cap.allowedLevels.includes(lvl)) } : {}),
        updatedAt: Date.now(),
    });
    persistRuntimeCapsToDisk();
}
function clearRuntimeEffortCapsForUrl(apiUrl) {
    const prefix = `${normalizeBaseUrlForKey(apiUrl)}::`;
    if (prefix === '::')
        return 0;
    let removed = 0;
    for (const key of Array.from(runtimeEffortCaps.keys())) {
        if (key.startsWith(prefix)) {
            runtimeEffortCaps.delete(key);
            removed += 1;
        }
    }
    if (removed > 0)
        persistRuntimeCapsToDisk();
    return removed;
}
function clearRuntimeEffortCaps() {
    runtimeEffortCaps.clear();
    discoveredModelEfforts.clear();
    if (runtimeCapsStorageDir)
        persistRuntimeCapsToDisk();
}
function levelsUpTo(maxEffort) {
    const idx = exports.EFFORT_LADDER.indexOf(maxEffort);
    if (idx < 0)
        return ['none', 'minimal', 'low', 'medium', 'high'];
    return exports.EFFORT_LADDER.slice(0, idx + 1);
}
const LEGACY_MANUAL_CLAUDE_SUBSTRINGS = [
    'claude-3',
    'claude-opus-4-0',
    'claude-opus-4.0',
    'claude-opus-4-1',
    'claude-opus-4.1',
    'claude-sonnet-4-0',
    'claude-sonnet-4.0',
    'claude-opus-4-2025',
    'claude-sonnet-4-2025',
    'claude-opus-4-5',
    'claude-opus-4.5',
    'claude-sonnet-4-5',
    'claude-sonnet-4.5',
    'claude-haiku-4-5',
    'claude-haiku-4.5',
];
const NO_XHIGH_CLAUDE_SUBSTRINGS = ['claude-opus-4-6', 'claude-opus-4.6', 'claude-sonnet-4-6', 'claude-sonnet-4.6'];
function extractHostname(apiUrl) {
    try {
        return new URL((apiUrl || '').trim()).hostname.toLowerCase();
    }
    catch {
        return '';
    }
}
function matchStaticPolicy(provider, modelName, apiUrl, apiFormat) {
    const prov = (0, providerRegistry_1.normalizeProviderId)(provider || '');
    const host = extractHostname(apiUrl);
    const bare = (modelName || '').trim().replace(/^models\//i, '').toLowerCase();
    const shortModel = bare.split('/').pop() ?? bare;
    if (apiFormat === 'google') {
        const verMatch = shortModel.match(/^gemini-(\d+)(?:[.-]|$)/);
        const isLevelGemini = (verMatch !== null && Number(verMatch[1]) >= 3) || /(?:argon|carbon|hydrogen|neon)/.test(shortModel);
        if (!isLevelGemini) {
            return { wireMode: 'reasoning_effort' };
        }
        if (/(?:hydrogen|neon)/.test(shortModel)) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['low', 'medium', 'high', 'xhigh'],
                reason: 'Gemini 4 Hydrogen/Neon 支持 low/medium/high/xhigh',
            };
        }
        if (/(?:^|\/)gemini-3-pro(?:-|$)/.test(shortModel)) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['low', 'high'],
                overrides: { medium: 'high' },
                reason: 'Gemini 3 Pro 仅支持 low/high',
            };
        }
        if (/(?:^|\/)gemini-(?:3-flash|3\.1-flash-lite|3\.5-flash-lite|3\.6-flash|3\.7-flash|3\.8-flash)(?:-|$)/.test(shortModel)) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['minimal', 'low', 'medium', 'high'],
                reason: 'Gemini 3/3.6/3.8 Flash 最高支持 high（含 minimal）',
            };
        }
        return {
            wireMode: 'reasoning_effort',
            supported: ['low', 'medium', 'high'],
            reason: 'Gemini 3+/4 Argon/Carbon 最高支持 high',
        };
    }
    if (apiFormat === 'anthropic') {
        if ((prov === 'minimax' || prov === 'minimax-cn' || host.includes('minimax.')) &&
            /minimax[-_.]?m3/i.test(shortModel)) {
            return {
                wireMode: 'minimax_adaptive',
                adaptiveOnly: true,
                reason: 'MiniMax M3 使用自适应思考模式（adaptive + reasoning_split）',
            };
        }
        if (!shortModel.includes('claude')) {
            return { wireMode: 'reasoning_effort' };
        }
        if (LEGACY_MANUAL_CLAUDE_SUBSTRINGS.some((sub) => bare.includes(sub))) {
            return { wireMode: 'reasoning_effort' };
        }
        if (NO_XHIGH_CLAUDE_SUBSTRINGS.some((sub) => bare.includes(sub))) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['none', 'low', 'medium', 'high', 'max'],
                overrides: { xhigh: 'max' },
                reason: 'Claude 4.6 adaptive 最高支持 max（xhigh → max）',
            };
        }
        return {
            wireMode: 'reasoning_effort',
            supported: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
            reason: 'Claude 4.7+ adaptive 支持全部 5 档',
        };
    }
    // OpenAI-compatible wire routing & vendor priors
    if (prov === 'openrouter' || host === 'openrouter.ai') {
        return { wireMode: 'openrouter_reasoning' };
    }
    if (prov === 'xiaomi' || host === 'api.xiaomimimo.com') {
        return {
            wireMode: 'reasoning_effort',
            supported: ['none', 'low', 'medium', 'high'],
            reason: 'Xiaomi MiMo 官方最高支持 high',
        };
    }
    if (prov === 'ollama-cloud' || host === 'ollama.com' || host.endsWith('.ollama.com')) {
        return {
            wireMode: 'reasoning_effort',
            supported: ['none', 'low', 'medium', 'high', 'max'],
            overrides: { xhigh: 'max' },
            reason: 'Ollama Cloud 支持 low/medium/high/max（xhigh → max）',
        };
    }
    if ((prov === 'deepseek' || host === 'api.deepseek.com') &&
        /deepseek[-_.]?(?:v4|flash)/i.test(shortModel)) {
        return {
            wireMode: 'deepseek_v4',
            supported: ['none', 'low', 'high', 'max'],
            overrides: { medium: 'high', xhigh: 'max' },
            reason: 'DeepSeek V4/Flash 支持 low/high/max（medium → high，xhigh → max）',
        };
    }
    if (prov === 'zai' || host.includes('z.ai') || host.includes('bigmodel.cn')) {
        if (/glm[-_.]?5\.2/i.test(shortModel)) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['none', 'high', 'max'],
                overrides: { xhigh: 'max' },
                reason: 'GLM-5.2 支持 high/max（low/medium → high，xhigh → max）',
            };
        }
        if (/glm[-_.]?5\.3/i.test(shortModel)) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['none', 'low', 'medium', 'high', 'max'],
                overrides: { xhigh: 'max' },
                reason: 'GLM-5.3 支持 low/medium/high/max（xhigh → max）',
            };
        }
    }
    if (prov === 'kimi-coding' || prov === 'moonshot' || host.includes('moonshot.') || host.includes('kimi.com')) {
        if (/kimi[-_.]?k3/i.test(shortModel)) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['none', 'low', 'high', 'max'],
                overrides: { medium: 'high', xhigh: 'max' },
                reason: 'Kimi K3 支持 low/high/max（medium → high，xhigh → max）',
            };
        }
        if (/kimi[-_.]?k2/i.test(shortModel)) {
            return {
                wireMode: 'reasoning_effort',
                supported: ['none', 'low', 'medium', 'high'],
                reason: 'Kimi K2 最高支持 high',
            };
        }
    }
    if (prov === 'minimax' || prov === 'minimax-cn' || host.includes('minimax.')) {
        if (/minimax[-_.]?m3/i.test(shortModel)) {
            return {
                wireMode: 'minimax_adaptive',
                adaptiveOnly: true,
                reason: 'MiniMax M3 使用自适应思考模式（adaptive + reasoning_split）',
            };
        }
    }
    // Unknown providers, new models, NVIDIA NIM, or generic relays pass through verbatim.
    return { wireMode: 'reasoning_effort' };
}
function resolveEffectiveEffort(provider, modelName, apiUrl, requestedEffort, apiFormat = 'openai', bypassStaticClamp = false, discoveredSupportedEfforts) {
    const staticPolicy = matchStaticPolicy(provider, modelName, apiUrl, apiFormat);
    const runtimeCap = getRuntimeEffortCap(apiUrl, modelName);
    if (runtimeCap?.unsupported) {
        return {
            requested: requestedEffort,
            stripped: true,
            redirected: true,
            source: 'runtime',
            wireMode: staticPolicy.wireMode,
            reason: runtimeCap.reason || '接口不支持思考强度参数，已自动剥离',
        };
    }
    // Priority: runtime-learned cap > vendor /models declared supportedEfforts > static vendor prior > passthrough
    const rawDiscovered = discoveredSupportedEfforts?.length
        ? normalizeEffortList(discoveredSupportedEfforts)
        : getDiscoveredModelEfforts(apiUrl, modelName);
    const discoveredLevels = rawDiscovered?.length ? rawDiscovered : undefined;
    if (!bypassStaticClamp && staticPolicy.adaptiveOnly && !discoveredLevels) {
        const active = requestedEffort !== 'none';
        return {
            requested: requestedEffort,
            effective: requestedEffort,
            stripped: false,
            adaptiveOnly: active,
            redirected: active,
            source: 'static',
            wireMode: staticPolicy.wireMode,
            ...(active && staticPolicy.reason ? { reason: staticPolicy.reason } : {}),
        };
    }
    let baseEffective = requestedEffort;
    let baseSource = 'passthrough';
    let baseReason;
    let baseSupported;
    if (!bypassStaticClamp && discoveredLevels) {
        const effectiveSupported = requestedEffort === 'none' && !discoveredLevels.includes('none')
            ? ['none', ...discoveredLevels]
            : discoveredLevels;
        const compatibleOverrides = {};
        if (staticPolicy.overrides) {
            for (const [reqKey, targetVal] of Object.entries(staticPolicy.overrides)) {
                if (targetVal && effectiveSupported.includes(targetVal)) {
                    compatibleOverrides[reqKey] = targetVal;
                }
            }
        }
        baseEffective = clampEffort(requestedEffort, effectiveSupported, compatibleOverrides);
        baseSupported = discoveredLevels;
        if (baseEffective !== requestedEffort) {
            baseSource = 'discovered';
            baseReason = `厂商接口声明支持 ${discoveredLevels.join('/')}`;
        }
    }
    else if (!bypassStaticClamp && staticPolicy.supported) {
        baseEffective = clampEffort(requestedEffort, staticPolicy.supported, staticPolicy.overrides);
        baseSupported = staticPolicy.supported;
        if (baseEffective !== requestedEffort) {
            baseSource = 'static';
            baseReason = staticPolicy.reason;
        }
    }
    const baseRedirected = baseEffective !== requestedEffort;
    if (!bypassStaticClamp && runtimeCap?.allowedLevels?.length) {
        const runtimeEffective = clampEffort(baseEffective, runtimeCap.allowedLevels);
        const runtimeChanged = runtimeEffective !== baseEffective;
        const totalRedirected = runtimeEffective !== requestedEffort;
        return {
            requested: requestedEffort,
            effective: runtimeEffective,
            stripped: false,
            redirected: totalRedirected,
            source: !totalRedirected ? 'passthrough' : runtimeChanged || !baseRedirected ? 'runtime' : baseSource,
            wireMode: staticPolicy.wireMode,
            ...(!totalRedirected ? {} : { reason: runtimeChanged || !baseRedirected ? runtimeCap.reason : baseReason }),
            supportedLevels: runtimeCap.allowedLevels,
        };
    }
    return {
        requested: requestedEffort,
        effective: baseEffective,
        stripped: false,
        redirected: baseRedirected,
        source: baseRedirected ? baseSource : 'passthrough',
        wireMode: staticPolicy.wireMode,
        ...(baseRedirected && baseReason ? { reason: baseReason } : {}),
        ...(baseSupported ? { supportedLevels: baseSupported } : {}),
    };
}
function getProviderEffortRouteMap(provider, modelName, apiUrl, apiFormat = 'openai', discoveredSupportedEfforts) {
    const out = {};
    for (const lvl of exports.UI_THINKING_LEVELS) {
        const res = resolveEffectiveEffort(provider, modelName, apiUrl, lvl, apiFormat, false, discoveredSupportedEfforts);
        let badgeText;
        if (res.stripped) {
            badgeText = '→ 默认';
        }
        else if (res.adaptiveOnly) {
            badgeText = '→ 自适应';
        }
        else if (res.redirected && res.effective && res.effective !== lvl) {
            badgeText = `→ ${exports.EFFORT_DISPLAY_LABEL[res.effective]}`;
        }
        out[lvl] = {
            requested: lvl,
            ...(res.effective ? { effective: res.effective } : {}),
            redirected: res.redirected,
            stripped: res.stripped,
            ...(res.adaptiveOnly ? { adaptiveOnly: true } : {}),
            source: res.source,
            ...(badgeText ? { badgeText } : {}),
            ...(res.reason ? { reason: res.reason } : {}),
        };
    }
    return out;
}
// ─── Runtime HTTP 400 / 422 Error Classification & Recovery ────────────────
function extractErrorDetails(errorBody) {
    const trimmed = (errorBody || '').trim();
    if (!trimmed)
        return { text: '', param: '' };
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            const parts = [];
            let param = '';
            if (typeof parsed.message === 'string')
                parts.push(parsed.message);
            if (typeof parsed.error === 'string')
                parts.push(parsed.error);
            else if (parsed.error && typeof parsed.error === 'object') {
                if (typeof parsed.error.message === 'string')
                    parts.push(parsed.error.message);
                if (typeof parsed.error.param === 'string')
                    param = parsed.error.param;
            }
            if (typeof parsed.detail === 'string')
                parts.push(parsed.detail);
            else if (Array.isArray(parsed.detail)) {
                for (const item of parsed.detail) {
                    if (!item || typeof item !== 'object')
                        continue;
                    const entry = item;
                    if (typeof entry.msg === 'string')
                        parts.push(entry.msg);
                    if (typeof entry.message === 'string')
                        parts.push(entry.message);
                    if (!param && Array.isArray(entry.loc)) {
                        param = entry.loc.map(String).join('.');
                    }
                }
            }
            if (parts.length || param)
                return { text: parts.join('\n') || trimmed, param };
        }
        catch {
            // Fall back to plain text below.
        }
    }
    return { text: trimmed, param: '' };
}
const REASONING_FIELD_RE = /\b(?:reasoning_effort|reasoning\.effort|thinking_level|thinkingLevel|thinking_budget|thinkingBudget|output_config(?:\.effort)?)\b/i;
function isReasoningRejectionError(status, errorBody) {
    if (status !== 400 && status !== 422)
        return false;
    const { text, param } = extractErrorDetails(errorBody);
    const combined = `${param}\n${text}`;
    if (/thought[_\s-]*signature/i.test(combined))
        return false;
    const hasExplicitField = REASONING_FIELD_RE.test(combined);
    if (/\b(?:schema|parameters)\b/i.test(text) && !hasExplicitField)
        return false;
    if (hasExplicitField)
        return true;
    const mentionsReasoningWord = /\b(?:reasoning|thinking)\b/i.test(combined);
    const mentionsRejection = /\b(?:unsupported|unrecognized|unknown|invalid|must be|not allowed|not supported|not permitted|unexpected|extra_forbidden|extra inputs are not permitted|does not support)\b/i.test(text);
    return mentionsReasoningWord && mentionsRejection;
}
const ALLOWED_ENUM_ANCHOR_RE = /(?<![a-z_-])(?:must be one of|one of|allowed(?:\s+values)?|valid(?:\s+values)?|supported(?:\s+values)?|input should be|expected|enum)\s*[:(]?\s*([^\n.;]+)/gi;
const NEGATION_PREFIX_RE = /\b(?:not|no|never|isn't|aren't|invalid|unsupported|disallowed)\s+$/i;
function parseAllowedEffortsFromError(errorBody) {
    const { text } = extractErrorDetails(errorBody);
    if (!text)
        return [];
    const found = new Set();
    for (const match of text.matchAll(ALLOWED_ENUM_ANCHOR_RE)) {
        const matchIdx = match.index ?? 0;
        const prefix = text.slice(Math.max(0, matchIdx - 24), matchIdx);
        if (NEGATION_PREFIX_RE.test(prefix))
            continue;
        const snippet = match[1] || '';
        for (const tokenMatch of snippet.matchAll(/\b(none|minimal|low|medium|high|xhigh|max)\b/gi)) {
            found.add(tokenMatch[1].toLowerCase());
        }
    }
    return exports.EFFORT_LADDER.filter((lvl) => found.has(lvl));
}
const FIELD_UNSUPPORTED_RE = /\b(?:unrecognized request argument|unknown field|extra_forbidden|extra inputs are not permitted|does not support reasoning|reasoning_effort is not supported|reasoning is not supported|thinking_level is not supported|thinking is not supported|not supported for this model)\b/i;
function computeNextDowngradeAttempt(current, errorBody) {
    const parsed = parseAllowedEffortsFromError(errorBody);
    if (parsed.length > 0) {
        const remaining = parsed.filter((lvl) => lvl !== current);
        const nonNone = remaining.filter((lvl) => lvl !== 'none');
        if (nonNone.length > 0) {
            return {
                nextEffort: clampEffort(current, nonNone),
                strip: false,
                learnedAllowed: parsed,
            };
        }
        if (remaining.includes('none')) {
            return { nextEffort: 'none', strip: false, learnedAllowed: parsed };
        }
        return { strip: true };
    }
    const { text } = extractErrorDetails(errorBody);
    if (FIELD_UNSUPPORTED_RE.test(text)) {
        return { strip: true };
    }
    const stepIdx = STEP_DOWN_LADDER.indexOf(current);
    if (stepIdx > 0) {
        return { nextEffort: STEP_DOWN_LADDER[stepIdx - 1], strip: false };
    }
    return { strip: true };
}
const NON_REASONING_ERROR_RE = /\b(?:thought[_\s-]*signature|context[_\s-]*(?:length|window)|maximum\s+context|too\s+many\s+tokens|token\s+limit|prompt\s+is\s+too\s+long|schema|tools?|functions?|parameters?|properties|images?|vision|multimodal|audio|video|media|mime|api[_\s-]*key|unauthorized|forbidden|authentication|permission|quota|credits?|balance|billing|rate[_\s-]*limit|model[_\s-]*not[_\s-]*found|unknown\s+model|no\s+such\s+model|content[_\s-]*filter|safety|policy|moderation|blocked|messages?|roles?|missing\s+required|json|malformed|syntax|max[_\s-]*tokens|temperature|top[_\s-]*p)\b/i;
const GENERIC_BAD_REQUEST_RE = /^(?:invalid(?:\s+request|\s+argument|\s+parameter|\s+input|\s+value|\s+payload)?|bad\s+request|unprocessable(?:\s+entity|\s+content)?|validation\s+(?:error|failed)|invalid_request_error|invalid_argument|request\s+is\s+invalid|400\s+bad\s+request)[.!\s]*$/i;
function parseNumericStatusCode(value) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599)
        return value;
    if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) {
        const parsed = Number(value.trim());
        if (parsed >= 400 && parsed <= 599)
            return parsed;
    }
    return undefined;
}
/**
 * Extract status code and JSON body from an in-stream SSE error chunk or HTTP 200 JSON error envelope
 * (e.g. NVIDIA NIM returning HTTP 200 SSE with `{"error":{"code":400,"type":"invalid_request_error","message":"Invalid request"}}`).
 */
function extractStreamErrorInfo(chunk) {
    if (!chunk || typeof chunk !== 'object')
        return undefined;
    const respObj = chunk.response && typeof chunk.response === 'object' && !Array.isArray(chunk.response)
        ? chunk.response
        : undefined;
    const rawErr = chunk.error ?? respObj?.error;
    const hasError = Boolean(rawErr) || chunk.type === 'error' || chunk.type === 'response.failed';
    if (!hasError)
        return undefined;
    const errObj = rawErr && typeof rawErr === 'object' && !Array.isArray(rawErr)
        ? rawErr
        : undefined;
    const explicitStatus = parseNumericStatusCode(errObj?.code) ??
        parseNumericStatusCode(errObj?.status) ??
        parseNumericStatusCode(errObj?.status_code) ??
        parseNumericStatusCode(errObj?.http_status) ??
        parseNumericStatusCode(respObj?.status) ??
        parseNumericStatusCode(chunk.code) ??
        parseNumericStatusCode(chunk.status) ??
        parseNumericStatusCode(chunk.status_code);
    const errType = String(errObj?.type ?? errObj?.status ?? errObj?.code ?? respObj?.status ?? chunk.code ?? '').toLowerCase();
    const inferredStatus = explicitStatus ??
        (/invalid_request|invalid_argument|bad_request|validation_error|unprocessable|unsupported_(?:parameter|value)/.test(errType)
            ? 400
            : 502);
    return { status: inferredStatus, body: JSON.stringify(chunk) };
}
/**
 * Returns true when an upstream returns a scrubbed/generic HTTP 400/422 (such as NVIDIA NIM's
 * `code=400 type=invalid_request_error Invalid request`) without naming any specific field or
 * indicating an unrelated error (auth, quota, context length, tool schema, images, etc.).
 * Callers may perform a bounded conservative downgrade probe and ONLY commit to cache on success.
 */
function isAmbiguousGenericBadRequest(status, errorBody) {
    if (status !== 400 && status !== 422)
        return false;
    const { text, param } = extractErrorDetails(errorBody);
    const trimmedParam = (param || '').trim();
    if (trimmedParam && !REASONING_FIELD_RE.test(trimmedParam) && !/\b(?:reasoning|thinking|effort)\b/i.test(trimmedParam)) {
        return false;
    }
    const combined = `${trimmedParam}\n${text}`;
    if (NON_REASONING_ERROR_RE.test(combined))
        return false;
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (!cleaned) {
        return /invalid_request_error|invalid_argument|bad_request/i.test(errorBody);
    }
    if (cleaned.length > 160)
        return false;
    if (GENERIC_BAD_REQUEST_RE.test(cleaned))
        return true;
    if (/invalid_request_error|invalid_argument|bad_request/i.test(errorBody) &&
        cleaned.length <= 64 &&
        /\b(?:invalid|bad|unprocessable|rejected|failed)\b/i.test(cleaned)) {
        return true;
    }
    return false;
}
/**
 * Conservative probe step for scrubbed generic 400s:
 * - Non-standard extended efforts (`max`/`xhigh`) jump straight to classic `high` (1-hop recovery).
 * - Classic efforts (`high`/`medium`/`low`/`minimal`) probe once with reasoning parameters stripped.
 */
function computeGenericBadRequestDowngrade(current) {
    if (current === 'max' || current === 'xhigh') {
        return { nextEffort: 'high', strip: false };
    }
    return { strip: true };
}
function formatEffortRouteNotice(resolution) {
    if (!resolution || !resolution.redirected)
        return undefined;
    if (resolution.stripped) {
        return '[思考强度路由] 当前接口不支持思考强度参数，已自动剥离并按模型默认模式发送。\n';
    }
    if (resolution.adaptiveOnly) {
        return '[思考强度路由] 当前模型采用自适应思考（adaptive），已自动启用自适应思考模式。\n';
    }
    if (resolution.effective && resolution.effective !== resolution.requested) {
        const effLabel = exports.EFFORT_DISPLAY_LABEL[resolution.effective] || resolution.effective;
        const reqLabel = exports.EFFORT_DISPLAY_LABEL[resolution.requested] || resolution.requested;
        const suffix = resolution.source === 'runtime' ? '（已自动降级适配并缓存）' : '';
        return `[思考强度路由] 当前路由最高/实际映射为 ${effLabel}，已将 ${reqLabel} 自动路由为 ${effLabel}${suffix}。\n`;
    }
    return undefined;
}
//# sourceMappingURL=reasoningPolicy.js.map