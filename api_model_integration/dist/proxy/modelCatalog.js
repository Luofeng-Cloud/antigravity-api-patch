"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_GROUPED_THINKING_SUFFIX = exports.EXTRA_NATIVE_ORCHESTRATOR_ROLES = exports.DEFAULT_NATIVE_ORCHESTRATOR_ROLES = exports.THINKING_LEVEL_ORDER = void 0;
exports.parseThinkingVariantName = parseThinkingVariantName;
exports.legacyModelSlug = legacyModelSlug;
exports.legacyLocalModelSlug = legacyLocalModelSlug;
exports.localModelSlug = localModelSlug;
exports.catalogModelSlug = catalogModelSlug;
exports.matchesModelSlug = matchesModelSlug;
exports.catalogDisplayNames = catalogDisplayNames;
exports.withBuiltInOrchestratorRoles = withBuiltInOrchestratorRoles;
exports.collectOptedInOrchestratorRoleIds = collectOptedInOrchestratorRoleIds;
exports.mergeOrchestratorModelRoles = mergeOrchestratorModelRoles;
exports.ensureOrchestratorSelectionFlag = ensureOrchestratorSelectionFlag;
exports.ensureNativeI18nFlag = ensureNativeI18nFlag;
exports.applyDefaultThinkingSuffix = applyDefaultThinkingSuffix;
exports.buildCustomGroupedModels = buildCustomGroupedModels;
exports.isOrchestratorContainerId = isOrchestratorContainerId;
exports.extractEnabledCatalogRoleCandidates = extractEnabledCatalogRoleCandidates;
exports.ensureNonEmptyCatalogRoleIntersection = ensureNonEmptyCatalogRoleIntersection;
exports.mergeCloudCodeCatalog = mergeCloudCodeCatalog;
const node_crypto_1 = require("node:crypto");
exports.THINKING_LEVEL_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
const THINKING_DISPLAY_NAMES = {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra High',
    max: 'Max',
};
const THINKING_VARIANT_NAME_RE = /^(.+)@(low|medium|high|xhigh|max)$/i;
const STRIP_THINKING_SUFFIX_RE = /\s*\((?:low|medium|high|xhigh|extra(?:\s+high)?|max)(?:\s+thinking)?\)\s*$/i;
function parseThinkingVariantName(name) {
    const match = THINKING_VARIANT_NAME_RE.exec(name);
    if (!match)
        return undefined;
    return {
        baseName: match[1],
        level: match[2].toLowerCase(),
    };
}
const slugPart = (value) => value
    .replace(/^models\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
function legacyModelSlug(model) {
    return 'custom-' + slugPart(model.externalModelName || model.name);
}
function legacyLocalModelSlug(model) {
    return `custom-${slugPart(model.name)}-${(0, node_crypto_1.createHash)('sha256').update(model.name).digest('hex').slice(0, 12)}`;
}
/** An always-available routing alias tied to the saved model; thinking variants share `<groupKey>-<level>`. */
function localModelSlug(model) {
    const variant = parseThinkingVariantName(model.name);
    if (variant) {
        const groupKey = `custom-${slugPart(variant.baseName)}-${(0, node_crypto_1.createHash)('sha256').update(variant.baseName).digest('hex').slice(0, 12)}`;
        return `${groupKey}-${variant.level}`;
    }
    return legacyLocalModelSlug(model);
}
function catalogModelSlug(model, models) {
    const variant = parseThinkingVariantName(model.name);
    if (variant &&
        models.filter((item) => parseThinkingVariantName(item.name)?.baseName === variant.baseName).length >= 2) {
        return localModelSlug(model);
    }
    const legacy = legacyModelSlug(model);
    return models.filter((item) => legacyModelSlug(item) === legacy).length === 1 &&
        !models.some((item) => item.name !== model.name && (localModelSlug(item) === legacy || legacyLocalModelSlug(item) === legacy))
        ? legacy
        : localModelSlug(model);
}
function matchesModelSlug(model, value, models) {
    const id = value.replace(/^models\//, '');
    return id === localModelSlug(model) || id === legacyLocalModelSlug(model) || id === catalogModelSlug(model, models);
}
/** The native IDE resolves sorted options by label, so display labels must also be unique. */
function catalogDisplayNames(models, upstream = {}) {
    const used = new Set();
    if (upstream && typeof upstream === 'object') {
        for (const key of ['models', 'availableModels', 'available_models']) {
            const collection = upstream[key];
            if (!collection || typeof collection !== 'object')
                continue;
            for (const entry of Object.values(collection)) {
                if (typeof entry?.displayName === 'string')
                    used.add(entry.displayName);
            }
        }
    }
    const counts = new Map();
    for (const model of models) {
        const label = model.displayName || model.name;
        counts.set(label, (counts.get(label) || 0) + 1);
    }
    const labels = new Map();
    for (const model of [...models].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const base = model.displayName || model.name;
        let label = base;
        if (counts.get(base) > 1 || used.has(label))
            label = `${base} (${model.name.replace(/^models\//, '')})`;
        let suffix = 2;
        while (used.has(label))
            label = `${base} (${model.name.replace(/^models\//, '')} #${suffix++})`;
        used.add(label);
        labels.set(model.name, label);
    }
    return labels;
}
/**
 * Built-in native Orchestrator/Executor role defaults embedded in Antigravity 2.40.0–2.43.1
 * (`language_server` default Mendel table). Used as the base when upstream
 * `/v1internal:listExperiments` omits an explicit `orchestrator-model-roles` override.
 */
exports.DEFAULT_NATIVE_ORCHESTRATOR_ROLES = {
    orchestrators: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'claude-opus-5-5'],
    executors: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5'],
};
/**
 * Additional built-in Antigravity models not included in upstream's default
 * `orchestrator-model-roles` table for each role, appended without reordering
 * existing upstream entries or changing default first choices (`gemini-4-neon` /
 * `gemini-helium`).
 */
exports.EXTRA_NATIVE_ORCHESTRATOR_ROLES = {
    orchestrators: [
        'gemini-4-hydrogen',
        'gemini-4-hydrogen-tiered',
        'claude-sonnet-5-5',
        'gemini-helium',
        'gemini-helium-tiered',
    ],
    executors: ['gemini-4-carbon', 'claude-opus-5-5', 'gemini-4-hydrogen-tiered', 'gemini-helium-tiered'],
};
/** Combine extra built-in native role IDs with opted-in custom role IDs (deduplicated). */
function withBuiltInOrchestratorRoles(customRoles) {
    const merge = (extra, custom) => [...new Set([...extra, ...custom].filter(Boolean))];
    return {
        orchestrators: merge(exports.EXTRA_NATIVE_ORCHESTRATOR_ROLES.orchestrators, customRoles.orchestrators),
        executors: merge(exports.EXTRA_NATIVE_ORCHESTRATOR_ROLES.executors, customRoles.executors),
    };
}
/**
 * Collect unique base catalog IDs for enabled custom models that opted into native
 * Orchestrator/Executor pickers. Thinking-level variants collapse to their shared base ID
 * because the Hub strips `-(low|medium|high|xhigh|max)` before matching this flag.
 */
function collectOptedInOrchestratorRoleIds(models, identities) {
    const orchestrators = [];
    const executors = [];
    const seenOrchestrators = new Set();
    const seenExecutors = new Set();
    for (const model of models) {
        if (model.enabled === false)
            continue;
        const roles = model.nativeRoles;
        if (!Array.isArray(roles) || roles.length === 0)
            continue;
        const identity = identities.get(model.name);
        if (!identity?.placeholderId || !identity.catalogId)
            continue;
        const roleId = parseThinkingVariantName(model.name)
            ? identity.catalogId.replace(/-(?:low|medium|high|xhigh|max)$/, '')
            : identity.catalogId;
        if (roles.includes('orchestrator') && !seenOrchestrators.has(roleId)) {
            seenOrchestrators.add(roleId);
            orchestrators.push(roleId);
        }
        if (roles.includes('executor') && !seenExecutors.has(roleId)) {
            seenExecutors.add(roleId);
            executors.push(roleId);
        }
    }
    return { orchestrators, executors };
}
/**
 * Append opted-in custom catalog IDs to the `orchestrator-model-roles` flag in a
 * Cloud Code `ListExperimentsResponse` without touching unrelated flags or order.
 * If upstream omits `orchestrator-model-roles` (falling back to the binary's built-in
 * defaults), synthesize the override flag from `DEFAULT_NATIVE_ORCHESTRATOR_ROLES` plus
 * the opted-in custom IDs so native models remain intact and custom models appear.
 * Also pins any `use-aicode-mendel: true` flag to `false` while custom roles are active
 * so `language_server` stays on the proxied `/v1internal:listExperiments` path instead of
 * switching to direct AICode Mendel fetches that would overwrite the injected role list.
 */
function mergeOrchestratorModelRoles(upstream, roles) {
    if (!roles.orchestrators.length && !roles.executors.length)
        return { changed: false, payload: upstream };
    if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
        return { changed: false, payload: upstream };
    }
    const root = upstream;
    if (!Array.isArray(root.flags))
        return { changed: false, payload: upstream };
    const pinAiCodeMendelOff = (flags) => {
        let pinned = false;
        const nextFlags = flags.map((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry))
                return entry;
            const flagObj = entry;
            if (flagObj.name !== 'use-aicode-mendel')
                return entry;
            if (flagObj.boolValue === true) {
                pinned = true;
                return { ...flagObj, boolValue: false };
            }
            if (flagObj.bool_value === true) {
                pinned = true;
                return { ...flagObj, bool_value: false };
            }
            return entry;
        });
        return { nextFlags, pinned };
    };
    const appendUnique = (existing, additions) => {
        const seen = new Set(existing);
        const next = [...existing];
        let added = false;
        for (const id of additions) {
            if (!id || seen.has(id))
                continue;
            seen.add(id);
            next.push(id);
            added = true;
        }
        return { next, added };
    };
    const flagIndex = root.flags.findIndex((entry) => Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        entry.name === 'orchestrator-model-roles');
    if (flagIndex < 0) {
        const orchestrators = appendUnique(exports.DEFAULT_NATIVE_ORCHESTRATOR_ROLES.orchestrators, roles.orchestrators);
        const executors = appendUnique(exports.DEFAULT_NATIVE_ORCHESTRATOR_ROLES.executors, roles.executors);
        const { nextFlags, pinned } = pinAiCodeMendelOff(root.flags);
        if (!orchestrators.added && !executors.added) {
            return pinned ? { changed: true, payload: { ...root, flags: nextFlags } } : { changed: false, payload: upstream };
        }
        const usesSnakeCase = root.flags.some((entry) => Boolean(entry) &&
            typeof entry === 'object' &&
            !Array.isArray(entry) &&
            ('string_value' in entry ||
                'bool_value' in entry ||
                'int_value' in entry ||
                'float_value' in entry));
        const valueKey = usesSnakeCase ? 'string_value' : 'stringValue';
        const synthesizedFlag = {
            name: 'orchestrator-model-roles',
            [valueKey]: JSON.stringify({
                orchestrators: orchestrators.next,
                executors: executors.next,
            }),
        };
        return {
            changed: true,
            payload: {
                ...root,
                flags: [...nextFlags, synthesizedFlag],
            },
        };
    }
    const flag = root.flags[flagIndex];
    const valueKey = typeof flag.stringValue === 'string'
        ? 'stringValue'
        : typeof flag.string_value === 'string'
            ? 'string_value'
            : null;
    if (!valueKey)
        return { changed: false, payload: upstream };
    let decoded;
    try {
        decoded = JSON.parse(flag[valueKey]);
    }
    catch {
        return { changed: false, payload: upstream };
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        return { changed: false, payload: upstream };
    }
    const roleMap = decoded;
    if (!Array.isArray(roleMap.orchestrators) || !Array.isArray(roleMap.executors)) {
        return { changed: false, payload: upstream };
    }
    const orchestrators = appendUnique(roleMap.orchestrators, roles.orchestrators);
    const executors = appendUnique(roleMap.executors, roles.executors);
    const { nextFlags, pinned } = pinAiCodeMendelOff(root.flags);
    if (!orchestrators.added && !executors.added && !pinned)
        return { changed: false, payload: upstream };
    const updatedFlag = orchestrators.added || executors.added
        ? {
            ...flag,
            [valueKey]: JSON.stringify({
                ...roleMap,
                orchestrators: orchestrators.next,
                executors: executors.next,
            }),
        }
        : flag;
    return {
        changed: true,
        payload: {
            ...root,
            flags: nextFlags.map((entry, index) => (index === flagIndex ? updatedFlag : entry)),
        },
    };
}
/**
 * Ensure `enable-orchestrator-model-selection` is enabled in a Cloud Code
 * `ListExperimentsResponse` so non-Pro (`Starter Quota` / free) accounts also
 * expose the native Orchestrator/Executor role pickers and Settings UI.
 */
