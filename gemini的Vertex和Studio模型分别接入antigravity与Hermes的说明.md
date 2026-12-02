# Gemini 的 Vertex 与 AI Studio 模型分别接入 Antigravity 与 Hermes 的说明

本文档详细汇总了通过 **Google Vertex AI Express（GCP 免费试用额度 `AQ.` 密钥）** 与 **Google AI Studio（`AIzaSy...` 密钥）** 两种官方渠道，分别将 Gemini 模型（以 `gemini-4-argon`、`gemini-4-carbon`、`gemini-4-neon`、`gemini-4-hydrogen`、`gemini-3.8-flash` 等为例）满血接入 **Antigravity IDE（独立 Hermes 同构补丁）** 与 **Hermes 智能体** 的完整配置说明与避坑要点。

---

## 一、 两种渠道的核心区别（前置必读）

| 维度 | 渠道 A：Google Vertex AI Express | 渠道 B：Google AI Studio |
| :--- | :--- | :--- |
| **API Key 前缀特征** | 通常以 `AQ.` 开头 | 通常以 `AIzaSy` 开头 |
| **扣费与配额归属** | 走 Google Cloud (GCP) 项目账单 / \$300 免费试用赠金（`ON_DEMAND`） | 走 AI Studio 免费层级（Free Tier）或绑卡 Pay-as-you-go |
| **原生 REST Base URL** | **标准无项目端点**（仅 `us-central1`，支持 `gemini-3.8-flash` 等，不支持 Gemini 4）：`https://aiplatform.googleapis.com/v1beta1/publishers/google`<br>或 **项目区域端点（Gemini 4 必选 `global`，建议 `v1beta1` 以支持 Long Decode）**：`https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google` | `https://generativelanguage.googleapis.com/v1beta` |
| **认证请求头** | `x-goog-api-key: <API_KEY>`（或 URL 参数 `?key=`） | `x-goog-api-key: <API_KEY>` |
| **常见报错原因** | 1. 把 `AQ.` 密钥填到 `generativelanguage.googleapis.com` 会报 **400 API key not valid** 或 **403 Permission Denied**；<br>2. 走 OpenAI 兼容层发 `Bearer` 头会报 **401 ACCESS_TOKEN_TYPE_UNSUPPORTED**。 | 把 `AIzaSy` 密钥填到 `aiplatform.googleapis.com` 会报 **403 Permission Denied** 或 **400 API key not valid**。 |

---

## 二、 接入 Antigravity（基于独立 Hermes 同构配置）

新版 `api_model_integration` 补丁已迁移至 **独立纯 TypeScript Hermes 同构配置体系**，不再使用旧版 `custom_models.json` 与单个模型手动表单，也不再依赖本地安装 Hermes Agent。

配置文件位于 `%USERPROFILE%\.gemini\antigravity\`：
- 模型与端点声明：`%USERPROFILE%\.gemini\antigravity\hermes_models.yaml`
- 密钥环境变量：`%USERPROFILE%\.gemini\antigravity\.env`

### 方式一：通过设置页可视化配置（推荐）

打开 Antigravity **设置 → 模型与用量 → Hermes 模型接入 →「提供方与密钥」**，补丁已直接内置两张独立卡片，可单独启用也可同时共存：

1. **Google AI Studio（`gemini` 卡片）**
   - 默认地址已自动填好 `https://generativelanguage.googleapis.com/v1beta`，直接粘贴 `AIzaSy...` 密钥并点击 **「识别所有模型」** 勾选模型即可（密钥存入 `GOOGLE_API_KEY` / `GEMINI_API_KEY`）。

2. **Google Vertex Express（`vertex-express` 卡片）**
   - 默认提供 Gemini 4 `global` 模板地址：`https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google`。
   - 将 `<PROJECT_ID>` 替换为你的 GCP 项目 ID（若仅调用 `gemini-3.8-flash` 等常规模型，也可改填无项目短地址 `https://aiplatform.googleapis.com/v1beta1/publishers/google`），粘贴 `AQ.` 密钥（存入 `VERTEX_EXPRESS_API_KEY`）后点击 **「识别所有模型」**，补丁会自动加载内置 Gemini 4 / 3.8 常用清单供勾选，亦可在下方「手动添加模型 ID」补充任意新模型。

### 方式二：自动默认参数与 5 档思考分级（无需手建多条副本）

