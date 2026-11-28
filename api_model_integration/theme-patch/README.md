# Antigravity 昼夜双模式主题与深度汉化全栈补丁

> **本页面为补丁架构说明、特性概览与使用指南。**
> 供 AI Agent 读取的标准化部署与定制规范存放于同级目录的 [`SKILL.md`](SKILL.md)。

---

## ✨ 核心特性与技术架构

### 1. 设计目标
本补丁以**纯运行时 CDP 非侵入注入**方式，为 Antigravity 提供完整解耦的昼夜双模式主题体系、全界面深度汉化与同行实时会话指标胶囊：

- **🌓 昼夜双模式独立解耦与快捷切换**：
  - **浅色模式（Light）**：内置 **原生**、**ios27**（默认启动预设）、**夏日暖橙**（快捷栏简名：**暖橙**）、**清透冰蓝**（**冰蓝**）四档切换；其中 `夏日暖橙` 与 `清透冰蓝` 采用同一 CIE 明度与色彩浓度基准校准，兼顾长时间阅读舒适度与视觉通透感。
  - **深色模式（Dark）**：内置 **原生**、**ios27**（默认启动预设）、**极夜炭灰**（快捷栏简名：**炭灰**）、**暗夜深蓝**（**深蓝**）四档切换；选择 `原生` 时保持客户端默认深色外观，选择 `ios27` 液态玻璃主题时支持在「系统设置 → 外观界面」实时滑动调节玻璃透明度（默认 `0.56` / `液态 50%`）与自主调色（默认 `auto` 浅色黑 / 深色白、`20%` 强度）。
- **🔤 原生字体栈透传**：全面继承 Antigravity 官方内置字体与排版体系（兼容流式 Markdown 容器 `[data-markdown-root]` 与 Lexical 编辑器），不覆盖第三方字体。
- **🔲 输入框三态 `1.5px` 聚焦边框（`composerFocusBorder`）**：区分「新建对话首页」与「日常聊天会话」自动呈现不同外框呼吸感与聚焦高光，可在 `user/config.json` 中独立开关或通过 CSS 变量微调。
- **🇨🇳 全界面深度汉化 + ⚡ `O(1)` 增量实时指标胶囊**：基于原型安全词典与 `WeakMap` 隔离保护机制，精确汉化界面菜单、设置页与折叠工具卡片而不误伤代码块、编辑器与对话正文；同时在模型栏同行实时展示输出速率（`tok/s`）、首字耗时（`TTFT`）、上下文水位及账单统计面板（含内置预设快切栏）。

### 2. 工程架构亮点
1. **零构建直接部署**：全部样式、词典、DOM 引擎与守护进程均已封装在 `core/` 目录中，无需第三方 npm 构建依赖，通过 `install.mjs` 即可完成初始化与自检。
2. **开放 `user/` 独立改装层与热重载**：支持升级保留的 `user/` 个人配置层（`config.json` / `custom.css` / `i18n.override.json` / `custom.js`），修改保存后约 2.5 秒内自动检测 `mtimeMs` 并热更新至所有活动窗口。
3. **纯运行时 CDP 注入与视觉一致保障**：通过本地 `127.0.0.1` Chrome DevTools Protocol 注入渲染层，保证内置浏览器视图 `[data-has-browser-hole="true"]` 透明打孔态在圆角、边缘、光场与底色上与普通视图完全一致，并对 Windows 顶栏控制区 `titleBarOverlay` 执行微任务级防白块自愈，同时拦截修复部分界面操作路由阻塞问题。
4. **跨平台系统常驻与双通道守护**：通过单一系统后台服务（macOS `LaunchAgent` / Windows 计划任务 / Linux `systemd`）同时兼容探测 Stable 与 Insiders 调试端口，客户端小版本更新后可自动重新挂载。

---

## 🚀 从源码部署与日常使用指南

### 一、初次安装
1. **环境要求**：安装 **Node.js `>= 22.0.0`**（推荐 `>= 22.13.0` 以解锁基于 `node:sqlite` 的实时会话指标胶囊）。
2. **命令行执行（在 `theme-patch` 目录下）**：
   ```bash
   node install.mjs doctor
   node install.mjs install
   node install.mjs verify --wait
   ```

### 二、平滑更新内核
`node install.mjs install` 会先对现有 `core/` 做快照备份，仅原子替换 `core/` 与脚本文件，并完整保留 `~/.gemini/antigravity/theme-patch/user/` 中的个人配置：
```bash
node install.mjs install
node install.mjs verify
```

### 三、个性化定制与排障
- **切换主题预设 / 调整字号 / 开关模块**：编辑 `~/.gemini/antigravity/theme-patch/user/config.json`，保存后约 2.5 秒自动热重载，亦可在系统设置或状态胶囊悬浮面板中点选实时保存。
- **追加界面微调 CSS**：编辑 `~/.gemini/antigravity/theme-patch/user/custom.css`，若需区分昼夜模式请分别使用 `[data-ag-theme-mode="light"]` / `[data-ag-theme-mode="dark"]` 前缀。
- **覆盖或新增汉化词条**：编辑 `~/.gemini/antigravity/theme-patch/user/i18n.override.json`（支持扁平键值对或 `"exact": { ... }`）。
- **安全模式排障与一键回滚 / 卸载**：
  - 安全模式验证（绕过 `user/` 层，仅注入纯净 `core/`）：`node install.mjs verify --safe-mode`
  - 回滚上一内核快照：`node install.mjs rollback`
  - 停止守护进程并即时还原界面：`node install.mjs uninstall`