function ensureOrchestratorSelectionFlag(upstream) {
    if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
        return { changed: false, payload: upstream };
    }
    const root = upstream;
    if (!Array.isArray(root.flags))
        return { changed: false, payload: upstream };
    const usesSnakeCase = root.flags.some((entry) => Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        ('string_value' in entry ||
            'bool_value' in entry ||
            'int_value' in entry ||
            'float_value' in entry));
    const idx = root.flags.findIndex((entry) => Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        entry.name === 'enable-orchestrator-model-selection');
    if (idx >= 0) {
        const existing = root.flags[idx];
        if (existing.boolValue === true || existing.bool_value === true) {
            return { changed: false, payload: upstream };
        }
        const boolKey = 'bool_value' in existing || (!('boolValue' in existing) && usesSnakeCase) ? 'bool_value' : 'boolValue';
        return {
            changed: true,
            payload: {
                ...root,
                flags: root.flags.map((entry, index) => (index === idx ? { ...existing, [boolKey]: true } : entry)),
            },
        };
    }
    const boolKey = usesSnakeCase ? 'bool_value' : 'boolValue';
    return {
        changed: true,
        payload: {
            ...root,
            flags: [...root.flags, { name: 'enable-orchestrator-model-selection', [boolKey]: true }],
        },
    };
}
/**
 * Ensure `enable-i18n` is enabled in a Cloud Code `ListExperimentsResponse` so
 * Antigravity unlocks its built-in native `/i18n/zh-CN.json` catalog and language selector.
 */
