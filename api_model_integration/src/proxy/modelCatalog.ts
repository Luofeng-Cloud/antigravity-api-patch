import { createHash } from 'node:crypto';

export interface CatalogIdentity {
  name: string;
  externalModelName?: string;
  displayName?: string;
}

export const THINKING_LEVEL_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevelSuffix = (typeof THINKING_LEVEL_ORDER)[number];

const THINKING_DISPLAY_NAMES: Record<ThinkingLevelSuffix, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
};

const THINKING_VARIANT_NAME_RE = /^(.+)@(low|medium|high|xhigh|max)$/i;
const STRIP_THINKING_SUFFIX_RE = /\s*\((?:low|medium|high|xhigh|extra(?:\s+high)?|max)(?:\s+thinking)?\)\s*$/i;

export interface ParsedThinkingVariantName {
  baseName: string;
  level: ThinkingLevelSuffix;
}

export function parseThinkingVariantName(name: string): ParsedThinkingVariantName | undefined {
  const match = THINKING_VARIANT_NAME_RE.exec(name);
  if (!match) return undefined;
  return {
    baseName: match[1],
    level: match[2].toLowerCase() as ThinkingLevelSuffix,
  };
}

const slugPart = (value: string) =>
  value
    .replace(/^models\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
export function legacyModelSlug(model: CatalogIdentity): string {
  return 'custom-' + slugPart(model.externalModelName || model.name);
}
export function legacyLocalModelSlug(model: CatalogIdentity): string {
  return `custom-${slugPart(model.name)}-${createHash('sha256').update(model.name).digest('hex').slice(0, 12)}`;
}
/** An always-available routing alias tied to the saved model; thinking variants share `<groupKey>-<level>`. */
export function localModelSlug(model: CatalogIdentity): string {
  const variant = parseThinkingVariantName(model.name);
  if (variant) {
    const groupKey = `custom-${slugPart(variant.baseName)}-${createHash('sha256').update(variant.baseName).digest('hex').slice(0, 12)}`;
    return `${groupKey}-${variant.level}`;
  }
  return legacyLocalModelSlug(model);
}
export function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string {
  const variant = parseThinkingVariantName(model.name);
  if (
    variant &&
    models.filter((item) => parseThinkingVariantName(item.name)?.baseName === variant.baseName).length >= 2
  ) {
    return localModelSlug(model);
  }
  const legacy = legacyModelSlug(model);
  return models.filter((item) => legacyModelSlug(item) === legacy).length === 1 &&
    !models.some(
      (item) => item.name !== model.name && (localModelSlug(item) === legacy || legacyLocalModelSlug(item) === legacy),
    )
    ? legacy
    : localModelSlug(model);
}
export function matchesModelSlug(model: CatalogIdentity, value: string, models: CatalogIdentity[]): boolean {
  const id = value.replace(/^models\//, '');
  return id === localModelSlug(model) || id === legacyLocalModelSlug(model) || id === catalogModelSlug(model, models);
}

/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export function catalogDisplayNames(models: CatalogIdentity[], upstream: unknown = {}): Map<string, string> {
  const used = new Set<string>();
  if (upstream && typeof upstream === 'object') {
    for (const key of ['models', 'availableModels', 'available_models']) {
      const collection = (upstream as Record<string, unknown>)[key];
      if (!collection || typeof collection !== 'object') continue;
      for (const entry of Object.values(collection)) {
        if (typeof entry?.displayName === 'string') used.add(entry.displayName);
      }
    }
  }
  const counts = new Map<string, number>();
  for (const model of models) {
    const label = model.displayName || model.name;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const model of [...models].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const base = model.displayName || model.name;
    let label = base;
    if (counts.get(base)! > 1 || used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')})`;
    let suffix = 2;
    while (used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')} #${suffix++})`;
    used.add(label);
    labels.set(model.name, label);
  }
  return labels;
}

export interface CatalogEntry {
  slug: string;
  mapEntry: Record<string, unknown>;
  listEntry: Record<string, unknown>;
}

export type NativeModelRole = 'orchestrator' | 'executor';

export interface OrchestratorRoleIds {
  orchestrators: string[];
  executors: string[];
}

/**
 * Built-in native Orchestrator/Executor role defaults embedded in Antigravity 2.40.0–2.41.1
 * (`language_server` default Mendel table). Used as the base when upstream
 * `/v1internal:listExperiments` omits an explicit `orchestrator-model-roles` override.
 */
export const DEFAULT_NATIVE_ORCHESTRATOR_ROLES: OrchestratorRoleIds = {
  orchestrators: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'claude-opus-5-5'],
  executors: ['gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5'],
};

/**
 * Additional built-in Antigravity models not included in upstream's default
 * `orchestrator-model-roles` table for each role, appended without reordering
 * existing upstream entries or changing default first choices (`gemini-4-neon` /
 * `gemini-4-hydrogen`).
 */
export const EXTRA_NATIVE_ORCHESTRATOR_ROLES: OrchestratorRoleIds = {
  orchestrators: ['gemini-4-hydrogen', 'claude-sonnet-5-5'],
  executors: ['gemini-4-carbon', 'claude-opus-5-5'],
};

/** Combine extra built-in native role IDs with opted-in custom role IDs (deduplicated). */
export function withBuiltInOrchestratorRoles(customRoles: OrchestratorRoleIds): OrchestratorRoleIds {
  const merge = (extra: string[], custom: string[]) => [...new Set([...extra, ...custom].filter(Boolean))];
  return {
    orchestrators: merge(EXTRA_NATIVE_ORCHESTRATOR_ROLES.orchestrators, customRoles.orchestrators),
    executors: merge(EXTRA_NATIVE_ORCHESTRATOR_ROLES.executors, customRoles.executors),
  };
}

export interface OptedInRoleModelLike {
  name: string;
  enabled?: boolean;
  nativeRoles?: NativeModelRole[];
}

export interface RoleIdentityLike {
  placeholderId?: string;
  catalogId?: string;
}

/**
 * Collect unique base catalog IDs for enabled custom models that opted into native
 * Orchestrator/Executor pickers. Thinking-level variants collapse to their shared base ID
 * because the Hub strips `-(low|medium|high|xhigh|max)` before matching this flag.
 */
export function collectOptedInOrchestratorRoleIds(
  models: OptedInRoleModelLike[],
  identities: Map<string, RoleIdentityLike>,
): OrchestratorRoleIds {
  const orchestrators: string[] = [];
  const executors: string[] = [];
  const seenOrchestrators = new Set<string>();
  const seenExecutors = new Set<string>();
  for (const model of models) {
    if (model.enabled === false) continue;
    const roles = model.nativeRoles;
    if (!Array.isArray(roles) || roles.length === 0) continue;
    const identity = identities.get(model.name);
    if (!identity?.placeholderId || !identity.catalogId) continue;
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
export function mergeOrchestratorModelRoles(
  upstream: unknown,
  roles: OrchestratorRoleIds,
): { changed: boolean; payload: unknown } {
  if (!roles.orchestrators.length && !roles.executors.length) return { changed: false, payload: upstream };
  if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
    return { changed: false, payload: upstream };
  }
  const root = upstream as Record<string, unknown>;
  if (!Array.isArray(root.flags)) return { changed: false, payload: upstream };

  const pinAiCodeMendelOff = (flags: unknown[]): { nextFlags: unknown[]; pinned: boolean } => {
    let pinned = false;
    const nextFlags = flags.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
      const flagObj = entry as Record<string, unknown>;
      if (flagObj.name !== 'use-aicode-mendel') return entry;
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

  const appendUnique = (existing: unknown[], additions: string[]) => {
    const seen = new Set(existing);
    const next = [...existing];
    let added = false;
    for (const id of additions) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      next.push(id);
      added = true;
    }
    return { next, added };
  };

  const flagIndex = root.flags.findIndex(
    (entry) =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      (entry as Record<string, unknown>).name === 'orchestrator-model-roles',
  );
  if (flagIndex < 0) {
    const orchestrators = appendUnique(DEFAULT_NATIVE_ORCHESTRATOR_ROLES.orchestrators, roles.orchestrators);
    const executors = appendUnique(DEFAULT_NATIVE_ORCHESTRATOR_ROLES.executors, roles.executors);
    const { nextFlags, pinned } = pinAiCodeMendelOff(root.flags);
    if (!orchestrators.added && !executors.added) {
      return pinned ? { changed: true, payload: { ...root, flags: nextFlags } } : { changed: false, payload: upstream };
    }
    const usesSnakeCase = root.flags.some(
      (entry) =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        ('string_value' in (entry as Record<string, unknown>) ||
          'bool_value' in (entry as Record<string, unknown>) ||
          'int_value' in (entry as Record<string, unknown>) ||
          'float_value' in (entry as Record<string, unknown>)),
    );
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

  const flag = root.flags[flagIndex] as Record<string, unknown>;
  const valueKey =
    typeof flag.stringValue === 'string'
      ? 'stringValue'
      : typeof flag.string_value === 'string'
        ? 'string_value'
        : null;
  if (!valueKey) return { changed: false, payload: upstream };

  let decoded: unknown;
  try {
    decoded = JSON.parse(flag[valueKey] as string);
  } catch {
    return { changed: false, payload: upstream };
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return { changed: false, payload: upstream };
  }
  const roleMap = decoded as Record<string, unknown>;
  if (!Array.isArray(roleMap.orchestrators) || !Array.isArray(roleMap.executors)) {
    return { changed: false, payload: upstream };
  }

  const orchestrators = appendUnique(roleMap.orchestrators, roles.orchestrators);
  const executors = appendUnique(roleMap.executors, roles.executors);
  const { nextFlags, pinned } = pinAiCodeMendelOff(root.flags);
  if (!orchestrators.added && !executors.added && !pinned) return { changed: false, payload: upstream };

  const updatedFlag =
    orchestrators.added || executors.added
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

export interface SupportedThinkingLevelEntry {
  thinkingSuffix: ThinkingLevelSuffix;
  thinkingDisplayName: string;
}

export interface GroupedModelEntry {
  displayName: string;
  supportedThinkingLevels: SupportedThinkingLevelEntry[];
}

export interface GroupedModelSourceItem {
  name: string;
  slug: string;
  displayName: string;
}

/** Group multi-level `@effort` custom models into Antigravity 2.34.0+ `groupedModels` families. */
export function buildCustomGroupedModels(items: GroupedModelSourceItem[]): Record<string, GroupedModelEntry> {
  const groups = new Map<string, { displayName: string; levels: Set<ThinkingLevelSuffix> }>();
  for (const item of items) {
    const variant = parseThinkingVariantName(item.name);
    if (!variant) continue;
    const suffix = `-${variant.level}`;
    if (!item.slug.endsWith(suffix)) continue;
    const groupKey = item.slug.slice(0, -suffix.length);
    if (!groupKey) continue;
    const displayName = item.displayName.replace(STRIP_THINKING_SUFFIX_RE, '').trim() || item.displayName;
    let group = groups.get(groupKey);
    if (!group) {
      group = { displayName, levels: new Set<ThinkingLevelSuffix>() };
      groups.set(groupKey, group);
    } else if (!group.displayName && displayName) {
      group.displayName = displayName;
    }
    group.levels.add(variant.level);
  }
  const result: Record<string, GroupedModelEntry> = {};
  for (const [groupKey, group] of groups) {
    if (group.levels.size < 2) continue;
    result[groupKey] = {
      displayName: group.displayName,
      supportedThinkingLevels: THINKING_LEVEL_ORDER.filter((lvl) => group.levels.has(lvl)).map((lvl) => ({
        thinkingSuffix: lvl,
        thinkingDisplayName: THINKING_DISPLAY_NAMES[lvl],
      })),
    };
  }
  return result;
}

/** Preserve native metadata while advertising only configured custom models in every response shape. */
export function mergeCloudCodeCatalog(
  upstream: unknown,
  entries: CatalogEntry[],
  groupedModels?: Record<string, GroupedModelEntry>,
): Record<string, unknown> {
  const result: Record<string, unknown> =
    upstream && typeof upstream === 'object' && !Array.isArray(upstream)
      ? { ...(upstream as Record<string, unknown>) }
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
    } else if (value && typeof value === 'object') {
      result[key] = {
        ...(value as Record<string, unknown>),
        ...Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }])),
      };
      merged = true;
    }
  }
  if (!merged) result.models = Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }]));
  if (!entries.length) return result;

  if (groupedModels && Object.keys(groupedModels).length > 0) {
    const existingGrouped =
      result.groupedModels && typeof result.groupedModels === 'object' && !Array.isArray(result.groupedModels)
        ? (result.groupedModels as Record<string, unknown>)
        : undefined;
    result.groupedModels = {
      ...groupedModels,
      ...(existingGrouped || {}),
    };
  }

  const ids = [...new Set(entries.map((entry) => entry.slug))];
  const sorts = Array.isArray(result.agentModelSorts) ? result.agentModelSorts : [];
  let attached = false;
  result.agentModelSorts = sorts.map((sort) => {
    if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups)) return sort;
    return {
      ...sort,
      groups: sort.groups.map((group: unknown) => {
        if (!group || typeof group !== 'object') return group;
        const original = group as Record<string, unknown>;
        if (!Array.isArray(original.modelIds)) return group;
        attached = true;
        return { ...original, modelIds: [...new Set([...original.modelIds, ...ids])] };
      }),
    };
  });
  if (!attached)
    (result.agentModelSorts as unknown[]).push({ displayName: 'Custom models', groups: [{ modelIds: ids }] });
  return result;
}
