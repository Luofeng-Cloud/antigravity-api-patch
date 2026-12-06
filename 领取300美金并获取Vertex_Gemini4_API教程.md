# 领取 300 美元赠金并获取 Vertex Gemini 4 API 教程

> [!NOTE]
> 在**零超额现金扣费风险**的前提下，领取 **Google Cloud（GCP）300 美元试用赠金（90 天）**（有 Google One AI Pro 订阅还可叠加每月 10 美元开发者赠金），并拿到可直接调用 **Gemini 4 全系模型**（`gemini-4-argon`、`gemini-4-carbon`、`gemini-4-neon`、`gemini-4-hydrogen`）的 **Vertex Express API Key（`AQ.` 开头）** 与 **Base URL**。

---

## 一、 核心机制与两笔赠金的扣费边界（前置必读）

很多用户拿到密钥后误用端点，导致吃不到 300 美元赠金甚至误扣本金。在动手前请先明确以下两套官方通道的区别：

| 对比维度 | 渠道 A：Google Cloud Vertex AI Express | 渠道 B：Google AI Studio |
| :--- | :--- | :--- |
| **API Key 前缀** | `AQ.` 开头（绑定 Express 服务账号） | `AIzaSy` 开头 |
| **300 美元试用赠金（90 天）** | **支持全额抵扣** | **不支持抵扣** |
| **Pro 每月 10 美元赠金（1 年）** | **支持抵扣**（300 美元消耗完后自动接力） | **支持抵扣**（用超 10 美元后直接扣现金/卡） |
| **扣费优先级** | 先到期先扣除：**优先消耗 300 美元试用赠金** | 仅消耗每月 10 美元赠金 |
| **Gemini 4 必选 Base URL** | `https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google` | `https://generativelanguage.googleapis.com/v1beta` |
| **认证请求头** | `x-goog-api-key: <API_KEY>` | `x-goog-api-key: <API_KEY>` |

> [!IMPORTANT]
> - 想花掉 **300 美元试用赠金** 并跑通 **Gemini 4 全系模型**，必须走 **渠道 A（Vertex AI Express）**，且 URL 必须携带你的 **项目 ID**（`project-` 开头整段）与 **`global` 区域**。
> - 切勿向 Vertex 端点发送 OpenAI 的 `Authorization: Bearer` 请求头，否则会报 `401 ACCESS_TOKEN_TYPE_UNSUPPORTED`。

---

## 二、 领取 300 美元试用赠金 + 每月 10 美元开发者赠金

### 1. 前置避坑（防 `OR_BACR2_59` 与 `OR_CCREU_10`）

1. **「银行卡发卡地」必须与「GCP 结算资料国家/地区」一致（防 `OR_BACR2_59`）**：
   - 如果使用香港银行发行的卡片（例如众安银行 **ZA Card Visa 扣账卡**），GCP 结算资料国家必须选 **中国香港（Hong Kong）**；
   - 如果使用内地银行发行的全币种/双币实体信用卡（如工行、招行、中行 Visa / Mastercard），结算资料选择对应国家并匹配账单地址。