function ensureNativeI18nFlag(upstream) {
    if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
        return { changed: false, payload: upstream };
    }
    const root = upstream;
    if (!Array.isArray(root.flags))
        return { changed: false, payload: upstream };
    const usesSnakeCase = root.flags.some((entry) => Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        ('string_value' in entry ||
            'bool_value' in entry ||
            'int_value' in entry ||
            'float_value' in entry));
    const idx = root.flags.findIndex((entry) => Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        entry.name === 'enable-i18n');
    if (idx >= 0) {
        const existing = root.flags[idx];
        if (existing.boolValue === true || existing.bool_value === true) {
            return { changed: false, payload: upstream };
        }
        const boolKey = 'bool_value' in existing || (!('boolValue' in existing) && usesSnakeCase) ? 'bool_value' : 'boolValue';
        return {
            changed: true,
            payload: {
                ...root,
                flags: root.flags.map((entry, index) => (index === idx ? { ...existing, [boolKey]: true } : entry)),
            },
        };
    }
    const boolKey = usesSnakeCase ? 'bool_value' : 'boolValue';
    return {
        changed: true,
        payload: {
            ...root,
            flags: [...root.flags, { name: 'enable-i18n', [boolKey]: true }],
        },
    };
}
exports.DEFAULT_GROUPED_THINKING_SUFFIX = 'high';
function resolveGroupedSuffixField(entry, preferred) {
    const levels = Array.isArray(entry.supportedThinkingLevels)
        ? entry.supportedThinkingLevels
        : Array.isArray(entry.supported_thinking_levels)
            ? entry.supported_thinking_levels
            : undefined;
    const supported = Array.isArray(levels)
        ? levels.some((item) => {
            if (!item || typeof item !== 'object')
                return false;
            const levelObj = item;
            const rawSuffix = typeof levelObj.thinkingSuffix === 'string'
                ? levelObj.thinkingSuffix
                : typeof levelObj.thinking_suffix === 'string'
                    ? levelObj.thinking_suffix
                    : '';
            return rawSuffix.trim().toLowerCase() === preferred;
        })
        : false;
    const key = 'supported_thinking_levels' in entry && !('supportedThinkingLevels' in entry)
        ? 'default_thinking_suffix'
        : 'defaultThinkingSuffix';
    return { key, supported };
}
/**
 * Populate `defaultThinkingSuffix` (or `default_thinking_suffix`) on grouped model entries
 * that support the preferred effort level, leaving families without that level untouched.
 */