- **上下文与输出预算自动推断**：对于 Gemini 2+ 原生模型，[configLoader.ts](api_model_integration/src/hermes/configLoader.ts) 自动赋予 `contextWindow: 1048576`、`maxOutputTokens: 65536` 与 `supportsVision: true`。若手动覆盖限额，仍须确保 `max_output_tokens < context_length`（勿填 `1048576`，避免输入预算为 0）。
- **免拆条目的原生 `>` 思考子菜单**：勾选 Gemini 思考模型时默认自动开启 4 档（`low / medium / high / xhigh`），也可在「已选模型与思考等级」勾选全部 5 档（含 `max`）。补丁会自动合并生成 Antigravity 原生 `模型 > Low / Medium / High / XHigh / Max` 二级菜单，并按 [reasoningPolicy.ts](api_model_integration/src/hermes/reasoningPolicy.ts) 自动完成底层协议适配：
  - **Gemini 3 / 4 Argon / Carbon**：发送 `thinkingConfig.thinkingLevel`，并自动移除已被 Gemini 3.6+/4 废弃的 `temperature / topP / topK` 与互斥的 `thinkingBudget`；其中 Argon/Carbon 自动将 `XHigh / Max` 智能映射为上限 `high`，Hydrogen/Neon 支持到 `xhigh`，Gemini 3 Pro 自动将 `medium` 映射为 `high`。
  - **Gemini 2.5 系列**：自动按档位映射为 `thinkingBudget`（如 `low: 1024`、`medium: 4096`、`high: 8192`、`xhigh: 16384`、`max: 24576`；`gemini-2.5-pro` 禁用时保底 `128`），也支持在 YAML 单模型下显式写 `thinking_budget`。
  - **Gemini 4 Long Decode 多跳长输出**：当选中 `xhigh` / `max` 时，[geminiNativeAdapter.ts](api_model_integration/src/hermes/geminiNativeAdapter.ts) 与代理流管线会自动识别 `finishReason: CONTINUATION` 并通过 `continuationToken` 自动续传合并用量。

`hermes_models.yaml` 示例（密钥存放在同目录 `.env`）：

```yaml
providers:
  vertex_express:
    name: Vertex Express (Gemini)
    provider: gemini
    base_url: ${GEMINI_BASE_URL}
    key_env: GEMINI_API_KEY
    api_mode: gemini_native
    supports_vision: true
    models:
      gemini-4-argon:
        thinking_levels: [low, medium, high, xhigh]
      gemini-4-carbon:
        thinking_levels: [low, medium, high, xhigh]
      gemini-4-neon:
        thinking_levels: [low, medium, high, xhigh]
      gemini-4-hydrogen:
        thinking_levels: [low, medium, high, xhigh]
```

---

## 三、 接入 Hermes 智能体（如需同时配置独立 Hermes CLI / 桌面端）

> **说明**：Antigravity 补丁本身**完全独立运行**，不需要本地存在 Hermes 智能体；本节仅适用于你同时也使用 Hermes CLI / Desktop 客户端时的配置参考。

Hermes 官方底层原生内置了对 Google Gemini REST 协议、Vertex Express 端点自动识别以及 Gemini 4 Long Decode 的支持。

> **核心避坑铁律**：
> 1. 在 Hermes 桌面端设置中，无论接 Vertex Express 还是 AI Studio，**提供方（Provider）都必须选择 `Google AI Studio`（底层对应 `provider: gemini`）**！
> 2. **切勿选择 `Google Vertex AI`**（底层对应 `provider: vertex`，强制要求 GCP OAuth / 服务账号 ADC 凭证，不支持 API Key）。
> 3. **切勿在「自定义端点（Custom Endpoints）」中添加**（自定义端点仅支持 OpenAI / Anthropic 协议，不支持 Google 原生协议）。

### 1. 接入 Vertex AI 模型（如 `gemini-4-argon`）

1. **写入环境变量文件**（`%LOCALAPPDATA%\hermes\.env` 或 Hermes 数据目录下的 `.env`）：
   ```env
   GEMINI_API_KEY=你的_AQ开头_Vertex密钥
   GEMINI_BASE_URL=https://aiplatform.googleapis.com/v1beta1/publishers/google
   ```
   *(若使用特定 GCP Project 区域端点，也可设为 `https://aiplatform.googleapis.com/v1/projects/<YOUR_GCP_PROJECT_ID>/locations/global/publishers/google`)*
2. **通过 CLI 或桌面端设置应用配置**：
   ```powershell
   hermes config set model.provider gemini
   hermes config set model.default gemini-4-argon
   hermes config set model.base_url "https://aiplatform.googleapis.com/v1beta1/publishers/google"
   hermes config set model.context_length 1048576
   hermes config set agent.reasoning_effort max
   ```
   - 在 Hermes 桌面端 **设置 → 模型（Model）** 中保持提供方为 **`Google AI Studio`**，选择目标模型即可。

### 2. 接入 Google AI Studio 模型

1. **写入环境变量文件**（`.env`）：
   ```env
   GEMINI_API_KEY=你的_AIzaSy开头_AI_Studio密钥
   ```
   *(若切换回 AI Studio，请删除或注释 `.env` 中的 `GEMINI_BASE_URL`)*
2. **通过 CLI 或桌面端设置应用配置**：
   ```powershell
   hermes config unset model.base_url
   hermes config set model.provider gemini
   hermes config set model.default gemini-2.5-pro
   hermes config set model.context_length 1048576
   hermes config set agent.reasoning_effort high
   ```