2. **同一张卡不能同时留在两个国家的付款资料里（防 `OR_CCREU_10`）**：
   - 如果这张卡此前已经绑定在你的 **美区 Google One** 消费付款资料中，请先打开 [Google Payments](https://pay.google.com/)，切换至美区付款资料将其**移除**，再绑定到新建的 GCP 结算资料下。
3. **账单隔离说明**：
   - Google Cloud 结算资料与 Google Play / Google One 订阅的个人消费付款资料彼此独立，新建香港 GCP 结算资料**不会**改变你原有美区 Google One 的地区或订阅状态。
4. **浏览器环境**：建议使用 Chrome **无痕模式**，临时关闭广告拦截/防追踪插件（防止拦截风控脚本），并确保卡内有少量可用余额供验证。

### 2. 从开发者福利页出发：完整领取流程

1. **进入 Google Cloud 免费试用结算注册页**：
   - 直接访问 [Google Cloud 免费试用](https://console.cloud.google.com/freetrial)（若使用香港卡如 ZA Card，可直接走香港区入口：`https://console.cloud.google.com/freetrial/signup/billing/HK`）。
   - 如果账号同时开通了 **Google One AI Pro**，也可以先从 [Google Developer Program 福利页](https://me.developers.google.com/benefits) 加入 **Google One** 开发者福利入口进入。
2. **添加付款信息并绑定银行卡验证**：
   - **资料类型**选 **个人**（可省去企业资质审核），**姓名**与卡面英文拼音大写一致，填写合规地址（香港地区无邮政编码可填 `999077`）。
   - **验证扣款与预付说明**：
     - 普通信用卡通常仅扣除约 **1 美元** 用于验证（后续自动退回）；
     - 如果使用的是**港卡 / 香港扣账卡（如 ZA Card）**，前期验证预付费用可能会高一些（例如提示支付 **HKD 250.00** 预付款）。**这笔钱会一直留在你的结算账户余额内，只要赠金未用完就不会扣动本金，不用的时候可以随时退款。**
3. **激活 300 美元赠金并升级完整账号**：
   - 验证完成后点击 **【免费开始使用吧】** → 进入 Google Cloud 控制台欢迎页点击 **【免费试用】**。
   - 接着在控制台结算页面**将试用账号升级为完整账号**（不升级为正式账号，赠金无法正常调用 Gemini 4 模型），即可成功领到 **有效期 90 天的 300 美元赠金**。
   - （注：升级后原有赠金照常保留并优先抵扣，配合下文“强制执行支出上限”即可彻底避免超额扣费。）
4. **（可选）叠加领取每月 10 美元赠金**：
   - 如账号具备 Google Developer Program / Google One AI Pro 福利资格，完成后可前往 [Google Developer Program 福利页](https://me.developers.google.com/benefits)，找到 **「每月 10 美元的生成式 AI 和 Cloud 赠金」** 卡片；
   - 在底部下拉框中绑定刚才激活的 GCP 结算账号，勾选 **「始终使用此结算账号」** 并点击 **【应用】**。
5. **欢迎页与明细核验**：
   - 领完后回到控制台欢迎页，即可清楚看到约 **`HK$2,432`（约合 `310 美元`）** 的赠金总额。
   - 打开 **结算 → 赠金（Credits）** 明细页（`https://console.cloud.google.com/billing/<你的结算账号ID>/credits`），确认 **`Free Trial`**（300 美元 / 90 天）与 **`Google Developer Program premium benefit`**（10 美元 / 1 年）两笔赠金均显示 **可用**。

---

## 三、 复制项目 ID 并设置预算上限（防超额扣费）

### 1. 划重点：务必复制保存「项目 ID」

在 Google Cloud 控制台 [欢迎页](https://console.cloud.google.com/welcome) 右侧的项目信息栏中，找到 **`ID:`** 旁边的**复制按钮**，务必点击复制并保存好这个 **项目 ID**（格式通常为 `project-xxxxxxxx-xxxx-xxxx-xxx`，**注意不是左侧显示名称 `My First Project`**）。后面在智能体中填写 Base URL 时必须使用它。

### 2. 设置强制支出上限（防止赠金用完后扣款）

1. 进入 Google Cloud 控制台 **结算 → 预算和支出上限 → 创建预算**；
2. 在“定义”步骤中，勾选 **`强制执行支出上限（仅适用于部分服务）`**；
3. **范围选择**：选择**你的项目**；**服务选择**：选中 **`Vertex AI`**（即 `Vertex AI API`，涵盖 Gemini Enterprise、Agent Platform 与 Antigravity 按需费用）；
4. **填好预算金额**：按你**结算账号的原生币种**填入略低于赠金总额的数字并保存：
   > [!WARNING]
   > **币种陷阱提醒**：如果你的结算账号是港币（HKD），输入框里的 `$` 符号实际代表 **港币（HKD）**！因此 300+10 美元赠金（约 HKD 2,432）可填 **`2300`**（约 295 美元）作为硬上限，**切勿错填成 `300`**（否则会被当成 300 港币提前截断调用）。
5. **（可选兜底）**：若同时使用 Google AI Studio，可为 **`Gemini API (generativelanguage.googleapis.com)`** 单独设一条 10 美元等值预算（港币账号填 `78`）；也可在手机银行 App 中关闭该卡的【网上消费】开关作为物理兜底。

---

## 四、 解除组织政策限制并申请 `AQ.` 开头 API 密钥

1. **确认启用 Vertex AI / Agent Platform API（免费）**：
   - 打开链接（将 `<PROJECT_ID>` 替换为你的真实项目 ID）：
     `https://console.cloud.google.com/marketplace/product/google/aiplatform.googleapis.com?project=<PROJECT_ID>`
   - 点击 **【启用】**（若已显示“管理”则说明已开启）。
2. **进入 Agent Platform 的 API 密钥页面准备创建密钥**：
   - 如果页面提示 **“不允许使用 API 密钥”**（或 *“您组织的安全政策不允许使用 API 密钥”*），按以下步骤解除限制：
     1. 进入 **「IAM 和管理」→「组织政策（Organization Policies）」** 页面；
     2. 在过滤条件里搜索 **`api`**，定位到实际拦截的策略：
        - **高频命中策略**：找到 **`Block service account API key bindings`**（因为 Vertex Express API 密钥会自动绑定 `vertex-express@...` 服务账号），点击修改策略 → 将 **「继承父资源的政策」** 改为 **「覆盖父资源的政策」** → **关闭规则限制后保存**；
        - **若仍提示受限（补充检查）**：同样在过滤条件搜索 **`disableApiKeyCreation`**（或直达 `https://console.cloud.google.com/iam-admin/orgpolicies/iam-disableApiKeyCreation?project=<PROJECT_ID>`），改为覆盖父资源 / **「未强制执行」** 后保存。
3. **生成 `AQ.` 开头 API 密钥并做权限隔离**：
   - 回到 **Agent Platform → API 密钥** 页面刷新并点击创建，即可成功获取以 **`AQ.`** 开头的 API 密钥。
   - 在权限限制范围中，**一般只勾选第一项 `Agent Platform API` 就够了**（不要勾选 `Gemini API`，保证调用全部走 GCP 赠金池、物理隔离计费），点击 **【应用】** 保存即可。

---

## 五、 Base URL 模板填写方式与智能体接入

拿到 `AQ.` 开头 API 密钥和前面保存的项目 ID 后，按以下规范拼接 URL 并配置客户端：

### 1. Base URL 标准填写模板

```text
https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google
```

> [!IMPORTANT]
> **重点替换方法**：把模板中的 **`<PROJECT_ID>`** 占位符（也就是 **`project-` 开头**的这一整段，例如 `project-xxxxxxxx-xxxx-xxxx-xxx`）替换成你自己的项目 ID，保留前后的完整路径与结尾 `/locations/global/publishers/google`（不要漏掉斜杠也不要在末尾加 `/v1` 或 `/models`），就是完整的 URL 填写方式。

### 2. 智能体客户端接入步骤

在你的智能体客户端中依次完成以下 3 步即可直接使用：

1. **选择协议**：直接选择 **原生 Google Gemini 协议**（`gemini_native`，切勿选成 OpenAI 兼容格式）；
2. **填写密钥与地址**：依次填入 **`AQ.` 开头的 API Key** 与上面替换完 `<PROJECT_ID>` 的 **完整 Base URL**；
3. **选择或手动填写模型 ID**：
   - `gemini-4-argon`
   - `gemini-4-carbon`
   - `gemini-4-neon`
   - `gemini-4-hydrogen`
   > 客户端若提示 `/models` 枚举接口未开放，属 Vertex Express 端点正常表现，直接勾选预设或手动输入上述模型 ID 即可发起对话。

### 3. 技术规范与最小 `curl` 连通性验证

- **认证请求头**：`x-goog-api-key: <你的 AQ. 密钥>`
- **推荐使用 `v1beta1`**：相比 `v1` 可完整支持高思考档位下的 **Long Decode 多跳续传**（`finishReason: CONTINUATION` + `continuationToken`）。

```bash
curl -s -X POST \
  "https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google/models/gemini-4-argon:generateContent" \
  -H "x-goog-api-key: <你的 AQ. 密钥>" \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"role":"user","parts":[{"text":"回复两个字：正常"}]}]}'
```

> [!TIP]
> 如果想更丝滑地在 **Antigravity** 中使用 **Gemini 4 全系以及任意第三方模型**（已内置自动 5 档思考菜单、`thinkingLevel` 适配、Long Decode 续传与 `thoughtSignature` 修复），请直接查看本仓库同级说明文档：
> - [`gemini的Vertex和Studio模型分别接入antigravity与Hermes的说明.md`](gemini的Vertex和Studio模型分别接入antigravity与Hermes的说明.md)
> - [`README.md`](README.md)

---

## 六、 常见报错与排查速查表

| 报错信息 / 现象 | 真实原因 | 解决方法 |
| :--- | :--- | :--- |
| **`OR_BACR2_59`** | 银行卡发卡地与 GCP 结算资料国家不一致 | 按银行卡实际发卡地重设 GCP 结算资料国家（如香港卡走 `/billing/HK`） |
| **`OR_CCREU_10`** | 同一张卡已绑在其他国家的 Google Payments 资料中 | 前往 [pay.google.com](https://pay.google.com/) 将美区等旧资料里的该卡移除后再重绑 |
| **不允许使用 API 密钥** | 组织政策禁止创建或绑定服务账号 API 密钥 | 进入 **IAM 和管理 → 组织政策**，搜索 `api` 找到 `Block service account API key bindings`（及 `disableApiKeyCreation`），改为「覆盖父资源的政策」并关闭规则限制保存 |
| **`404 Not Found`（调用 Gemini 4）** | 使用了不带项目 ID 的通用短地址（默认路由至 `us-central1`） | 改用带 `project-` 完整 `<PROJECT_ID>` 与 `locations/global` 的标准模板 URL |
| **拉取模型列表 `/models` 报 `404`** | Vertex Express 端点未开放模型列表枚举接口 | 属正常现象，直接在客户端勾选或手填 `gemini-4-*` 模型 ID 对话测试即可 |
| **`401 ACCESS_TOKEN_TYPE_UNSUPPORTED`** | 误用了 OpenAI 兼容层并发送 `Authorization: Bearer` | 切换为 **原生 Google Gemini 协议**，并通过 `x-goog-api-key` 传递密钥 |
| **`400`（`thinkingBudget` / 废弃参数）** | Gemini 4 已废弃 `thinkingBudget` 及 `temperature/topP/topK` | 改用 `thinkingConfig.thinkingLevel`，或使用本仓库补丁自动清洗与映射 |
| **`403 PERMISSION_DENIED`** | 试用账号尚未升级为完整账号，或密钥未勾选 `Agent Platform API` | 在结算页升级为完整账号（原赠金继续优先抵扣），并检查 API 密钥仅勾 `Agent Platform API` |
| **`429 RESOURCE_EXHAUSTED`** | 触发 Vertex AI 项目级速率限制或动态共享配额（DSQ）限流 | 属正常动态限流机制，稍等片刻退避重试或降低并发频率即可 |