function applyDefaultThinkingSuffix(groupedModels, preferred = exports.DEFAULT_GROUPED_THINKING_SUFFIX) {
    const out = {};
    for (const [groupKey, rawEntry] of Object.entries(groupedModels)) {
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
            out[groupKey] = rawEntry;
            continue;
        }
        const entry = rawEntry;
        const { key, supported } = resolveGroupedSuffixField(entry, preferred);
        if (!supported) {
            out[groupKey] = rawEntry;
            continue;
        }
        out[groupKey] = {
            ...entry,
            [key]: preferred,
        };
    }
    return out;
}
/** Group multi-level `@effort` custom models into Antigravity 2.34.0+ `groupedModels` families. */
function buildCustomGroupedModels(items) {
    const groups = new Map();
    for (const item of items) {
        const variant = parseThinkingVariantName(item.name);
        if (!variant)
            continue;
        const suffix = `-${variant.level}`;
        if (!item.slug.endsWith(suffix))
            continue;
        const groupKey = item.slug.slice(0, -suffix.length);
        if (!groupKey)
            continue;
        const displayName = item.displayName.replace(STRIP_THINKING_SUFFIX_RE, '').trim() || item.displayName;
        let group = groups.get(groupKey);
        if (!group) {
            group = { displayName, levels: new Set() };
            groups.set(groupKey, group);
        }
        else if (!group.displayName && displayName) {
            group.displayName = displayName;
        }
        group.levels.add(variant.level);
    }
    const result = {};
    for (const [groupKey, group] of groups) {
        if (group.levels.size < 2)
            continue;
        result[groupKey] = {
            displayName: group.displayName,
            supportedThinkingLevels: exports.THINKING_LEVEL_ORDER.filter((lvl) => group.levels.has(lvl)).map((lvl) => ({
                thinkingSuffix: lvl,
                thinkingDisplayName: THINKING_DISPLAY_NAMES[lvl],
            })),
            ...(group.levels.has(exports.DEFAULT_GROUPED_THINKING_SUFFIX)
                ? { defaultThinkingSuffix: exports.DEFAULT_GROUPED_THINKING_SUFFIX }
                : {}),
        };
    }
    return result;
}
const NATIVE_CATALOG_KEY_RE = /^(?:gemini|claude|gpt|tab_)/i;
const PLACEHOLDER_INDEX_RE = /^MODEL_PLACEHOLDER_M(\d+)$/;
const PREFERRED_ORCHESTRATOR_PLACEHOLDERS = [667, 537, 681];
const FALLBACK_ORCHESTRATOR_IDS = [
    'gemini-3-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
];
const ROLE_EFFORT_SUFFIX_RE = /-(?:none|low|medium|high|xhigh|max)$/i;
function isOrchestratorContainerId(id) {
    return (id === 'gemini-pro-coordinator' || id === 'gemini-pro-orchestrator' || id.startsWith('gemini-pro-orchestrator-'));
}
function collectUsedPlaceholderIndices(result, entries) {
    const used = new Set();
    for (const entry of entries) {
        const raw = entry.mapEntry.model;
        const match = typeof raw === 'string' ? PLACEHOLDER_INDEX_RE.exec(raw) : null;
        if (match)
            used.add(Number(match[1]));
    }
    for (const key of ['models', 'availableModels', 'available_models']) {
        const collection = result[key];
        if (!collection || typeof collection !== 'object' || Array.isArray(collection))
            continue;
        for (const item of Object.values(collection)) {
            if (!item || typeof item !== 'object')
                continue;
            const raw = item.model;
            const match = typeof raw === 'string' ? PLACEHOLDER_INDEX_RE.exec(raw) : null;
            if (match)
                used.add(Number(match[1]));
        }
    }
    return used;
}
function pickUnusedOrchestratorPlaceholder(used) {
    for (const idx of PREFERRED_ORCHESTRATOR_PLACEHOLDERS) {
        if (!used.has(idx))
            return `MODEL_PLACEHOLDER_M${idx}`;
    }
    for (let idx = 1650; idx >= 0; idx--) {
        if (!used.has(idx))
            return `MODEL_PLACEHOLDER_M${idx}`;
    }
    return undefined;
}
function insertIntoFirstAgentModelSort(result, modelId, customSlugs) {
    const sorts = Array.isArray(result.agentModelSorts) ? [...result.agentModelSorts] : [];
    for (let i = 0; i < sorts.length; i++) {
        const sort = sorts[i];
        if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups))
            continue;
        const groups = [...sort.groups];
        for (let g = 0; g < groups.length; g++) {
            const group = groups[g];
            if (!group || typeof group !== 'object' || !Array.isArray(group.modelIds))
                continue;
            const existing = group.modelIds;
            if (existing.includes(modelId))
                return;
            const customIdx = existing.findIndex((id) => customSlugs.has(id) || id.startsWith('custom-'));
            const nextIds = [...existing];
            nextIds.splice(customIdx >= 0 ? customIdx : nextIds.length, 0, modelId);
            groups[g] = { ...group, modelIds: nextIds };
            sorts[i] = { ...sort, groups };
            result.agentModelSorts = sorts;
            return;
        }
    }
    result.agentModelSorts = [...sorts, { displayName: 'Recommended', groups: [{ modelIds: [modelId] }] }];
}
function ensureOrchestratorContainer(result, entries) {
    const customSlugs = new Set(entries.map((entry) => entry.slug));
    let mapKey;
    let hasRealNative = false;
    for (const key of ['models', 'availableModels', 'available_models']) {
        const collection = result[key];
        if (!collection || typeof collection !== 'object' || Array.isArray(collection))
            continue;
        if (!mapKey)
            mapKey = key;
        for (const id of Object.keys(collection)) {
            if (!customSlugs.has(id) && NATIVE_CATALOG_KEY_RE.test(id)) {
                hasRealNative = true;
                break;
            }
        }
    }
    if (!hasRealNative || !mapKey)
        return;
    const modelMap = result[mapKey];
    const enabledContainers = Object.entries(modelMap).filter(([id, val]) => {
        if (!isOrchestratorContainerId(id))
            return false;
        return !val || typeof val !== 'object' || val.disabled !== true;
    });
    const sortIds = new Set();
    if (Array.isArray(result.agentModelSorts)) {
        for (const sort of result.agentModelSorts) {
            if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups))
                continue;
            for (const group of sort.groups) {
                if (!group || typeof group !== 'object' || !Array.isArray(group.modelIds))
                    continue;
                for (const id of group.modelIds) {
                    if (typeof id === 'string')
                        sortIds.add(id);
                }
            }
        }
    }
    if (enabledContainers.some(([id]) => sortIds.has(id)))
        return;
    if (enabledContainers.length > 0) {
        insertIntoFirstAgentModelSort(result, enabledContainers[0][0], customSlugs);
        return;
    }
    const placeholder = pickUnusedOrchestratorPlaceholder(collectUsedPlaceholderIndices(result, entries));
    if (!placeholder)
        return;
    const containerId = Object.prototype.hasOwnProperty.call(modelMap, 'gemini-pro-orchestrator')
        ? 'gemini-pro-orchestrator-local'
        : 'gemini-pro-orchestrator';
    result[mapKey] = {
        ...modelMap,
        [containerId]: {
            displayName: 'Orchestrator',
            supportsImages: true,
            supportsThinking: true,
            recommended: true,
            maxTokens: 1048576,
            maxOutputTokens: 262144,
            model: placeholder,
            apiProvider: 'API_PROVIDER_GOOGLE_GEMINI',
            modelProvider: 'MODEL_PROVIDER_GOOGLE',
            supportsVideo: true,
            tagTitle: 'New',
            tagDescription: 'Uses separate models for planning (Orchestrator) and execution (Executor).',
            thinkingLevel: 3,
        },
    };
    insertIntoFirstAgentModelSort(result, containerId, customSlugs);
}
/**
 * Extract enabled, non-container base model IDs listed in a merged catalog's
 * `agentModelSorts` (or `models` map) for role-intersection fallback on limited tiers.
 */
