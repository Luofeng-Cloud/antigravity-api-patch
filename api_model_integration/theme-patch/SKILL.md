---
name: antigravity-theme-patch
description: Antigravity 昼夜双模式独立主题与深度汉化运行时补丁（模块化 `core/` 内核 + `user/` 热重载改装层 + SQLite O(1) 增量实时指标胶囊）。当需要安装、升级、校验、定制样式或排障 Antigravity 主题与汉化时使用。
---

# Antigravity 主题与深度汉化补丁指南

> **前置概括**：
> - **设计方式**：以纯运行时 CDP 非侵入式注入，为 Antigravity 提供**浅色 / 深色双模式物理隔离主题**：
>   - **浅色模式（Light）**：支持 `原生`（`native`）、`ios27`（`ios-27-mono`，默认启动预设）、`夏日暖橙`（`warm-paper` · 快捷栏简名：`暖橙`）、`清透冰蓝`（`ice-blue` · 简名：`冰蓝`）四档切换，内置输入框 `1.5px` 三态聚焦边框（`composerFocusBorder`）；
>   - **深色模式（Dark）**：支持 `原生`（`native`）、`ios27`（`ios-27-mono`，默认启动预设）、`极夜炭灰`（`dark-gray` · 快捷栏简名：`炭灰`）、`暗夜深蓝`（`dark-blue` · 简名：`深蓝`）四档切换；
>   - **全局共享能力**：全面沿用 Antigravity 官方原生字体设置，集成原型安全全界面深度汉化词典、缩放快捷键修复、内置浏览器视图 `[data-has-browser-hole="true"]` 透明打孔视觉一致与 Windows `titleBarOverlay` 防白块自愈，以及基于 `node:sqlite` 的同行实时会话指标胶囊与悬停快切面板（`ios27` 预设支持实时调节玻璃透明度 `0.56`/50% 与自主调色 `auto`/`20%`）。
> - **核心执行原则**：
>   1. **通过 `install.mjs` 部署，不手工重写内核**：全部样式、词典、DOM 引擎与守护进程已封装在 `core/` 目录中，运行 `node install.mjs` 即可完成部署与自检；若改动 `core/` 内核源码，须先执行 `node install.mjs build-manifest` 刷新 `manifest.json`，并同步跑通项目根目录 `npm test`（`runtime.js` 同时承担主补丁 `Orchestrator / Executor` 独立菜单行 `syncExecutorMenuRows` / `[data-ag-executor-row="1"]` 的注入，受 `orchestrator-executor-menu.test.ts` 保护）；
>   2. **个性化修改仅在 `user/` 层进行**：`user/` 目录在安装更新时保留现有配置，修改保存后守护进程会在约 2.5 秒内自动热重载生效。

---

## 一、Node.js 动态分级兼容策略

守护进程（`core/daemon.mjs`）根据运行环境自动分级：

| 运行时版本 | 昼夜主题 / 三态边框 / 原生字体 | 深度汉化 + 原型安全词典 | 死锁自愈 + 缩放快捷键修复 | SQLite 实时会话指标胶囊 (`node:sqlite`) |
| :--- | :---: | :---: | :---: | :---: |
| **Node.js `>= 22.13.0`** | ✅ 全量启用 | ✅ 全量启用 | ✅ 全量启用 | ✅ **自动动态解锁**（速率、首字耗时、上下文水位与账单统计） |
| **Node.js `22.0.0 ~ 22.12.x`** | ✅ 全量启用 | ✅ 全量启用 | ✅ 全量启用 | ⚠️ 自动优雅降级关闭（无需额外标志） |
| **Node.js `< 22.0.0`** | ❌ `install.mjs` 拦截提示 | ❌ 需升级至 Node 22+ | — | — |

---

## 二、架构总览：`core/` 内核 + `user/` 无损改装层

