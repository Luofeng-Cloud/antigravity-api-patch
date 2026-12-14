import type { ToolSchemas } from './utils';
export declare function mapGeminiToResponses(body: unknown, modelName: string, stateKey?: string): Record<string, unknown>;
export declare function mapResponsesToGemini(response: unknown, modelName: string, toolSchemas?: ToolSchemas): unknown;
export declare function mapResponsesChunkToGemini(event: unknown, modelName: string, streamKey?: string, toolSchemas?: ToolSchemas): unknown;
//# sourceMappingURL=responses.d.ts.map