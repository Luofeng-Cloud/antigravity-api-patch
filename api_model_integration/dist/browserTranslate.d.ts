import { type WebContentsType } from 'electron';
export type TranslateMode = 'replace' | 'bilingual';
export type TranslateEngine = 'google' | 'bing';
export type TranslateEngineOrder = 'google-first' | 'bing-first';
export interface TargetLanguageOption {
    code: string;
    label: string;
    shortLabel: string;
    bingCode: string;
}
export declare const SUPPORTED_TARGET_LANGUAGES: readonly TargetLanguageOption[];
export interface BrowserTranslateSettings {
    enabled: boolean;
    targetLang: string;
    defaultMode: TranslateMode;
    autoPrompt: boolean;
    autoTranslateForeign: boolean;
    engineOrder: TranslateEngineOrder;
    alwaysTranslateLangs: string[];
    neverTranslateLangs: string[];
    alwaysTranslateHosts: string[];
    neverTranslateHosts: string[];
}
export declare const DEFAULT_BROWSER_TRANSLATE_SETTINGS: BrowserTranslateSettings;
export interface LanguageDetectionResult {
    lang: string;
    label: string;
    confidence: number;
    meaningfulChars: number;
}
export interface TranslateBatchResult {
    translations: string[];
    detectedLang?: string;
    engine: TranslateEngine;
}
export interface FetchLikeResponse {
    ok: boolean;
    status: number;
    text(): Promise<string>;
}
export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchLikeResponse>;
export interface GuestContextMenuSnapshot {
    wcId: number;
    wc: WebContentsType;
    selectionText: string;
    timestamp: number;
}
export declare const TRANSLATE_ISOLATED_WORLD_ID = 9942;
export declare const TRANSLATE_CONSOLE_PREFIX = "__AGY_TRANSLATE_EVENT__";
export declare const BROWSER_TRANSLATE_GET_STATE_CHANNEL = "browser-translate:get-active-state";
export declare const BROWSER_TRANSLATE_TOOLBAR_ACTION_CHANNEL = "browser-translate:toolbar-action";
export declare const BROWSER_TRANSLATE_STATE_CHANGED_CHANNEL = "browser-translate:state-changed";
export type TranslateStatus = 'idle' | 'prompt' | 'translating' | 'translated' | 'error';
export interface BrowserTranslateToolbarState {
    supported: boolean;
    active: boolean;
    mode: TranslateMode;
    status: TranslateStatus;
    targetLang: string;
    targetLabel: string;
    detectedLang: string;
    detectedLabel: string;
    host: string;
    url: string;
    engine: TranslateEngine | '';
    bubbleOpen: boolean;
}
export declare function resolveTranslateSettingsPath(dataDir?: string): string;
export declare function normalizeTranslateSettings(raw: unknown): BrowserTranslateSettings;
export declare function loadBrowserTranslateSettings(filePath?: string): BrowserTranslateSettings;
export declare function saveBrowserTranslateSettings(settings: BrowserTranslateSettings, filePath?: string): void;
export declare function getTargetLanguageOption(code: string): TargetLanguageOption;
export declare function mapTargetLangForBing(targetLang: string): string;
export declare function isTranslatableUrl(rawUrl: string): boolean;
export declare function extractHost(rawUrl: string): string;
export declare function isAgentControllingGuest(wcId: number): boolean;
export declare function isBrowserGuestWebContents(wc: WebContentsType | null | undefined): boolean;
export declare function getLanguageDisplayLabel(langCode: string): string;
export declare function detectPageLanguage(sampleText: string, htmlLang?: string): LanguageDetectionResult;
export declare function shouldOfferTranslation(detection: LanguageDetectionResult, targetLang: string): boolean;
export type AutoTranslateDecision = 'none' | 'prompt' | 'auto-translate';
/**
 * Chrome-aligned precedence:
 * 1. Master disabled or never-translate site -> 'none'
 * 2. Not a foreign page -> 'none'
 * 3. Always-translate site -> 'auto-translate'
 * 4. Never-translate language -> 'none'
 * 5. Global auto-translate foreign OR always-translate language -> 'auto-translate'
 * 6. Auto-prompt enabled -> 'prompt'
 */
export declare function decideAutoTranslateAction(settings: BrowserTranslateSettings, host: string, detection: LanguageDetectionResult): AutoTranslateDecision;
export declare function parseGoogleTranslateArrayResponse(rawBody: string, expectedCount: number): {
    translations: string[];
    detectedLang?: string;
};
export declare function parseGoogleTranslateSingleResponse(rawBody: string): {
    translation: string;
    detectedLang?: string;
};
export declare function parseBingTranslateResponse(rawBody: string): {
    translation: string;
    detectedLang?: string;
};
export declare class BrowserTranslationClient {
    private readonly fetcher;
    private readonly cache;
    private bingToken;
    constructor(fetcher?: FetchLike);
    getCacheSize(): number;
    clearCache(): void;
    private getCached;
    private setCached;
    translateBatch(texts: string[], targetLang: string, engineOrder?: TranslateEngineOrder, sourceLang?: string): Promise<TranslateBatchResult>;
    private translateWithGoogle;
    private ensureBingToken;
    private translateSingleWithBing;
    private translateWithBing;
}
export declare function buildGuestTranslatorScript(): string;
export declare function installBrowserTranslate(options?: {
    settingsPath?: string;
    fetcher?: FetchLike;
}): {
    getSettings: () => BrowserTranslateSettings;
    client: BrowserTranslationClient;
};
//# sourceMappingURL=browserTranslate.d.ts.map