部署目标目录为 `~/.gemini/antigravity/theme-patch/`（macOS / Linux）或 `%USERPROFILE%\.gemini\antigravity\theme-patch\`（Windows）：

```text
theme-patch/
├── install.mjs                 # 跨平台生命周期 CLI（install / doctor / verify / rollback / uninstall / build-manifest / pack）
├── SKILL.md                    # 面向 AI Agent 的部署与定制规范
├── README.md                   # 项目架构说明与从源码运行指南
├── core/                       # 核心运行时内核（install 时整包备份后替换）
│   ├── manifest.json           # core/* 文件 SHA-256 与字节校验清单
│   ├── daemon.mjs              # Node CDP 守护进程（SQLite O(1) 增量遥测、2.5s 热重载感知、Stable/Insiders 双通道兼容）
│   ├── runtime.js              # 浏览器端注入引擎（昼夜预设与设置面板联动、WeakMap O(1) 汉化缓存、ctx.onCleanup 钩子）
│   ├── theme.css               # 五段式 CSS（Part I 几何与三态边框 / Part II 浅色 / Part III 深色 / Part IV 指标胶囊 / Part V ios27）
│   └── i18n.json               # 汉化基准词典（运行期拷贝至 Object.create(null) 隔离原型链）
└── user/                       # 用户改装层（升级时保留，每 2.5s 自动检测热重载）
    ├── config.json             # 开关与主题配置（enabled / channel / preset / darkPreset / glassOpacity / iosTintColor / iosTintStrength / contextLimit / modules / themeVars）
    ├── custom.css              # 自定义追加 CSS（挂载于 #antigravity-user-custom-style）
    ├── i18n.override.json      # 自定义汉化词条覆盖或新增（支持扁平键值对或 "exact": { ... }）
    └── custom.js               # 前端扩展 JS 钩子（支持 ctx.onCleanup(fn)）
```

---

## 三、标准部署流程

### Step 1：环境前置检查
```bash
node install.mjs doctor
```

### Step 2：安装并注册守护服务
```bash
# 默认安装（channel="auto"，自动探测 Stable 与 Insiders 调试端口）
node install.mjs install

# 若需锁定单一通道，可显式指定 --channel stable 或 --channel insiders
node install.mjs install --channel stable
```
`install.mjs install` 会依次完成：
1. 生成并校验 `core/manifest.json` SHA-256 清单；
2. 若目标 `core/` 哈希发生变化，将旧版备份至 `backups/<timestamp>/` 与 `core.prev/`；
3. 更新 `core/` 内核，**初始化或无损保留已有 `user/` 文件**；
4. 自动通过 JSONC 解析器检查并补充 `~/.antigravity/argv.json`（`9222`）及 `~/.antigravity-insiders/argv.json`（`9223`）调试端口；
5. 生成 `~/.gemini/antigravity/scripts/antigravity-font-daemon.mjs` 启动入口，并注册系统后台自启服务（macOS `LaunchAgent` / Linux `systemd --user` / Windows `schtasks` 计划任务）。

### Step 3：CDP 实机注入验收
```bash
node install.mjs verify
```
输出 `"ok": true` 且 `live.state.hasStyle === true`、`live.state.bodyReady === true`、`live.state.protoSafe === true` 即代表主题、汉化与指标胶囊已注入生效。

---

## 四、个性化改装与排障指南

修改 `~/.gemini/antigravity/theme-patch/user/` 下的任意文件均无需重启客户端或守护进程，`core/daemon.mjs` 会在 2.5 秒内自动热更新生效。

### 1. 修改配色预设、变量或模块开关（编辑 `user/config.json`）
```json
{
  "enabled": true,
  "channel": "auto",
  "preset": "ios-27-mono",
  "darkPreset": "ios-27-mono",
  "glassOpacity": 0.56,
  "iosTintColor": "auto",
  "iosTintStrength": 20,
  "contextLimit": 512000,
  "modules": {
    "i18n": true,
    "metrics": true,
    "composerFocusBorder": true,
    "deadlockHealer": true,
    "customCss": true,
    "customJs": true
  },
  "themeVars": {
    "--ag-chat-font-size": "16px",
    "--ag-composer-focus-hover": "#74221A",
    "--ag-dark-composer-focus-hover": "#3B82F6"
  },
  "pricing": {
    "gemini-4-argon": { "in": 2, "cache": 0.1, "out": 10 }
  }
}
```
- **`preset`（浅色模式预设）**：`"native"`（原生）、`"ios-27-mono"`（ios27，默认启动预设）、`"warm-paper"`（夏日暖橙 / 简名：暖橙）、`"ice-blue"`（清透冰蓝 / 简名：冰蓝）；历史别名 `"ios-27-warm"`、`"ios-27"` 等会自动平滑迁移为 `"ios-27-mono"`。
- **`darkPreset`（深色模式预设）**：`"native"`（原生）、`"ios-27-mono"`（ios27，默认启动预设）、`"dark-gray"`（极夜炭灰 / 简名：炭灰）、`"dark-blue"`（暗夜深蓝 / 简名：深蓝）；历史别名 `"ios-18"`、`"ios-27"` 等会自动平滑迁移为 `"ios-27-mono"`。
- **`glassOpacity`（玻璃透明度）**：`0.20 ~ 0.92` 浮点数（默认 `0.56`，即 `液态 50%`），作用于 `ios27` 液态玻璃预设，可在「系统设置 → 外观界面」通过滑块热调节并回写。
- **`iosTintColor` / `iosTintStrength`（`ios27` 自主调色）**：底座染色的主色调与浓度；`iosTintColor` 默认 `"auto"`（浅色黑 `#000000` / 深色白 `#FFFFFF`，亦可设为任意 `#RRGGBB` 十六进制色），`iosTintStrength` 范围 `0 ~ 100`（默认 `20`，即 `20%`；设 `0` 为纯净无色）。
- **`modules`**：支持独立开关子模块（默认模板省略的 `zoomShortcuts` 在 `daemon.mjs` 中默认开启，如需关闭可显式设为 `false`）；若将顶层 `"enabled": false` 保存，页面将在约 2.5 秒内无损卸载样式并还原英文界面。
- **`themeVars`**：由 `runtime.js` 编译注入至 `<style id="ag-user-theme-vars">`（`--ag-dark-*` 仅作用于深色模式，`--ag-*` 作用于全局，标准色彩变量仅作用于浅色模式）。
- **`pricing`**：按模型 ID 前缀/名称配置实时指标胶囊的费用估算单价（`in`、`cache`、`out`，美元/百万 Token），会与 `core/daemon.mjs` 内置的 `DEFAULT_MODEL_PRICING` 合并并支持热重载。