function extractEnabledCatalogRoleCandidates(catalog) {
    const nativeIds = [];
    const customIds = [];
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog))
        return { nativeIds, customIds };
    const root = catalog;
    let modelMap;
    for (const key of ['models', 'availableModels', 'available_models']) {
        const val = root[key];
        if (val && typeof val === 'object' && !Array.isArray(val)) {
            modelMap = val;
            break;
        }
    }
    if (!modelMap)
        return { nativeIds, customIds };
    const orderedIds = [];
    if (Array.isArray(root.agentModelSorts)) {
        for (const sort of root.agentModelSorts) {
            if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups))
                continue;
            for (const group of sort.groups) {
                if (!group || typeof group !== 'object' || !Array.isArray(group.modelIds))
                    continue;
                for (const id of group.modelIds) {
                    if (typeof id === 'string')
                        orderedIds.push(id);
                }
            }
        }
    }
    const sourceIds = orderedIds.length > 0 ? orderedIds : Object.keys(modelMap);
    const seenNative = new Set();
    const seenCustom = new Set();
    for (const id of sourceIds) {
        if (isOrchestratorContainerId(id))
            continue;
        const entry = modelMap[id];
        if (!entry || typeof entry !== 'object')
            continue;
        if (entry.disabled === true)
            continue;
        const baseId = id.replace(ROLE_EFFORT_SUFFIX_RE, '');
        if (!baseId)
            continue;
        if (baseId.startsWith('custom-')) {
            if (!seenCustom.has(baseId)) {
                seenCustom.add(baseId);
                customIds.push(baseId);
            }
        }
        else if (!seenNative.has(baseId)) {
            seenNative.add(baseId);
            nativeIds.push(baseId);
        }
    }
    return { nativeIds, customIds };
}
/**
 * Ensure `orchestrators` and `executors` each have at least one enabled candidate
 * in `candidates` so restricted free accounts never collapse the entire UI.
 */
