# Providers and Model Discovery

Configure providers and select models directly in **Settings → Models & Usage → Hermes 模型接入 → 提供方与密钥**, or edit `~/.gemini/antigravity/hermes_models.yaml` and `~/.gemini/antigravity/.env`.

## Multi-Protocol Auto-Discovery

Clicking **识别所有模型** probes the configured endpoint using the provider's wire mode (`src/hermes/modelDiscovery.ts`):

- **OpenAI-compatible (`chat_completions` / `codex_responses`)**: Probes `<baseUrl>/models` and automatically tries `±/v1`, then falls back to `/api/tags` for Ollama endpoints.
- **Anthropic Messages (`anthropic_messages`)**: Probes `<baseUrl>/v1/models` and `<baseUrl>/models` with `x-api-key` and `anthropic-version: 2023-06-01`.
- **Google Gemini Native (`gemini_native`)**: Probes `<baseUrl>/models?pageSize=200` (with `x-goog-api-key` header and URL key fallback). Endpoints without `/models` enumeration (such as Vertex Express) gracefully load curated static fallback suggestions after non-auth `404/405/501` responses.
- **Strict Auth Error Surfacing**: HTTP `401` and `403` authentication rejections immediately stop fallback probing and surface the error clearly instead of masking invalid keys with static fallbacks.

Discovered non-chat models (embeddings, TTS, image generation, moderation, rerank) are filtered out by default (`isNonChatModelId`), while keeping an option in the UI to toggle **仅显示对话模型**. Discovery results are cached in `~/.gemini/antigravity/provider_models_cache.json` using SHA-256 key fingerprints (zero plaintext secrets stored).

## Built-In Provider Presets

Maintained cleanly in [`src/hermes/providerRegistry.ts`](../src/hermes/providerRegistry.ts):

| Provider ID | Display Name | Default Base URL | API Mode | Short UI Tag | Env Var(s) |
| --- | --- | --- | --- | --- | --- |
| `nvidia` | NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | `chat_completions` | `NIM` | `NVIDIA_API_KEY` |
| `ollama-cloud` | Ollama Cloud | `https://ollama.com/v1` | `chat_completions` | `Ollama` | `OLLAMA_API_KEY` |
| `xiaomi` | Xiaomi MiMo | `https://api.xiaomimimo.com/v1` | `chat_completions` | `MiMo` | `XIAOMI_API_KEY` |
| `gemini` | Google Gemini (AI Studio) | `https://generativelanguage.googleapis.com/v1beta` | `gemini_native` | `Gemini` (`Vertex` for AI Platform URLs) | `GOOGLE_API_KEY`, `GEMINI_API_KEY` |
| `vertex-express` | Google Vertex AI Express | `https://aiplatform.googleapis.com/v1beta1/publishers/google` | `gemini_native` | `Vertex` | `VERTEX_EXPRESS_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY` |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` | `chat_completions` | `DS` | `DEEPSEEK_API_KEY` |
| `anthropic` | Anthropic | `https://api.anthropic.com` | `anthropic_messages` | `Claude` | `ANTHROPIC_API_KEY`, `ANTHROPIC_TOKEN` |
| `openai-api` | OpenAI API | `https://api.openai.com/v1` | `chat_completions` | `OpenAI` | `OPENAI_API_KEY` |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `chat_completions` | `OR` | `OPENROUTER_API_KEY` |
| `kimi-coding` / `kimi-coding-cn` | Kimi / Moonshot | `https://api.moonshot.ai/v1` / `.cn/v1` | `chat_completions` | `Kimi` / `Kimi-CN` | `KIMI_API_KEY`, `KIMI_CN_API_KEY` |
| `zai` | Z.AI / GLM | `https://api.z.ai/api/paas/v4` | `chat_completions` | `ZAI` | `GLM_API_KEY`, `ZAI_API_KEY` |
| `minimax` / `minimax-cn` | MiniMax | `https://api.minimax.io/anthropic` / `.minimaxi.com/anthropic` | `anthropic_messages` | `MiniMax` / `MiniMax-CN` | `MINIMAX_API_KEY`, `MINIMAX_CN_API_KEY` |
| `alibaba` / `alibaba-coding-plan(-cn)` | Qwen / Coding Plan | DashScope OpenAI-compatible endpoints | `chat_completions` | `Qwen` / `Aliyun` / `Aliyun-CN` | `DASHSCOPE_API_KEY`, `ALIBABA_CODING_PLAN_API_KEY` |
| `groq`, `mistral`, `together`, `fireworks`, `deepinfra`, `huggingface`, `stepfun`, `arcee`, `gmi`, `xai` | Hosted inference catalogs | Respective official `/v1` URLs | `chat_completions` | Short per-provider tags | Respective `*_API_KEY` / `HF_TOKEN` |
| `tencent-tokenhub` / `tencent-tokenplan` | Tencent Cloud | TokenHub (`chat_completions`) / TokenPlan (`anthropic_messages`) | Auto-configured | `TokenHub` / `TokenPlan` | `TOKENHUB_API_KEY`, `TOKENPLAN_API_KEY` |
| `lmstudio` / `ollama` | Local Servers | `http://127.0.0.1:1234/v1` / `11434/v1` | `chat_completions` | `LMStudio` / `Ollama-Local` | Optional |

Every built-in preset also supports `<PROVIDER>_BASE_URL` overrides (and per-entry `base_url` / `extra_headers` / `allow_unauthorized` in `hermes_models.yaml`), plus unlimited custom nodes under `custom_providers:` (including non-ASCII / Chinese display names with collision-safe `.env` keys).

## Fallback Chains, Retries & Circuit Breakers

For rate-limited or flaky endpoints, `hermes_models.yaml` supports per-model reliability controls enforced by [`src/proxy/customRequest.ts`](../src/proxy/customRequest.ts):

```yaml
providers:
  primary_provider:
    models:
      my-primary-model:
        max_retries: 2
        retry_budget_ms: 120000
        fallback_models:
          - models/hermes/backup_provider/backup-model
```

- **Bounded Retry Budget**: Retries run only before any response output is emitted to the client; once SSE tokens stream, retries halt cleanly to prevent duplicated answers.
- **Circuit Breaker**: Repeated upstream failures open a per-model cooldown (`30000ms` default) so fallback chains bypass known-down targets automatically.
- **Tool Schema Normalization**: Integer bounds serialized as strings (e.g. `minLength: "1"`) are normalized cleanly across OpenAI, Anthropic, and Google translators before forwarding, and `400/422` schema rejections include concise diagnostic hints.