### 2. 追加 CSS（编辑 `user/custom.css`）
编写标准 CSS 即可，注入至 `<style id="antigravity-user-custom-style">` 拥有最高覆盖优先级。

### 3. 覆盖或新增汉化词条（编辑 `user/i18n.override.json`）
支持扁平键值对 `"英文原词": "中文译文"`（或 `"exact": { ... }`）。保存或删除词条后约 2.5 秒页面实时更新或恢复原词。

### 4. 自定义 JS 扩展（编辑 `user/custom.js`）
在独立 `try/catch` 沙箱中执行，接收 `ctx`（别名 `boot`）：
- `ctx.version`、`ctx.preset`、`ctx.config`、`ctx.modules`、`ctx.features`、`ctx.themeVars`、`ctx.dict`、`ctx.metrics`、`ctx.syncPreset()`、`ctx.applyGlassOpacity(val, persist)`、`ctx.applyIosTint(color, strength, persist)`、`ctx.applyI18n(enabled)`、`ctx.ensureMetricsPill(true)`、`ctx.syncExecutorMenuRows()`、`ctx._executorMenu`、`ctx.onCleanup(fn)`。

### 5. 安全模式、回滚与卸载
```bash
# 安全模式（跳过 user/ 层，仅验证 core/ 内核）
node install.mjs verify --safe-mode

# 检查文件 SHA-256 与运行状态
node install.mjs doctor

# 回滚至上一备份内核
node install.mjs rollback

# 停止守护进程与开机自启并还原实时页面
node install.mjs uninstall
```

---

## 五、Windows (`win32`) 注意事项

1. **字体说明**：默认沿用 Antigravity 官方内置字体，无需额外安装字体包或写入注册表。
2. **首次写入调试端口**：`node install.mjs install` 会向 `%USERPROFILE%\.antigravity\argv.json` 写入 `"remote-debugging-port": 9222`。若安装前 Antigravity 已运行，需完全退出后重启一次客户端再执行 `node install.mjs verify`。
3. **计划任务备选命令**（若第三方安全软件拦截 `.vbs` 跳板）：
   ```powershell
   schtasks /create /tn "AntigravityThemeDaemon" /sc onlogon /tr "\"$env:ProgramFiles\nodejs\node.exe\" --disable-warning=ExperimentalWarning \"$HOME\.gemini\antigravity\scripts\antigravity-font-daemon.mjs\"" /f
   ```
