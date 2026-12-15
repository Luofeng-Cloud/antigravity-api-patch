/**
 * Hermes Anthropic Messages Adapter policy.
 * Ported from Hermes Agent (`agent/anthropic_adapter.py`).
 */
export declare function isClaudeModel(model: string): boolean;
export declare function isMiniMaxAdaptiveModel(model: string): boolean;
export declare function getAnthropicMaxOutput(model: string): number;
export declare function usesAdaptiveThinking(model: string): boolean;
export declare function applyAnthropicThinkingPolicy(payload: Record<string, unknown>, modelName: string, reasoningEffort?: string, thinkingBudget?: number): void;
//# sourceMappingURL=anthropicAdapter.d.ts.map