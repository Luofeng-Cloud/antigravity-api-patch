/**
 * antigravity-theme-patch · Browser Runtime Engine (core/runtime.js)
 * 纯正浏览器端注入脚本（零模板字符串双重转义）。
 * 由 core/daemon.mjs 读取并将文件末尾的启动载荷占位符替换为实时配置与资源对象。
 */
((boot) => {
  // 0. 顶层窗口隔离：绝不注入 Artifact / HTML 预览等子 iframe
  if (window.top !== window) return;
  if (!boot || typeof boot !== 'object') return;

  const PATCH_VERSION = boot.version || 'antigravity-theme';
  const ENABLED = boot.enabled !== false;
  const CSS_TEXT = boot.cssText || '';
  const CUSTOM_CSS_TEXT = boot.customCss || '';
  const THEME_VARS = boot.themeVars && typeof boot.themeVars === 'object' ? boot.themeVars : {};
  const MODULES = Object.assign(
    {
      metrics: true,
      composerFocusBorder: true,
      deadlockHealer: true,
      zoomShortcuts: true,
      customCss: true,
      customJs: true
    },
    boot.modules || {}
  );
  delete MODULES.i18n;

  const DEFAULT_PRESET = boot.preset || 'native';
  const DEFAULT_DARK_PRESET = boot.darkPreset || 'native';
  const DEFAULT_GLASS_OPACITY = (() => {
    const n = Number(boot.glassOpacity);
    return Number.isFinite(n) ? Math.min(0.92, Math.max(0.20, Math.round(n * 100) / 100)) : 0.56;
  })();
  const DEFAULT_IOS_TINT_COLOR = (() => {
    const raw = String(boot.iosTintColor || '').trim();
    const low = raw.toLowerCase();
    if (!low || low === 'auto' || low === 'mono') return 'AUTO';
    return /^#[0-9a-f]{6}$/i.test(raw) ? raw.toUpperCase() : 'AUTO';
  })();
  const DEFAULT_IOS_TINT_STRENGTH = (() => {
    const n = Number(boot.iosTintStrength);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 20;
  })();
  const SELECTORS = Object.assign(
    {
      inputBoxId: 'antigravity.agentSidePanelInputBox',
      branchPillInBox:
        '[data-testid="branch-pill-trigger"], [data-testid="project-branch-picker"], [data-testid="project-selector-trigger"], [data-testid="location-selector-trigger"], [aria-label^="Select project"], [aria-label^="选择项目"]',
      homeGreeting: '[data-testid="home-greeting"], [data-testid="home-splash-content"]'
    },
    boot.selectors || {}
  );

  // 执行上一轮 user/custom.js 或内部注册的生命周期清理函数（防止热重载或卸载逃逸）
  if (Array.isArray(window.__ag_cleanup_fns) && window.__ag_cleanup_fns.length > 0) {
    const prevCleanups = window.__ag_cleanup_fns.splice(0, window.__ag_cleanup_fns.length);
    for (let i = 0; i < prevCleanups.length; i++) {
      try {
        if (typeof prevCleanups[i] === 'function') prevCleanups[i]();
      } catch (e) {}
    }
  }
  window.__ag_cleanup_fns = [];
  if (window.__ag_dcl_handler) {
    try {
      window.removeEventListener('DOMContentLoaded', window.__ag_dcl_handler);
    } catch (e) {}
    window.__ag_dcl_handler = null;
  }
  if (window.__ag_i18n_observer) {
    try {
      window.__ag_i18n_observer.disconnect();
    } catch (e) {}
    window.__ag_i18n_observer = null;
  }
  if (window.__ag_ui_observer) {
    try {
      window.__ag_ui_observer.disconnect();
    } catch (e) {}
    window.__ag_ui_observer = null;
  }
  if (window.__ag_lang_observer) {
    try {
      window.__ag_lang_observer.disconnect();
    } catch (e) {}
    window.__ag_lang_observer = null;
  }
  if (window.__ag_user_231_observer) {
    try {
      window.__ag_user_231_observer.disconnect();
    } catch (e) {}
    window.__ag_user_231_observer = null;
  }
  delete window.__ag_i18n_dict;
  delete window.__ag_apply_i18n;
  delete window.__ag_start_i18n_fn;
  delete window.__ag_stop_i18n_fn;
  delete window.__ag_i18n_enabled;
  if (document.documentElement) {
    document.documentElement.removeAttribute('data-ag-i18n');
  }
  try {
    const staleLangSwitch = document.getElementById('ag-settings-lang-switch');
    if (staleLangSwitch) staleLangSwitch.remove();
  } catch (e) {}

  function applyThemeVars(varsObj) {
    // 清理早期版本遗留的内联 style 属性，避免压制 body.dark 或被原生 iY() 冲掉
    const prevKeys = Array.isArray(window.__ag_applied_theme_vars) ? window.__ag_applied_theme_vars : [];
    for (let i = 0; i < prevKeys.length; i++) {
      const k = prevKeys[i];
      document.documentElement.style.removeProperty(k);
      if (document.body) document.body.style.removeProperty(k);
    }
    window.__ag_applied_theme_vars = [];

    const keys = Object.keys(varsObj || {});
    const globalDecls = [];
    const lightDecls = [];
    const darkDecls = [];

    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = varsObj[k];
      if (!k.startsWith('--') || v === null || v === undefined || String(v).trim() === '') continue;
      const cleanVal = String(v).trim().replace(/[;{}]/g, '');
      if (k.startsWith('--ag-dark-')) {
        darkDecls.push(`${k}: ${cleanVal} !important;`);
      } else if (k.startsWith('--ag-')) {
        globalDecls.push(`${k}: ${cleanVal} !important;`);
      } else {
        lightDecls.push(`${k}: ${cleanVal} !important;`);
      }
    }

    let varStyle = document.getElementById('ag-user-theme-vars');
    if (globalDecls.length === 0 && lightDecls.length === 0 && darkDecls.length === 0) {
      if (varStyle) varStyle.remove();
    } else {
      const head = document.head || document.getElementsByTagName('head')[0] || document.documentElement;
      if (!varStyle) {
        varStyle = document.createElement('style');
        varStyle.id = 'ag-user-theme-vars';
      }
      if (head) {
        const customStyleEl = document.getElementById('antigravity-user-custom-style');
        if (customStyleEl && customStyleEl.parentNode === head) {
          head.insertBefore(varStyle, customStyleEl);
        } else if (varStyle.parentNode !== head) {
          head.appendChild(varStyle);
        }
      }
      const blocks = [];
      if (globalDecls.length > 0) {
        blocks.push(
          `:root, html[data-ag-os][data-ag-composer-frame]:not([data-ag-disabled]), html[data-ag-os][data-ag-composer-frame]:not([data-ag-disabled]) body { ${globalDecls.join(' ')} }`
        );
      }
      if (lightDecls.length > 0) {
        blocks.push(
          `html[data-ag-os][data-ag-composer-frame]:not([data-ag-theme-mode="dark"]):not([data-ag-active-native="true"]):not(:has(> body.dark)), html[data-ag-os][data-ag-composer-frame]:not([data-ag-theme-mode="dark"]):not([data-ag-active-native="true"]) body:not(.dark) { ${lightDecls.join(' ')} }`
        );
      }
      if (darkDecls.length > 0) {
        blocks.push(
          `html[data-ag-os][data-ag-composer-frame]:not([data-ag-disabled]):not([data-ag-active-native="true"])[data-ag-theme-mode="dark"], html[data-ag-os][data-ag-composer-frame]:not([data-ag-disabled]):not([data-ag-active-native="true"])[data-ag-theme-mode="dark"] body, html[data-ag-os][data-ag-composer-frame]:not([data-ag-disabled]):not([data-ag-active-native="true"]):has(> body.dark), html[data-ag-os][data-ag-composer-frame]:not([data-ag-disabled]):not([data-ag-active-native="true"]) body.dark { ${darkDecls.join(' ')} }`
        );
      }
      const nextCss = blocks.join('\n');
      if (varStyle.textContent !== nextCss) {
        varStyle.textContent = nextCss;
      }
    }

    if (varsObj && varsObj['--ag-chat-font-size']) {
      document.documentElement.setAttribute('data-ag-custom-font-size', 'true');
    } else {
      document.documentElement.removeAttribute('data-ag-custom-font-size');
    }
  }

  // 若用户在 user/config.json 中将 enabled 设为 false，执行无损卸载还原
  if (!ENABLED) {
    const s1 = document.getElementById('ag-theme-base') || document.getElementById('ag-custom-fonts');
    if (s1) s1.remove();
    const s2 = document.getElementById('antigravity-user-custom-style');
    if (s2) s2.remove();
    const pill = document.getElementById('ag-live-metrics-pill');
    if (pill) pill.remove();
    const tt = document.getElementById('ag-live-metrics-tooltip');
    if (tt) tt.remove();
    const presetRow = document.getElementById('ag-settings-preset-row');
    if (presetRow) presetRow.remove();
    const langSwitch = document.getElementById('ag-settings-lang-switch');
    if (langSwitch) langSwitch.remove();
    document.documentElement.removeAttribute('data-ag-tint-dragging');
    if (window.__ag_i18n_observer) {
      try {
        window.__ag_i18n_observer.disconnect();
      } catch (e) {}
      window.__ag_i18n_observer = null;
    }
    if (window.__ag_user_231_observer) {
      try {
        window.__ag_user_231_observer.disconnect();
      } catch (e) {}
      window.__ag_user_231_observer = null;
    }
    if (window.__ag_metrics_ro) {
      try {
        window.__ag_metrics_ro.disconnect();
      } catch (e) {}
      window.__ag_metrics_ro = null;
      window.__ag_metrics_ro_target = null;
    }
    if (window.__ag_metrics_route_watcher) {
      try {
        clearInterval(window.__ag_metrics_route_watcher);
      } catch (e) {}
      window.__ag_metrics_route_watcher = null;
    }
    if (window.__ag_theme_mode_observer) {
      try {
        window.__ag_theme_mode_observer.disconnect();
      } catch (e) {}
      window.__ag_theme_mode_observer = null;
    }
    if (window.__ag_titlebar_probe_observer) {
      try {
        window.__ag_titlebar_probe_observer.disconnect();
      } catch (e) {}
      window.__ag_titlebar_probe_observer = null;
    }
    if (Array.isArray(window.__ag_titlebar_settle_timers)) {
      for (let i = 0; i < window.__ag_titlebar_settle_timers.length; i++) {
        clearTimeout(window.__ag_titlebar_settle_timers[i]);
      }
      window.__ag_titlebar_settle_timers = null;
    }
    if (window.__ag_titlebar_reassert_timer) {
      clearTimeout(window.__ag_titlebar_reassert_timer);
      window.__ag_titlebar_reassert_timer = null;
    }
    if (window.__ag_titlebar_focus_fn) {
      window.removeEventListener('focus', window.__ag_titlebar_focus_fn);
      window.__ag_titlebar_focus_fn = null;
    }
    if (window.__ag_titlebar_vis_fn) {
      document.removeEventListener('visibilitychange', window.__ag_titlebar_vis_fn);
      window.__ag_titlebar_vis_fn = null;
    }
    window.__ag_zoom_keydown_fn = null;
    window.__ag_settings_click_fn = null;
    window.__ag_settings_preset_click_fn = null;
    window.__ag_tt_click_fn = null;
    window.__ag_check_route_fn = null;
    window.__ag_sync_preset_fn = null;
    window.__ag_mount_settings_fn = null;
    window.__ag_ensure_metrics_pill_fn = null;
    window.__ag_render_metrics = null;
    if (window.__ag_metrics_raf) {
      try {
        cancelAnimationFrame(window.__ag_metrics_raf);
      } catch (e) {}
      window.__ag_metrics_raf = 0;
    }
    if (window.__ag_tt_hide_timer) {
      clearTimeout(window.__ag_tt_hide_timer);
      window.__ag_tt_hide_timer = null;
    }
    window.__ag_body_ready = false;
    applyThemeVars({});
    document.documentElement.style.removeProperty('--ag-ios27-glass-alpha');
    document.documentElement.style.removeProperty('--ag-ios27-glass-pct');
    document.documentElement.style.removeProperty('--ag-ios-tint-color');
    document.documentElement.style.removeProperty('--ag-ios-tint-fg');
    document.documentElement.style.removeProperty('--ag-ios-tint-strength');
    document.documentElement.removeAttribute('data-ag-preset');
    document.documentElement.removeAttribute('data-ag-dark-preset');
    document.documentElement.removeAttribute('data-ag-theme-mode');
    document.documentElement.removeAttribute('data-ag-active-native');
    document.documentElement.removeAttribute('data-ag-active-ios');
    document.documentElement.removeAttribute('data-ag-ios-tinted');
    document.documentElement.removeAttribute('data-ag-page-type');
    document.documentElement.removeAttribute('data-ag-composer-frame');
    document.documentElement.removeAttribute('data-ag-os');
    window.__ag_patch_version = PATCH_VERSION + '-disabled';
    return;
  }

  // ============================================================================
  // 1. 注入基础主题样式（#ag-theme-base -> #ag-user-theme-vars -> #antigravity-user-custom-style）
  // ============================================================================
  const headTarget = document.head || document.getElementsByTagName('head')[0] || document.documentElement;

  const legacyFontStyle = document.getElementById('ag-custom-fonts');
  if (legacyFontStyle) legacyFontStyle.remove();
  let style = document.getElementById('ag-theme-base');
  if (!style) {
    style = document.createElement('style');
    style.id = 'ag-theme-base';
    if (headTarget) headTarget.appendChild(style);
  }
  if (style && style.textContent !== CSS_TEXT) {
    style.textContent = CSS_TEXT;
  }

  document.documentElement.setAttribute('data-ag-composer-frame', MODULES.composerFocusBorder === false ? 'off' : 'on');
  const detectedOs =
    boot.platform || (/Win/i.test(navigator.platform || '') ? 'win32' : /Mac/i.test(navigator.platform || '') ? 'darwin' : 'linux');
  document.documentElement.setAttribute('data-ag-os', detectedOs);
  applyThemeVars(THEME_VARS);

  let userStyle = document.getElementById('antigravity-user-custom-style');
  if (MODULES.customCss && CUSTOM_CSS_TEXT.trim()) {
    if (!userStyle) {
      userStyle = document.createElement('style');
      userStyle.id = 'antigravity-user-custom-style';
      if (headTarget) headTarget.appendChild(userStyle);
    }
    if (userStyle.textContent !== CUSTOM_CSS_TEXT) {
      userStyle.textContent = CUSTOM_CSS_TEXT;
    }
  } else if (userStyle) {
    userStyle.remove();
  }

  function ensureStylesAtEndOfHead() {
    const h = document.head || document.getElementsByTagName('head')[0];
    if (!h) return;
    const base = document.getElementById('ag-theme-base');
    if (!base) return;
    let needsMove = base.parentNode !== h;
    if (!needsMove) {
      for (let sib = base.nextElementSibling; sib; sib = sib.nextElementSibling) {
        if (
          sib.id !== 'ag-user-theme-vars' &&
          sib.id !== 'antigravity-user-custom-style' &&
          (sib.tagName === 'LINK' || sib.tagName === 'STYLE')
        ) {
          needsMove = true;
          break;
        }
      }
    }
    if (needsMove) {
      for (const id of ['ag-theme-base', 'ag-user-theme-vars', 'antigravity-user-custom-style']) {
        const el = document.getElementById(id);
        if (el) h.appendChild(el);
      }
    }
  }
  ensureStylesAtEndOfHead();

  // ============================================================================
  // 2. 防死锁守护：Antigravity 原生 TanStack Router 缺陷修复（支持热重载更新回调）
  // ============================================================================
  window.__ag_settings_click_fn = (e) => {
    const btn = e.target && e.target.closest && e.target.closest('[data-testid="settings-button"]');
    if (!btn) return;
    setTimeout(() => {
      if (typeof window.__ag_mount_settings_fn === 'function') window.__ag_mount_settings_fn();
    }, 60);
    setTimeout(() => {
      if (typeof window.__ag_mount_settings_fn === 'function') window.__ag_mount_settings_fn();
    }, 240);

    if (MODULES.deadlockHealer === false) return;

    const hasDialog = !!document.querySelector('[role="dialog"]');
    const urlHasSettings = window.location.search.includes('settingsOpen=true');

    if (!hasDialog && urlHasSettings) {
      const url = new URL(window.location.href);
      url.searchParams.delete('settingsOpen');
      url.searchParams.delete('settingsScreen');
      window.history.replaceState(window.history.state, '', url.toString());
    }
  };

  if (!window.__ag_settings_guard_installed) {
    window.__ag_settings_guard_installed = true;
    document.addEventListener(
      'click',
      (e) => {
        if (typeof window.__ag_settings_click_fn === 'function') {
          window.__ag_settings_click_fn(e);
        }
      },
      true
    );
  }

  // ============================================================================
  // 2.1 缩放快捷键原生缺陷修复（macOS: Cmd + -/=/0，Windows/Linux: Ctrl + -/=/0；兼容 resetZoom 与欧式键盘）
  // ============================================================================
  window.__ag_zoom_keydown_fn = (e) => {
    if (MODULES.zoomShortcuts === false || MODULES.deadlockHealer === false) return;
    if (e.isComposing) return;
    const isMac = detectedOs === 'darwin';
    const modKey = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!modKey || e.altKey) return;

    const native = window.electronNative;
    if (!native) return;

    if (!e.shiftKey && (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract')) {
      if (typeof native.zoomOut === 'function') {
        e.preventDefault();
        e.stopPropagation();
        native.zoomOut();
      }
    } else if (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') {
      if (typeof native.zoomIn === 'function') {
        e.preventDefault();
        e.stopPropagation();
        native.zoomIn();
      }
    } else if (!e.shiftKey && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) {
      const resetFn = typeof native.resetZoom === 'function' ? native.resetZoom : native.zoomReset;
      if (typeof resetFn === 'function') {
        e.preventDefault();
        e.stopPropagation();
        resetFn.call(native);
      }
    }
  };

  if (!window.__ag_zoom_guard_installed) {
    window.__ag_zoom_guard_installed = true;
    window.addEventListener(
      'keydown',
      (e) => {
        if (typeof window.__ag_zoom_keydown_fn === 'function') {
          window.__ag_zoom_keydown_fn(e);
        }
      },
      true
    );
  }

  // ============================================================================
  // 3. 专属色彩预设状态联动（支持 user/config.json 热重载切换）与防白屏崩溃保护
  // ============================================================================
  const PRESETS = {
    NATIVE: 'native',
    ICE_BLUE: 'ice-blue',
    WARM_PAPER: 'warm-paper',
    IOS_18: 'ios-18',
    IOS_27: 'ios-27',
    IOS_27_WARM: 'ios-27-warm',
    IOS_27_MONO: 'ios-27-mono',
    LEGACY_HIGH_CONTRAST: 'high-contrast'
  };

  const VALID_LIGHT_PRESETS = ['native', 'ios-27-mono', 'warm-paper', 'ice-blue'];
  const VALID_DARK_PRESETS = ['native', 'ios-27-mono', 'dark-gray', 'dark-blue'];
  const ALL_CUSTOM_PRESET_NAMES = new Set([
    ...Object.values(PRESETS),
    'dark-gray',
    'dark-blue',
    'ios27-warm',
    'ios27-mono',
    'ios27',
    'ios27白',
    'ios27黑',
    'ios27灰',
    'ios27蓝',
    'ios27橙',
    'ios27黑白',
    '原生',
    '夏日暖橙',
    '暖橙',
    '清透冰蓝',
    '冰蓝',
    '极夜炭灰',
    '炭灰',
    '暗夜深蓝',
    '深蓝'
  ]);

  function normalizeLightPreset(val) {
    const v = String(val || '').trim();
    const low = v.toLowerCase();
    if (v === PRESETS.NATIVE || v === '原生') return PRESETS.NATIVE;
    if (
      low === PRESETS.WARM_PAPER ||
      v === '夏日暖橙' ||
      v === '暖橙' ||
      low === PRESETS.LEGACY_HIGH_CONTRAST ||
      low === 'glass-light' ||
      low === 'glass-silver'
    ) {
      return PRESETS.WARM_PAPER;
    }
    if (v === PRESETS.ICE_BLUE || v === '清透冰蓝' || v === '冰蓝') return PRESETS.ICE_BLUE;
    if (
      low === PRESETS.IOS_27_MONO ||
      low === PRESETS.IOS_27 ||
      low === PRESETS.IOS_27_WARM ||
      low === PRESETS.IOS_18 ||
      low === 'ios27-mono' ||
      low === 'ios27-warm' ||
      low === 'ios27' ||
      low === 'ios18' ||
      low === 'ios-27-light' ||
      low === 'ios27白' ||
      low === 'ios27黑白' ||
      low === 'ios27蓝' ||
      low === 'ios27橙'
    ) {
      return PRESETS.IOS_27_MONO;
    }
    return PRESETS.NATIVE;
  }

  function normalizeDarkPreset(val) {
    const v = String(val || '').trim();
    const low = v.toLowerCase();
    if (v === 'native' || v === '原生') return 'native';
    if (low === 'dark-gray' || v === '极夜炭灰' || v === '炭灰' || low === 'glass-dark-gray') {
      return 'dark-gray';
    }
    if (v === 'dark-blue' || v === '暗夜深蓝' || v === '深蓝' || v === 'glass-dark-blue' || v === '深海玻璃') return 'dark-blue';
    if (
      low === PRESETS.IOS_27_MONO ||
      low === PRESETS.IOS_27 ||
      low === PRESETS.IOS_18 ||
      low === 'ios27-mono' ||
      low === 'ios27' ||
      low === 'ios18' ||
      low === 'ios-27-dark' ||
      low === 'ios-18-dark' ||
      low === 'ios27黑' ||
      low === 'ios27黑白' ||
      low === 'ios27灰' ||
      low === 'ios27蓝'
    ) {
      return PRESETS.IOS_27_MONO;
    }
    return 'native';
  }

  const LIGHT_TO_DARK_PRESET = {
    [PRESETS.NATIVE]: 'native',
    [PRESETS.WARM_PAPER]: 'dark-gray',
    [PRESETS.ICE_BLUE]: 'dark-blue',
    [PRESETS.IOS_27_MONO]: PRESETS.IOS_27_MONO
  };

  const DARK_TO_LIGHT_PRESET = {
    native: PRESETS.NATIVE,
    'dark-gray': PRESETS.WARM_PAPER,
    'dark-blue': PRESETS.ICE_BLUE,
    [PRESETS.IOS_27_MONO]: PRESETS.IOS_27_MONO
  };

  function normalizeGlassOpacity(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return DEFAULT_GLASS_OPACITY;
    return Math.min(0.92, Math.max(0.20, Math.round(n * 100) / 100));
  }

  function isNativeZh() {
    try {
      const lang = (document.documentElement && document.documentElement.getAttribute('lang')) || '';
      return /^zh/i.test(lang.trim());
    } catch (e) {
      return false;
    }
  }

  function formatGlassOpacityLabel(alpha) {
    const pct = Math.round(((alpha - 0.20) / 0.72) * 100);
    const tier = isNativeZh()
      ? alpha <= 0.34
        ? '超透'
        : alpha <= 0.50
        ? '清透'
        : alpha <= 0.68
        ? '液态'
        : alpha <= 0.80
        ? '柔雾'
        : '雾化'
      : alpha <= 0.34
      ? 'Ultra'
      : alpha <= 0.50
      ? 'Clear'
      : alpha <= 0.68
      ? 'Liquid'
      : alpha <= 0.80
      ? 'Soft'
      : 'Frosted';
    return tier + ' ' + Math.max(0, Math.min(100, pct)) + '%';
  }

  function syncGlassOpacityVars(explicitAlpha) {
    let rawStored = null;
    try {
      rawStored = Storage.prototype.getItem.call(localStorage, 'theme-ios27-glass-opacity');
    } catch (e) {}
    const alpha = normalizeGlassOpacity(explicitAlpha !== undefined ? explicitAlpha : rawStored !== null ? rawStored : DEFAULT_GLASS_OPACITY);
    const fillPct = Math.max(0, Math.min(100, ((alpha - 0.20) / 0.72) * 100));
    const nextAlphaStr = alpha.toFixed(2);
    const nextPctStr = fillPct.toFixed(1) + '%';
    let styleMutated = false;
    if (document.documentElement.style.getPropertyValue('--ag-ios27-glass-alpha') !== nextAlphaStr) {
      document.documentElement.style.setProperty('--ag-ios27-glass-alpha', nextAlphaStr);
      styleMutated = true;
    }
    if (document.documentElement.style.getPropertyValue('--ag-ios27-glass-pct') !== nextPctStr) {
      document.documentElement.style.setProperty('--ag-ios27-glass-pct', nextPctStr);
      styleMutated = true;
    }
    if (styleMutated && window.__ag_theme_mode_observer) {
      try {
        window.__ag_theme_mode_observer.takeRecords();
      } catch (e) {}
    }
    const slider = document.getElementById('ag-ios27-glass-slider');
    if (slider && slider !== document.activeElement && slider.value !== nextAlphaStr) {
      slider.value = nextAlphaStr;
    }
    const badge = document.getElementById('ag-ios27-glass-value');
    const nextBadgeText = formatGlassOpacityLabel(alpha);
    if (badge && badge.textContent !== nextBadgeText) {
      badge.textContent = nextBadgeText;
    }
    return alpha;
  }

  function detectThemeIsDark() {
    try {
      const bodyEl = document.body;
      if (
        bodyEl &&
        (bodyEl.classList.contains('dark') ||
          bodyEl.classList.contains('theme-dark') ||
          bodyEl.classList.contains('dark-theme'))
      ) {
        return true;
      }
      if (
        bodyEl &&
        (bodyEl.classList.contains('theme-light') ||
          bodyEl.classList.contains('light-theme') ||
          bodyEl.classList.contains('light'))
      ) {
        return false;
      }
      const storedThemeMode = Storage.prototype.getItem.call(localStorage, 'theme-mode');
      if (storedThemeMode === 'light') return false;
      if (storedThemeMode === 'dark') return true;
      return !!(document.documentElement && document.documentElement.style.colorScheme === 'dark');
    } catch (e) {
      return document.documentElement.getAttribute('data-ag-theme-mode') === 'dark';
    }
  }

  function normalizeIosTintSpec(val, isDark) {
    const s = String(val || '').trim();
    const low = s.toLowerCase();
    if (low === 'auto' || low === 'mono') {
      return { stored: 'AUTO', hex: isDark ? '#FFFFFF' : '#000000', isAuto: true };
    }
    if (/^#[0-9a-f]{6}$/i.test(s)) {
      const hex = s.toUpperCase();
      return { stored: hex, hex, isAuto: false };
    }
    if (/^#[0-9a-f]{3}$/i.test(s)) {
      const hex = ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
      return { stored: hex, hex, isAuto: false };
    }
    if (DEFAULT_IOS_TINT_COLOR === 'AUTO') {
      return { stored: 'AUTO', hex: isDark ? '#FFFFFF' : '#000000', isAuto: true };
    }
    return { stored: DEFAULT_IOS_TINT_COLOR, hex: DEFAULT_IOS_TINT_COLOR, isAuto: false };
  }

  function normalizeIosTintColor(val, isDark) {
    return normalizeIosTintSpec(val, isDark).hex;
  }

  function normalizeIosTintStrength(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return DEFAULT_IOS_TINT_STRENGTH;
    return Math.min(100, Math.max(0, Math.round(n)));
  }

  function getTintContrastFg(hex) {
    try {
      const clean = /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? String(hex).toUpperCase() : '#000000';
      const r = parseInt(clean.slice(1, 3), 16) / 255;
      const g = parseInt(clean.slice(3, 5), 16) / 255;
      const b = parseInt(clean.slice(5, 7), 16) / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return lum > 0.56 ? '#09090B' : '#FFFFFF';
    } catch (e) {
      return '#FFFFFF';
    }
  }

  function writeRootTintVars(colorHex, fgHex, strength, tinted) {
    const rootStyle = document.documentElement.style;
    let styleMutated = false;
    if (rootStyle.getPropertyValue('--ag-ios-tint-color') !== colorHex) {
      rootStyle.setProperty('--ag-ios-tint-color', colorHex);
      styleMutated = true;
    }
    if (rootStyle.getPropertyValue('--ag-ios-tint-fg') !== fgHex) {
      rootStyle.setProperty('--ag-ios-tint-fg', fgHex);
      styleMutated = true;
    }
    const strengthStr = String(strength);
    if (rootStyle.getPropertyValue('--ag-ios-tint-strength') !== strengthStr) {
      rootStyle.setProperty('--ag-ios-tint-strength', strengthStr);
      styleMutated = true;
    }
    if (styleMutated && window.__ag_theme_mode_observer) {
      try {
        window.__ag_theme_mode_observer.takeRecords();
      } catch (e) {}
    }
    const prevTinted = document.documentElement.getAttribute('data-ag-ios-tinted') === 'true';
    if (tinted !== prevTinted) {
      if (tinted) {
        document.documentElement.setAttribute('data-ag-ios-tinted', 'true');
      } else {
        document.documentElement.removeAttribute('data-ag-ios-tinted');
      }
    }
  }

  function syncTintControlElements(spec, strength, isDark, syncPickerInput) {
    const strengthStr = String(strength);
    const picker = document.getElementById('ag-ios27-tint-picker');
    if (syncPickerInput && picker && picker !== document.activeElement && picker.value.toUpperCase() !== spec.hex) {
      picker.value = spec.hex;
    }
    const hexLbl = document.getElementById('ag-ios27-tint-hex');
    if (hexLbl && hexLbl.textContent !== spec.hex) {
      hexLbl.textContent = spec.hex;
    }
    const slider = document.getElementById('ag-ios27-tint-slider');
    if (syncPickerInput && slider && slider !== document.activeElement && slider.value !== strengthStr) {
      slider.value = strengthStr;
    }
    const badge = document.getElementById('ag-ios27-tint-value');
    if (badge) {
      const nextBadge = strength + '%';
      if (badge.textContent !== nextBadge) badge.textContent = nextBadge;
    }
    const swatches = document.querySelectorAll('.ag-tint-swatch');
    const monoHex = isDark ? '#FFFFFF' : '#000000';
    for (let i = 0; i < swatches.length; i++) {
      const sw = swatches[i];
      const swVal = sw.getAttribute('data-ag-tint-swatch') || '';
      const active =
        swVal === 'mono'
          ? spec.isAuto || spec.hex === monoHex
          : !spec.isAuto && swVal.toUpperCase() === spec.hex;
      sw.classList.toggle('is-active', active);
    }
  }

  function syncIosTintVars(explicitColor, explicitStrength, explicitIsDark) {
    const isDark = typeof explicitIsDark === 'boolean' ? explicitIsDark : detectThemeIsDark();
    let storedColor = null;
    let storedStrength = null;
    try {
      storedColor = Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-color');
      storedStrength = Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-strength');
    } catch (e) {}
    const spec = normalizeIosTintSpec(
      explicitColor !== undefined ? explicitColor : storedColor !== null ? storedColor : DEFAULT_IOS_TINT_COLOR,
      isDark
    );
    const strength = normalizeIosTintStrength(
      explicitStrength !== undefined ? explicitStrength : storedStrength !== null ? storedStrength : DEFAULT_IOS_TINT_STRENGTH
    );
    const tinted = strength > 0;
    const fg = getTintContrastFg(spec.hex);
    writeRootTintVars(spec.hex, fg, strength, tinted);
    syncTintControlElements(spec, strength, isDark, true);
    return { color: spec.hex, storedColor: spec.stored, isAuto: spec.isAuto, strength, tinted };
  }

  function resolveCssHexColor(val, fallback) {
    try {
      const s = String(val || '').trim();
      if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase();
      if (/^#[0-9a-f]{3}$/i.test(s)) {
        return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
      }
      const m = s.match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i);
      if (m) {
        const toHex = (n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))).toString(16).padStart(2, '0');
        return ('#' + toHex(m[1]) + toHex(m[2]) + toHex(m[3])).toUpperCase();
      }
    } catch (e) {}
    return fallback;
  }

  const NORM_DEFAULT_PRESET = normalizeLightPreset(DEFAULT_PRESET);
  const NORM_DEFAULT_DARK_PRESET = normalizeDarkPreset(DEFAULT_DARK_PRESET);

  // 当用户在 user/config.json 中修改了 preset / darkPreset 时，同步刷新 localStorage
  if (NORM_DEFAULT_PRESET && window.__ag_last_boot_preset !== NORM_DEFAULT_PRESET) {
    window.__ag_last_boot_preset = NORM_DEFAULT_PRESET;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-color-flavor', NORM_DEFAULT_PRESET);
    } catch (e) {}
  }
  if (NORM_DEFAULT_DARK_PRESET && window.__ag_last_boot_dark_preset !== NORM_DEFAULT_DARK_PRESET) {
    window.__ag_last_boot_dark_preset = NORM_DEFAULT_DARK_PRESET;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-dark-flavor', NORM_DEFAULT_DARK_PRESET);
    } catch (e) {}
  }
  if (window.__ag_last_boot_glass_opacity !== DEFAULT_GLASS_OPACITY) {
    window.__ag_last_boot_glass_opacity = DEFAULT_GLASS_OPACITY;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-ios27-glass-opacity', DEFAULT_GLASS_OPACITY.toFixed(2));
    } catch (e) {}
  }
  if (window.__ag_last_boot_tint_color !== DEFAULT_IOS_TINT_COLOR) {
    window.__ag_last_boot_tint_color = DEFAULT_IOS_TINT_COLOR;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-ios27-tint-color', DEFAULT_IOS_TINT_COLOR);
    } catch (e) {}
  }
  if (window.__ag_last_boot_tint_strength !== DEFAULT_IOS_TINT_STRENGTH) {
    window.__ag_last_boot_tint_strength = DEFAULT_IOS_TINT_STRENGTH;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-ios27-tint-strength', String(DEFAULT_IOS_TINT_STRENGTH));
    } catch (e) {}
  }

  function syncThemePreset(options) {
    const forceTitleBar = !!(options && options.forceTitleBar);
    try {
      const storedLight = Storage.prototype.getItem.call(localStorage, 'theme-preset-light');
      if (ALL_CUSTOM_PRESET_NAMES.has(storedLight)) {
        try {
          Storage.prototype.setItem.call(localStorage, 'theme-preset-light', 'Default Light');
        } catch (e) {}
      }
      const storedDark = Storage.prototype.getItem.call(localStorage, 'theme-preset-dark');
      if (ALL_CUSTOM_PRESET_NAMES.has(storedDark)) {
        try {
          Storage.prototype.setItem.call(localStorage, 'theme-preset-dark', 'Default Dark');
        } catch (e) {}
      }

      const rawFlavor = Storage.prototype.getItem.call(localStorage, 'theme-color-flavor');
      let targetPreset = normalizeLightPreset(rawFlavor || NORM_DEFAULT_PRESET || PRESETS.IOS_27_MONO);
      if (rawFlavor && !VALID_LIGHT_PRESETS.includes(rawFlavor)) {
        try {
          Storage.prototype.setItem.call(localStorage, 'theme-color-flavor', targetPreset);
        } catch (e) {}
      }

      const rawDarkFlavor = Storage.prototype.getItem.call(localStorage, 'theme-dark-flavor');
      let targetDarkPreset = normalizeDarkPreset(rawDarkFlavor || NORM_DEFAULT_DARK_PRESET || PRESETS.IOS_27_MONO);
      if (rawDarkFlavor && !VALID_DARK_PRESETS.includes(rawDarkFlavor)) {
        try {
          Storage.prototype.setItem.call(localStorage, 'theme-dark-flavor', targetDarkPreset);
        } catch (e) {}
      }

      const isDark = detectThemeIsDark();
      const bodyEl = document.body;
      const targetMode = isDark ? 'dark' : 'light';
      const prevMode = document.documentElement.getAttribute('data-ag-theme-mode');
      if (prevMode && prevMode !== targetMode) {
        if (targetMode === 'dark') {
          const pairedDark = LIGHT_TO_DARK_PRESET[targetPreset];
          if (pairedDark && targetDarkPreset !== pairedDark) {
            targetDarkPreset = pairedDark;
            window.__ag_last_boot_dark_preset = pairedDark;
            try {
              Storage.prototype.setItem.call(localStorage, 'theme-dark-flavor', pairedDark);
            } catch (e) {}
            if (typeof window.__agRequestMetrics === 'function') {
              try {
                window.__agRequestMetrics('darkPreset:' + pairedDark);
              } catch (e) {}
            }
          }
        } else {
          const pairedLight = DARK_TO_LIGHT_PRESET[targetDarkPreset];
          if (pairedLight && targetPreset !== pairedLight) {
            targetPreset = pairedLight;
            window.__ag_last_boot_preset = pairedLight;
            try {
              Storage.prototype.setItem.call(localStorage, 'theme-color-flavor', pairedLight);
            } catch (e) {}
            if (typeof window.__agRequestMetrics === 'function') {
              try {
                window.__agRequestMetrics('preset:' + pairedLight);
              } catch (e) {}
            }
          }
        }
      }
      if (prevMode !== targetMode) {
        document.documentElement.setAttribute('data-ag-theme-mode', targetMode);
      }

      const prevPreset = document.documentElement.getAttribute('data-ag-preset');
      if (prevPreset !== targetPreset) {
        document.documentElement.setAttribute('data-ag-preset', targetPreset);
      }

      const prevDarkPreset = document.documentElement.getAttribute('data-ag-dark-preset');
      if (prevDarkPreset !== targetDarkPreset) {
        document.documentElement.setAttribute('data-ag-dark-preset', targetDarkPreset);
      }

      const isActiveNative = isDark ? targetDarkPreset === 'native' : targetPreset === 'native';
      const prevNative = document.documentElement.getAttribute('data-ag-active-native') === 'true';
      if (isActiveNative !== prevNative) {
        if (isActiveNative) {
          document.documentElement.setAttribute('data-ag-active-native', 'true');
        } else {
          document.documentElement.removeAttribute('data-ag-active-native');
        }
      }

      const activePresetName = isDark ? targetDarkPreset : targetPreset;
      const activeIosGen = activePresetName === PRESETS.IOS_27_MONO ? '27' : '';
      const prevIosGen = document.documentElement.getAttribute('data-ag-active-ios') || '';
      if (activeIosGen !== prevIosGen) {
        if (activeIosGen) {
          document.documentElement.setAttribute('data-ag-active-ios', activeIosGen);
        } else {
          document.documentElement.removeAttribute('data-ag-active-ios');
        }
        if (typeof window.__ag_ensure_metrics_pill_fn === 'function') {
          requestAnimationFrame(() => {
            try {
              if (typeof window.__ag_ensure_metrics_pill_fn === 'function') {
                window.__ag_ensure_metrics_pill_fn(true);
              }
            } catch (e) {}
          });
        }
      }
      syncGlassOpacityVars();
      syncIosTintVars(undefined, undefined, isDark);
      window.__ag_last_observed_color_scheme = document.documentElement ? document.documentElement.style.colorScheme : '';

      try {
        let fgColor = '';
        if (isActiveNative) {
          const rootCs = getComputedStyle(document.documentElement);
          const bodyCs = bodyEl ? getComputedStyle(bodyEl) : null;
          const nativeFg = rootCs.getPropertyValue('--foreground');
          const fallbackFg = isDark ? '#FFFFFF' : '#0A0A0C';
          fgColor = resolveCssHexColor(
            nativeFg,
            resolveCssHexColor(bodyCs && bodyCs.color, fallbackFg)
          );
        } else if (activeIosGen === '27') {
          fgColor = isDark ? '#F5F5F7' : '#0A0A0C';
        } else {
          fgColor = isDark
            ? targetDarkPreset === 'dark-gray'
              ? '#F4F4F5'
              : '#EDF2F7'
            : targetPreset === PRESETS.ICE_BLUE
            ? '#0F172A'
            : '#1F1E1D';
        }
        // Antigravity 2.40.0+ renders React [data-testid="custom-window-controls"] with native titleBarOverlay disabled.
        const hasCustomWindowControls = Boolean(
          document.querySelector && document.querySelector('[data-testid="custom-window-controls"]')
        );
        if (!hasCustomWindowControls) {
          const titleBarBg = '#00000000';
          const sig = titleBarBg + '|' + fgColor;
          if (forceTitleBar || window.__ag_last_titlebar_sig !== sig) {
            window.__ag_last_titlebar_sig = sig;
            window.electronNative?.setTitleBarOverlay?.({
              color: titleBarBg,
              symbolColor: fgColor
            });
          }
        }
      } catch (e) {}
    } catch (e) {}
  }

  window.__ag_sync_preset_fn = syncThemePreset;
  window.__ag_all_custom_preset_names = ALL_CUSTOM_PRESET_NAMES;

  if (!window.__ag_preset_hook_installed) {
    window.__ag_preset_hook_installed = true;
    try {
      const origGetItem = localStorage.getItem.bind(localStorage);
      localStorage.getItem = function (key) {
        const val = origGetItem(key);
        const nameSet = window.__ag_all_custom_preset_names || ALL_CUSTOM_PRESET_NAMES;
        if (key === 'theme-preset-light' && nameSet.has(val)) {
          return 'Default Light';
        }
        if (key === 'theme-preset-dark' && nameSet.has(val)) {
          return 'Default Dark';
        }
        return val;
      };

      const origSetItem = localStorage.setItem.bind(localStorage);
      localStorage.setItem = function (key, val) {
        const nameSet = window.__ag_all_custom_preset_names || ALL_CUSTOM_PRESET_NAMES;
        if (key === 'theme-preset-light' && nameSet.has(val)) {
          val = 'Default Light';
        }
        if (key === 'theme-preset-dark' && nameSet.has(val)) {
          val = 'Default Dark';
        }
        origSetItem(key, val);
        if (
          key === 'theme-preset-light' ||
          key === 'theme-preset-dark' ||
          key === 'theme-mode' ||
          key === 'theme-color-flavor' ||
          key === 'theme-dark-flavor'
        ) {
          setTimeout(() => {
            if (typeof window.__ag_sync_preset_fn === 'function') window.__ag_sync_preset_fn();
          }, 50);
        }
      };
    } catch (e) {}
  }

  function scheduleTitleBarReassert(immediate) {
    if (immediate && typeof window.__ag_sync_preset_fn === 'function') {
      window.__ag_sync_preset_fn({ forceTitleBar: true });
    }
    if (window.__ag_titlebar_reassert_timer) {
      clearTimeout(window.__ag_titlebar_reassert_timer);
    }
    window.__ag_titlebar_reassert_timer = setTimeout(() => {
      window.__ag_titlebar_reassert_timer = null;
      if (typeof window.__ag_sync_preset_fn === 'function') {
        window.__ag_sync_preset_fn({ forceTitleBar: true });
      }
    }, 80);
  }

  if (window.__ag_theme_mode_observer) {
    try {
      window.__ag_theme_mode_observer.disconnect();
    } catch (e) {}
    window.__ag_theme_mode_observer = null;
  }
  if (window.__ag_titlebar_probe_observer) {
    try {
      window.__ag_titlebar_probe_observer.disconnect();
    } catch (e) {}
    window.__ag_titlebar_probe_observer = null;
  }
  if (typeof MutationObserver !== 'undefined') {
    try {
      const modeObs = new MutationObserver((mutations) => {
        let shouldSync = false;
        let forceTitleBar = false;
        for (let i = 0; i < mutations.length; i++) {
          const m = mutations[i];
          if (m.target === document.documentElement && m.attributeName === 'style') {
            // Our own --ag-ios* writes drain records via takeRecords(); any remaining html[style]
            // mutation comes from Antigravity's native theme sync (b1/A), which also overwrites
            // titleBarOverlay via y(G). Re-sync immediately with forceTitleBar.
            shouldSync = true;
            forceTitleBar = true;
            break;
          } else {
            shouldSync = true;
            break;
          }
        }
        if (shouldSync && typeof window.__ag_sync_preset_fn === 'function') {
          window.__ag_sync_preset_fn({ forceTitleBar });
          if (forceTitleBar) {
            scheduleTitleBarReassert(false);
          }
        }
      });
      if (document.body) {
        modeObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }
      if (document.documentElement) {
        modeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
      }
      window.__ag_theme_mode_observer = modeObs;

      // Antigravity's native y(G) resolves var(--sidebar) by appending a transient probe <div>
      // directly to document.body right before calling window.electronNative.setTitleBarOverlay().
      // Because iOS 27's --sidebar is translucent (alpha < 1), Antigravity's Fcc() rejects it and
      // falls back to #FFFFFF / #131313. Catching that exact direct-child probe lets us re-assert
      // the themed titleBarOverlay in the very next microtask (strict FIFO behind native IPC).
      if (document.body) {
        const probeObs = new MutationObserver((mutations) => {
          let hitSidebarProbe = false;
          for (let i = 0; i < mutations.length && !hitSidebarProbe; i++) {
            const added = mutations[i].addedNodes;
            for (let j = 0; j < added.length; j++) {
              const node = added[j];
              if (
                node &&
                node.nodeType === 1 &&
                node.tagName === 'DIV' &&
                node.style &&
                node.style.color === 'var(--sidebar)'
              ) {
                hitSidebarProbe = true;
                break;
              }
            }
          }
          if (hitSidebarProbe) {
            scheduleTitleBarReassert(true);
          }
        });
        probeObs.observe(document.body, { childList: true, subtree: false });
        window.__ag_titlebar_probe_observer = probeObs;
      }
    } catch (e) {}
  }

  if (Array.isArray(window.__ag_titlebar_settle_timers)) {
    for (let i = 0; i < window.__ag_titlebar_settle_timers.length; i++) {
      clearTimeout(window.__ag_titlebar_settle_timers[i]);
    }
  }
  window.__ag_titlebar_settle_timers = [250, 1000, 2500].map((delayMs) =>
    setTimeout(() => {
      if (typeof window.__ag_sync_preset_fn === 'function') {
        window.__ag_sync_preset_fn({ forceTitleBar: true });
      }
    }, delayMs)
  );

  if (window.__ag_titlebar_focus_fn) {
    window.removeEventListener('focus', window.__ag_titlebar_focus_fn);
  }
  window.__ag_titlebar_focus_fn = () => {
    if (typeof window.__ag_sync_preset_fn === 'function') {
      window.__ag_sync_preset_fn({ forceTitleBar: true });
    }
  };
  window.addEventListener('focus', window.__ag_titlebar_focus_fn);

  if (window.__ag_titlebar_vis_fn) {
    document.removeEventListener('visibilitychange', window.__ag_titlebar_vis_fn);
  }
  window.__ag_titlebar_vis_fn = () => {
    if (document.visibilityState === 'visible' && typeof window.__ag_sync_preset_fn === 'function') {
      window.__ag_sync_preset_fn({ forceTitleBar: true });
    }
  };
  document.addEventListener('visibilitychange', window.__ag_titlebar_vis_fn);

  syncThemePreset({ forceTitleBar: true });
  window.__ag_patch_version = PATCH_VERSION;

  // ============================================================================
  // 3.5 模型名称同行实时指标胶囊 (Scheme C: TPS · TTFT · Ctx/256k · Out + Hover 详情卡)
  // 按真实胶囊文本宽度 + 滞回防抖自适应同行(middle) / 第二行(bottom)，单次测量零震荡。
  // ============================================================================
  const MIDDLE_MIN_FLOOR_PX = 180;
  const HYSTERESIS_PX = 10;
  const IOS_HYSTERESIS_PX = 2;

  function extractCascadeId() {
    try {
      const m = window.location.pathname.match(/\/c\/([0-9a-f-]{36})/i);
      if (m) return m[1];
      const q = new URLSearchParams(window.location.search).get('cascadeId');
      if (q && /^[0-9a-f-]{36}$/i.test(q)) return q;
      const selected = document.querySelector('[data-testid=conversation-row-sidebar][data-selected=true]');
      if (selected) {
        const cid = selected.getAttribute('data-cascade-id');
        if (cid && /^[0-9a-f-]{36}$/i.test(cid)) return cid;
      }
    } catch (e) {}
    return '';
  }

  function extractCurrentModelLabel() {
    try {
      const box = document.getElementById(SELECTORS.inputBoxId);
      if (!box) return '';
      const btn =
        box.querySelector('[data-testid="model-selector-trigger"]') ||
        box.querySelector('button[aria-haspopup]');
      return btn ? (btn.textContent || '').trim() : '';
    } catch (e) {
      return '';
    }
  }

  function applyLightPreset(nextPreset) {
    if (!VALID_LIGHT_PRESETS.includes(nextPreset)) return;
    window.__ag_last_boot_preset = nextPreset;
    const pairedDark = LIGHT_TO_DARK_PRESET[nextPreset];
    if (pairedDark) {
      window.__ag_last_boot_dark_preset = pairedDark;
    }
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-color-flavor', nextPreset);
      if (pairedDark) {
        Storage.prototype.setItem.call(localStorage, 'theme-dark-flavor', pairedDark);
      }
    } catch (e) {}
    syncThemePreset();
    if (typeof window.__agRequestMetrics === 'function') {
      try {
        window.__agRequestMetrics('preset:' + nextPreset);
      } catch (e) {}
    }
  }

  function applyDarkPreset(nextDarkPreset) {
    if (!VALID_DARK_PRESETS.includes(nextDarkPreset)) return;
    window.__ag_last_boot_dark_preset = nextDarkPreset;
    const pairedLight = DARK_TO_LIGHT_PRESET[nextDarkPreset];
    if (pairedLight) {
      window.__ag_last_boot_preset = pairedLight;
    }
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-dark-flavor', nextDarkPreset);
      if (pairedLight) {
        Storage.prototype.setItem.call(localStorage, 'theme-color-flavor', pairedLight);
      }
    } catch (e) {}
    syncThemePreset();
    if (typeof window.__agRequestMetrics === 'function') {
      try {
        window.__agRequestMetrics('darkPreset:' + nextDarkPreset);
      } catch (e) {}
    }
  }

  function applyThemeMode(nextMode) {
    const targetIsDark = nextMode === 'dark';
    const targetEnum = targetIsDark ? 3 : 2;
    try {
      if (targetIsDark) {
        const curLight = normalizeLightPreset(
          document.documentElement.getAttribute('data-ag-preset') ||
            Storage.prototype.getItem.call(localStorage, 'theme-color-flavor') ||
            NORM_DEFAULT_PRESET
        );
        const pairedDark = LIGHT_TO_DARK_PRESET[curLight];
        if (pairedDark) {
          window.__ag_last_boot_dark_preset = pairedDark;
          Storage.prototype.setItem.call(localStorage, 'theme-dark-flavor', pairedDark);
          document.documentElement.setAttribute('data-ag-dark-preset', pairedDark);
          if (typeof window.__agRequestMetrics === 'function') {
            window.__agRequestMetrics('darkPreset:' + pairedDark);
          }
        }
      } else {
        const curDark = normalizeDarkPreset(
          document.documentElement.getAttribute('data-ag-dark-preset') ||
            Storage.prototype.getItem.call(localStorage, 'theme-dark-flavor') ||
            NORM_DEFAULT_DARK_PRESET
        );
        const pairedLight = DARK_TO_LIGHT_PRESET[curDark];
        if (pairedLight) {
          window.__ag_last_boot_preset = pairedLight;
          Storage.prototype.setItem.call(localStorage, 'theme-color-flavor', pairedLight);
          document.documentElement.setAttribute('data-ag-preset', pairedLight);
          if (typeof window.__agRequestMetrics === 'function') {
            window.__agRequestMetrics('preset:' + pairedLight);
          }
        }
      }
    } catch (e) {}
    let handled = false;
    try {
      const root = document.getElementById('root');
      if (root) {
        const fk = Object.keys(root).find(
          (k) => k.startsWith('__reactContainer') || k.startsWith('__reactFiber')
        );
        if (fk && root[fk]) {
          const seen = new Set();
          const stack = [root[fk]];
          let steps = 0;
          let themeModeProvider = null;
          let commandsService = null;
          while (stack.length > 0 && steps < 10000) {
            const node = stack.pop();
            steps++;
            if (!node || seen.has(node)) continue;
            seen.add(node);
            const val = node.memoizedProps && node.memoizedProps.value;
            if (val && typeof val === 'object') {
              if (!themeModeProvider && val.themeModeProvider && typeof val.themeModeProvider.pushUpdate === 'function') {
                themeModeProvider = val.themeModeProvider;
              }
              if (
                !commandsService &&
                val.core &&
                val.core.commandsService &&
                typeof val.core.commandsService.executeCommand === 'function'
              ) {
                commandsService = val.core.commandsService;
              }
              if (themeModeProvider && commandsService) break;
            }
            if (node.child) stack.push(node.child);
            if (node.sibling) stack.push(node.sibling);
          }
          if (themeModeProvider) {
            themeModeProvider.pushUpdate(targetEnum);
            handled = true;
          } else if (commandsService) {
            const curDark = document.documentElement.getAttribute('data-ag-theme-mode') === 'dark';
            if (curDark !== targetIsDark) {
              commandsService.executeCommand('toggleTheme');
            }
            handled = true;
          }
        }
      }
    } catch (e) {}
    if (!handled) {
      document.documentElement.setAttribute('data-ag-theme-mode', targetIsDark ? 'dark' : 'light');
      if (document.body) {
        document.body.classList.toggle('dark', targetIsDark);
        document.body.classList.toggle('dark-theme', targetIsDark);
        document.body.classList.toggle('theme-dark', targetIsDark);
        document.body.classList.toggle('theme-light', !targetIsDark);
      }
    }
    requestAnimationFrame(() => syncThemePreset());
    setTimeout(() => syncThemePreset(), 60);
  }

  function applyGlassOpacity(nextVal, persistNow = true) {
    const clamped = normalizeGlassOpacity(nextVal);
    window.__ag_last_boot_glass_opacity = clamped;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-ios27-glass-opacity', clamped.toFixed(2));
    } catch (e) {}
    syncGlassOpacityVars(clamped);
    if (persistNow && typeof window.__agRequestMetrics === 'function') {
      try {
        window.__agRequestMetrics('glassOpacity:' + clamped.toFixed(2));
      } catch (e) {}
    }
    return clamped;
  }

  function applyIosTint(nextColor, nextStrength, persistNow = true) {
    const isDark = detectThemeIsDark();
    let curColor = DEFAULT_IOS_TINT_COLOR;
    let curStrength = DEFAULT_IOS_TINT_STRENGTH;
    try {
      const sc = Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-color');
      const ss = Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-strength');
      if (sc !== null) curColor = sc;
      if (ss !== null) curStrength = ss;
    } catch (e) {}
    const spec = normalizeIosTintSpec(nextColor !== undefined ? nextColor : curColor, isDark);
    const strength = normalizeIosTintStrength(nextStrength !== undefined ? nextStrength : curStrength);
    window.__ag_last_boot_tint_color = spec.stored;
    window.__ag_last_boot_tint_strength = strength;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-ios27-tint-color', spec.stored);
      Storage.prototype.setItem.call(localStorage, 'theme-ios27-tint-strength', String(strength));
    } catch (e) {}
    const res = syncIosTintVars(spec.stored, strength, isDark);
    syncThemePreset();
    if (persistNow && typeof window.__agRequestMetrics === 'function') {
      try {
        window.__agRequestMetrics('iosTint:' + (spec.isAuto ? 'auto' : spec.hex) + '|' + strength);
      } catch (e) {}
    }
    return res;
  }

  window.__ag_apply_light_preset = applyLightPreset;
  window.__ag_apply_dark_preset = applyDarkPreset;
  window.__ag_apply_theme_mode = applyThemeMode;
  window.__ag_apply_glass_opacity = applyGlassOpacity;
  window.__ag_apply_ios_tint = applyIosTint;

  function setupNativeLangObserver() {
    try {
      if (window.__ag_lang_observer) {
        try {
          window.__ag_lang_observer.disconnect();
        } catch (e) {}
        window.__ag_lang_observer = null;
      }
      let lastReportedLang = '';
      const syncFromNativeLang = () => {
        try {
          const isZh = isNativeZh();
          const langCode = isZh ? 'zh' : 'en';
          const existingRow = document.getElementById('ag-settings-preset-row');
          if (existingRow && existingRow.getAttribute('data-ag-lang') !== langCode) {
            syncSettingsRowLocale(existingRow);
            syncGlassOpacityVars();
          }
          if (langCode !== lastReportedLang) {
            lastReportedLang = langCode;
            if (typeof window.__agRequestMetrics === 'function') {
              try {
                window.__agRequestMetrics('lang:' + langCode);
              } catch (e) {}
            }
          }
        } catch (e) {}
      };
      if (typeof MutationObserver !== 'undefined' && document.documentElement) {
        const obs = new MutationObserver(syncFromNativeLang);
        obs.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
        window.__ag_lang_observer = obs;
      }
      syncFromNativeLang();
    } catch (e) {}
  }

  window.__ag_settings_preset_click_fn = (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-ag-set-preset]') : null;
    if (btn) {
      e.preventDefault();
      e.stopPropagation();
      applyLightPreset(btn.getAttribute('data-ag-set-preset'));
      return;
    }
    const dbtn = e.target && e.target.closest ? e.target.closest('[data-ag-set-dark-preset]') : null;
    if (dbtn) {
      e.preventDefault();
      e.stopPropagation();
      applyDarkPreset(dbtn.getAttribute('data-ag-set-dark-preset'));
    }
  };

  window.__ag_tt_click_fn = (e) => {
    const mbtn = e.target && e.target.closest ? e.target.closest('[data-ag-set-theme-mode]') : null;
    if (mbtn) {
      e.preventDefault();
      e.stopPropagation();
      applyThemeMode(mbtn.getAttribute('data-ag-set-theme-mode'));
      return;
    }
    const btn = e.target && e.target.closest ? e.target.closest('[data-ag-set-preset]') : null;
    if (btn) {
      e.preventDefault();
      e.stopPropagation();
      applyLightPreset(btn.getAttribute('data-ag-set-preset'));
      return;
    }
    const dbtn = e.target && e.target.closest ? e.target.closest('[data-ag-set-dark-preset]') : null;
    if (dbtn) {
      e.preventDefault();
      e.stopPropagation();
      applyDarkPreset(dbtn.getAttribute('data-ag-set-dark-preset'));
    }
  };

  const SETTINGS_LOCALE = {
    zh: {
      themeTitle: '内置主题',
      themeDescLight: '当前浅色模式 · 原生可在下方「浅色主题」改色',
      themeDescDark: '当前深色模式 · 原生可在下方「深色主题」改色',
      native: '原生',
      warmPaper: '夏日暖橙',
      iceBlue: '清透冰蓝',
      darkGray: '极夜炭灰',
      darkBlue: '暗夜深蓝',
      glassTitle: 'Liquid Glass 玻璃透明度',
      glassDesc: '实时热调节 ios27 液态玻璃通透质感（超透 ↔ 雾化）',
      glassEdgeLow: '超透',
      glassEdgeHigh: '雾化',
      glassAria: 'ios27 玻璃透明度',
      tintTitle: 'ios27 自主调色',
      tintDesc: '基于黑白磨砂底座实时染色（浅色默认黑 / 深色默认白，默认 20%，滑至 0% 即纯净无色）',
      tintSwatchesAria: '快捷调色板',
      tintMono: '默认黑白（浅色黑 / 深色白）',
      tintBlue: '苹果蓝 #007AFF',
      tintAmber: '琥珀橙 #D97757',
      tintEmerald: '翡翠绿 #10B981',
      tintViolet: '极光紫 #8B5CF6',
      tintRose: '玫瑰粉 #EC4899',
      tintPickerTitle: '自由取色',
      tintPickerAria: '自定义颜色',
      tintSliderAria: 'ios27 染色浓度'
    },
    en: {
      themeTitle: 'Built-in Theme',
      themeDescLight: 'Light mode · Choose "Native" to use Light Theme below',
      themeDescDark: 'Dark mode · Choose "Native" to use Dark Theme below',
      native: 'Native',
      warmPaper: 'Warm Paper',
      iceBlue: 'Ice Blue',
      darkGray: 'Dark Gray',
      darkBlue: 'Dark Blue',
      glassTitle: 'Liquid Glass Opacity',
      glassDesc: 'Adjust ios27 Liquid Glass translucency in real time (Clear ↔ Frosted)',
      glassEdgeLow: 'Clear',
      glassEdgeHigh: 'Frosted',
      glassAria: 'ios27 Liquid Glass opacity',
      tintTitle: 'ios27 Custom Tint',
      tintDesc: 'Tint the monochrome frosted base (Black in light / White in dark, 0% = pure mono)',
      tintSwatchesAria: 'Tint swatches',
      tintMono: 'Default Mono (Black in light / White in dark)',
      tintBlue: 'Apple Blue #007AFF',
      tintAmber: 'Amber #D97757',
      tintEmerald: 'Emerald #10B981',
      tintViolet: 'Violet #8B5CF6',
      tintRose: 'Rose #EC4899',
      tintPickerTitle: 'Custom Color',
      tintPickerAria: 'Custom color',
      tintSliderAria: 'ios27 tint strength'
    }
  };

  function syncSettingsRowLocale(row) {
    if (!row) return;
    const lang = isNativeZh() ? 'zh' : 'en';
    const t = SETTINGS_LOCALE[lang];
    row.setAttribute('data-ag-lang', lang);
    const setText = (sel, txt) => {
      const el = row.querySelector(sel);
      if (el && el.textContent !== txt) el.textContent = txt;
    };
    const setAttr = (sel, attr, val) => {
      const el = row.querySelector(sel);
      if (el && el.getAttribute(attr) !== val) el.setAttribute(attr, val);
    };
    setText('[data-ag-lbl="themeTitle"]', t.themeTitle);
    setText('[data-ag-lbl="themeDescLight"]', t.themeDescLight);
    setText('[data-ag-lbl="themeDescDark"]', t.themeDescDark);
    setText('[data-ag-set-preset="native"]', t.native);
    setText('[data-ag-set-preset="warm-paper"]', t.warmPaper);
    setText('[data-ag-set-preset="ice-blue"]', t.iceBlue);
    setText('[data-ag-set-dark-preset="native"]', t.native);
    setText('[data-ag-set-dark-preset="dark-gray"]', t.darkGray);
    setText('[data-ag-set-dark-preset="dark-blue"]', t.darkBlue);
    setText('[data-ag-lbl="glassTitle"]', t.glassTitle);
    setText('[data-ag-lbl="glassDesc"]', t.glassDesc);
    setText('[data-ag-lbl="glassEdgeLow"]', t.glassEdgeLow);
    setText('[data-ag-lbl="glassEdgeHigh"]', t.glassEdgeHigh);
    setAttr('#ag-ios27-glass-slider', 'aria-label', t.glassAria);
    setText('[data-ag-lbl="tintTitle"]', t.tintTitle);
    setText('[data-ag-lbl="tintDesc"]', t.tintDesc);
    setAttr('.ag-tint-swatches', 'aria-label', t.tintSwatchesAria);
    setAttr('[data-ag-tint-swatch="mono"]', 'title', t.tintMono);
    setAttr('[data-ag-tint-swatch="#007AFF"]', 'title', t.tintBlue);
    setAttr('[data-ag-tint-swatch="#D97757"]', 'title', t.tintAmber);
    setAttr('[data-ag-tint-swatch="#10B981"]', 'title', t.tintEmerald);
    setAttr('[data-ag-tint-swatch="#8B5CF6"]', 'title', t.tintViolet);
    setAttr('[data-ag-tint-swatch="#EC4899"]', 'title', t.tintRose);
    setAttr('.ag-tint-picker-wrap', 'title', t.tintPickerTitle);
    setAttr('#ag-ios27-tint-picker', 'aria-label', t.tintPickerAria);
    setAttr('#ag-ios27-tint-slider', 'aria-label', t.tintSliderAria);
  }

  function findSettingsThemeRow(dialog) {
    const spans = dialog.querySelectorAll('span, div, label, h3, h4');
    let themeAnchor = null;
    for (let i = 0; i < spans.length; i++) {
      const el = spans[i];
      if (el.children.length > 0) continue;
      const txt = (el.textContent || '').trim();
      if (txt === '主题模式' || txt === '主题' || txt === '主題' || txt === 'Theme') {
        themeAnchor = el;
        break;
      }
    }
    if (!themeAnchor) return null;
    const rowContainer = themeAnchor.closest('div.flex.items-center.justify-between') || themeAnchor.parentElement?.parentElement;
    if (!rowContainer || !rowContainer.parentElement) return null;
    return { themeAnchor, rowContainer };
  }

  function mountSettingsThemeSwitcher() {
    try {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return;
      const staleLangSwitch = dialog.querySelector('#ag-settings-lang-switch');
      if (staleLangSwitch) staleLangSwitch.remove();
      const existingRow = dialog.querySelector('#ag-settings-preset-row');
      if (existingRow) {
        if (existingRow.getAttribute('data-ag-ver') === 'theme-switcher-v10') {
          const targetLang = isNativeZh() ? 'zh' : 'en';
          if (existingRow.getAttribute('data-ag-lang') !== targetLang) {
            syncSettingsRowLocale(existingRow);
          }
          if (document.documentElement.getAttribute('data-ag-tint-dragging') !== 'true') {
            syncGlassOpacityVars();
            syncIosTintVars();
          }
          return;
        }
        existingRow.remove();
      }
      const found = findSettingsThemeRow(dialog);
      if (!found) return;
      const { rowContainer } = found;

      const curAlpha = syncGlassOpacityVars();
      const curTint = syncIosTintVars();
      const row = document.createElement('div');
      row.id = 'ag-settings-preset-row';
      row.className = 'ag-settings-preset-row';
      row.setAttribute('data-ag-ver', 'theme-switcher-v10');
      row.innerHTML =
        '<div class="ag-settings-preset-main">' +
        '<div class="ag-settings-preset-info">' +
        '<span class="ag-settings-preset-title" data-ag-lbl="themeTitle">内置主题</span>' +
        '<span class="ag-settings-preset-desc ag-preset-light-only" data-ag-lbl="themeDescLight">当前浅色模式 · 原生可在下方「浅色主题」改色</span>' +
        '<span class="ag-settings-preset-desc ag-preset-dark-only" data-ag-lbl="themeDescDark">当前深色模式 · 原生可在下方「深色主题」改色</span>' +
        '</div>' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex-shrink:0;max-width:100%">' +
        '<div class="ag-tt-preset-group ag-settings-preset-btns ag-preset-light-only">' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-preset="native">原生</button>' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-preset="ios-27-mono">ios27</button>' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-preset="warm-paper">夏日暖橙</button>' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-preset="ice-blue">清透冰蓝</button>' +
        '</div>' +
        '<div class="ag-tt-preset-group ag-settings-preset-btns ag-preset-dark-only">' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-dark-preset="native">原生</button>' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-dark-preset="ios-27-mono">ios27</button>' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-dark-preset="dark-gray">极夜炭灰</button>' +
        '<button type="button" class="ag-tt-preset-btn" data-ag-set-dark-preset="dark-blue">暗夜深蓝</button>' +
        '</div>' +
        '</div>' +
        '</div>' +
        '<div id="ag-settings-glass-row" class="ag-settings-glass-row ag-ios27-only">' +
        '<div class="ag-settings-preset-info">' +
        '<span class="ag-settings-preset-title" data-ag-lbl="glassTitle">Liquid Glass 玻璃透明度</span>' +
        '<span class="ag-settings-preset-desc" data-ag-lbl="glassDesc">实时热调节 ios27 液态玻璃通透质感（超透 ↔ 雾化）</span>' +
        '</div>' +
        '<div class="ag-glass-slider-wrap">' +
        '<span class="ag-glass-edge-lbl" data-ag-lbl="glassEdgeLow">超透</span>' +
        '<input type="range" id="ag-ios27-glass-slider" class="ag-glass-slider" min="0.20" max="0.92" step="0.02" value="' +
        curAlpha.toFixed(2) +
        '" aria-label="ios27 玻璃透明度" />' +
        '<span class="ag-glass-edge-lbl" data-ag-lbl="glassEdgeHigh">雾化</span>' +
        '<span id="ag-ios27-glass-value" class="ag-glass-val-badge">' +
        formatGlassOpacityLabel(curAlpha) +
        '</span>' +
        '</div>' +
        '</div>' +
        '<div id="ag-settings-tint-row" class="ag-settings-glass-row ag-ios27-only">' +
        '<div class="ag-settings-preset-info">' +
        '<span class="ag-settings-preset-title" data-ag-lbl="tintTitle">ios27 自主调色</span>' +
        '<span class="ag-settings-preset-desc" data-ag-lbl="tintDesc">基于黑白磨砂底座实时染色（浅色默认黑 / 深色默认白，默认 20%，滑至 0% 即纯净无色）</span>' +
        '</div>' +
        '<div class="ag-tint-controls">' +
        '<div class="ag-tint-swatches" role="group" aria-label="快捷调色板">' +
        '<button type="button" class="ag-tint-swatch is-mono" data-ag-tint-swatch="mono" title="默认黑白（浅色黑 / 深色白）" aria-label="默认黑白"></button>' +
        '<button type="button" class="ag-tint-swatch" data-ag-tint-swatch="#007AFF" style="background-color:#007AFF" title="苹果蓝 #007AFF" aria-label="苹果蓝"></button>' +
        '<button type="button" class="ag-tint-swatch" data-ag-tint-swatch="#D97757" style="background-color:#D97757" title="琥珀橙 #D97757" aria-label="琥珀橙"></button>' +
        '<button type="button" class="ag-tint-swatch" data-ag-tint-swatch="#10B981" style="background-color:#10B981" title="翡翠绿 #10B981" aria-label="翡翠绿"></button>' +
        '<button type="button" class="ag-tint-swatch" data-ag-tint-swatch="#8B5CF6" style="background-color:#8B5CF6" title="极光紫 #8B5CF6" aria-label="极光紫"></button>' +
        '<button type="button" class="ag-tint-swatch" data-ag-tint-swatch="#EC4899" style="background-color:#EC4899" title="玫瑰粉 #EC4899" aria-label="玫瑰粉"></button>' +
        '</div>' +
        '<label class="ag-tint-picker-wrap" title="自由取色">' +
        '<input type="color" id="ag-ios27-tint-picker" class="ag-tint-picker" value="' +
        curTint.color +
        '" aria-label="自定义颜色" />' +
        '<span id="ag-ios27-tint-hex" class="ag-tint-picker-label">' +
        curTint.color +
        '</span>' +
        '</label>' +
        '<input type="range" id="ag-ios27-tint-slider" class="ag-glass-slider ag-tint-slider" min="0" max="100" step="5" value="' +
        curTint.strength +
        '" aria-label="ios27 染色浓度" />' +
        '<span id="ag-ios27-tint-value" class="ag-glass-val-badge">' +
        curTint.strength + '%' +
        '</span>' +
        '</div>' +
        '</div>';
      syncSettingsRowLocale(row);
      row.addEventListener('click', (e) => {
        const swatchBtn = e.target && e.target.closest ? e.target.closest('[data-ag-tint-swatch]') : null;
        if (swatchBtn) {
          e.preventDefault();
          e.stopPropagation();
          const sw = swatchBtn.getAttribute('data-ag-tint-swatch');
          const curS = normalizeIosTintStrength(
            Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-strength') ?? DEFAULT_IOS_TINT_STRENGTH
          );
          const nextS = curS > 0 ? curS : 20;
          if (sw === 'mono') {
            applyIosTint('AUTO', nextS, true);
          } else {
            applyIosTint(sw, nextS, true);
          }
          return;
        }
        if (
          e.target &&
          (e.target.id === 'ag-ios27-glass-slider' ||
            e.target.id === 'ag-ios27-tint-slider' ||
            e.target.id === 'ag-ios27-tint-picker')
        ) {
          return;
        }
        if (typeof window.__ag_settings_preset_click_fn === 'function') {
          window.__ag_settings_preset_click_fn(e);
        }
      });
      const sliderEl = row.querySelector('#ag-ios27-glass-slider');
      if (sliderEl) {
        let persistTimer = null;
        sliderEl.addEventListener('input', (e) => {
          const val = applyGlassOpacity(e.target.value, false);
          if (persistTimer) clearTimeout(persistTimer);
          persistTimer = setTimeout(() => {
            persistTimer = null;
            applyGlassOpacity(val, true);
          }, 150);
        });
        sliderEl.addEventListener('change', (e) => {
          if (persistTimer) {
            clearTimeout(persistTimer);
            persistTimer = null;
          }
          applyGlassOpacity(e.target.value, true);
        });
      }
      const tintPickerEl = row.querySelector('#ag-ios27-tint-picker');
      const tintSliderEl = row.querySelector('#ag-ios27-tint-slider');
      let tintPersistTimer = null;
      let dragRootTimer = null;
      let dragRootRunning = false;
      let dragRootDirty = false;
      let dragLastColor = null;
      let dragLastStrength = null;
      const clearDragState = () => {
        if (dragRootTimer) {
          clearTimeout(dragRootTimer);
          dragRootTimer = null;
        }
        dragRootDirty = false;
        document.documentElement.removeAttribute('data-ag-tint-dragging');
      };
      const flushDragRootPreview = () => {
        if (dragLastColor === null || dragLastStrength === null) return;
        const isDark = detectThemeIsDark();
        const spec = normalizeIosTintSpec(dragLastColor, isDark);
        const strength = normalizeIosTintStrength(dragLastStrength);
        writeRootTintVars(spec.hex, getTintContrastFg(spec.hex), strength, strength > 0);
      };
      const scheduleDragRootPreview = () => {
        dragRootDirty = true;
        if (dragRootTimer || dragRootRunning) return;
        dragRootTimer = setTimeout(() => {
          dragRootTimer = null;
          if (!dragRootDirty) return;
          dragRootDirty = false;
          dragRootRunning = true;
          requestAnimationFrame(() => {
            flushDragRootPreview();
            setTimeout(() => {
              dragRootRunning = false;
              if (dragRootDirty) scheduleDragRootPreview();
            }, 80);
          });
        }, 40);
      };
      const scheduleTintPersist = (col, str) => {
        if (tintPersistTimer) clearTimeout(tintPersistTimer);
        tintPersistTimer = setTimeout(() => {
          tintPersistTimer = null;
          clearDragState();
          dragLastColor = null;
          dragLastStrength = null;
          applyIosTint(col, str, true);
        }, 320);
      };
      const handleTintDragInput = (rawColor, rawStrength) => {
        const isDark = detectThemeIsDark();
        const spec = normalizeIosTintSpec(rawColor, isDark);
        const strength = normalizeIosTintStrength(rawStrength);
        // Immediate 0.5ms control UI feedback without synchronous :root recalc
        syncTintControlElements(spec, strength, isDark, false);
        if (document.documentElement.getAttribute('data-ag-tint-dragging') !== 'true') {
          document.documentElement.setAttribute('data-ag-tint-dragging', 'true');
        }
        dragLastColor = spec.stored;
        dragLastStrength = strength;
        scheduleDragRootPreview();
        scheduleTintPersist(spec.stored, strength);
      };
      if (tintPickerEl) {
        tintPickerEl.addEventListener('input', (e) => {
          const curS =
            dragLastStrength !== null
              ? dragLastStrength
              : normalizeIosTintStrength(
                  Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-strength') ?? DEFAULT_IOS_TINT_STRENGTH
                );
          const nextS = curS > 0 ? curS : 20;
          if (tintSliderEl && tintSliderEl.value !== String(nextS)) {
            tintSliderEl.value = String(nextS);
          }
          handleTintDragInput(e.target.value, nextS);
        });
        tintPickerEl.addEventListener('change', (e) => {
          if (tintPersistTimer) {
            clearTimeout(tintPersistTimer);
            tintPersistTimer = null;
          }
          clearDragState();
          dragLastColor = null;
          dragLastStrength = null;
          const curS = normalizeIosTintStrength(
            tintSliderEl
              ? tintSliderEl.value
              : Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-strength') ?? DEFAULT_IOS_TINT_STRENGTH
          );
          applyIosTint(e.target.value, curS > 0 ? curS : 20, true);
        });
      }
      if (tintSliderEl) {
        tintSliderEl.addEventListener('input', (e) => {
          const curCol =
            dragLastColor !== null
              ? dragLastColor
              : Storage.prototype.getItem.call(localStorage, 'theme-ios27-tint-color') || DEFAULT_IOS_TINT_COLOR;
          handleTintDragInput(curCol, e.target.value);
        });
        tintSliderEl.addEventListener('change', (e) => {
          if (tintPersistTimer) {
            clearTimeout(tintPersistTimer);
            tintPersistTimer = null;
          }
          clearDragState();
          dragLastColor = null;
          dragLastStrength = null;
          applyIosTint(undefined, e.target.value, true);
        });
      }
      rowContainer.after(row);
      syncGlassOpacityVars();
      syncIosTintVars();
    } catch (e) {}
  }
  window.__ag_mount_settings_fn = mountSettingsThemeSwitcher;
  if (document.body) {
    mountSettingsThemeSwitcher();
  }

  function ensureMetricsTooltip() {
    let tt = document.getElementById('ag-live-metrics-tooltip');
    if (tt && !tt.__ag_v2_delegated) {
      tt.remove();
      tt = null;
    }
    if (!tt && document.body) {
      tt = document.createElement('div');
      tt.id = 'ag-live-metrics-tooltip';
      if (window.__ag_last_metrics && window.__ag_last_metrics.tooltipHtml) {
        tt.innerHTML = window.__ag_last_metrics.tooltipHtml;
      }
      document.body.appendChild(tt);
    } else if (tt && tt.parentElement !== document.body && document.body) {
      document.body.appendChild(tt);
    }
    if (tt && !tt.__ag_events_bound) {
      tt.__ag_events_bound = true;
      tt.__ag_v2_delegated = true;
      tt.addEventListener('mouseenter', () => {
        if (window.__ag_tt_hide_timer) {
          clearTimeout(window.__ag_tt_hide_timer);
          window.__ag_tt_hide_timer = null;
        }
      });
      tt.addEventListener('mouseleave', () => {
        if (window.__ag_tt_hide_timer) clearTimeout(window.__ag_tt_hide_timer);
        window.__ag_tt_hide_timer = setTimeout(() => {
          tt.removeAttribute('data-visible');
        }, 140);
      });
      tt.addEventListener('click', (e) => {
        if (typeof window.__ag_tt_click_fn === 'function') {
          window.__ag_tt_click_fn(e);
        }
      });
    }
    return tt;
  }

  function findFooterRow(box) {
    if (!box) return null;
    const directFooter = box.querySelector('.agy-composer-footer');
    if (directFooter && directFooter.children.length >= 2) {
      return directFooter;
    }
    const rows = box.querySelectorAll('div.flex.w-full.items-center.justify-between');
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (r.getAttribute('data-testid') === 'input-box-bottom-toolbar') continue;
      if (r.querySelector('[data-testid="model-selector-trigger"], [data-testid="send-button"]')) {
        return r;
      }
    }
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (r.getAttribute('data-testid') !== 'input-box-bottom-toolbar') return r;
    }
    return directFooter || null;
  }

  function measureNaturalLeftWidth(leftGroup) {
    let w = 0;
    for (let i = 0; i < leftGroup.children.length; i++) {
      const ch = leftGroup.children[i];
      if (ch.id === 'ag-live-metrics-pill') continue;
      const cw = Math.max(ch.offsetWidth || 0, ch.scrollWidth || 0);
      if (cw > 0) w += cw;
    }
    return w;
  }

  function ensureMetricsPill(forceLayout = false) {
    if (!MODULES.metrics) {
      const existing = document.getElementById('ag-live-metrics-pill');
      if (existing) existing.style.display = 'none';
      return null;
    }
    const box = document.getElementById(SELECTORS.inputBoxId);
    if (!box) return null;
    const bottomRow = findFooterRow(box);
    if (!bottomRow || !bottomRow.children[0]) return null;
    const leftGroup = bottomRow.children[0];
    const rightGroup = bottomRow.children[1] || null;

    let pill = document.getElementById('ag-live-metrics-pill');
    let isNewPill = false;
    if (!pill) {
      isNewPill = true;
      pill = document.createElement('div');
      pill.id = 'ag-live-metrics-pill';
      pill.innerHTML = '<span id="ag-live-metrics-text"></span>';
      pill.addEventListener('mouseenter', () => {
        if (window.__ag_tt_hide_timer) {
          clearTimeout(window.__ag_tt_hide_timer);
          window.__ag_tt_hide_timer = null;
        }
        const tt = ensureMetricsTooltip();
        if (!tt || !tt.innerHTML) return;
        const r = pill.getBoundingClientRect();
        const ttWidth = Math.min(540, Math.max(370, tt.offsetWidth || 420));
        const left = Math.max(12, Math.min(r.left, window.innerWidth - ttWidth - 16));
        const bottomPx = Math.min(window.innerHeight - r.top + 8, window.innerHeight - (tt.offsetHeight || 260) - 12);
        tt.style.left = left + 'px';
        tt.style.bottom = Math.max(8, bottomPx) + 'px';
        tt.setAttribute('data-visible', '1');
      });
      pill.addEventListener('mouseleave', () => {
        if (window.__ag_tt_hide_timer) clearTimeout(window.__ag_tt_hide_timer);
        window.__ag_tt_hide_timer = setTimeout(() => {
          const tt = document.getElementById('ag-live-metrics-tooltip');
          if (tt) tt.removeAttribute('data-visible');
        }, 160);
      });
    }

    if (
      typeof ResizeObserver !== 'undefined' &&
      (window.__ag_metrics_ro_target !== bottomRow || window.__ag_metrics_ro_ver !== PATCH_VERSION)
    ) {
      if (window.__ag_metrics_ro) {
        try {
          window.__ag_metrics_ro.disconnect();
        } catch (e) {}
      }
      window.__ag_metrics_ro_target = bottomRow;
      window.__ag_metrics_ro_ver = PATCH_VERSION;
      window.__ag_last_row_width = -1;
      window.__ag_last_row_sig = '';
      window.__ag_metrics_ro = new ResizeObserver(() => {
        if (window.__ag_metrics_raf) return;
        window.__ag_metrics_raf = requestAnimationFrame(() => {
          window.__ag_metrics_raf = 0;
          const w = bottomRow.clientWidth || 0;
          const rg = bottomRow.children[1] || null;
          const rw = rg ? rg.offsetWidth || 0 : 0;
          const layoutSig = w + '|' + rw;
          if (w > 0 && layoutSig !== window.__ag_last_row_sig) {
            window.__ag_last_row_width = w;
            window.__ag_last_row_sig = layoutSig;
            if (typeof window.__ag_ensure_metrics_pill_fn === 'function') {
              window.__ag_ensure_metrics_pill_fn(true);
            }
          }
        });
      });
      window.__ag_metrics_ro.observe(bottomRow);
      if (rightGroup) window.__ag_metrics_ro.observe(rightGroup);
    }

    const isMountedHere =
      pill.parentElement === leftGroup || (bottomRow.parentElement && pill.parentElement === bottomRow.parentElement);
    if (!forceLayout && !isNewPill && isMountedHere) {
      return pill;
    }

    const rowW = bottomRow.clientWidth || 0;
    if (rowW <= 0) return pill;
    window.__ag_last_row_width = rowW;
    window.__ag_last_row_sig = rowW + '|' + (rightGroup ? rightGroup.offsetWidth || 0 : 0);

    const textEl = pill.querySelector('#ag-live-metrics-text');
    const prevMode = pill.getAttribute('data-ag-row-mode') || 'middle';
    const isIosActive = document.documentElement.hasAttribute('data-ag-active-ios');
    let useBottomRow = false;

    if (isIosActive) {
      let lastLeftRight = leftGroup.getBoundingClientRect().left;
      for (let i = 0; i < leftGroup.children.length; i++) {
        const ch = leftGroup.children[i];
        if (ch.id === 'ag-live-metrics-pill') continue;
        const rc = ch.getBoundingClientRect();
        if (rc.width > 0 && rc.right > lastLeftRight) lastLeftRight = rc.right;
      }
      const rightEdgeLeft = rightGroup ? rightGroup.getBoundingClientRect().left : bottomRow.getBoundingClientRect().right;
      const realGap = rightEdgeLeft - lastLeftRight;

      if (prevMode !== 'bottom' && pill.style.display !== 'none') {
        try {
          const cs = getComputedStyle(pill);
          const pl = parseFloat(cs.paddingLeft) || 0;
          const pr = parseFloat(cs.paddingRight) || 0;
          const bl = parseFloat(cs.borderLeftWidth) || 0;
          const br = parseFloat(cs.borderRightWidth) || 0;
          const ml = parseFloat(cs.marginLeft);
          if (pl + pr + bl + br > 0) window.__ag_metrics_ios_chrome = pl + pr + bl + br;
          if (Number.isFinite(ml)) window.__ag_metrics_ios_left_gap = ml;
        } catch (e) {}
      }

      let trueTextW = 0;
      if (textEl && pill.style.display !== 'none') {
        try {
          const range = document.createRange();
          range.selectNodeContents(textEl);
          trueTextW = range.getBoundingClientRect().width || 0;
        } catch (e) {}
        if (!(trueTextW > 0)) trueTextW = textEl.scrollWidth || 0;
        if (trueTextW > 0) window.__ag_metrics_ios_text_w = trueTextW;
      }

      const leftGap = Number.isFinite(window.__ag_metrics_ios_left_gap) ? window.__ag_metrics_ios_left_gap : 4;
      const chrome = window.__ag_metrics_ios_chrome > 0 ? window.__ag_metrics_ios_chrome : 9;
      const effectiveTextW = trueTextW > 0 ? trueTextW : (window.__ag_metrics_ios_text_w || 250);
      const neededGap =
        leftGap + Math.ceil(effectiveTextW + chrome) + leftGap + (prevMode === 'bottom' ? IOS_HYSTERESIS_PX : 0);
      useBottomRow = realGap < neededGap;
    } else {
      const leftW = measureNaturalLeftWidth(leftGroup);
      const rightW = rightGroup ? rightGroup.offsetWidth || 0 : 0;
      const availMiddleW = rowW - leftW - rightW - 8;

      let naturalTextW = window.__ag_metrics_text_width || 0;
      if (textEl && pill.style.display !== 'none') {
        const curHtml = textEl.innerHTML;
        if (naturalTextW <= 0 || window.__ag_metrics_text_sig !== curHtml) {
          const sw = textEl.scrollWidth || 0;
          if (sw > 0) {
            naturalTextW = sw + 16;
            window.__ag_metrics_text_width = naturalTextW;
            window.__ag_metrics_text_sig = curHtml;
          }
        }
      }
      const baseNeededW = naturalTextW > 0 ? naturalTextW : 250;
      const minRequiredW = Math.max(MIDDLE_MIN_FLOOR_PX, prevMode === 'bottom' ? baseNeededW + HYSTERESIS_PX : baseNeededW);

      useBottomRow = availMiddleW < minRequiredW;
    }

    const rowMode = useBottomRow ? 'bottom' : 'middle';

    if (bottomRow.getAttribute('data-ag-row-mode') !== rowMode) {
      bottomRow.setAttribute('data-ag-row-mode', rowMode);
    }
    if (pill.getAttribute('data-ag-row-mode') !== rowMode) {
      pill.setAttribute('data-ag-row-mode', rowMode);
    }

    if (useBottomRow) {
      const cardParent = bottomRow.parentElement;
      if (cardParent && (pill.parentElement !== cardParent || pill.previousElementSibling !== bottomRow)) {
        bottomRow.after(pill);
      }
    } else {
      if (pill.parentElement !== leftGroup) {
        leftGroup.appendChild(pill);
      }
    }

    return pill;
  }

  window.__ag_ensure_metrics_pill_fn = ensureMetricsPill;

  window.__ag_render_metrics = function (payload) {
    try {
      if (!MODULES.metrics) return;
      window.__ag_last_metrics = payload;
      const currentId = extractCascadeId() || '__home__';
      const pill = ensureMetricsPill(false);
      const ttEl = ensureMetricsTooltip();
      if (!pill) return;
      if (!payload || !payload.hasData || (payload.cascadeId !== currentId && payload.cascadeId !== '__home__')) {
        if (pill.style.display !== 'none') pill.style.display = 'none';
        if (ttEl) ttEl.removeAttribute('data-visible');
        return;
      }
      const textEl = pill.querySelector('#ag-live-metrics-text');
      let textChanged = false;
      if (textEl && textEl.innerHTML !== payload.inlineHtml) {
        textEl.innerHTML = payload.inlineHtml;
        textChanged = true;
      }
      if (ttEl && ttEl.innerHTML !== payload.tooltipHtml) {
        ttEl.innerHTML = payload.tooltipHtml;
      }
      if (pill.style.display !== 'inline-flex') {
        pill.style.display = 'inline-flex';
        textChanged = true;
      }
      if (textChanged) {
        ensureMetricsPill(true);
      }
    } catch (e) {}
  };

  function checkRouteAndMountMetrics() {
    try {
      if (document.hidden) return;
      if (document.querySelector('[role="dialog"]')) {
        mountSettingsThemeSwitcher();
      }
      const pathname = window.location.pathname;
      const isChatRoute = pathname.startsWith('/c/');
      const rawCid = extractCascadeId();
      const isHome = pathname === '/' || (!isChatRoute && !rawCid) || (!isChatRoute && !!document.querySelector(SELECTORS.homeGreeting));
      const pageType = isHome ? 'home' : 'chat';
      if (document.documentElement.getAttribute('data-ag-page-type') !== pageType) {
        document.documentElement.setAttribute('data-ag-page-type', pageType);
      }

      if (!MODULES.metrics) {
        const existing = document.getElementById('ag-live-metrics-pill');
        if (existing) existing.style.display = 'none';
        return;
      }

      const cid = rawCid || (document.getElementById(SELECTORS.inputBoxId) ? '__home__' : '');
      if (!cid) return;

      const curModel = extractCurrentModelLabel();
      const watchKey = cid + '|' + curModel;
      if (
        cid !== window.__ag_watched_cascade_id ||
        (window.__ag_last_metrics && window.__ag_last_metrics.isZeroState && watchKey !== window.__ag_watched_key)
      ) {
        window.__ag_watched_cascade_id = cid;
        window.__ag_watched_key = watchKey;
        if (typeof window.__agRequestMetrics === 'function') {
          try {
            window.__agRequestMetrics('session:' + cid + '|' + curModel);
          } catch (e) {}
        }
      } else if (
        window.__ag_last_metrics &&
        (window.__ag_last_metrics.cascadeId === cid || window.__ag_last_metrics.cascadeId === '__home__')
      ) {
        const pill = ensureMetricsPill(false);
        if (pill && window.__ag_last_metrics.hasData && (pill.style.display === 'none' || !pill.style.display)) {
          window.__ag_render_metrics(window.__ag_last_metrics);
        }
      }
    } catch (e) {}
  }

  if (!window.__ag_history_hook_installed) {
    window.__ag_history_hook_installed = true;
    const triggerRouteCheck = () => {
      for (const delay of [0, 60, 180, 400, 800]) {
        setTimeout(() => {
          if (typeof window.__ag_check_route_fn === 'function') window.__ag_check_route_fn();
        }, delay);
      }
    };
    const wrapHistory = (type) => {
      const orig = history[type];
      if (typeof orig !== 'function') return;
      history[type] = function (...args) {
        const ret = orig.apply(this, args);
        triggerRouteCheck();
        return ret;
      };
    };
    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', triggerRouteCheck);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && typeof window.__ag_check_route_fn === 'function') {
        window.__ag_check_route_fn();
      }
    });
  }

  window.__ag_check_route_fn = checkRouteAndMountMetrics;

  if (window.__ag_metrics_route_watcher) {
    try {
      clearInterval(window.__ag_metrics_route_watcher);
    } catch (e) {}
    window.__ag_metrics_route_watcher = null;
  }
  window.__ag_metrics_route_watcher = setInterval(checkRouteAndMountMetrics, 800);
  if (document.body) {
    checkRouteAndMountMetrics();
  }

  // ============================================================================
  // 4. 模型选择按钮与侧栏冗余 Tooltip 抑制
  // ============================================================================
  const RE_MODEL_BTN_TOOLTIP = /^(?:选择模型|SelectModel)(?:(?:Ctrl|Cmd|⌘|Meta)\+\/)?/i;
  function isModelSelectorTrigger(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('[data-testid="model-selector-trigger"]')) return true;
    return !!(el.closest && el.closest('[data-testid="model-selector-trigger"]'));
  }
  function isExpandedSidebarButtonTrigger(el) {
    if (!el || el.nodeType !== 1 || !el.matches) return false;
    if (!el.matches('.agy-button[data-tooltip-id]')) return false;
    if (!el.closest || !el.closest('.bg-sidebar')) return false;
    if (!((el.textContent || '').trim())) return false;
    const rect = el.getBoundingClientRect();
    return !!(rect && rect.width >= 120);
  }
  function findTooltipTriggerById(ttId) {
    if (!ttId) return null;
    try {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(ttId)
        : ttId.replace(/["\\]/g, '\\$&');
      return document.querySelector('[aria-describedby="' + escaped + '"]');
    } catch (e) {
      return null;
    }
  }
  function shouldHideTooltip(tt) {
    const described = findTooltipTriggerById(tt.id);
    if (described) {
      return isModelSelectorTrigger(described) || isExpandedSidebarButtonTrigger(described);
    }
    const compact = (tt.textContent || '').replace(/\s+/g, '');
    if (RE_MODEL_BTN_TOOLTIP.test(compact)) return true;
    try {
      if (document.querySelector('[data-testid="model-selector-trigger"]:hover, [data-testid="model-selector-trigger"]:focus-visible')) {
        return true;
      }
      const active = document.querySelector(
        '.bg-sidebar .agy-button[data-tooltip-id]:hover, .bg-sidebar .agy-button[data-tooltip-id]:focus-visible'
      );
      if (active && isExpandedSidebarButtonTrigger(active)) {
        const side = tt.parentElement && tt.parentElement.getAttribute ? tt.parentElement.getAttribute('data-side') : '';
        if (!side || side === 'right') return true;
      }
    } catch (e) {}
    return false;
  }
  function tagModelSelectorTooltip(el) {
    if (!el || el.nodeType !== 1) return;
    const tt = el.getAttribute && el.getAttribute('role') === 'tooltip' ? el : el.closest ? el.closest('[role="tooltip"]') : null;
    if (!tt) return;
    if (shouldHideTooltip(tt)) {
      if (tt.getAttribute('data-ag-hide-tooltip') !== '1') {
        tt.setAttribute('data-ag-hide-tooltip', '1');
      }
    } else if (tt.hasAttribute('data-ag-hide-tooltip')) {
      tt.removeAttribute('data-ag-hide-tooltip');
    }
  }
  function scanModelTooltipsInTree(root) {
    if (!root || root.nodeType !== 1) return;
    tagModelSelectorTooltip(root);
    if (root.querySelectorAll) {
      const list = root.querySelectorAll('[role="tooltip"]');
      for (let i = 0; i < list.length; i++) tagModelSelectorTooltip(list[i]);
    }
  }
  window.__ag_cleanup_fns.push(() => {
    try {
      document.querySelectorAll('[data-ag-hide-tooltip]').forEach((el) => el.removeAttribute('data-ag-hide-tooltip'));
    } catch (e) {}
  });
  if (document.body) {
    scanModelTooltipsInTree(document.body);
  }

  // ============================================================================
  // 3.5 模型菜单独立 Executor 行 + 二/三级交互选择子菜单（与设置页实时同步，独立于汉化开关）
  // ============================================================================
  const EXEC_EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i;
  const EXEC_LABEL_EFFORT_RE = /^(.*?)\s*\((low|medium|high|xhigh|extra\s+high|max)(?:\s+thinking)?\)\s*$/i;
  const EXEC_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
  const EXEC_EFFORT_DISPLAY = {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra',
    max: 'Max'
  };
  const DEFAULT_EXEC_ROLE_ORDER = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5'];
  const SAFE_ICON_URI_RE = /^(?:data:image\/|https:\/\/|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/)/i;

  function isSpecifiedModelValue(val) {
    return val !== undefined && val !== null && val !== 0 && val !== '' && val !== 'MODEL_UNSPECIFIED';
  }

  function extractExecEffortKey(opt) {
    if (!opt || typeof opt !== 'object') return '';
    if (typeof opt.modelId === 'string') {
      const m = EXEC_EFFORT_SUFFIX_RE.exec(opt.modelId);
      if (m) return m[1].toLowerCase();
    }
    if (typeof opt.label === 'string') {
      const m = EXEC_LABEL_EFFORT_RE.exec(opt.label);
      if (m) {
        const raw = m[2].toLowerCase().replace(/\s+/g, ' ');
        return raw === 'extra high' ? 'xhigh' : raw;
      }
    }
    return '';
  }

  function resolveExecEffortDisplayName(effortKey, grp) {
    const key = String(effortKey || '').toLowerCase();
    if (grp && Array.isArray(grp.supportedThinkingLevels)) {
      for (let i = 0; i < grp.supportedThinkingLevels.length; i++) {
        const lvl = grp.supportedThinkingLevels[i];
        if (lvl && typeof lvl.thinkingSuffix === 'string' && lvl.thinkingSuffix.toLowerCase() === key) {
          if (typeof lvl.thinkingDisplayName === 'string' && lvl.thinkingDisplayName.trim()) {
            return lvl.thinkingDisplayName.trim();
          }
        }
      }
    }
    return EXEC_EFFORT_DISPLAY[key] || key;
  }

  function formatExecutorOptionParts(opt, groupedModels) {
    if (!opt || typeof opt !== 'object') return { name: '', effortKey: '', effortLabel: '' };
    const modelId = typeof opt.modelId === 'string' ? opt.modelId : '';
    const rawLabel = typeof opt.label === 'string' ? opt.label.trim() : '';
    const suffixMatch = modelId ? EXEC_EFFORT_SUFFIX_RE.exec(modelId) : null;
    if (suffixMatch) {
      const groupKey = modelId.slice(0, -suffixMatch[0].length);
      const effortKey = suffixMatch[1].toLowerCase();
      const grp = groupedModels && typeof groupedModels === 'object' ? groupedModels[groupKey] : null;
      const effortLabel = resolveExecEffortDisplayName(effortKey, grp);
      if (grp && typeof grp.displayName === 'string' && grp.displayName.trim()) {
        return { name: grp.displayName.trim(), effortKey, effortLabel };
      }
      const labelMatch = rawLabel ? EXEC_LABEL_EFFORT_RE.exec(rawLabel) : null;
      if (labelMatch) {
        return { name: labelMatch[1].trim(), effortKey, effortLabel };
      }
      const lower = rawLabel.toLowerCase();
      const effLow = effortLabel.toLowerCase();
      if (effLow && lower.endsWith(' ' + effLow)) {
        return { name: rawLabel.slice(0, rawLabel.length - effLow.length - 1).trim(), effortKey, effortLabel };
      }
      return { name: rawLabel || groupKey, effortKey, effortLabel };
    }
    const labelMatch = rawLabel ? EXEC_LABEL_EFFORT_RE.exec(rawLabel) : null;
    if (labelMatch) {
      const rawEff = labelMatch[2].toLowerCase().replace(/\s+/g, ' ');
      const effortKey = rawEff === 'extra high' ? 'xhigh' : rawEff;
      return {
        name: labelMatch[1].trim(),
        effortKey,
        effortLabel: EXEC_EFFORT_DISPLAY[effortKey] || effortKey
      };
    }
    return { name: rawLabel, effortKey: '', effortLabel: '' };
  }

  function formatExecutorOptionLabel(opt, groupedModels, hideThinkingEffort) {
    const parts = formatExecutorOptionParts(opt, groupedModels);
    if (!parts.name) return '';
    return parts.effortLabel && !hideThinkingEffort ? parts.name + ' ' + parts.effortLabel : parts.name;
  }

  function resolveDefaultExecutorOption(executors, executorRoles) {
    if (!Array.isArray(executors) || executors.length === 0) return null;
    const roleOrder =
      Array.isArray(executorRoles) && executorRoles.length > 0 ? executorRoles : DEFAULT_EXEC_ROLE_ORDER;
    for (let r = 0; r < roleOrder.length; r++) {
      const baseId = roleOrder[r];
      if (typeof baseId !== 'string' || !baseId) continue;
      const matches = [];
      for (let i = 0; i < executors.length; i++) {
        const opt = executors[i];
        if (opt && !opt.disabled && typeof opt.modelId === 'string' && opt.modelId.replace(EXEC_EFFORT_SUFFIX_RE, '') === baseId) {
          matches.push(opt);
        }
      }
      if (matches.length > 0) {
        let best = matches[0];
        for (let m = 0; m < matches.length; m++) {
          const eff = extractExecEffortKey(matches[m]);
          if (eff === 'high') return matches[m];
          if (EXEC_EFFORT_ORDER.indexOf(eff) > EXEC_EFFORT_ORDER.indexOf(extractExecEffortKey(best))) {
            best = matches[m];
          }
        }
        return best;
      }
    }
    for (let i = 0; i < executors.length; i++) {
      if (executors[i] && !executors[i].disabled && extractExecEffortKey(executors[i]) === 'high') {
        return executors[i];
      }
    }
    for (let i = 0; i < executors.length; i++) {
      if (executors[i] && !executors[i].disabled) return executors[i];
    }
    return executors[0] || null;
  }

  function resolveActiveExecutorOption(executors, execPref, executorRoles) {
    if (!Array.isArray(executors) || executors.length === 0) return null;
    if (isSpecifiedModelValue(execPref)) {
      for (let i = 0; i < executors.length; i++) {
        if (executors[i] && !executors[i].disabled && executors[i].value === execPref) {
          return executors[i];
        }
      }
    }
    return resolveDefaultExecutorOption(executors, executorRoles);
  }

  function groupExecutorCandidates(executors, groupedModels, hideThinkingEffort) {
    if (!Array.isArray(executors) || executors.length === 0) return [];
    const familyMap = new Map();
    const ordered = [];

    for (let i = 0; i < executors.length; i++) {
      const opt = executors[i];
      if (!opt || opt.disabled || !isSpecifiedModelValue(opt.value)) continue;
      const modelId = typeof opt.modelId === 'string' ? opt.modelId : '';
      const suffixMatch = modelId ? EXEC_EFFORT_SUFFIX_RE.exec(modelId) : null;
      const parts = formatExecutorOptionParts(opt, groupedModels);
      let groupKey = '';
      if (suffixMatch) {
        groupKey = modelId.slice(0, -suffixMatch[0].length);
      } else if (parts.effortKey && parts.name) {
        groupKey = 'label:' + parts.name.toLowerCase();
      }
      if (!groupKey || !parts.effortKey) {
        ordered.push({ kind: 'model', option: opt, label: parts.name || String(opt.label || '') });
        continue;
      }
      let fam = familyMap.get(groupKey);
      if (!fam) {
        fam = {
          kind: 'family',
          groupKey,
          base: parts.name || groupKey,
          efforts: [],
          effortLabels: new Map(),
          byEffort: new Map(),
          iconDetails: opt.iconDetails || null
        };
        familyMap.set(groupKey, fam);
        ordered.push(fam);
      }
      if (!fam.byEffort.has(parts.effortKey)) {
        fam.efforts.push(parts.effortKey);
        fam.byEffort.set(parts.effortKey, opt);
        fam.effortLabels.set(parts.effortKey, parts.effortLabel || EXEC_EFFORT_DISPLAY[parts.effortKey] || parts.effortKey);
      }
      if (!fam.iconDetails && opt.iconDetails) {
        fam.iconDetails = opt.iconDetails;
      }
    }

    const result = [];
    for (let i = 0; i < ordered.length; i++) {
      const entry = ordered[i];
      if (entry.kind === 'model') {
        result.push(entry);
        continue;
      }
      const grp = groupedModels && typeof groupedModels === 'object' ? groupedModels[entry.groupKey] : null;
      if (grp && Array.isArray(grp.supportedThinkingLevels)) {
        const grpOrder = [];
        for (let k = 0; k < grp.supportedThinkingLevels.length; k++) {
          const s = grp.supportedThinkingLevels[k] && grp.supportedThinkingLevels[k].thinkingSuffix;
          if (typeof s === 'string') grpOrder.push(s.toLowerCase());
        }
        entry.efforts.sort((a, b) => {
          const ia = grpOrder.indexOf(a);
          const ib = grpOrder.indexOf(b);
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return EXEC_EFFORT_ORDER.indexOf(a) - EXEC_EFFORT_ORDER.indexOf(b);
        });
      } else {
        entry.efforts.sort((a, b) => EXEC_EFFORT_ORDER.indexOf(a) - EXEC_EFFORT_ORDER.indexOf(b));
      }
      if (hideThinkingEffort || entry.efforts.length < 2) {
        const pickedEffort = entry.byEffort.has('high')
          ? 'high'
          : entry.byEffort.has('medium')
            ? 'medium'
            : entry.efforts[0];
        const pickedOpt = entry.byEffort.get(pickedEffort);
        if (pickedOpt) {
          result.push({
            kind: 'model',
            option: pickedOpt,
            groupKey: entry.groupKey,
            familyOptions: Array.from(entry.byEffort.values()),
            label: hideThinkingEffort ? entry.base : formatExecutorOptionLabel(pickedOpt, groupedModels, false)
          });
        }
      } else {
        result.push(entry);
      }
    }
    return result;
  }

  function pickEffectiveFamilyEffort(fam, activeOpt, defaultOpt) {
    if (!fam || !fam.byEffort) return '';
    if (activeOpt) {
      for (const [eff, opt] of fam.byEffort.entries()) {
        if (opt.value === activeOpt.value) return eff;
      }
    }
    if (defaultOpt) {
      for (const [eff, opt] of fam.byEffort.entries()) {
        if (opt.value === defaultOpt.value) return eff;
      }
    }
    if (fam.byEffort.has('high')) return 'high';
    if (fam.byEffort.has('medium')) return 'medium';
    return fam.efforts[0] || '';
  }

  function findSettingsStoreFromRoot() {
    try {
      const root = document.getElementById('root') || (document.body && document.body.firstElementChild);
      if (!root) return null;
      const keys = Object.keys(root);
      let start = null;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k.startsWith('__reactContainer$')) {
          const v = root[k];
          start = v && v.stateNode && v.stateNode.current ? v.stateNode.current : v;
          break;
        }
        if (k.startsWith('__reactFiber$')) {
          start = root[k];
          break;
        }
      }
      if (!start) return null;
      const stack = [start];
      let steps = 0;
      while (stack.length > 0 && steps < 800) {
        const f = stack.pop();
        steps++;
        if (!f) continue;
        const val = f.memoizedProps && f.memoizedProps.value;
        if (val && typeof val === 'object' && typeof val.getState === 'function') {
          try {
            const st = val.getState();
            if (st && typeof st.getPrefValue === 'function' && typeof st.setPrefValue === 'function') {
              return val;
            }
          } catch (e) {}
        }
        if (f.sibling) stack.push(f.sibling);
        if (f.child) stack.push(f.child);
      }
    } catch (e) {}
    return null;
  }

  function readExecutorFiberContext(orchRow) {
    const result = {
      modelSelectorCtx: null,
      settingsStore: null,
      executorRoles: null
    };
    if (!orchRow) return result;
    try {
      const keys = Object.keys(orchRow);
      let fiber = null;
      for (let i = 0; i < keys.length; i++) {
        if (keys[i].startsWith('__reactFiber$')) {
          fiber = orchRow[keys[i]];
          break;
        }
      }
      const inspectVal = (val) => {
        if (!val || typeof val !== 'object') return;
        if (!result.modelSelectorCtx && Array.isArray(val.orchestratorExecutors) && Array.isArray(val.modelOptions)) {
          result.modelSelectorCtx = val;
        }
        if (!result.settingsStore && typeof val.getState === 'function') {
          try {
            const st = val.getState();
            if (st && typeof st.getPrefValue === 'function' && typeof st.setPrefValue === 'function') {
              result.settingsStore = val;
            }
          } catch (e) {}
        }
      };
      let hops = 0;
      while (fiber && hops < 250) {
        hops++;
        if (fiber.memoizedProps && typeof fiber.memoizedProps === 'object') {
          inspectVal(fiber.memoizedProps.value);
        }
        let dep = fiber.dependencies && fiber.dependencies.firstContext;
        let depCount = 0;
        while (dep && depCount < 30) {
          depCount++;
          inspectVal(dep.memoizedValue !== undefined ? dep.memoizedValue : dep.context && dep.context._currentValue);
          dep = dep.next;
        }
        if (!result.executorRoles && fiber.memoizedState) {
          let hook = fiber.memoizedState;
          let hCount = 0;
          while (hook && hCount < 40) {
            hCount++;
            const ms = hook.memoizedState;
            const cand = Array.isArray(ms) ? ms[0] : ms;
            if (cand && typeof cand === 'object' && Array.isArray(cand.executors) && Array.isArray(cand.orchestrators)) {
              result.executorRoles = cand.executors;
              break;
            }
            hook = hook.next;
          }
        }
        if (result.modelSelectorCtx && result.settingsStore && result.executorRoles) break;
        fiber = fiber.return;
      }
    } catch (e) {}
    if (!result.settingsStore) {
      result.settingsStore = findSettingsStoreFromRoot();
    }
    if (!result.executorRoles) {
      const customRoles = window.__agCustomOrchestratorRoles;
      if (customRoles && Array.isArray(customRoles.executors) && customRoles.executors.length > 0) {
        const merged = DEFAULT_EXEC_ROLE_ORDER.slice();
        for (let i = 0; i < customRoles.executors.length; i++) {
          const cid = customRoles.executors[i];
          if (typeof cid === 'string' && cid && merged.indexOf(cid) === -1) merged.push(cid);
        }
        result.executorRoles = merged;
      }
    }
    return result;
  }

  function createExecSvgIcon(kind) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    if (kind === 'check') {
      path.setAttribute('d', 'M20 6 9 17l-5-5');
    } else {
      path.setAttribute('d', 'm9 18 6-6-6-6');
    }
    svg.appendChild(path);
    return svg;
  }

  function createExecModelIconNode(iconDetails, reserveSlot) {
    const isDark = detectThemeIsDark();
    const rawUri = iconDetails
      ? isDark
        ? iconDetails.darkUri || iconDetails.uri
        : iconDetails.uri || iconDetails.darkUri
      : '';
    const uri = typeof rawUri === 'string' && SAFE_ICON_URI_RE.test(rawUri.trim()) ? rawUri.trim() : '';
    if (uri) {
      const wrap = document.createElement('span');
      wrap.setAttribute('data-icon', '');
      wrap.className = 'inline-flex shrink-0 items-center justify-center w-3.5 h-3.5';
      const img = document.createElement('img');
      img.src = uri;
      img.alt = '';
      img.width = 14;
      img.height = 14;
      img.className = 'w-3.5 h-3.5 object-contain shrink-0';
      wrap.appendChild(img);
      return wrap;
    }
    if (reserveSlot) {
      const spacer = document.createElement('span');
      spacer.setAttribute('data-icon', '');
      spacer.className = 'inline-flex shrink-0 w-3.5 h-3.5';
      return spacer;
    }
    return null;
  }

  function positionFloatingSubmenu(popupEl, anchorEl, gapPx) {
    if (!popupEl || !anchorEl) return;
    const gap = typeof gapPx === 'number' ? gapPx : 4;
    const rect = anchorEl.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;

    popupEl.style.visibility = 'hidden';
    popupEl.style.left = '0px';
    popupEl.style.top = '0px';
    const popRect = popupEl.getBoundingClientRect();
    const popW = popRect.width || 224;
    const popH = popRect.height || 180;

    let left = rect.right + gap;
    if (left + popW > vw - 8) {
      const flipped = rect.left - popW - gap;
      left = flipped >= 8 ? flipped : Math.max(8, vw - popW - 8);
    }
    let top = rect.top - 4;
    if (top + popH > vh - 8) {
      top = Math.max(8, vh - popH - 8);
    }
    if (top < 8) top = 8;

    popupEl.style.left = Math.round(left) + 'px';
    popupEl.style.top = Math.round(top) + 'px';
    popupEl.style.visibility = 'visible';
  }

  function isOrchestratorRowServerDefault(orchRow) {
    const plannerEl = orchRow && orchRow.querySelector ? orchRow.querySelector('[data-testid="model-selector-orchestrator-model"]') : null;
    const txt = plannerEl ? (plannerEl.textContent || '').trim() : '';
    return txt.startsWith('Default (') || txt === 'Default' || txt.startsWith('默认');
  }

  function commitExecutorSelection(ctxBundle, orchRow, execRow, chosenOpt) {
    if (!chosenOpt || !isSpecifiedModelValue(chosenOpt.value)) return false;
    const { modelSelectorCtx, settingsStore } = ctxBundle || {};
    const st = settingsStore && typeof settingsStore.getState === 'function' ? settingsStore.getState() : null;
    if (!st) return false;
    try {
      const curPlannerPref = typeof st.getPrefValue === 'function' ? st.getPrefValue('orchestratorModel') : 0;
      const curExecPref = typeof st.getPrefValue === 'function' ? st.getPrefValue('orchestratorExecutorModel') : 0;
      const needExitServerDefault =
        isOrchestratorRowServerDefault(orchRow) &&
        !isSpecifiedModelValue(curPlannerPref) &&
        !isSpecifiedModelValue(curExecPref);
      const defaultPlanner =
        (modelSelectorCtx && modelSelectorCtx.orchestratorDefaultPlanner) ||
        (modelSelectorCtx &&
          Array.isArray(modelSelectorCtx.orchestratorPlanners) &&
          modelSelectorCtx.orchestratorPlanners[0]) ||
        null;
      if (needExitServerDefault && defaultPlanner && isSpecifiedModelValue(defaultPlanner.value) && typeof st.setPrefValues === 'function') {
        void st.setPrefValues({
          orchestratorModel: defaultPlanner.value,
          orchestratorExecutorModel: chosenOpt.value
        });
      } else if (typeof st.setPrefValue === 'function') {
        void st.setPrefValue('orchestratorExecutorModel', chosenOpt.value);
      } else {
        return false;
      }
      const groupedModels =
        modelSelectorCtx &&
        modelSelectorCtx.userStatus &&
        modelSelectorCtx.userStatus.cascadeModelConfigData &&
        modelSelectorCtx.userStatus.cascadeModelConfigData.groupedModels;
      const nextLabel = formatExecutorOptionLabel(
        chosenOpt,
        groupedModels,
        !!(modelSelectorCtx && modelSelectorCtx.hideThinkingEffort)
      );
      if (execRow) {
        const lblEl = execRow.querySelector('[data-ag-executor-model="1"]');
        if (lblEl && nextLabel) lblEl.textContent = nextLabel;
        if (execRow.hasAttribute('title')) execRow.removeAttribute('title');
      }
      closeAllExecutorSubmenus();
      if (modelSelectorCtx && typeof modelSelectorCtx.setIsOpen === 'function') {
        try {
          modelSelectorCtx.setIsOpen(false);
        } catch (e) {}
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  let activeExecSubmenuEl = null;
  let activeExecEffortEl = null;
  let activeExecAnchorRow = null;
  let execCloseTimer = null;
  let execEffortCloseTimer = null;

  function cancelExecCloseTimer() {
    if (execCloseTimer) {
      clearTimeout(execCloseTimer);
      execCloseTimer = null;
    }
  }

  function cancelExecEffortCloseTimer() {
    if (execEffortCloseTimer) {
      clearTimeout(execEffortCloseTimer);
      execEffortCloseTimer = null;
    }
  }

  function closeExecutorEffortMenu() {
    cancelExecEffortCloseTimer();
    if (activeExecEffortEl) {
      try {
        activeExecEffortEl.remove();
      } catch (e) {}
      activeExecEffortEl = null;
    }
    if (activeExecSubmenuEl) {
      const highlighted = activeExecSubmenuEl.querySelectorAll('[data-ag-effort-open="1"]');
      for (let i = 0; i < highlighted.length; i++) highlighted[i].removeAttribute('data-ag-effort-open');
    }
  }

  function closeAllExecutorSubmenus() {
    cancelExecCloseTimer();
    closeExecutorEffortMenu();
    if (activeExecSubmenuEl) {
      try {
        activeExecSubmenuEl.remove();
      } catch (e) {}
      activeExecSubmenuEl = null;
    }
    if (activeExecAnchorRow) {
      activeExecAnchorRow.removeAttribute('data-ag-open');
      activeExecAnchorRow.setAttribute('aria-expanded', 'false');
      activeExecAnchorRow = null;
    }
  }

  function scheduleCloseAllExecutorSubmenus(delayMs) {
    cancelExecCloseTimer();
    execCloseTimer = setTimeout(() => {
      execCloseTimer = null;
      closeAllExecutorSubmenus();
    }, typeof delayMs === 'number' ? delayMs : 160);
  }

  function scheduleCloseExecutorEffortMenu(delayMs) {
    cancelExecEffortCloseTimer();
    execEffortCloseTimer = setTimeout(() => {
      execEffortCloseTimer = null;
      closeExecutorEffortMenu();
    }, typeof delayMs === 'number' ? delayMs : 140);
  }

  function openExecutorEffortFlyout(fam, famRowEl, activeOpt, ctxBundle, orchRow, execRow) {
    closeExecutorEffortMenu();
    if (!fam || !famRowEl || !document.body) return;
    famRowEl.setAttribute('data-ag-effort-open', '1');

    const pop = document.createElement('div');
    pop.setAttribute('role', 'menu');
    pop.setAttribute('data-ag-executor-effort-menu', '1');
    pop.className =
      'ag-executor-submenu agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-40 p-1 gap-px flex flex-col';
    pop.style.position = 'fixed';
    pop.style.zIndex = '6060';

    pop.addEventListener('mouseenter', () => {
      cancelExecCloseTimer();
      cancelExecEffortCloseTimer();
    });
    pop.addEventListener('mouseleave', () => {
      scheduleCloseExecutorEffortMenu(150);
      scheduleCloseAllExecutorSubmenus(180);
    });
    pop.addEventListener('click', (e) => e.stopPropagation());

    for (let i = 0; i < fam.efforts.length; i++) {
      const effKey = fam.efforts[i];
      const opt = fam.byEffort.get(effKey);
      if (!opt) continue;
      const isSelected = !!(activeOpt && activeOpt.value === opt.value);
      const item = document.createElement('div');
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', isSelected ? 'true' : 'false');
      item.setAttribute('data-ag-executor-effort', effKey);
      item.className =
        'ag-executor-item agy-overlay-item w-full pr-2 pl-2 text-left text-compact cursor-pointer outline-none no-focus-ring transition-colors select-none flex items-center justify-between rounded-md py-1 gap-2 ' +
        (isSelected ? 'text-foreground' : 'text-secondary-foreground');
      if (isSelected) item.setAttribute('data-selected', 'true');

      const lbl = document.createElement('span');
      lbl.className = 'text-sm truncate';
      lbl.textContent = fam.effortLabels.get(effKey) || EXEC_EFFORT_DISPLAY[effKey] || effKey;
      item.appendChild(lbl);

      if (isSelected) {
        const chk = document.createElement('span');
        chk.className = 'flex shrink-0 items-center opacity-80';
        chk.appendChild(createExecSvgIcon('check'));
        item.appendChild(chk);
      }

      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        commitExecutorSelection(ctxBundle, orchRow, execRow, opt);
      });
      pop.appendChild(item);
    }

    document.body.appendChild(pop);
    activeExecEffortEl = pop;
    positionFloatingSubmenu(pop, famRowEl, 4);
  }

  function openExecutorSubmenu(orchRow, execRow) {
    if (!orchRow || !execRow || !document.body) return;
    cancelExecCloseTimer();
    if (activeExecAnchorRow === execRow && activeExecSubmenuEl && activeExecSubmenuEl.isConnected) {
      positionFloatingSubmenu(activeExecSubmenuEl, execRow, 4);
      return;
    }
    closeAllExecutorSubmenus();

    const ctxBundle = readExecutorFiberContext(orchRow);
    const { modelSelectorCtx, settingsStore, executorRoles } = ctxBundle;
    if (!modelSelectorCtx || !Array.isArray(modelSelectorCtx.orchestratorExecutors) || modelSelectorCtx.orchestratorExecutors.length === 0) {
      return;
    }

    let execPref;
    try {
      const st = settingsStore && typeof settingsStore.getState === 'function' ? settingsStore.getState() : null;
      if (st && typeof st.getPrefValue === 'function') execPref = st.getPrefValue('orchestratorExecutorModel');
    } catch (e) {}

    const groupedModels =
      modelSelectorCtx.userStatus &&
      modelSelectorCtx.userStatus.cascadeModelConfigData &&
      modelSelectorCtx.userStatus.cascadeModelConfigData.groupedModels;
    const hideThinkingEffort = !!modelSelectorCtx.hideThinkingEffort;
    const defaultExec = resolveDefaultExecutorOption(modelSelectorCtx.orchestratorExecutors, executorRoles);
    const activeExec = resolveActiveExecutorOption(modelSelectorCtx.orchestratorExecutors, execPref, executorRoles);
    const rows = groupExecutorCandidates(modelSelectorCtx.orchestratorExecutors, groupedModels, hideThinkingEffort);
    if (rows.length === 0) return;

    let anyHasIcon = false;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const ic = r.kind === 'family' ? r.iconDetails : r.option && r.option.iconDetails;
      if (ic && (ic.uri || ic.darkUri)) {
        anyHasIcon = true;
        break;
      }
    }

    const pop = document.createElement('div');
    pop.setAttribute('role', 'menu');
    pop.setAttribute('data-ag-executor-submenu', '1');
    pop.className =
      'ag-executor-submenu agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-56 max-h-[min(360px,calc(100dvh-24px))] overflow-y-auto scrollbar-none p-1 gap-px flex flex-col';
    pop.style.position = 'fixed';
    pop.style.zIndex = '6050';

    pop.addEventListener('mouseenter', () => cancelExecCloseTimer());
    pop.addEventListener('mouseleave', () => scheduleCloseAllExecutorSubmenus(160));
    pop.addEventListener('click', (e) => e.stopPropagation());

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.kind === 'model') {
        const isSelected = Boolean(
          activeExec &&
            (activeExec.value === r.option.value ||
              (Array.isArray(r.familyOptions) && r.familyOptions.some((o) => o && o.value === activeExec.value)))
        );
        const item = document.createElement('div');
        item.setAttribute('role', 'menuitem');
        item.setAttribute('data-ag-executor-option', String(r.option.value));
        item.className =
          'ag-executor-item agy-overlay-item w-full pr-2 pl-2 text-left text-compact cursor-pointer outline-none no-focus-ring transition-colors select-none flex items-center justify-between rounded-md py-1 gap-1.5 ' +
          (isSelected ? 'text-foreground' : 'text-secondary-foreground');
        if (isSelected) item.setAttribute('data-selected', 'true');

        const left = document.createElement('span');
        left.className = 'flex items-center gap-1.5 min-w-0 flex-1 truncate';
        const iconNode = createExecModelIconNode(r.option.iconDetails, anyHasIcon);
        if (iconNode) left.appendChild(iconNode);
        const nameEl = document.createElement('span');
        nameEl.className = 'min-w-0 overflow-x-clip text-ellipsis whitespace-nowrap text-sm text-left';
        nameEl.textContent = r.label;
        left.appendChild(nameEl);
        item.appendChild(left);

        if (isSelected) {
          const chk = document.createElement('span');
          chk.className = 'flex shrink-0 pl-1 opacity-80';
          chk.appendChild(createExecSvgIcon('check'));
          item.appendChild(chk);
        }

        item.addEventListener('mouseenter', () => closeExecutorEffortMenu());
        item.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          commitExecutorSelection(ctxBundle, orchRow, execRow, r.option);
        });
        pop.appendChild(item);
        continue;
      }

      // Family row with 3rd-level thinking effort flyout
      const eff = pickEffectiveFamilyEffort(r, activeExec, defaultExec);
      const effOpt = r.byEffort.get(eff) || r.byEffort.get(r.efforts[0]);
      if (!effOpt) continue;
      let isSelected = false;
      if (activeExec) {
        for (const opt of r.byEffort.values()) {
          if (opt.value === activeExec.value) {
            isSelected = true;
            break;
          }
        }
      }

      const item = document.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('aria-haspopup', 'menu');
      item.setAttribute('data-ag-executor-family', r.groupKey);
      item.className =
        'ag-executor-item ag-executor-family-item agy-overlay-item group w-full pr-2 pl-2 text-left text-compact cursor-pointer outline-none no-focus-ring transition-colors select-none flex items-center justify-between rounded-md py-1 gap-1.5 ' +
        (isSelected ? 'text-foreground' : 'text-secondary-foreground');
      if (isSelected) item.setAttribute('data-selected', 'true');

      const left = document.createElement('span');
      left.className = 'flex items-center gap-1.5 min-w-0 flex-1 truncate';
      const iconNode = createExecModelIconNode(r.iconDetails || effOpt.iconDetails, anyHasIcon);
      if (iconNode) left.appendChild(iconNode);
      const baseEl = document.createElement('span');
      baseEl.className = 'min-w-0 overflow-x-clip text-ellipsis whitespace-nowrap text-sm text-left';
      baseEl.textContent = r.base;
      left.appendChild(baseEl);
      const effEl = document.createElement('span');
      effEl.className = 'shrink-0 opacity-70 text-sm';
      effEl.textContent = r.effortLabels.get(eff) || EXEC_EFFORT_DISPLAY[eff] || eff;
      left.appendChild(effEl);
      item.appendChild(left);

      const trailing = document.createElement('span');
      trailing.className = 'ag-executor-trailing flex shrink-0 pl-1 items-center';
      if (isSelected) {
        const chk = document.createElement('span');
        chk.className = 'ag-executor-check flex items-center opacity-80';
        chk.appendChild(createExecSvgIcon('check'));
        trailing.appendChild(chk);
      }
      const chev = document.createElement('span');
      chev.className = 'ag-executor-chevron flex items-center opacity-50';
      chev.appendChild(createExecSvgIcon('chevron'));
      trailing.appendChild(chev);
      item.appendChild(trailing);

      item.addEventListener('mouseenter', () => {
        cancelExecCloseTimer();
        cancelExecEffortCloseTimer();
        openExecutorEffortFlyout(r, item, activeExec, ctxBundle, orchRow, execRow);
      });
      item.addEventListener('mouseleave', () => {
        scheduleCloseExecutorEffortMenu(150);
      });
      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        commitExecutorSelection(ctxBundle, orchRow, execRow, effOpt);
      });

      pop.appendChild(item);
    }

    document.body.appendChild(pop);
    activeExecSubmenuEl = pop;
    activeExecAnchorRow = execRow;
    execRow.setAttribute('data-ag-open', '1');
    execRow.setAttribute('aria-expanded', 'true');
    positionFloatingSubmenu(pop, execRow, 4);
  }

  function bindSiblingMenuHoverClose(menuEl, execRow) {
    if (!menuEl || menuEl.__ag_exec_hover_bound) return;
    menuEl.__ag_exec_hover_bound = true;
    const onPointerOver = (e) => {
      if (!activeExecSubmenuEl) return;
      const target = e.target && e.target.nodeType === 1 ? e.target : null;
      if (!target) return;
      const row = target.closest('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]');
      if (row && row !== activeExecAnchorRow && !row.hasAttribute('data-ag-executor-row')) {
        closeAllExecutorSubmenus();
      }
    };
    const onScroll = () => {
      if (activeExecAnchorRow && activeExecSubmenuEl && activeExecAnchorRow.isConnected) {
        positionFloatingSubmenu(activeExecSubmenuEl, activeExecAnchorRow, 4);
        closeExecutorEffortMenu();
      }
    };
    menuEl.addEventListener('pointerover', onPointerOver, true);
    menuEl.addEventListener('scroll', onScroll, true);
  }

  function syncExecutorRowForOrchestrator(orchRow) {
    if (!orchRow || orchRow.nodeType !== 1 || !orchRow.parentElement) return;
    const parent = orchRow.parentElement;
    const existing = parent.querySelector(':scope > [data-ag-executor-row="1"]');
    const ctxBundle = readExecutorFiberContext(orchRow);
    const { modelSelectorCtx, settingsStore, executorRoles } = ctxBundle;

    if (!modelSelectorCtx || !Array.isArray(modelSelectorCtx.orchestratorExecutors) || modelSelectorCtx.orchestratorExecutors.length === 0) {
      if (existing) {
        if (activeExecAnchorRow === existing) closeAllExecutorSubmenus();
        existing.remove();
      }
      return;
    }

    let execPref;
    try {
      const st = settingsStore && typeof settingsStore.getState === 'function' ? settingsStore.getState() : null;
      if (st && typeof st.getPrefValue === 'function') execPref = st.getPrefValue('orchestratorExecutorModel');
    } catch (e) {}

    const activeExec = resolveActiveExecutorOption(modelSelectorCtx.orchestratorExecutors, execPref, executorRoles);
    if (!activeExec) {
      if (existing) {
        if (activeExecAnchorRow === existing) closeAllExecutorSubmenus();
        existing.remove();
      }
      return;
    }

    const groupedModels =
      modelSelectorCtx.userStatus &&
      modelSelectorCtx.userStatus.cascadeModelConfigData &&
      modelSelectorCtx.userStatus.cascadeModelConfigData.groupedModels;
    const labelText = formatExecutorOptionLabel(activeExec, groupedModels, !!modelSelectorCtx.hideThinkingEffort);
    if (!labelText) return;

    let execRow = existing;
    if (!execRow) {
      execRow = document.createElement('div');
      execRow.setAttribute('role', 'menuitem');
      execRow.setAttribute('tabindex', '-1');
      execRow.setAttribute('aria-haspopup', 'menu');
      execRow.setAttribute('aria-expanded', 'false');
      execRow.setAttribute('data-ag-executor-row', '1');
      execRow.setAttribute('data-testid', 'model-selector-executor');
      execRow.setAttribute('data-model-label', 'Executor');
      execRow.className =
        'ag-executor-row agy-overlay-item group w-full pr-2 pl-2 [&:has(>span:first-child>[data-icon]:first-child)]:pl-1.5 text-left text-compact cursor-pointer outline-none no-focus-ring transition-colors select-none flex items-center rounded-md py-1 gap-1.5 justify-between text-secondary-foreground hover:bg-secondary hover:text-foreground';

      const left = document.createElement('span');
      left.className = 'flex items-center gap-1.5 min-w-0 flex-1 truncate';

      if (orchRow.querySelector('[data-icon], svg, img')) {
        const spacer = document.createElement('span');
        spacer.setAttribute('data-icon', '');
        spacer.className = 'inline-flex shrink-0 w-3.5 h-3.5';
        left.appendChild(spacer);
      }

      const titleSpan = document.createElement('span');
      titleSpan.className =
        'shrink-0 text-sm text-left supports-[text-box:trim-both_cap_alphabetic]:[text-box:trim-both_cap_alphabetic] supports-[text-box:trim-both_cap_alphabetic]:my-[max(0px,calc((1lh-1cap)/2))]';
      titleSpan.textContent = 'Executor';
      left.appendChild(titleSpan);

      const modelSpan = document.createElement('span');
      modelSpan.setAttribute('data-ag-executor-model', '1');
      modelSpan.className =
        'min-w-0 overflow-x-clip text-ellipsis whitespace-nowrap supports-[text-box:trim-both_cap_alphabetic]:[text-box:trim-both_cap_alphabetic] supports-[text-box:trim-both_cap_alphabetic]:my-[max(0px,calc((1lh-1cap)/2))] opacity-70 text-sm';
      left.appendChild(modelSpan);

      const chevronWrap = document.createElement('span');
      chevronWrap.className = 'flex shrink-0 pl-1 opacity-50';
      chevronWrap.appendChild(createExecSvgIcon('chevron'));

      execRow.appendChild(left);
      execRow.appendChild(chevronWrap);

      execRow.addEventListener('mouseenter', () => {
        openExecutorSubmenu(orchRow, execRow);
      });
      execRow.addEventListener('mouseleave', () => {
        scheduleCloseAllExecutorSubmenus(160);
      });
      execRow.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (activeExecAnchorRow === execRow && activeExecSubmenuEl && activeExecSubmenuEl.isConnected) {
          closeAllExecutorSubmenus();
        } else {
          openExecutorSubmenu(orchRow, execRow);
        }
      });

      orchRow.after(execRow);
      const menuEl = orchRow.closest('[role="menu"]');
      if (menuEl) bindSiblingMenuHoverClose(menuEl, execRow);
    } else if (execRow.previousElementSibling !== orchRow) {
      orchRow.after(execRow);
    }

    const modelSpan = execRow.querySelector('[data-ag-executor-model="1"]');
    if (modelSpan && modelSpan.textContent !== labelText) {
      modelSpan.textContent = labelText;
    }
    if (execRow.hasAttribute('title')) {
      execRow.removeAttribute('title');
    }
  }

  function syncExecutorMenuRows(root = document) {
    if (!root || !root.querySelectorAll) return;
    try {
      if (activeExecAnchorRow && !activeExecAnchorRow.isConnected) {
        closeAllExecutorSubmenus();
      }
      const orchRows = root.querySelectorAll('[data-testid="model-selector-orchestrator"]');
      if (orchRows.length === 0) {
        if (activeExecSubmenuEl) closeAllExecutorSubmenus();
        return;
      }
      for (let i = 0; i < orchRows.length; i++) {
        syncExecutorRowForOrchestrator(orchRows[i]);
      }
    } catch (e) {}
  }

  let execMenuRafPending = false;
  function scheduleExecutorMenuSync() {
    if (execMenuRafPending) return;
    execMenuRafPending = true;
    const run = () => {
      execMenuRafPending = false;
      syncExecutorMenuRows(document);
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run);
    } else {
      setTimeout(run, 16);
    }
  }

  function handleGlobalExecPointerGuard(e) {
    const target = e.target && e.target.nodeType === 1 ? e.target : null;
    if (!target) return;
    if (target.closest('[data-ag-executor-submenu="1"], [data-ag-executor-effort-menu="1"]')) {
      e.stopImmediatePropagation();
      return;
    }
    if (activeExecSubmenuEl && !target.closest('[data-ag-executor-row="1"]')) {
      closeAllExecutorSubmenus();
    }
  }

  function handleGlobalExecKeydown(e) {
    if (e.key === 'Escape' && activeExecSubmenuEl) {
      closeAllExecutorSubmenus();
    }
  }

  function ensureExecutorMenuObserverStarted() {
    if (window.__ag_exec_menu_observer) {
      try {
        window.__ag_exec_menu_observer.disconnect();
      } catch (e) {}
      window.__ag_exec_menu_observer = null;
    }
    if (!document.body || typeof MutationObserver === 'undefined') return;
    const CHAT_STREAM_SKIP_SELECTOR = '[data-testid="autoscroll-viewport"], [data-markdown-root], .prose';
    const obs = new MutationObserver((mutations) => {
      let needsSync = false;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type !== 'childList') continue;
        if (activeExecSubmenuEl && m.removedNodes.length > 0 && (!activeExecAnchorRow || !activeExecAnchorRow.isConnected)) {
          needsSync = true;
          break;
        }
        if (m.addedNodes.length === 0) continue;
        if (
          m.target &&
          m.target.nodeType === 1 &&
          m.target.closest &&
          (m.target.closest(CHAT_STREAM_SKIP_SELECTOR) ||
            m.target.closest('[data-ag-executor-submenu="1"], [data-ag-executor-effort-menu="1"], [data-ag-executor-row="1"]'))
        ) {
          continue;
        }
        for (let j = 0; j < m.addedNodes.length; j++) {
          const n = m.addedNodes[j];
          if (n.nodeType !== 1) continue;
          if (n.hasAttribute && (n.hasAttribute('data-ag-executor-row') || n.hasAttribute('data-ag-executor-submenu') || n.hasAttribute('data-ag-executor-effort-menu'))) {
            continue;
          }
          if (
            (n.matches && n.matches('[data-testid="model-selector-orchestrator"]')) ||
            (n.querySelector && n.querySelector('[data-testid="model-selector-orchestrator"]'))
          ) {
            needsSync = true;
            break;
          }
        }
        if (needsSync) break;
      }
      if (needsSync) scheduleExecutorMenuSync();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    window.__ag_exec_menu_observer = obs;
    syncExecutorMenuRows(document);
  }

  window.addEventListener('pointerdown', handleGlobalExecPointerGuard, true);
  window.addEventListener('mousedown', handleGlobalExecPointerGuard, true);
  window.addEventListener('keydown', handleGlobalExecKeydown, true);

  window.__ag_cleanup_fns.push(() => {
    try {
      closeAllExecutorSubmenus();
      window.removeEventListener('pointerdown', handleGlobalExecPointerGuard, true);
      window.removeEventListener('mousedown', handleGlobalExecPointerGuard, true);
      window.removeEventListener('keydown', handleGlobalExecKeydown, true);
      if (window.__ag_exec_menu_observer) {
        window.__ag_exec_menu_observer.disconnect();
        window.__ag_exec_menu_observer = null;
      }
      document.querySelectorAll('[data-ag-executor-row="1"]').forEach((el) => el.remove());
      document.querySelectorAll('[data-ag-executor-submenu="1"], [data-ag-executor-effort-menu="1"]').forEach((el) => el.remove());
    } catch (e) {}
  });

  if (document.body) {
    ensureExecutorMenuObserverStarted();
  }





  const TOOLTIP_CHAT_STREAM_SKIP_SELECTOR = '[data-testid="autoscroll-viewport"], [data-markdown-root], .prose';
  function isInsideChatStreamArea(el) {
    return !!(el && el.nodeType === 1 && el.closest && el.closest(TOOLTIP_CHAT_STREAM_SKIP_SELECTOR));
  }

  function handleTooltipMutation(m) {
    if (m.type === 'attributes') {
      if (m.attributeName === 'aria-describedby' && m.target && m.target.nodeType === 1) {
        const ttId = m.target.getAttribute('aria-describedby');
        const ttEl = ttId ? document.getElementById(ttId) : null;
        if (ttEl) {
          tagModelSelectorTooltip(ttEl);
        } else if (document.body) {
          const list = document.querySelectorAll('[role="tooltip"]');
          for (let k = 0; k < list.length; k++) tagModelSelectorTooltip(list[k]);
        }
      }
      return;
    }
    if (m.type === 'childList') {
      if (m.target && m.target.nodeType === 1) {
        if (isInsideChatStreamArea(m.target)) return;
        tagModelSelectorTooltip(m.target);
      }
      for (let j = 0; j < m.addedNodes.length; j++) {
        const n = m.addedNodes[j];
        if (n.nodeType !== 1) continue;
        const roleAttr = n.getAttribute && n.getAttribute('role');
        if (
          roleAttr === 'tooltip' ||
          roleAttr === 'presentation' ||
          (n.hasAttribute && n.hasAttribute('data-base-ui-portal')) ||
          (m.target && m.target.hasAttribute && m.target.hasAttribute('data-base-ui-portal'))
        ) {
          scanModelTooltipsInTree(n);
        }
      }
    }
  }

  let uiSyncPending = false;
  let uiSyncFallbackTimer = null;

  function flushUiSync() {
    uiSyncPending = false;
    if (uiSyncFallbackTimer) {
      clearTimeout(uiSyncFallbackTimer);
      uiSyncFallbackTimer = null;
    }
    mountSettingsThemeSwitcher();
    if (MODULES.metrics && document.getElementById(SELECTORS.inputBoxId)) {
      const p = document.getElementById('ag-live-metrics-pill');
      if (!p || !p.isConnected || p.style.display === 'none' || !p.style.display) {
        checkRouteAndMountMetrics();
      }
    }
  }

  function scheduleUiSync() {
    if (uiSyncPending) return;
    uiSyncPending = true;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(flushUiSync);
    }
    uiSyncFallbackTimer = setTimeout(flushUiSync, 80);
  }

  const UI_OBS_OPTS = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-describedby']
  };

  function ensureUiObserverStarted() {
    if (window.__ag_ui_observer) {
      try {
        window.__ag_ui_observer.disconnect();
      } catch (e) {}
      window.__ag_ui_observer = null;
    }
    if (!document.body || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver((mutations) => {
      let needsUiSync = false;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        handleTooltipMutation(m);
        if (m.type === 'childList' && m.addedNodes.length > 0 && !needsUiSync) {
          if (m.target && m.target.nodeType === 1 && isInsideChatStreamArea(m.target)) continue;
          for (let j = 0; j < m.addedNodes.length; j++) {
            const n = m.addedNodes[j];
            if (n.nodeType !== 1) continue;
            if (
              (n.matches && (n.matches('[role="dialog"]') || n.matches('#' + SELECTORS.inputBoxId.replace(/\./g, '\\.')))) ||
              (n.querySelector && n.querySelector('[role="dialog"], [data-ag-lbl="themeTitle"]') !== null) ||
              (n.closest && n.closest('[role="dialog"]'))
            ) {
              needsUiSync = true;
              break;
            }
          }
        }
      }
      if (needsUiSync) scheduleUiSync();
    });
    obs.observe(document.body, UI_OBS_OPTS);
    window.__ag_ui_observer = obs;
  }

  window.__ag_cleanup_fns.push(() => {
    if (uiSyncFallbackTimer) {
      clearTimeout(uiSyncFallbackTimer);
      uiSyncFallbackTimer = null;
    }
    uiSyncPending = false;
    if (window.__ag_ui_observer) {
      try {
        window.__ag_ui_observer.disconnect();
      } catch (e) {}
      window.__ag_ui_observer = null;
    }
    if (window.__ag_lang_observer) {
      try {
        window.__ag_lang_observer.disconnect();
      } catch (e) {}
      window.__ag_lang_observer = null;
    }
  });

  setupNativeLangObserver();
  if (document.body) {
    ensureUiObserverStarted();
  }

  // 若由 Page.addScriptToEvaluateOnNewDocument 在 <head> 早期触发（此时 document.body === null），
  // 挂载单次 DOMContentLoaded 钩子，确保样式排在原生 <link> 之后，并在 body 就绪后完成监听挂载
  if (document.body) {
    window.__ag_body_ready = true;
  } else {
    window.__ag_body_ready = false;
    window.__ag_dcl_handler = () => {
      window.__ag_dcl_handler = null;
      ensureStylesAtEndOfHead();
      if (document.body) {
        if (window.__ag_theme_mode_observer) {
          try {
            window.__ag_theme_mode_observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
          } catch (e) {}
        } else if (typeof MutationObserver !== 'undefined') {
          try {
            const modeObs = new MutationObserver(() => {
              if (typeof window.__ag_sync_preset_fn === 'function') {
                window.__ag_sync_preset_fn();
              }
            });
            modeObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
            if (document.documentElement) {
              modeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
            }
            window.__ag_theme_mode_observer = modeObs;
          } catch (e) {}
        }
      }
      syncThemePreset();
      checkRouteAndMountMetrics();
      if (document.body) {
        scanModelTooltipsInTree(document.body);
        ensureUiObserverStarted();
        ensureExecutorMenuObserverStarted();
      }
      window.__ag_body_ready = true;
    };
    window.addEventListener('DOMContentLoaded', window.__ag_dcl_handler, { once: true });
  }

  // ============================================================================
  // 5. 开放用户自定义前端脚本钩子 (user/custom.js，沙箱异常隔离，同时提供 ctx 与 boot)
  // ============================================================================
  window.__AG_PATCH_CTX__ = {
    version: PATCH_VERSION,
    preset: DEFAULT_PRESET,
    config: boot.config || {},
    modules: MODULES,
    features: MODULES,
    themeVars: THEME_VARS,
    get metrics() {
      return window.__ag_last_metrics || null;
    },
    isNativeZh,
    syncPreset: syncThemePreset,
    applyGlassOpacity,
    applyIosTint,
    ensureMetricsPill,
    syncExecutorMenuRows,
    _executorMenu: {
      formatExecutorOptionParts,
      formatExecutorOptionLabel,
      resolveDefaultExecutorOption,
      resolveActiveExecutorOption,
      groupExecutorCandidates,
      pickEffectiveFamilyEffort,
      openExecutorSubmenu,
      closeAllExecutorSubmenus
    },
    onCleanup(fn) {
      if (typeof fn === 'function') {
        window.__ag_cleanup_fns.push(fn);
      }
    }
  };

  if (MODULES.customJs && boot.customJs && typeof boot.customJs === 'string' && boot.customJs.trim()) {
    try {
      const fn = new Function('ctx', 'boot', boot.customJs);
      fn(window.__AG_PATCH_CTX__, window.__AG_PATCH_CTX__);
    } catch (err) {
      console.error('[Antigravity Patch] Error in user/custom.js:', err);
    }
  }
})(__AG_BOOT_PAYLOAD__);
