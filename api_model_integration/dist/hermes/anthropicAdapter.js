"use strict";
/**
 * Hermes Anthropic Messages Adapter policy.
 * Ported from Hermes Agent (`agent/anthropic_adapter.py`).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.isClaudeModel = isClaudeModel;
exports.isMiniMaxAdaptiveModel = isMiniMaxAdaptiveModel;
exports.getAnthropicMaxOutput = getAnthropicMaxOutput;
exports.usesAdaptiveThinking = usesAdaptiveThinking;
exports.applyAnthropicThinkingPolicy = applyAnthropicThinkingPolicy;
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
const ANTHROPIC_OUTPUT_LIMITS = [
    ['claude-fable', 128000],
    ['claude-opus-5', 128000],
    ['claude-sonnet-5', 128000],
    ['claude-opus-4-8', 128000],
    ['claude-opus-4-7', 128000],
    ['claude-opus-4-6', 128000],
    ['claude-sonnet-4-6', 64000],
    ['claude-opus-4-5', 64000],
    ['claude-sonnet-4-5', 64000],
    ['claude-haiku-4-5', 64000],
    ['claude-opus-4', 32000],
    ['claude-sonnet-4', 64000],
    ['claude-3-7-sonnet', 128000],
    ['claude-3-5-sonnet', 8192],
    ['claude-3-5-haiku', 8192],
    ['claude-3-opus', 4096],
    ['claude-3-sonnet', 4096],
    ['claude-3-haiku', 4096],
    ['minimax', 131072],
    ['qwen3', 65536],
];
const DEFAULT_ANTHROPIC_OUTPUT_LIMIT = 128000;
const ADAPTIVE_EFFORT_MAP = {
    ultra: 'max',
    max: 'max',
    xhigh: 'xhigh',
    high: 'high',
    medium: 'medium',
    low: 'low',
    minimal: 'low',
};
const THINKING_BUDGET_MAP = {
    xhigh: 32000,
    max: 32000,
    high: 16000,
    medium: 8000,
    low: 4000,
    minimal: 1024,
};
function isClaudeModel(model) {
    return (model || '').toLowerCase().includes('claude');
}
function isMiniMaxAdaptiveModel(model) {
    return /minimax[-_.]?m[34]/i.test((model || '').toLowerCase());
}
function getAnthropicMaxOutput(model) {
    const normalized = (model || '').toLowerCase().replace(/\./g, '-');
    let bestKey;
    let bestVal = DEFAULT_ANTHROPIC_OUTPUT_LIMIT;
    for (const [key, limit] of ANTHROPIC_OUTPUT_LIMITS) {
        if (normalized.includes(key) && (!bestKey || key.length > bestKey.length)) {
            bestKey = key;
            bestVal = limit;
        }
    }
    return bestVal;
}
function usesAdaptiveThinking(model) {
    const lower = (model || '').toLowerCase();
    if (!isClaudeModel(lower))
        return false;
    return !LEGACY_MANUAL_THINKING_CLAUDE_SUBSTRINGS.some((sub) => lower.includes(sub));
}
function applyAnthropicThinkingPolicy(payload, modelName, reasoningEffort, thinkingBudget) {
    const lower = (modelName || '').toLowerCase();
    if (isMiniMaxAdaptiveModel(lower)) {
        if (thinkingBudget === 0 || reasoningEffort === 'none') {
            payload.thinking = { type: 'adaptive' };
            payload.output_config = {
                ...(payload.output_config || {}),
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
                    ...(payload.output_config || {}),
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
                ...(payload.output_config || {}),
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
        const budget = thinkingBudget === undefined && maxTokens > 1024 ? Math.min(rawBudget, maxTokens - 1) : rawBudget;
        if (budget < 1024 || budget >= maxTokens) {
            throw new Error('Anthropic thinkingBudget must be at least 1024 and smaller than maxOutputTokens.');
        }
        payload.thinking = { type: 'enabled', budget_tokens: budget };
        delete payload.temperature;
        delete payload.top_p;
        delete payload.top_k;
    }
}
//# sourceMappingURL=anthropicAdapter.js.map