function ensureNonEmptyCatalogRoleIntersection(roles, candidates) {
    if (!candidates)
        return roles;
    const available = [...candidates.nativeIds, ...candidates.customIds];
    if (available.length === 0)
        return roles;
    const availableSet = new Set(available);
    const pickFallback = () => FALLBACK_ORCHESTRATOR_IDS.find((id) => availableSet.has(id)) || available[0];
    let orchestrators = roles.orchestrators;
    if (!orchestrators.some((id) => availableSet.has(id))) {
        const fb = pickFallback();
        if (fb)
            orchestrators = [...orchestrators, fb];
    }
    let executors = roles.executors;
    if (!executors.some((id) => availableSet.has(id))) {
        const fb = pickFallback();
        if (fb)
            executors = [...executors, fb];
    }
    return { orchestrators, executors };
}
/** Preserve native metadata while advertising only configured custom models in every response shape. */
function mergeCloudCodeCatalog(upstream, entries, groupedModels, options) {
    const result = upstream && typeof upstream === 'object' && !Array.isArray(upstream)
        ? { ...upstream }
        : {};
    let merged = false;
    for (const key of ['models', 'availableModels', 'available_models']) {
        const value = result[key];
        if (Array.isArray(value)) {
            const customNames = new Set(entries.map((entry) => entry.listEntry.name));
            result[key] = [
                ...entries.map((entry) => ({ ...entry.listEntry })),
                ...value.filter((item) => !customNames.has(item?.name)),
            ];
            merged = true;
        }
        else if (value && typeof value === 'object') {
            result[key] = {
                ...value,
                ...Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }])),
            };
            merged = true;
        }
    }
    if (!merged)
        result.models = Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }]));
    const existingGrouped = result.groupedModels && typeof result.groupedModels === 'object' && !Array.isArray(result.groupedModels)
        ? result.groupedModels
        : undefined;
    const customGrouped = entries.length > 0 && groupedModels && Object.keys(groupedModels).length > 0 ? groupedModels : undefined;
    if (existingGrouped || customGrouped) {
        result.groupedModels = applyDefaultThinkingSuffix({
            ...(customGrouped || {}),
            ...(existingGrouped || {}),
        });
    }
    if (entries.length > 0) {
        const ids = [...new Set(entries.map((entry) => entry.slug))];
        const sorts = Array.isArray(result.agentModelSorts) ? result.agentModelSorts : [];
        let attached = false;
        result.agentModelSorts = sorts.map((sort) => {
            if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups))
                return sort;
            return {
                ...sort,
                groups: sort.groups.map((group) => {
                    if (!group || typeof group !== 'object')
                        return group;
                    const original = group;
                    if (!Array.isArray(original.modelIds))
                        return group;
                    attached = true;
                    return { ...original, modelIds: [...new Set([...original.modelIds, ...ids])] };
                }),
            };
        });
        if (!attached)
            result.agentModelSorts.push({ displayName: 'Custom models', groups: [{ modelIds: ids }] });
    }
    if (options?.ensureOrchestratorContainer) {
        ensureOrchestratorContainer(result, entries);
    }
    return result;
}
//# sourceMappingURL=modelCatalog.js.map