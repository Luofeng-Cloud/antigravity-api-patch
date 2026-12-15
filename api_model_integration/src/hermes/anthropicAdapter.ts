/**
 * Hermes Anthropic Messages Adapter policy.
 * Ported from Hermes Agent (`agent/anthropic_adapter.py`).
 */

const LEGACY_MANUAL_THINKING_CLAUDE_SUBSTRINGS = [
  'claude-3',
  'claude-opus-4-0',
  'claude-opus-4.0',
  'claude-opus-4-1',
  'claude-opus-4.1',
  'claude-sonnet-4-0',
  'claude-sonnet-4.0',
  'claude-opus-4-2025',
  'claude-sonnet-4-2025',
  'claude-opus-4-5',
  'claude-opus-4.5',
  'claude-sonnet-4-5',
  'claude-sonnet-4.5',
  'claude-haiku-4-5',
  'claude-haiku-4.5',
];

const NO_XHIGH_CLAUDE_SUBSTRINGS = ['claude-opus-4-6', 'claude-opus-4.6', 'claude-sonnet-4-6', 'claude-sonnet-4.6'];

const ANTHROPIC_OUTPUT_LIMITS: [string, number][] = [
  ['claude-fable', 128_000],
  ['claude-opus-5', 128_000],
  ['claude-sonnet-5', 128_000],
  ['claude-opus-4-8', 128_000],
  ['claude-opus-4-7', 128_000],
  ['claude-opus-4-6', 128_000],
  ['claude-sonnet-4-6', 64_000],
  ['claude-opus-4-5', 64_000],
  ['claude-sonnet-4-5', 64_000],
  ['claude-haiku-4-5', 64_000],
  ['claude-opus-4', 32_000],
  ['claude-sonnet-4', 64_000],
  ['claude-3-7-sonnet', 128_000],
  ['claude-3-5-sonnet', 8_192],
  ['claude-3-5-haiku', 8_192],
  ['claude-3-opus', 4_096],
  ['claude-3-sonnet', 4_096],
  ['claude-3-haiku', 4_096],
  ['minimax', 131_072],
  ['qwen3', 65_536],
];

const DEFAULT_ANTHROPIC_OUTPUT_LIMIT = 128_000;

const ADAPTIVE_EFFORT_MAP: Record<string, string> = {
  ultra: 'max',
  max: 'max',
  xhigh: 'xhigh',
  high: 'high',
  medium: 'medium',
  low: 'low',
  minimal: 'low',
};

const THINKING_BUDGET_MAP: Record<string, number> = {
  xhigh: 32_000,
  max: 32_000,
  high: 16_000,
  medium: 8_000,
  low: 4_000,
  minimal: 1_024,
};

export function isClaudeModel(model: string): boolean {
  return (model || '').toLowerCase().includes('claude');
}

export function isMiniMaxAdaptiveModel(model: string): boolean {
  return /minimax[-_.]?m[34]/i.test((model || '').toLowerCase());
}

export function getAnthropicMaxOutput(model: string): number {
  const normalized = (model || '').toLowerCase().replace(/\./g, '-');
  let bestKey: string | undefined;
  let bestVal = DEFAULT_ANTHROPIC_OUTPUT_LIMIT;
  for (const [key, limit] of ANTHROPIC_OUTPUT_LIMITS) {
    if (normalized.includes(key) && (!bestKey || key.length > bestKey.length)) {
      bestKey = key;
      bestVal = limit;
    }
  }
  return bestVal;
}

export function usesAdaptiveThinking(model: string): boolean {
  const lower = (model || '').toLowerCase();
  if (!isClaudeModel(lower)) return false;
  return !LEGACY_MANUAL_THINKING_CLAUDE_SUBSTRINGS.some((sub) => lower.includes(sub));
}

export function applyAnthropicThinkingPolicy(
  payload: Record<string, unknown>,
  modelName: string,
  reasoningEffort?: string,
  thinkingBudget?: number,
): void {
  const lower = (modelName || '').toLowerCase();
  if (isMiniMaxAdaptiveModel(lower)) {
    if (thinkingBudget === 0 || reasoningEffort === 'none') {
      payload.thinking = { type: 'adaptive' };
      payload.output_config = {
        ...((payload.output_config as Record<string, unknown>) || {}),
        effort: 'low',
      };
      delete payload.temperature;
      delete payload.top_p;
      delete payload.top_k;
      return;
    }

    if (thinkingBudget === undefined && reasoningEffort) {
      const mapped = ADAPTIVE_EFFORT_MAP[reasoningEffort.toLowerCase()];
      payload.thinking = { type: 'adaptive' };
      if (mapped) {
        payload.output_config = {
          ...((payload.output_config as Record<string, unknown>) || {}),
          effort: mapped,
        };
      }
      delete payload.temperature;
      delete payload.top_p;
      delete payload.top_k;
      return;
    }
  }

  if (thinkingBudget === 0 || reasoningEffort === 'none') {
    payload.thinking = { type: 'disabled' };
    return;
  }

  if (usesAdaptiveThinking(modelName) && reasoningEffort) {
    const mapped = ADAPTIVE_EFFORT_MAP[reasoningEffort.toLowerCase()];
    if (mapped) {
      const noXhigh = NO_XHIGH_CLAUDE_SUBSTRINGS.some((sub) => lower.includes(sub));
      const finalEffort = mapped === 'xhigh' && noXhigh ? 'max' : mapped;
      payload.thinking = { type: 'adaptive' };
      payload.output_config = {
        ...((payload.output_config as Record<string, unknown>) || {}),
        effort: finalEffort,
      };
      delete payload.temperature;
      delete payload.top_p;
      delete payload.top_k;
      return;
    }
  }

  const rawBudget = thinkingBudget ?? (reasoningEffort ? THINKING_BUDGET_MAP[reasoningEffort.toLowerCase()] : undefined);
  if (rawBudget !== undefined) {
    const maxTokens = Number(payload.max_tokens) || getAnthropicMaxOutput(modelName);
    const budget =
      thinkingBudget === undefined && maxTokens > 1024 ? Math.min(rawBudget, maxTokens - 1) : rawBudget;
    if (budget < 1024 || budget >= maxTokens) {
      throw new Error('Anthropic thinkingBudget must be at least 1024 and smaller than maxOutputTokens.');
    }
    payload.thinking = { type: 'enabled', budget_tokens: budget };
    delete payload.temperature;
    delete payload.top_p;
    delete payload.top_k;
  }
}
