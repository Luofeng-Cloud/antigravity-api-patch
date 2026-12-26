import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const runtimeSource = readFileSync(resolve('theme-patch/core/runtime.js'), 'utf8');
const themeCssSource = readFileSync(resolve('theme-patch/core/theme.css'), 'utf8');
const manifestJson = JSON.parse(readFileSync(resolve('theme-patch/core/manifest.json'), 'utf8')) as {
  files: Record<string, { sha256: string; bytes: number }>;
};

interface ExecutorOption {
  label: string;
  value: number | string;
  modelId?: string;
  disabled?: boolean;
  iconDetails?: { uri?: string; darkUri?: string };
}

interface PatchCtx {
  syncExecutorMenuRows: (root?: Document | Element) => void;
  _executorMenu: {
    formatExecutorOptionLabel: (
      opt: ExecutorOption,
      groupedModels?: Record<string, unknown>,
      hideThinkingEffort?: boolean,
    ) => string;
    resolveDefaultExecutorOption: (
      executors: ExecutorOption[],
      executorRoles?: string[] | null,
    ) => ExecutorOption | null;
    resolveActiveExecutorOption: (
      executors: ExecutorOption[],
      execPref: unknown,
      executorRoles?: string[] | null,
    ) => ExecutorOption | null;
    groupExecutorCandidates: (
      executors: ExecutorOption[],
      groupedModels?: Record<string, unknown>,
      hideThinkingEffort?: boolean,
    ) => Array<{
      kind: 'family' | 'model';
      groupKey?: string;
      base?: string;
      efforts?: string[];
      label?: string;
      option?: ExecutorOption;
    }>;
    openExecutorSubmenu: (orchRow: Element, execRow: Element) => void;
    closeAllExecutorSubmenus: () => void;
  };
}

const openDoms: JSDOM[] = [];

afterEach(() => {
  for (const dom of openDoms.splice(0)) {
    const win = dom.window as unknown as { __ag_cleanup_fns?: Array<() => void> };
    if (Array.isArray(win.__ag_cleanup_fns)) {
      for (const fn of win.__ag_cleanup_fns.splice(0)) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
    }
    dom.window.close();
  }
});

