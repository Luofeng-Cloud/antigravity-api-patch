# Model Configuration & Reasoning Routing

All custom models are configured declaratively in two files under `~/.gemini/antigravity/` (zero runtime dependency on Hermes Agent or Python):

1. **`hermes_models.yaml`** (or legacy fallback `models.yaml`) — providers, custom endpoints, model overrides, thinking levels, and context/output budgets.
2. **`.env`** — API keys referenced cleanly by `key_env` or `${VAR}` placeholders, never written to YAML or caches.

---

## YAML Schema Overview

Supports Hermes top-level `model:`, named `providers:` dictionary, and `custom_providers:` list:

```yaml
providers:
  xiaomi:
    name: Xiaomi MiMo
    base_url: https://api.xiaomimimo.com/v1
    api_mode: chat_completions
    key_env: XIAOMI_API_KEY
    context_length: 1048576
    max_output_tokens: 65536
    supports_vision: true
    models:
      mimo-v2.6-pro:
        thinking_levels: [low, medium, high, xhigh]
        supports_thinking: true

custom_providers:
  - name: My Relay
    base_url: https://relay.example.com/v1
    api_mode: chat_completions
    key_env: HERMES_CUSTOM_MY_RELAY_API_KEY
    models:
      claude-sonnet-4-6:
        display_name: "Sonnet 4.6 Custom"
        thinking_levels: [low, medium, high, max]
```

### Supported Provider & Model Fields

| Field | Meaning |
| --- | --- |
| `name`, `provider` | Display label and canonical preset ID (see [`src/hermes/providerRegistry.ts`](../src/hermes/providerRegistry.ts)). |
| `base_url`, `api_mode` | Upstream endpoint and wire protocol (`chat_completions`, `anthropic_messages`, `codex_responses`, `gemini_native`). |
| `key_env` / `api_key` | Environment variable name in `.env` (recommended) or inline secret. |
| `models.<id>` / `model` | Model key map (or `model` / `default_model` string) plus optional `display_name`, `external_model_name`, `enabled`. |
| `thinking_levels` | `[low, medium, high, xhigh, max]` array for native `>` submenu expansion, single-element array / `reasoning_effort` for fixed effort, or `'off'`/`false` to disable. |
| `reasoning_effort`, `thinking_budget` | Direct default effort (`none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`) or token budget (Anthropic / Gemini 2.5). |
| `context_length`, `max_output_tokens` | Context and output limits. OpenAI thinking models without an explicit `max_output_tokens` automatically receive safe defaults (`16384` on NVIDIA NIM, `32768` elsewhere). |
| `supports_thinking`, `supports_vision` | Explicit capability overrides (`configLoader.ts` & `modelUtils.ts`). |
| `system_prompt` | Optional per-model instruction appended after Antigravity's built-in system instruction. |
| `extra_headers`, `extra_body`, `allow_unauthorized` | Custom request headers, additional JSON body keys, or explicit self-signed TLS opt-in. |
| `timeout`, `idle_timeout`, `max_retries`, `fallback_models` | Per-model timeouts, retry limit (`0-5`), and fallback model internal names. |
| `native_roles` | Optional `[orchestrator, executor]` array (model or provider level) to advertise custom models in Antigravity's native **Settings → Models → Orchestrator / Executor** pickers. Also configurable directly in the Settings UI model cards. |

---

## Orchestrator / Executor Custom Models

Toggle **Orchestrator** / **Executor** checkboxes on any enabled model card in **Settings → 已选模型与思考等级**, or add `native_roles` in `hermes_models.yaml`:

```yaml
providers:
  deepseek:
    models:
      deepseek-v4-pro:
        native_roles: [orchestrator, executor]
```

- `orchestrator` and `executor` are the only accepted values; duplicates and unknown values are ignored. Setting `native_roles: []` on a model explicitly opts it out of provider-level defaults.
- The proxy intercepts `/v1internal:listExperiments` (including compressed responses) and appends each enabled opted-in model's base `custom-*` catalog ID to the `orchestrator-model-roles` flag without touching other flags or upstream ordering.
- Thinking-level variants share one base ID because the Hub strips the `-low` / `-medium` / `-high` / `-xhigh` / `-max` suffix before matching picker options against the flag.
- When no enabled model opts in, identity allocation is skipped completely and `/v1internal:listExperiments` passes through untouched.