function bootRuntime(html = '<div id="root"></div>') {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${html}</body></html>`, {
    url: 'http://127.0.0.1:54321/c/test-convo',
    runScripts: 'outside-only',
  });
  openDoms.push(dom);
  const bootPayload = {
    version: 'test-exec-menu',
    enabled: true,
    cssText: '',
    customCss: '',
    themeVars: {},
    modules: {
      metrics: false,
      composerFocusBorder: false,
      deadlockHealer: false,
      zoomShortcuts: false,
      customCss: false,
      customJs: false,
    },
  };
  const executable = runtimeSource.replace('__AG_BOOT_PAYLOAD__', JSON.stringify(bootPayload));
  runInContext(executable, dom.getInternalVMContext());
  const ctx = (dom.window as unknown as { __AG_PATCH_CTX__: PatchCtx }).__AG_PATCH_CTX__;
  return { dom, ctx };
}

function buildMenuDom(
  dom: JSDOM,
  opts: {
    plannerText?: string;
    executors: ExecutorOption[];
    planners?: ExecutorOption[];
    defaultPlanner?: ExecutorOption;
    plannerPref?: number | string;
    execPref?: number | string;
    groupedModels?: Record<string, unknown>;
    hideThinkingEffort?: boolean;
    executorRoles?: string[];
    fiberDepth?: number;
  },
) {
  const { document } = dom.window;
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  const list = document.createElement('div');
  list.className = 'flex flex-col gap-px';

  const siblingRow = document.createElement('div');
  siblingRow.setAttribute('role', 'menuitem');
  siblingRow.textContent = 'Claude Opus 5.5 Medium';

  const orchRow = document.createElement('div');
  orchRow.setAttribute('role', 'menuitem');
  orchRow.setAttribute('data-testid', 'model-selector-orchestrator');
  orchRow.setAttribute('data-model-label', 'Orchestrator');

  const orchInner = document.createElement('span');
  const spacer = document.createElement('span');
  spacer.setAttribute('data-icon', '');
  orchInner.appendChild(spacer);
  const orchLabel = document.createElement('span');
  orchLabel.textContent = 'Orchestrator';
  orchInner.appendChild(orchLabel);
  const plannerSpan = document.createElement('span');
  plannerSpan.setAttribute('data-testid', 'model-selector-orchestrator-model');
  plannerSpan.textContent = opts.plannerText ?? 'Gemini 4 Neon High';
  orchInner.appendChild(plannerSpan);
  orchRow.appendChild(orchInner);

  list.appendChild(orchRow);
  list.appendChild(siblingRow);
  menu.appendChild(list);
  document.body.appendChild(menu);

  let currentPlannerPref = opts.plannerPref ?? 1001;
  let currentExecPref = opts.execPref ?? 0;
  const setPrefValue = vi.fn(async (key: string, val: number | string) => {
    if (key === 'orchestratorExecutorModel') currentExecPref = val;
    if (key === 'orchestratorModel') currentPlannerPref = val;
  });
  const setPrefValues = vi.fn(async (values: Record<string, number | string>) => {
    if ('orchestratorExecutorModel' in values) currentExecPref = values.orchestratorExecutorModel;
    if ('orchestratorModel' in values) currentPlannerPref = values.orchestratorModel;
  });
  const setIsOpen = vi.fn();

  const settingsStore = {
    getState: () => ({
      getPrefValue: (key: string) =>
        key === 'orchestratorExecutorModel' ? currentExecPref : key === 'orchestratorModel' ? currentPlannerPref : 0,
      setPrefValue,
      setPrefValues,
    }),
  };

  const modelSelectorCtx = {
    modelOptions: opts.executors,
    orchestratorExecutors: opts.executors,
    orchestratorPlanners: opts.planners ?? [
      { label: 'Gemini 4 Neon High', value: 1001, modelId: 'gemini-4-neon-high' },
    ],
    orchestratorDefaultPlanner: opts.defaultPlanner ?? {
      label: 'Gemini 4 Neon High',
      value: 1001,
      modelId: 'gemini-4-neon-high',
    },
    hideThinkingEffort: !!opts.hideThinkingEffort,
    setIsOpen,
    userStatus: {
      cascadeModelConfigData: {
        groupedModels: opts.groupedModels ?? {},
      },
    },
  };

  // Simulate deep Portal Fiber chain (e.g. 80 hops) to guarantee traversal reaches both contexts
  const settingsProviderFiber = { memoizedProps: { value: settingsStore }, return: null };
  let cur: Record<string, unknown> = settingsProviderFiber;
  const depth = opts.fiberDepth ?? 80;
  for (let i = 0; i < depth; i++) {
    cur = { return: cur };
  }
  const modelProviderFiber = {
    memoizedProps: { value: modelSelectorCtx },
    memoizedState: opts.executorRoles
      ? { memoizedState: [{ orchestrators: ['gemini-4-neon'], executors: opts.executorRoles }], next: null }
      : null,
    return: cur,
  };
  const rowFiber = { return: modelProviderFiber };
  (orchRow as unknown as Record<string, unknown>).__reactFiber$test = rowFiber;

  return { menu, list, orchRow, siblingRow, plannerSpan, setPrefValue, setPrefValues, setIsOpen };
}

const SAMPLE_EXECUTORS: ExecutorOption[] = [
  {
    label: 'Gemini 4 Hydrogen Medium',
    value: 10,
    modelId: 'gemini-4-hydrogen-medium',
    iconDetails: { uri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
  },
  {
    label: 'Gemini 4 Hydrogen High',
    value: 11,
    modelId: 'gemini-4-hydrogen-high',
    iconDetails: { uri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
  },
  {
    label: 'mimo-v2.6-pro Low (MiMo)',
    value: 91,
    modelId: 'custom-mimo-v2-6-pro-low',
  },
  {
    label: 'mimo-v2.6-pro High (MiMo)',
    value: 93,
    modelId: 'custom-mimo-v2-6-pro-high',
  },
  {
    label: 'Fast Standalone (Custom)',
    value: 99,
    modelId: 'custom-fast-standalone',
  },
];

const SAMPLE_GROUPED_MODELS = {
  'gemini-4-hydrogen': {
    displayName: 'Gemini 4 Hydrogen',
    supportedThinkingLevels: [
      { thinkingSuffix: 'medium', thinkingDisplayName: 'Medium' },
      { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
    ],
  },
  'custom-mimo-v2-6-pro': {
    displayName: 'mimo-v2.6-pro (MiMo)',
    supportedThinkingLevels: [
      { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
      { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
    ],
  },
};

describe('Model selector standalone Executor row and interactive submenus', () => {
  it('groups multi-effort executor models into families and preserves standalone models', () => {
    const { ctx } = bootRuntime();
    const grouped = ctx._executorMenu.groupExecutorCandidates(SAMPLE_EXECUTORS, SAMPLE_GROUPED_MODELS, false);
    expect(grouped).toHaveLength(3);
    expect(grouped[0]).toMatchObject({ kind: 'family', groupKey: 'gemini-4-hydrogen', base: 'Gemini 4 Hydrogen' });
    expect(grouped[0].efforts).toEqual(['medium', 'high']);
    expect(grouped[1]).toMatchObject({
      kind: 'family',
      groupKey: 'custom-mimo-v2-6-pro',
      base: 'mimo-v2.6-pro (MiMo)',
    });
    expect(grouped[1].efforts).toEqual(['low', 'high']);
    expect(grouped[2]).toMatchObject({ kind: 'model', label: 'Fast Standalone (Custom)' });

    const flattened = ctx._executorMenu.groupExecutorCandidates(SAMPLE_EXECUTORS, SAMPLE_GROUPED_MODELS, true);
    expect(flattened.every((r) => r.kind === 'model')).toBe(true);
    expect(flattened.map((r) => r.label)).toEqual([
      'Gemini 4 Hydrogen',
      'mimo-v2.6-pro (MiMo)',
      'Fast Standalone (Custom)',
    ]);
  });

  it('inserts Executor row right below Orchestrator without altering Orchestrator row, and traverses deep fibers', () => {
    const { dom, ctx } = bootRuntime();
    const { orchRow, plannerSpan } = buildMenuDom(dom, {
      executors: SAMPLE_EXECUTORS,
      groupedModels: SAMPLE_GROUPED_MODELS,
      execPref: 0,
      fiberDepth: 110,
    });

    ctx.syncExecutorMenuRows(dom.window.document);

    expect(plannerSpan.textContent).toBe('Gemini 4 Neon High');
    const execRow = orchRow.nextElementSibling as HTMLElement | null;
    expect(execRow).not.toBeNull();
    expect(execRow?.getAttribute('data-ag-executor-row')).toBe('1');
    expect(execRow?.getAttribute('data-testid')).toBe('model-selector-executor');
    expect(execRow?.querySelector('[data-ag-executor-model="1"]')?.textContent).toBe('Gemini 4 Hydrogen High');
    expect(execRow?.hasAttribute('title')).toBe(false);

    // Hot-reload safety: any stale native title tooltip attribute is stripped on resync
    execRow?.setAttribute('title', 'Executor: stale tooltip');
    ctx.syncExecutorMenuRows(dom.window.document);
    expect(execRow?.hasAttribute('title')).toBe(false);
  });

  it('opens 2nd-level model menu and 3rd-level thinking effort flyout, and commits selection via setPrefValue', () => {
    const { dom, ctx } = bootRuntime();
    const { setPrefValue, setIsOpen } = buildMenuDom(dom, {
      executors: SAMPLE_EXECUTORS,
      groupedModels: SAMPLE_GROUPED_MODELS,
      execPref: 11,
    });

    ctx.syncExecutorMenuRows(dom.window.document);
    const execRow = dom.window.document.querySelector('[data-ag-executor-row="1"]') as HTMLElement;
    expect(execRow).not.toBeNull();

    // Hover Executor row to open 2nd-level submenu
    execRow.dispatchEvent(new dom.window.MouseEvent('mouseenter', { bubbles: true }));
    const submenu = dom.window.document.querySelector('[data-ag-executor-submenu="1"]') as HTMLElement;
    expect(submenu).not.toBeNull();

    // Current selected family has data-selected="true"
    const hydrogenRow = submenu.querySelector('[data-ag-executor-family="gemini-4-hydrogen"]') as HTMLElement;
    expect(hydrogenRow?.getAttribute('data-selected')).toBe('true');

    // Hover mimo family row to open 3rd-level effort flyout
    const mimoRow = submenu.querySelector('[data-ag-executor-family="custom-mimo-v2-6-pro"]') as HTMLElement;
    expect(mimoRow).not.toBeNull();
    mimoRow.dispatchEvent(new dom.window.MouseEvent('mouseenter', { bubbles: true }));

    const effortMenu = dom.window.document.querySelector('[data-ag-executor-effort-menu="1"]') as HTMLElement;
    expect(effortMenu).not.toBeNull();
    const lowEffortBtn = effortMenu.querySelector('[data-ag-executor-effort="low"]') as HTMLElement;
    expect(lowEffortBtn).not.toBeNull();

    // Click Low effort -> writes orchestratorExecutorModel = 91, updates label, closes menus
    lowEffortBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    expect(setPrefValue).toHaveBeenCalledWith('orchestratorExecutorModel', 91);
    expect(execRow.querySelector('[data-ag-executor-model="1"]')?.textContent).toBe('mimo-v2.6-pro (MiMo) Low');
    expect(execRow.hasAttribute('title')).toBe(false);
    expect(setIsOpen).toHaveBeenCalledWith(false);
    expect(dom.window.document.querySelector('[data-ag-executor-submenu="1"]')).toBeNull();
    expect(dom.window.document.querySelector('[data-ag-executor-effort-menu="1"]')).toBeNull();
  });

  it('switches cleanly from server-default mode using setPrefValues with default planner + chosen executor', () => {
    const { dom, ctx } = bootRuntime();
    const { setPrefValues } = buildMenuDom(dom, {
      plannerText: 'Default (Gemini Pro)',
      executors: SAMPLE_EXECUTORS,
      groupedModels: SAMPLE_GROUPED_MODELS,
      plannerPref: 0,
      execPref: 0,
    });

    ctx.syncExecutorMenuRows(dom.window.document);
    const execRow = dom.window.document.querySelector('[data-ag-executor-row="1"]') as HTMLElement;
    execRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

    const submenu = dom.window.document.querySelector('[data-ag-executor-submenu="1"]') as HTMLElement;
    const standalone = submenu.querySelector('[data-ag-executor-option="99"]') as HTMLElement;
    expect(standalone).not.toBeNull();
    standalone.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

    expect(setPrefValues).toHaveBeenCalledWith({
      orchestratorModel: 1001,
      orchestratorExecutorModel: 99,
    });
  });

  it('guards submenu mousedown from Base UI outside-dismiss, closes on sibling hover, and cleans up completely', () => {
    const { dom, ctx } = bootRuntime();
    const { siblingRow } = buildMenuDom(dom, {
      executors: SAMPLE_EXECUTORS,
      groupedModels: SAMPLE_GROUPED_MODELS,
      execPref: 11,
    });

    ctx.syncExecutorMenuRows(dom.window.document);
    const execRow = dom.window.document.querySelector('[data-ag-executor-row="1"]') as HTMLElement;
    execRow.dispatchEvent(new dom.window.MouseEvent('mouseenter', { bubbles: true }));
    const submenu = dom.window.document.querySelector('[data-ag-executor-submenu="1"]') as HTMLElement;
    expect(submenu).not.toBeNull();

    // Outside-dismiss listener registered on document AFTER runtime boot must NOT fire for submenu mousedown
    const outsideDismissSpy = vi.fn();
    dom.window.document.addEventListener('mousedown', outsideDismissSpy, true);
    submenu.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
    expect(outsideDismissSpy).not.toHaveBeenCalled();

    // Hovering a sibling menu row closes the Executor submenu immediately
    siblingRow.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true }));
    expect(dom.window.document.querySelector('[data-ag-executor-submenu="1"]')).toBeNull();

    // Teardown removes injected rows and submenus with zero residue
    execRow.dispatchEvent(new dom.window.MouseEvent('mouseenter', { bubbles: true }));
    expect(dom.window.document.querySelector('[data-ag-executor-submenu="1"]')).not.toBeNull();
    const win = dom.window as unknown as { __ag_cleanup_fns: Array<() => void> };
    for (const fn of win.__ag_cleanup_fns.splice(0)) fn();

    expect(dom.window.document.querySelector('[data-ag-executor-row="1"]')).toBeNull();
    expect(dom.window.document.querySelector('[data-ag-executor-submenu="1"]')).toBeNull();
  });

  it('prioritizes gemini-helium over gemini-4-hydrogen when executorRoles is omitted (2.43.1)', () => {
    const { ctx } = bootRuntime();
    const chosen = ctx._executorMenu.resolveDefaultExecutorOption([
      { label: 'Gemini 4 Hydrogen High', value: 11, modelId: 'gemini-4-hydrogen-high' },
      { label: 'Gemini Helium High', value: 12, modelId: 'gemini-helium-high' },
    ]);
    expect(chosen?.modelId).toBe('gemini-helium-high');
  });

  it('keeps theme.css rules and manifest.json integrity aligned', () => {
    expect(themeCssSource).toContain('.ag-executor-row[data-ag-open="1"]');
    expect(themeCssSource).toContain('.ag-executor-submenu .ag-executor-family-item[data-selected="true"]');
    expect(themeCssSource).not.toContain('.ag-lang-seg');
    expect(themeCssSource).not.toContain('[data-ag-i18n=');
    expect(manifestJson.files['i18n.json']).toBeUndefined();

    for (const [file, meta] of Object.entries(manifestJson.files)) {
      const buf = readFileSync(resolve('theme-patch/core', file));
      const sha = createHash('sha256').update(buf).digest('hex');
      expect(buf.length, `${file} byte size mismatch`).toBe(meta.bytes);
      expect(sha, `${file} sha256 mismatch`).toBe(meta.sha256);
    }
  });

  it('mounts theme switcher without legacy lang switch and syncs locale with html[lang]', () => {
    const { dom } = bootRuntime();
    const doc = dom.window.document;
    doc.documentElement.setAttribute('lang', 'zh-CN');
    const dialog = doc.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const card = doc.createElement('div');
    const row = doc.createElement('div');
    row.className = 'flex items-center justify-between';
    const label = doc.createElement('span');
    label.textContent = '主题';
    const control = doc.createElement('div');
    control.textContent = 'System';
    row.append(label, control);
    card.append(row);
    dialog.append(card);
    doc.body.append(dialog);

    const win = dom.window as unknown as { __ag_mount_settings_fn?: () => void };
    win.__ag_mount_settings_fn?.();

    const presetRow = dialog.querySelector('#ag-settings-preset-row');
    expect(presetRow).not.toBeNull();
    expect(dialog.querySelector('#ag-settings-lang-switch')).toBeNull();
    expect(presetRow?.getAttribute('data-ag-lang')).toBe('zh');
    expect(presetRow?.querySelector('[data-ag-lbl="themeTitle"]')?.textContent).toBe('内置主题');

    doc.documentElement.setAttribute('lang', 'en');
    win.__ag_mount_settings_fn?.();
    expect(presetRow?.getAttribute('data-ag-lang')).toBe('en');
    expect(presetRow?.querySelector('[data-ag-lbl="themeTitle"]')?.textContent).toBe('Built-in Theme');
  });
});