---

## Compact Display Naming & Inline Rename

Unless overridden via `display_name` (or the **改名** button in Settings), `formatCompactModelDisplayName` formats every model as `<shortModel> (<shortTag>)` (for example `mimo-v2.6-pro (MiMo)`, `gemini-4-argon (Vertex)`, `nemotron-3-ultra-550b-a55b (NIM)`).

- Redundant `models/` and vendor namespace prefixes are stripped automatically unless two models in the same provider share a short slug (`preserveNamespace: true`).
- For multi-level thinking models (`thinking_levels` with 2+ items), `(shortTag)` always precedes ` (Low)/(Medium)/(High)/(XHigh)/(Max)` so Antigravity's native picker automatically folds them into a single `>` thinking submenu while preserving collision-free `MODEL_PLACEHOLDER_M*` slot assignments in `custom_model_identities.json`.

---

## Unified 5-Level Reasoning Effort Router

All five UI levels (`Low / Medium / High / XHigh / Max`) remain selectable at all times (`src/hermes/reasoningPolicy.ts`):

- **Known vendor priors (`resolveEffectiveEffort`)**:
  - **Xiaomi MiMo**: Clamps `xhigh` / `max` → `high` (`supported: none, low, medium, high`).
  - **Ollama Cloud / GLM-5.3 / DeepSeek V4**: Maps `xhigh` → `max` (`DeepSeek V4` also emits `thinking: { type: 'enabled' }`).
  - **GLM-5.2 / Kimi K2 / Kimi K3**: Maps vendor-specific ladders (`Kimi K3`: `low / high / max`).
  - **Claude 4.6 vs 4.7+**: `Claude 4.6` sends `thinking: { type: 'adaptive' }` + `output_config.effort` (`xhigh → max`); `Claude 4.7+` passes all 5 levels; legacy Claude clamps manual `budget_tokens` safely below `max_tokens - 1`.
  - **Gemini 3 / 4**: Sends `thinkingConfig.thinkingLevel`, strips deprecated sampling parameters on Gemini 3.6+/4 (including `argon`, `carbon`, `hydrogen`, `neon`), and enables Gemini 4 Long Decode multi-hop `continuationToken` resumption on `xhigh`/`max`.
  - **OpenRouter**: Converts effort into OpenRouter's `reasoning: { enabled: true, effort }` object.
  - **MiniMax M3**: Uses adaptive thinking mode (`thinking: { type: 'adaptive' }`) across both OpenAI (`+ reasoning_split: true`) and Anthropic compatible transports.
- **Unknown endpoints & relays (Passthrough + HTTP `400/422` Auto-Downgrade)**:
  - Passes your selected level through verbatim first so new model releases are never prematurely capped.
  - On HTTP `400/422` reasoning parameter rejections, [`src/proxy/customRequest.ts`](../src/proxy/customRequest.ts) parses explicit allowed enums or steps cleanly down the 5-step ladder (`max → xhigh → high → medium → low → strip`), caches the learned capability in memory and persists it to `runtime_effort_caps.json` (7-day TTL) for that `(apiUrl, model)` pair, and prepends a single-line `[思考强度路由] ...` notice inside the collapsible `thought: true` block (omitted during compaction and generation tests).

---

## Context Compaction, Image Inputs & Subagents

- **Compaction Recognition**: [`isAntigravityCompactionRequest`](../src/proxy/requestOptions.ts) detects recognized IDE checkpoint/continuation summary prompts on the final turn and applies `compactionReasoningEffort` cleanly without affecting normal turns or quoted history.
- **Image Handling**: [`omitUnsupportedToolImages`](../src/proxy/translators/images.ts) forwards images natively for vision-capable models and cleanly strips unsupported tool-result screenshots when routing to text-only models; `trimContext` budgets `1024` tokens per image and drops only whole oldest turns.
- **Subagent Routing**: `Subagents[].Model` selections pointing to custom models receive per-spawn temporary markers in [`src/proxy/subagentRouting.ts`](../src/proxy/subagentRouting.ts), allowing mixed native Cloud Code and custom-model parent/child turns while restoring parent conversation history cleanly.
