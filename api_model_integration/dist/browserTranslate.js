"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.BrowserTranslationClient = exports.BROWSER_TRANSLATE_STATE_CHANGED_CHANNEL = exports.BROWSER_TRANSLATE_TOOLBAR_ACTION_CHANNEL = exports.BROWSER_TRANSLATE_GET_STATE_CHANNEL = exports.TRANSLATE_CONSOLE_PREFIX = exports.TRANSLATE_ISOLATED_WORLD_ID = exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS = exports.SUPPORTED_TARGET_LANGUAGES = void 0;
exports.resolveTranslateSettingsPath = resolveTranslateSettingsPath;
exports.normalizeTranslateSettings = normalizeTranslateSettings;
exports.loadBrowserTranslateSettings = loadBrowserTranslateSettings;
exports.saveBrowserTranslateSettings = saveBrowserTranslateSettings;
exports.getTargetLanguageOption = getTargetLanguageOption;
exports.mapTargetLangForBing = mapTargetLangForBing;
exports.isTranslatableUrl = isTranslatableUrl;
exports.extractHost = extractHost;
exports.isAgentControllingGuest = isAgentControllingGuest;
exports.isBrowserGuestWebContents = isBrowserGuestWebContents;
exports.getLanguageDisplayLabel = getLanguageDisplayLabel;
exports.detectPageLanguage = detectPageLanguage;
exports.shouldOfferTranslation = shouldOfferTranslation;
exports.decideAutoTranslateAction = decideAutoTranslateAction;
exports.parseGoogleTranslateArrayResponse = parseGoogleTranslateArrayResponse;
exports.parseGoogleTranslateSingleResponse = parseGoogleTranslateSingleResponse;
exports.parseBingTranslateResponse = parseBingTranslateResponse;
exports.buildGuestTranslatorScript = buildGuestTranslatorScript;
exports.installBrowserTranslate = installBrowserTranslate;
/**
 * Chrome-style built-in page translator for Antigravity Desktop WebContentsView browser tabs.
 *
 * Design highlights:
 * - Zero vendor file patching beyond the existing `desktop.install()` hook.
 * - All network calls run in the Electron main process via `net.fetch` (inherits proxy & bypasses page CSP/CORS).
 * - Google Translate batch endpoint primary (`translate.googleapis.com/translate_a/t`) with automatic Bing fallback.
 * - Lossless DOM translation inside an isolated world (`TRANSLATE_ISOLATED_WORLD_ID = 9942`), preserving original
 *   text nodes via WeakMap for instant original/replace/bilingual switching and skipping code/inputs.
 * - Strict anti-interference guard: stays silent while Antigravity's browser subagent controls a guest tab.
 */
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const electron_1 = require("electron");
exports.SUPPORTED_TARGET_LANGUAGES = [
    { code: 'zh-CN', label: '简体中文', shortLabel: '中文', bingCode: 'zh-Hans' },
    { code: 'zh-TW', label: '繁體中文', shortLabel: '繁體', bingCode: 'zh-Hant' },
    { code: 'en', label: 'English', shortLabel: 'EN', bingCode: 'en' },
    { code: 'ja', label: '日本語', shortLabel: '日本語', bingCode: 'ja' },
    { code: 'ko', label: '한국어', shortLabel: '한국어', bingCode: 'ko' },
];
exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS = {
    enabled: true,
    targetLang: 'zh-CN',
    defaultMode: 'replace',
    autoPrompt: true,
    autoTranslateForeign: false,
    engineOrder: 'google-first',
    alwaysTranslateLangs: [],
    neverTranslateLangs: [],
    alwaysTranslateHosts: [],
    neverTranslateHosts: [],
};
exports.TRANSLATE_ISOLATED_WORLD_ID = 9942;
exports.TRANSLATE_CONSOLE_PREFIX = '__AGY_TRANSLATE_EVENT__';
exports.BROWSER_TRANSLATE_GET_STATE_CHANNEL = 'browser-translate:get-active-state';
exports.BROWSER_TRANSLATE_TOOLBAR_ACTION_CHANNEL = 'browser-translate:toolbar-action';
exports.BROWSER_TRANSLATE_STATE_CHANGED_CHANNEL = 'browser-translate:state-changed';
const MAX_CACHE_ENTRIES = 4000;
const MAX_BATCH_ITEMS = 48;
const MAX_BATCH_CHARS = 4800;
const CONTEXT_MENU_FRESHNESS_MS = 850;
const BING_TOKEN_TTL_MS = 18 * 60 * 1000;
const FETCH_TIMEOUT_MS = 9000;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
// ─── Settings Persistence ──────────────────────────────────────────────────
function resolveTranslateSettingsPath(dataDir) {
    if (dataDir) {
        return path.join(path.resolve(dataDir), 'browser_translate.json');
    }
    const home = (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();
    return path.join(home, '.gemini', 'antigravity', 'browser_translate.json');
}
function normalizeHostList(input) {
    if (!Array.isArray(input))
        return [];
    const seen = new Set();
    const out = [];
    for (const item of input) {
        if (typeof item !== 'string')
            continue;
        const normalized = item.trim().toLowerCase();
        if (!normalized || seen.has(normalized))
            continue;
        seen.add(normalized);
        out.push(normalized);
    }
    return out;
}
function normalizeLangList(input) {
    if (!Array.isArray(input))
        return [];
    const seen = new Set();
    const out = [];
    for (const item of input) {
        if (typeof item !== 'string')
            continue;
        const fam = normalizeLangFamily(item);
        if (!fam || fam === 'unknown' || seen.has(fam))
            continue;
        seen.add(fam);
        out.push(fam);
    }
    return out;
}
function normalizeTranslateSettings(raw) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    const validLangs = new Set(exports.SUPPORTED_TARGET_LANGUAGES.map((l) => l.code));
    const targetLang = typeof obj.targetLang === 'string' && validLangs.has(obj.targetLang)
        ? obj.targetLang
        : exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS.targetLang;
    const defaultMode = obj.defaultMode === 'bilingual' ? 'bilingual' : 'replace';
    const engineOrder = obj.engineOrder === 'bing-first' ? 'bing-first' : 'google-first';
    return {
        enabled: typeof obj.enabled === 'boolean' ? obj.enabled : exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS.enabled,
        targetLang,
        defaultMode,
        autoPrompt: typeof obj.autoPrompt === 'boolean' ? obj.autoPrompt : exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS.autoPrompt,
        autoTranslateForeign: typeof obj.autoTranslateForeign === 'boolean'
            ? obj.autoTranslateForeign
            : exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS.autoTranslateForeign,
        engineOrder,
        alwaysTranslateLangs: normalizeLangList(obj.alwaysTranslateLangs),
        neverTranslateLangs: normalizeLangList(obj.neverTranslateLangs),
        alwaysTranslateHosts: normalizeHostList(obj.alwaysTranslateHosts),
        neverTranslateHosts: normalizeHostList(obj.neverTranslateHosts),
    };
}
function loadBrowserTranslateSettings(filePath = resolveTranslateSettingsPath()) {
    try {
        if (!fs.existsSync(filePath))
            return { ...exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS };
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return normalizeTranslateSettings(parsed);
    }
    catch {
        return { ...exports.DEFAULT_BROWSER_TRANSLATE_SETTINGS };
    }
}
function saveBrowserTranslateSettings(settings, filePath = resolveTranslateSettingsPath()) {
    const normalized = normalizeTranslateSettings(settings);
    try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, filePath);
    }
    catch (err) {
        console.warn('[BrowserTranslate] Failed to persist settings:', err?.message || String(err));
    }
}
function getTargetLanguageOption(code) {
    return exports.SUPPORTED_TARGET_LANGUAGES.find((item) => item.code === code) || exports.SUPPORTED_TARGET_LANGUAGES[0];
}
function mapTargetLangForBing(targetLang) {
    const found = exports.SUPPORTED_TARGET_LANGUAGES.find((item) => item.code.toLowerCase() === targetLang.toLowerCase());
    if (found)
        return found.bingCode;
    if (targetLang.toLowerCase().startsWith('zh-tw') || targetLang.toLowerCase().startsWith('zh-hk')) {
        return 'zh-Hant';
    }
    if (targetLang.toLowerCase().startsWith('zh')) {
        return 'zh-Hans';
    }
    return targetLang;
}
// ─── URL & Guest Identification Helpers ────────────────────────────────────
function isTranslatableUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string')
        return false;
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    catch {
        return false;
    }
}
function extractHost(rawUrl) {
    try {
        return new URL(rawUrl).hostname.toLowerCase();
    }
    catch {
        return '';
    }
}
function loadOptionalVendorModule(moduleBasename) {
    try {
        const target = path.join(__dirname, '..', moduleBasename);
        // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
        return require(target);
    }
    catch {
        return null;
    }
}
let vendorAgentModule;
let vendorWcvModule;
let vendorMcpAppViewsModule;
function getVendorAgentModule() {
    if (vendorAgentModule === undefined) {
        vendorAgentModule = loadOptionalVendorModule('guestAgentControl');
    }
    return vendorAgentModule;
}
function getVendorWcvModule() {
    if (vendorWcvModule === undefined) {
        vendorWcvModule = loadOptionalVendorModule('wcvBrowserRegistry');
    }
    return vendorWcvModule;
}
function getVendorMcpAppViewsModule() {
    if (vendorMcpAppViewsModule === undefined) {
        vendorMcpAppViewsModule = loadOptionalVendorModule('mcpAppViews');
    }
    return vendorMcpAppViewsModule;
}
function isAgentControllingGuest(wcId) {
    try {
        const agentMod = getVendorAgentModule();
        if (agentMod && typeof agentMod.isGuestAgentControlled === 'function') {
            if (agentMod.isGuestAgentControlled(wcId)) {
                return true;
            }
        }
        const wcvMod = getVendorWcvModule();
        if (wcvMod && typeof wcvMod.isWcvGuestAgentActive === 'function') {
            if (wcvMod.isWcvGuestAgentActive(wcId)) {
                return true;
            }
        }
    }
    catch {
        // Ignore optional vendor inspection failures.
    }
    return false;
}
function isBrowserGuestWebContents(wc) {
    if (!wc)
        return false;
    try {
        if (typeof wc.isDestroyed === 'function' && wc.isDestroyed())
            return false;
        if (wc.session) {
            const mcpMod = getVendorMcpAppViewsModule();
            if (mcpMod && typeof mcpMod.isMcpAppViewSession === 'function') {
                if (mcpMod.isMcpAppViewSession(wc.session)) {
                    return false;
                }
            }
        }
        const rawStoragePath = (typeof wc.session?.getStoragePath === 'function' ? wc.session.getStoragePath() : wc.session?.storagePath) || '';
        if (typeof rawStoragePath === 'string' && /(?:^|[\\/])agy-mcp-app-[a-zA-Z0-9_-]+/i.test(rawStoragePath)) {
            return false;
        }
        const curUrl = typeof wc.getURL === 'function' ? wc.getURL() : '';
        if (typeof curUrl === 'string' && /^agy-mcp-app:/i.test(curUrl.trim())) {
            return false;
        }
        if (typeof rawStoragePath === 'string' && /hub-browser-[a-zA-Z0-9_-]+/.test(rawStoragePath)) {
            return true;
        }
        if (typeof wc.getType === 'function' && wc.getType() === 'webview') {
            return true;
        }
        if (typeof wc.id === 'number') {
            const wcvMod = getVendorWcvModule();
            const registry = wcvMod?.wcvBrowserRegistry;
            if (registry && typeof registry.isRegisteredWcv === 'function' && registry.isRegisteredWcv(wc.id)) {
                return true;
            }
        }
    }
    catch {
        return false;
    }
    return false;
}
// ─── Local Language Detection (Zero Network Cost) ──────────────────────────
function normalizeLangFamily(lang) {
    const lower = (lang || '').trim().toLowerCase();
    if (!lower)
        return '';
    if (lower.startsWith('zh'))
        return 'zh';
    if (lower.startsWith('ja'))
        return 'ja';
    if (lower.startsWith('ko'))
        return 'ko';
    if (lower.startsWith('ru') || lower.startsWith('uk') || lower.startsWith('bg'))
        return 'ru';
    if (lower.startsWith('ar') || lower.startsWith('fa') || lower.startsWith('ur'))
        return 'ar';
    return lower.split(/[-_]/)[0];
}
function getLanguageDisplayLabel(langCode) {
    const fam = normalizeLangFamily(langCode);
    switch (fam) {
        case 'zh':
            return '中文';
        case 'en':
            return '英语';
        case 'ja':
            return '日语';
        case 'ko':
            return '韩语';
        case 'fr':
            return '法语';
        case 'de':
            return '德语';
        case 'es':
            return '西班牙语';
        case 'pt':
            return '葡萄牙语';
        case 'it':
            return '意大利语';
        case 'ru':
            return '俄语';
        case 'ar':
            return '阿拉伯语';
        case 'latin':
            return '外语';
        default:
            return fam ? fam.toUpperCase() : '外语';
    }
}
function detectPageLanguage(sampleText, htmlLang = '') {
    const text = (sampleText || '').slice(0, 4000);
    let han = 0;
    let kana = 0;
    let hangul = 0;
    let latin = 0;
    let cyrillic = 0;
    let arabic = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
            han++;
        }
        else if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) {
            kana++;
        }
        else if (code >= 0xac00 && code <= 0xd7af) {
            hangul++;
        }
        else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0xc0 && code <= 0x024f)) {
            latin++;
        }
        else if (code >= 0x0400 && code <= 0x04ff) {
            cyrillic++;
        }
        else if (code >= 0x0600 && code <= 0x06ff) {
            arabic++;
        }
    }
    const total = han + kana + hangul + latin + cyrillic + arabic;
    const cjkTotal = han + kana + hangul;
    if (total < 16 || (cjkTotal < 12 && total < 24)) {
        return { lang: 'unknown', label: '外语', confidence: 0, meaningfulChars: total };
    }
    const kanaRatio = kana / total;
    const hangulRatio = hangul / total;
    const hanRatio = han / total;
    const latinRatio = latin / total;
    const cyrillicRatio = cyrillic / total;
    const arabicRatio = arabic / total;
    const htmlFam = normalizeLangFamily(htmlLang);
    if (kanaRatio >= 0.06 || (htmlFam === 'ja' && kana > 4)) {
        return { lang: 'ja', label: '日语', confidence: Math.min(1, kanaRatio + hanRatio), meaningfulChars: total };
    }
    if (hangulRatio >= 0.14 || (htmlFam === 'ko' && hangul > 4)) {
        return { lang: 'ko', label: '韩语', confidence: hangulRatio, meaningfulChars: total };
    }
    if (hanRatio >= 0.22) {
        return { lang: 'zh', label: '中文', confidence: hanRatio, meaningfulChars: total };
    }
    if (cyrillicRatio >= 0.25) {
        return { lang: 'ru', label: '俄语', confidence: cyrillicRatio, meaningfulChars: total };
    }
    if (arabicRatio >= 0.25) {
        return { lang: 'ar', label: '阿拉伯语', confidence: arabicRatio, meaningfulChars: total };
    }
    if (latinRatio >= 0.45) {
        const lang = htmlFam && htmlFam !== 'zh' && htmlFam !== 'ja' && htmlFam !== 'ko' ? htmlFam : 'en';
        return { lang, label: getLanguageDisplayLabel(lang), confidence: latinRatio, meaningfulChars: total };
    }
    return { lang: 'unknown', label: '外语', confidence: 0, meaningfulChars: total };
}
function shouldOfferTranslation(detection, targetLang) {
    const minChars = ['zh', 'ja', 'ko'].includes(normalizeLangFamily(detection.lang)) ? 16 : 40;
    if (detection.lang === 'unknown' || detection.meaningfulChars < minChars) {
        return false;
    }
    const targetFam = normalizeLangFamily(targetLang);
    const detectedFam = normalizeLangFamily(detection.lang);
    if (!targetFam || !detectedFam)
        return false;
    return detectedFam !== targetFam;
}
/**
 * Chrome-aligned precedence:
 * 1. Master disabled or never-translate site -> 'none'
 * 2. Not a foreign page -> 'none'
 * 3. Always-translate site -> 'auto-translate'
 * 4. Never-translate language -> 'none'
 * 5. Global auto-translate foreign OR always-translate language -> 'auto-translate'
 * 6. Auto-prompt enabled -> 'prompt'
 */
function decideAutoTranslateAction(settings, host, detection) {
    if (!settings.enabled)
        return 'none';
    const normalizedHost = (host || '').trim().toLowerCase();
    if (normalizedHost && settings.neverTranslateHosts.includes(normalizedHost)) {
        return 'none';
    }
    if (!shouldOfferTranslation(detection, settings.targetLang)) {
        return 'none';
    }
    if (normalizedHost && settings.alwaysTranslateHosts.includes(normalizedHost)) {
        return 'auto-translate';
    }
    const langFam = normalizeLangFamily(detection.lang);
    if (langFam && settings.neverTranslateLangs.includes(langFam)) {
        return 'none';
    }
    if (settings.autoTranslateForeign || (langFam && settings.alwaysTranslateLangs.includes(langFam))) {
        return 'auto-translate';
    }
    return settings.autoPrompt ? 'prompt' : 'none';
}
// ─── Response Parsers (Google Translate & Bing Translator) ────────────────
function parseGoogleTranslateArrayResponse(rawBody, expectedCount) {
    const parsed = JSON.parse(rawBody);
    if (typeof parsed === 'string') {
        if (expectedCount === 1) {
            return { translations: [parsed] };
        }
        throw new Error('Unexpected scalar Google /t response for multi-item batch');
    }
    if (!Array.isArray(parsed)) {
        throw new Error('Unexpected non-array Google /t response');
    }
    // Single item with sl=auto can return ["translated", "en"]
    if (expectedCount === 1 &&
        parsed.length === 2 &&
        typeof parsed[0] === 'string' &&
        typeof parsed[1] === 'string' &&
        /^[a-zA-Z-]{2,12}$/.test(parsed[1])) {
        return { translations: [parsed[0]], detectedLang: parsed[1] };
    }
    const translations = [];
    let detectedLang;
    for (const entry of parsed) {
        if (typeof entry === 'string') {
            translations.push(entry);
        }
        else if (Array.isArray(entry) && typeof entry[0] === 'string') {
            translations.push(entry[0]);
            if (!detectedLang && typeof entry[1] === 'string' && entry[1]) {
                detectedLang = entry[1];
            }
        }
        else {
            throw new Error('Unexpected entry shape in Google /t response');
        }
    }
    if (translations.length !== expectedCount) {
        throw new Error(`Google /t item count mismatch: expected ${expectedCount}, got ${translations.length}`);
    }
    return { translations, detectedLang };
}
function parseGoogleTranslateSingleResponse(rawBody) {
    const parsed = JSON.parse(rawBody);
    if (parsed && Array.isArray(parsed.sentences)) {
        const translation = parsed.sentences.map((s) => (typeof s?.trans === 'string' ? s.trans : '')).join('');
        if (translation) {
            return { translation, detectedLang: typeof parsed.src === 'string' ? parsed.src : undefined };
        }
    }
    if (Array.isArray(parsed) && Array.isArray(parsed[0])) {
        const translation = parsed[0]
            .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
            .join('');
        const detectedLang = typeof parsed[2] === 'string' ? parsed[2] : undefined;
        if (translation) {
            return { translation, detectedLang };
        }
    }
    throw new Error('Unable to parse Google translate_a/single response');
}
function parseBingTranslateResponse(rawBody) {
    const parsed = JSON.parse(rawBody);
    if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('Unexpected Bing translate response');
    }
    const first = parsed[0];
    const text = first?.translations?.[0]?.text;
    if (typeof text !== 'string') {
        throw new Error('Missing translated text in Bing response');
    }
    return {
        translation: text,
        detectedLang: typeof first?.detectedLanguage?.language === 'string' ? first.detectedLanguage.language : undefined,
    };
}
// ─── Main-Process Translation Client (Google Primary + Bing Fallback + LRU) ─
function normalizeSourceLangParam(sourceLang) {
    if (!sourceLang || typeof sourceLang !== 'string')
        return 'auto';
    const cleaned = sourceLang.trim().toLowerCase();
    if (!cleaned || cleaned === 'auto' || cleaned === 'unknown' || cleaned === 'latin')
        return 'auto';
    if (/^[a-z]{2,3}(?:-[a-z]{2,4})?$/.test(cleaned))
        return cleaned;
    return 'auto';
}
class BrowserTranslationClient {
    constructor(fetcher) {
        this.cache = new Map();
        this.bingToken = null;
        this.fetcher = fetcher || defaultMainFetch;
    }
    getCacheSize() {
        return this.cache.size;
    }
    clearCache() {
        this.cache.clear();
    }
    getCached(targetLang, text) {
        const key = `${targetLang}\0${text}`;
        const hit = this.cache.get(key);
        if (hit !== undefined) {
            // Refresh LRU recency.
            this.cache.delete(key);
            this.cache.set(key, hit);
        }
        return hit;
    }
    setCached(targetLang, text, translated) {
        const key = `${targetLang}\0${text}`;
        if (this.cache.has(key)) {
            this.cache.delete(key);
        }
        else if (this.cache.size >= MAX_CACHE_ENTRIES) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey !== undefined) {
                this.cache.delete(oldestKey);
            }
        }
        this.cache.set(key, translated);
    }
    async translateBatch(texts, targetLang, engineOrder = 'google-first', sourceLang) {
        if (texts.length === 0) {
            return { translations: [], engine: engineOrder === 'bing-first' ? 'bing' : 'google' };
        }
        const output = new Array(texts.length);
        // Deduplicate identical strings within the same batch so repeated UI labels are translated once.
        const uniqueTextToIndices = new Map();
        const uniqueMissingTexts = [];
        for (let i = 0; i < texts.length; i++) {
            const raw = texts[i];
            if (!raw || !raw.trim()) {
                output[i] = raw;
                continue;
            }
            const cached = this.getCached(targetLang, raw);
            if (cached !== undefined) {
                output[i] = cached;
            }
            else {
                const bucket = uniqueTextToIndices.get(raw);
                if (bucket) {
                    bucket.push(i);
                }
                else {
                    uniqueTextToIndices.set(raw, [i]);
                    uniqueMissingTexts.push(raw);
                }
            }
        }
        const engines = engineOrder === 'bing-first' ? ['bing', 'google'] : ['google', 'bing'];
        if (uniqueMissingTexts.length === 0) {
            return { translations: output, engine: engines[0] };
        }
        const explicitSource = normalizeSourceLangParam(sourceLang);
        let lastError;
        for (const engine of engines) {
            try {
                const result = engine === 'google'
                    ? await this.translateWithGoogle(uniqueMissingTexts, targetLang, explicitSource)
                    : await this.translateWithBing(uniqueMissingTexts, targetLang, explicitSource);
                for (let k = 0; k < uniqueMissingTexts.length; k++) {
                    const origText = uniqueMissingTexts[k];
                    const translated = result.translations[k] ?? origText;
                    this.setCached(targetLang, origText, translated);
                    const indices = uniqueTextToIndices.get(origText) || [];
                    for (const idx of indices) {
                        output[idx] = translated;
                    }
                }
                return {
                    translations: output,
                    detectedLang: result.detectedLang || (explicitSource !== 'auto' ? explicitSource : undefined),
                    engine,
                };
            }
            catch (err) {
                lastError = err;
                console.warn(`[BrowserTranslate] Engine "${engine}" failed, trying fallback:`, err?.message || String(err));
            }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Translation failed'));
    }
    async translateWithGoogle(texts, targetLang, sourceLang = 'auto') {
        const chunks = splitIntoChunks(texts, MAX_BATCH_ITEMS, MAX_BATCH_CHARS);
        const translations = [];
        let detectedLang = sourceLang !== 'auto' ? sourceLang : undefined;
        for (const chunk of chunks) {
            const params = new URLSearchParams();
            for (const item of chunk) {
                params.append('q', item);
            }
            const url = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}`;
            const res = await this.fetcher(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                    'User-Agent': BROWSER_UA,
                },
                body: params.toString(),
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
                throw new Error(`Google /t HTTP ${res.status}`);
            }
            const body = await res.text();
            try {
                const parsed = parseGoogleTranslateArrayResponse(body, chunk.length);
                translations.push(...parsed.translations);
                if (!detectedLang && parsed.detectedLang) {
                    detectedLang = parsed.detectedLang;
                }
            }
            catch {
                // Fallback to single endpoint per item when /t returns an unexpected format.
                for (const item of chunk) {
                    const singleRes = await this.fetcher(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&dj=1`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                            'User-Agent': BROWSER_UA,
                        },
                        body: new URLSearchParams({ q: item }).toString(),
                        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
                    });
                    if (!singleRes.ok) {
                        throw new Error(`Google /single HTTP ${singleRes.status}`);
                    }
                    const singleParsed = parseGoogleTranslateSingleResponse(await singleRes.text());
                    translations.push(singleParsed.translation);
                    if (!detectedLang && singleParsed.detectedLang) {
                        detectedLang = singleParsed.detectedLang;
                    }
                }
            }
        }
        return { translations, detectedLang };
    }
    async ensureBingToken(forceRefresh = false) {
        if (!forceRefresh && this.bingToken && Date.now() < this.bingToken.expiresAt) {
            return this.bingToken;
        }
        const hosts = ['www.bing.com', 'cn.bing.com'];
        let lastError;
        for (const host of hosts) {
            try {
                const res = await this.fetcher(`https://${host}/translator`, {
                    method: 'GET',
                    headers: { 'User-Agent': BROWSER_UA },
                    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
                });
                if (!res.ok) {
                    throw new Error(`Bing token page HTTP ${res.status}`);
                }
                const html = await res.text();
                const ig = html.match(/IG:"([^"]+)"/)?.[1];
                const iid = html.match(/data-iid="([^"]+)"/)?.[1] || 'translator.5023';
                const helper = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)"/) ||
                    html.match(/params_RichTranslateHelper\s*=\s*\[(\d+),"([^"]+)"/);
                if (!ig || !helper) {
                    throw new Error(`Bing token markers missing on ${host}`);
                }
                this.bingToken = {
                    host,
                    ig,
                    iid,
                    key: helper[1],
                    token: helper[2],
                    expiresAt: Date.now() + BING_TOKEN_TTL_MS,
                    counter: 0,
                };
                return this.bingToken;
            }
            catch (err) {
                lastError = err;
            }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Bing token fetch failed'));
    }
    async translateSingleWithBing(text, bingTarget, bingFrom = 'auto-detect', allowRetry = true) {
        const state = await this.ensureBingToken(!allowRetry);
        state.counter += 1;
        const url = `https://${state.host}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(state.ig)}&IID=${encodeURIComponent(state.iid)}.${state.counter}`;
        const body = new URLSearchParams({
            fromLang: bingFrom,
            to: bingTarget,
            text,
            token: state.token,
            key: state.key,
        });
        const res = await this.fetcher(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                'User-Agent': BROWSER_UA,
                Referer: `https://${state.host}/translator`,
            },
            body: body.toString(),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) {
            if (allowRetry && (res.status === 401 || res.status === 403 || res.status === 429)) {
                this.bingToken = null;
                return this.translateSingleWithBing(text, bingTarget, bingFrom, false);
            }
            throw new Error(`Bing HTTP ${res.status}`);
        }
        const raw = await res.text();
        try {
            return parseBingTranslateResponse(raw);
        }
        catch (err) {
            if (allowRetry) {
                this.bingToken = null;
                return this.translateSingleWithBing(text, bingTarget, bingFrom, false);
            }
            throw err;
        }
    }
    async translateWithBing(texts, targetLang, sourceLang = 'auto') {
        const bingTarget = mapTargetLangForBing(targetLang);
        const bingFrom = sourceLang !== 'auto' ? mapTargetLangForBing(sourceLang) : 'auto-detect';
        const translations = new Array(texts.length);
        let detectedLang = sourceLang !== 'auto' ? sourceLang : undefined;
        // Group short texts with an unambiguous sentinel to minimize Bing HTTP round-trips.
        const SEP = '\n⟦AGY_TR_SEP⟧\n';
        const chunks = splitIntoChunks(texts, 12, 900);
        let offset = 0;
        for (const chunk of chunks) {
            if (chunk.length === 1) {
                const res = await this.translateSingleWithBing(chunk[0], bingTarget, bingFrom);
                translations[offset] = res.translation;
                if (!detectedLang && res.detectedLang)
                    detectedLang = res.detectedLang;
                offset += 1;
                continue;
            }
            const joined = chunk.join(SEP);
            const joinedRes = await this.translateSingleWithBing(joined, bingTarget, bingFrom);
            if (!detectedLang && joinedRes.detectedLang)
                detectedLang = joinedRes.detectedLang;
            const parts = joinedRes.translation.split(/\s*⟦\s*AGY_TR_SEP\s*⟧\s*/);
            if (parts.length === chunk.length) {
                for (let i = 0; i < chunk.length; i++) {
                    translations[offset + i] = parts[i].trim() || chunk[i];
                }
            }
            else {
                // Delimiter modified by translator: fall back to exact 1-by-1 calls for this chunk.
                for (let i = 0; i < chunk.length; i++) {
                    const single = await this.translateSingleWithBing(chunk[i], bingTarget, bingFrom);
                    translations[offset + i] = single.translation;
                }
            }
            offset += chunk.length;
        }
        return { translations, detectedLang };
    }
}
exports.BrowserTranslationClient = BrowserTranslationClient;
function splitIntoChunks(items, maxItems, maxChars) {
    const chunks = [];
    let current = [];
    let chars = 0;
    for (const item of items) {
        if (current.length > 0 && (current.length >= maxItems || chars + item.length > maxChars)) {
            chunks.push(current);
            current = [];
            chars = 0;
        }
        current.push(item);
        chars += item.length;
    }
    if (current.length > 0)
        chunks.push(current);
    return chunks;
}
function defaultMainFetch(url, init) {
    if (electron_1.net && typeof electron_1.net.fetch === 'function') {
        return electron_1.net.fetch(url, init);
    }
    return globalThis.fetch(url, init);
}
// ─── Isolated World Guest Translator Runtime Script ────────────────────────
function buildGuestTranslatorScript() {
    const langsJson = JSON.stringify(exports.SUPPORTED_TARGET_LANGUAGES.map((l) => ({ code: l.code, label: l.label, shortLabel: l.shortLabel })));
    const prefixJson = JSON.stringify(exports.TRANSLATE_CONSOLE_PREFIX);
    return `(() => {
  if (window.__agyBrowserTranslate && window.__agyBrowserTranslate.version === 5) {
    return true;
  }

  const CONSOLE_PREFIX = ${prefixJson};
  const LANGUAGES = ${langsJson};
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'CODE', 'PRE', 'KBD', 'SAMP', 'VAR', 'MATH', 'SVG', 'CANVAS', 'IFRAME',
    'OBJECT', 'EMBED', 'AUDIO', 'VIDEO', 'HEAD', 'META', 'LINK'
  ]);
  const SKIP_CLASS_RE = /\\b(?:notranslate|CodeMirror|monaco-editor|cm-editor|cm-content|ace_editor|hljs|prism-code)\\b/;
  const NON_MEANINGFUL_RE = /^[\\s\\d.,:;!?()\\[\\]{}<>\\/\\\\|@#$%^&*_+=~"'\\-\u2013\u2014\u00b7\u2022\u00a9\u00ae\u2122]+$/;
  const URL_OR_EMAIL_RE = /^(?:https?:\\/\\/\\S+|mailto:\\S+|\\S+@\\S+\\.\\S+)$/i;

  const state = {
    version: 5,
    active: false,
    mode: 'replace',
    status: 'idle', // idle | prompt | translating | translated | error
    targetLang: 'zh-CN',
    detectedLang: 'unknown',
    detectedLabel: '外语',
    host: (location && location.hostname ? location.hostname.toLowerCase() : ''),
    autoTranslateForeign: false,
    alwaysLang: false,
    neverLang: false,
    alwaysHost: false,
    neverHost: false,
    engine: '',
    errorMsg: '',
    autoHide: true,
    bubbleVisible: false,
    bubbleAnimatedIn: false,
    titleOriginal: null,
    titleTranslated: null,
    nextId: 1,
    isMutating: false,
    originals: new WeakMap(),
    translated: new WeakMap(),
    nodeIds: new WeakMap(),
    idToNode: new Map(),
    queuedIds: new Set(),
    biSpans: new Set(),
    biNodeToSpan: new WeakMap(),
    observer: null,
    mutationTimer: null,
    scrollTimer: null,
    hideTimer: null,
    uiHost: null,
    uiShadow: null,
    outsideCloseAttached: false,
    selHost: null,
    selShadow: null,
    menuOpen: false
  };

  function emit(action, extra) {
    try {
      const payload = Object.assign({ action }, extra || {});
      console.debug(CONSOLE_PREFIX + JSON.stringify(payload));
    } catch {}
  }

  function getLangLabel(code) {
    const found = LANGUAGES.find((l) => l.code === code);
    return found ? found.label : code;
  }

  function isSkippedElement(el) {
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 32) {
      depth++;
      if (cur.id === '__agy_translate_host__' || cur.id === '__agy_translate_sel_host__') return true;
      if (cur.hasAttribute && cur.hasAttribute('data-agy-tr-bi')) return true;
      if (SKIP_TAGS.has(cur.tagName)) return true;
      const trAttr = cur.getAttribute ? cur.getAttribute('translate') : null;
      if (trAttr === 'no') return true;
      if (cur.isContentEditable) return true;
      const ceAttr = cur.getAttribute ? cur.getAttribute('contenteditable') : null;
      if (ceAttr !== null && ceAttr.toLowerCase() !== 'false') return true;
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (cls && SKIP_CLASS_RE.test(cls)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isMeaningfulText(raw) {
    if (!raw) return false;
    const trimmed = raw.trim();
    if (trimmed.length < 2) return false;
    if (NON_MEANINGFUL_RE.test(trimmed)) return false;
    if (URL_OR_EMAIL_RE.test(trimmed)) return false;
    return true;
  }

  function splitPadding(raw) {
    const match = /^(\\s*)([\\s\\S]*?)(\\s*)$/.exec(raw);
    if (!match) return { lead: '', core: raw, trail: '' };
    return { lead: match[1], core: match[2], trail: match[3] };
  }

  function sampleVisibleText() {
    if (!document.body) return { sample: '', htmlLang: '' };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const parts = [];
    let len = 0;
    let node;
    while ((node = walker.nextNode()) && len < 3000) {
      const parent = node.parentElement;
      if (!parent || isSkippedElement(parent)) continue;
      const val = (state.originals.get(node) ?? node.nodeValue ?? '').trim();
      if (!val || val.length < 2) continue;
      parts.push(val);
      len += val.length + 1;
    }
    const htmlLang = (document.documentElement && document.documentElement.getAttribute('lang')) || '';
    return { sample: parts.join(' ').slice(0, 3200), htmlLang };
  }

  function ensureBiStyle() {
    if (document.getElementById('__agy_tr_bi_style__')) return;
    const style = document.createElement('style');
    style.id = '__agy_tr_bi_style__';
    style.textContent =
      'span[data-agy-tr-bi="1"]{display:inline;color:inherit;opacity:0.86;font-weight:inherit;}' +
      'span[data-agy-tr-bi="1"].agy-tr-bi-block{display:block;margin-top:2px;font-size:0.94em;opacity:0.84;}';
    (document.head || document.documentElement).appendChild(style);
  }

  function clearBiSpans() {
    state.isMutating = true;
    try {
      for (const span of state.biSpans) {
        try {
          if (span.parentNode) span.parentNode.removeChild(span);
        } catch {}
      }
      state.biSpans.clear();
    } finally {
      state.isMutating = false;
    }
  }

  function applyNodeDisplay(node) {
    if (!node || !node.isConnected) return;
    const orig = state.originals.get(node);
    const trans = state.translated.get(node);
    if (orig === undefined) return;

    state.isMutating = true;
    try {
      const existingSpan = state.biNodeToSpan.get(node);
      if (existingSpan && existingSpan.parentNode) {
        existingSpan.parentNode.removeChild(existingSpan);
        state.biSpans.delete(existingSpan);
        state.biNodeToSpan.delete(node);
      }

      if (!state.active || trans === undefined) {
        if (node.nodeValue !== orig) node.nodeValue = orig;
        return;
      }

      const { lead, core, trail } = splitPadding(orig);
      if (!core || trans.trim() === core.trim()) {
        if (node.nodeValue !== orig) node.nodeValue = orig;
        return;
      }

      if (state.mode === 'replace') {
        const nextVal = lead + trans + trail;
        if (node.nodeValue !== nextVal) node.nodeValue = nextVal;
      } else {
        // Bilingual mode: keep original and render translated text right beside/below it.
        if (node.nodeValue !== orig) node.nodeValue = orig;
        const parent = node.parentElement;
        if (!parent || parent.tagName === 'TITLE' || parent.tagName === 'OPTION') {
          node.nodeValue = lead + core + ' / ' + trans + trail;
          return;
        }
        ensureBiStyle();
        const span = document.createElement('span');
        span.setAttribute('data-agy-tr-bi', '1');
        span.setAttribute('translate', 'no');
        const isLongBlock = core.length >= 36 && !['A', 'BUTTON', 'SPAN', 'LABEL', 'TH', 'TD', 'STRONG', 'EM', 'B', 'I'].includes(parent.tagName);
        if (isLongBlock) {
          span.className = 'agy-tr-bi-block';
          span.textContent = trans;
        } else {
          span.textContent = ' (' + trans + ')';
        }
        if (node.nextSibling) {
          parent.insertBefore(span, node.nextSibling);
        } else {
          parent.appendChild(span);
        }
        state.biSpans.add(span);
        state.biNodeToSpan.set(node, span);
      }
    } finally {
      state.isMutating = false;
    }
  }

  function applyAllTranslatedNodes() {
    if (state.titleOriginal !== null) {
      if (state.active && state.titleTranslated) {
        document.title = state.mode === 'bilingual'
          ? state.titleOriginal + ' · ' + state.titleTranslated
          : state.titleTranslated;
      } else {
        document.title = state.titleOriginal;
      }
    }
    clearBiSpans();
    for (const [id, node] of state.idToNode.entries()) {
      if (!node || !node.isConnected) {
        state.idToNode.delete(id);
        continue;
      }
      applyNodeDisplay(node);
    }
  }

  function collectBatch(limit, viewportOnly) {
    const maxItems = typeof limit === 'number' && limit > 0 ? limit : 48;
    const onlyVisible = viewportOnly !== false;
    const viewportH = window.innerHeight || 900;
    const topBound = onlyVisible ? -180 : -500;
    const bottomBound = onlyVisible ? viewportH + 380 : viewportH + 700;
    const nearItems = [];
    const farItems = [];

    if (document.title && isMeaningfulText(document.title) && state.titleOriginal === null) {
      state.titleOriginal = document.title;
    }
    if (state.titleOriginal && state.titleTranslated === null && !state.queuedIds.has(-1)) {
      state.queuedIds.add(-1);
      nearItems.push({ id: -1, text: state.titleOriginal.trim() });
    }

    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (nearItems.length >= maxItems) break;
        const parent = node.parentElement;
        if (!parent || isSkippedElement(parent)) continue;
        if (state.translated.has(node)) continue;

        let id = state.nodeIds.get(node);
        if (id && state.queuedIds.has(id)) continue;

        const raw = state.originals.get(node) ?? node.nodeValue ?? '';
        if (!isMeaningfulText(raw)) continue;

        const { core } = splitPadding(raw);
        if (!core || core.length > 2400) continue;

        if (!state.originals.has(node)) {
          state.originals.set(node, raw);
        }
        if (!id) {
          id = state.nextId++;
          state.nodeIds.set(node, id);
          state.idToNode.set(id, node);
        }

        let inViewport = false;
        try {
          const rect = parent.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          inViewport = rect.bottom >= topBound && rect.top <= bottomBound;
        } catch {
          inViewport = true;
        }

        if (inViewport) {
          state.queuedIds.add(id);
          nearItems.push({ id, text: core });
        } else if (!onlyVisible && farItems.length < maxItems) {
          farItems.push({ id, text: core });
        }
      }
    }

    const batch = nearItems.slice(0, maxItems);
    if (!onlyVisible && batch.length < maxItems) {
      for (const item of farItems) {
        if (batch.length >= maxItems) break;
        state.queuedIds.add(item.id);
        batch.push(item);
      }
    }
    return { items: batch, hasMore: nearItems.length >= maxItems || (!onlyVisible && farItems.length > 0) };
  }

  function applyBatch(results) {
    if (!Array.isArray(results)) return;
    for (const entry of results) {
      if (!entry || typeof entry.id !== 'number') continue;
      state.queuedIds.delete(entry.id);
      if (entry.id === -1) {
        if (typeof entry.text === 'string' && entry.text) {
          state.titleTranslated = entry.text;
          if (state.active && state.titleOriginal) {
            document.title = state.mode === 'bilingual'
              ? state.titleOriginal + ' · ' + state.titleTranslated
              : state.titleTranslated;
          }
        }
        continue;
      }
      const node = state.idToNode.get(entry.id);
      if (!node || !node.isConnected) {
        state.idToNode.delete(entry.id);
        continue;
      }
      if (typeof entry.text === 'string') {
        state.translated.set(node, entry.text);
        if (state.active) {
          applyNodeDisplay(node);
        }
      }
    }
  }

  function clearQueued(ids) {
    if (!Array.isArray(ids)) return;
    for (const id of ids) state.queuedIds.delete(id);
  }

  function resetTranslationsForNewTarget() {
    state.active = false;
    applyAllTranslatedNodes();
    state.translated = new WeakMap();
    state.queuedIds.clear();
    state.titleTranslated = null;
  }

  function scheduleNeedBatch(delayMs) {
    if (!state.active) return;
    if (state.mutationTimer) clearTimeout(state.mutationTimer);
    state.mutationTimer = setTimeout(() => {
      state.mutationTimer = null;
      if (state.active) emit('need_batch');
    }, delayMs);
  }

  function ensureObservers() {
    if (!state.observer && document.body) {
      state.observer = new MutationObserver((records) => {
        if (!state.active || state.isMutating) return;
        let hasRelevant = false;
        for (const rec of records) {
          if (rec.target && rec.target.nodeType === 1 && isSkippedElement(rec.target)) continue;
          if (rec.type === 'childList' && rec.addedNodes && rec.addedNodes.length > 0) {
            hasRelevant = true;
            break;
          }
          if (rec.type === 'characterData') {
            const node = rec.target;
            if (node && node.nodeType === 3 && !state.translated.has(node)) {
              hasRelevant = true;
              break;
            }
          }
        }
        if (hasRelevant) scheduleNeedBatch(380);
      });
      state.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    if (!window.__agyTrScrollAttached) {
      window.__agyTrScrollAttached = true;
      window.addEventListener(
        'scroll',
        () => {
          if (!state.active) return;
          if (state.scrollTimer) clearTimeout(state.scrollTimer);
          state.scrollTimer = setTimeout(() => {
            state.scrollTimer = null;
            if (state.active) emit('need_batch');
          }, 140);
        },
        { passive: true },
      );
    }
  }

  function ensureBubbleHost() {
    if (state.uiHost && state.uiHost.isConnected && state.uiShadow) return;
    const host = document.createElement('div');
    host.id = '__agy_translate_host__';
    host.setAttribute('translate', 'no');
    host.style.cssText = 'all:initial;position:fixed;top:6px;right:12px;z-index:2147483646;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = \`
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", Roboto, sans-serif; }
      * { box-sizing: border-box; }
      .card {
        pointer-events: auto;
        width: 316px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.95);
        color: #1f2328;
        border: 1px solid rgba(15, 23, 42, 0.12);
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08);
        backdrop-filter: blur(18px) saturate(1.4);
        -webkit-backdrop-filter: blur(18px) saturate(1.4);
        padding: 12px 14px;
        font-size: 13px;
        line-height: 1.4;
        user-select: none;
      }
      .card.card-enter {
        animation: agyTrIn 160ms cubic-bezier(0.2, 0.9, 0.2, 1);
      }
      @media (prefers-color-scheme: dark) {
        .card {
          background: rgba(30, 32, 38, 0.95);
          color: #f1f5f9;
          border-color: rgba(255, 255, 255, 0.14);
          box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
        }
        .tabs { background: rgba(255, 255, 255, 0.08); }
        .tab { color: #cbd5e1; }
        .tab.active { background: #2563eb; color: #ffffff; }
        .icon-btn { color: #cbd5e1; }
        .icon-btn:hover { background: rgba(255, 255, 255, 0.1); color: #ffffff; }
        .chip { background: rgba(255, 255, 255, 0.08); color: #e2e8f0; border-color: rgba(255,255,255,0.12); }
        .chip:hover { background: rgba(255, 255, 255, 0.15); }
        .chip.on { background: rgba(37, 99, 235, 0.28); color: #93c5fd; border-color: rgba(96, 165, 250, 0.5); }
        .menu { background: rgba(24, 26, 31, 0.97); border-color: rgba(255, 255, 255, 0.14); }
        .menu-item:hover { background: rgba(255, 255, 255, 0.08); }
        .lang-select { background: rgba(255, 255, 255, 0.08); color: #f1f5f9; border-color: rgba(255, 255, 255, 0.16); }
      }
      @keyframes agyTrIn {
        from { opacity: 0; transform: translateY(-6px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .header { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
      .g-badge {
        width: 22px; height: 22px; border-radius: 6px;
        background: linear-gradient(135deg, #4285f4, #1a73e8);
        color: #fff; font-weight: 700; font-size: 12px;
        display: flex; align-items: center; justify-content: center; flex-shrink: 0;
      }
      .title-wrap { flex: 1; min-width: 0; }
      .title { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .sub { font-size: 11px; opacity: 0.72; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .icon-btn {
        border: none; background: transparent; color: #57606a; cursor: pointer;
        width: 26px; height: 26px; border-radius: 7px; font-size: 14px;
        display: inline-flex; align-items: center; justify-content: center; padding: 0;
      }
      .icon-btn:hover { background: rgba(15, 23, 42, 0.07); color: #111827; }
      .row { display: flex; align-items: center; gap: 8px; }
      .tabs {
        flex: 1; display: flex; padding: 3px; border-radius: 9px;
        background: rgba(15, 23, 42, 0.06); gap: 3px;
      }
      .tab {
        flex: 1; border: none; background: transparent; color: #374151;
        padding: 6px 10px; border-radius: 7px; font-size: 12.5px; font-weight: 500;
        cursor: pointer; transition: background 120ms, color 120ms;
      }
      .tab.active { background: #1a73e8; color: #ffffff; box-shadow: 0 1px 3px rgba(26, 115, 232, 0.35); }
      .chip {
        border: 1px solid rgba(15, 23, 42, 0.12); background: rgba(15, 23, 42, 0.04);
        color: #374151; border-radius: 8px; padding: 6px 9px; font-size: 12px; font-weight: 500;
        cursor: pointer; white-space: nowrap;
      }
      .chip:hover { background: rgba(15, 23, 42, 0.09); }
      .chip.on { background: rgba(26, 115, 232, 0.12); color: #1a73e8; border-color: rgba(26, 115, 232, 0.35); }
      .err { margin-top: 8px; font-size: 11.5px; color: #d93025; }
      .menu {
        margin-top: 10px; padding-top: 9px; border-top: 1px solid rgba(15, 23, 42, 0.09);
        display: flex; flex-direction: column; gap: 6px;
      }
      .menu-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
      .lang-select {
        border: 1px solid rgba(15, 23, 42, 0.16); border-radius: 7px; padding: 3px 6px;
        font-size: 12px; background: #fff; color: #1f2328; cursor: pointer;
      }
      .menu-item {
        border: none; background: transparent; color: inherit; text-align: left;
        padding: 5px 7px; border-radius: 7px; font-size: 12px; cursor: pointer;
        display: flex; align-items: center; justify-content: space-between;
      }
      .menu-item:hover { background: rgba(15, 23, 42, 0.06); }
    \`;
    const root = document.createElement('div');
    root.id = 'root';
    shadow.appendChild(style);
    shadow.appendChild(root);
    (document.documentElement || document.body).appendChild(host);
    state.uiHost = host;
    state.uiShadow = shadow;
    state.bubbleVisible = true;
    attachOutsideCloseListeners();
  }

  function onOutsidePointerDown(ev) {
    if (!state.bubbleVisible || !state.uiHost) return;
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    if (path.includes(state.uiHost) || ev.target === state.uiHost) return;
    hideBubble(true);
  }

  function onEscapeKeyDown(ev) {
    if (!state.bubbleVisible) return;
    if (ev.key === 'Escape') {
      hideBubble(true);
    }
  }

  function attachOutsideCloseListeners() {
    if (state.outsideCloseAttached) return;
    state.outsideCloseAttached = true;
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    document.addEventListener('keydown', onEscapeKeyDown, true);
  }

  function detachOutsideCloseListeners() {
    if (!state.outsideCloseAttached) return;
    state.outsideCloseAttached = false;
    document.removeEventListener('pointerdown', onOutsidePointerDown, true);
    document.removeEventListener('keydown', onEscapeKeyDown, true);
  }

  function scheduleAutoHide() {
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    if (!state.autoHide || state.menuOpen) return;
    if (state.status === 'translated') {
      hideBubble(true);
      return;
    }
    const delayMs = state.status === 'prompt' ? 3000 : 0;
    if (delayMs <= 0) return;
    state.hideTimer = setTimeout(() => {
      state.hideTimer = null;
      if (state.autoHide && !state.menuOpen && state.status === 'prompt') {
        hideBubble(true);
      }
    }, delayMs);
  }

  function hideBubble(notifyHost) {
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    const wasVisible = state.bubbleVisible;
    if (state.uiHost && state.uiHost.parentNode) {
      state.uiHost.parentNode.removeChild(state.uiHost);
    }
    state.uiHost = null;
    state.uiShadow = null;
    state.bubbleVisible = false;
    state.bubbleAnimatedIn = false;
    state.menuOpen = false;
    detachOutsideCloseListeners();
    if (notifyHost && wasVisible) {
      emit('bubble_hidden');
    }
  }

  function isBubbleVisible() {
    return Boolean(state.bubbleVisible && state.uiHost && state.uiHost.isConnected);
  }

  function renderBubble() {
    if (state.status === 'idle') {
      hideBubble(false);
      return;
    }
    const shouldAnimate = !state.bubbleAnimatedIn;
    ensureBubbleHost();
    const root = state.uiShadow.getElementById('root');
    if (!root) return;
    while (root.firstChild) root.removeChild(root.firstChild);

    const card = document.createElement('div');
    card.className = shouldAnimate ? 'card card-enter' : 'card';
    state.bubbleAnimatedIn = true;
    card.addEventListener('mouseenter', () => {
      if (state.hideTimer) {
        clearTimeout(state.hideTimer);
        state.hideTimer = null;
      }
    });
    card.addEventListener('mouseleave', () => {
      scheduleAutoHide();
    });

    const header = document.createElement('div');
    header.className = 'header';

    const badge = document.createElement('div');
    badge.className = 'g-badge';
    badge.textContent = '译';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'title-wrap';
    const title = document.createElement('div');
    title.className = 'title';
    const targetLabel = getLangLabel(state.targetLang);
    if (state.status === 'prompt') {
      title.textContent = '翻译此页？';
    } else if (state.status === 'translating') {
      title.textContent = '正在翻译为' + targetLabel + '…';
    } else if (state.status === 'translated') {
      title.textContent = state.mode === 'bilingual' ? '双语对照 · ' + targetLabel : '已翻译为' + targetLabel;
    } else {
      title.textContent = '网页翻译暂时失败';
    }

    const sub = document.createElement('div');
    sub.className = 'sub';
    const engineTag = state.engine === 'bing' ? ' · Bing 引擎' : state.engine === 'google' ? ' · Google 引擎' : '';
    sub.textContent = (state.detectedLabel || '外语') + ' → ' + targetLabel + engineTag;
    titleWrap.appendChild(title);
    titleWrap.appendChild(sub);

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'icon-btn';
    moreBtn.title = '翻译选项';
    moreBtn.textContent = '⋮';
    moreBtn.addEventListener('click', () => {
      state.menuOpen = !state.menuOpen;
      renderBubble();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.title = '关闭（可点击地址栏右侧翻译图标再次打开）';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      const wasPrompt = !state.active && state.status === 'prompt';
      hideBubble(true);
      if (wasPrompt) {
        emit('dismiss_prompt');
      }
    });

    header.appendChild(badge);
    header.appendChild(titleWrap);
    header.appendChild(moreBtn);
    header.appendChild(closeBtn);
    card.appendChild(header);

    const row = document.createElement('div');
    row.className = 'row';

    const tabs = document.createElement('div');
    tabs.className = 'tabs';

    const origBtn = document.createElement('button');
    origBtn.type = 'button';
    origBtn.className = 'tab' + (!state.active ? ' active' : '');
    origBtn.textContent = state.detectedLabel && state.detectedLabel !== '外语' ? state.detectedLabel : '原文';
    origBtn.addEventListener('click', () => {
      if (state.active) {
        emit('show_original');
      }
    });

    const transBtn = document.createElement('button');
    transBtn.type = 'button';
    transBtn.className = 'tab' + (state.active ? ' active' : '');
    transBtn.textContent = targetLabel;
    transBtn.addEventListener('click', () => {
      emit('translate_page', { mode: state.active ? state.mode : 'replace' });
    });

    tabs.appendChild(origBtn);
    tabs.appendChild(transBtn);
    row.appendChild(tabs);

    const biBtn = document.createElement('button');
    biBtn.type = 'button';
    biBtn.className = 'chip' + (state.active && state.mode === 'bilingual' ? ' on' : '');
    biBtn.title = '切换双语对照模式 (Alt+Shift+T)';
    biBtn.textContent = '双语';
    biBtn.addEventListener('click', () => {
      emit('toggle_bilingual');
    });
    row.appendChild(biBtn);
    card.appendChild(row);

    if (state.status === 'error' && state.errorMsg) {
      const errDiv = document.createElement('div');
      errDiv.className = 'err';
      errDiv.textContent = state.errorMsg;
      card.appendChild(errDiv);
    }

    if (state.menuOpen) {
      const menu = document.createElement('div');
      menu.className = 'menu';

      const langRow = document.createElement('div');
      langRow.className = 'menu-row';
      const langLbl = document.createElement('span');
      langLbl.textContent = '目标语言';
      const select = document.createElement('select');
      select.className = 'lang-select';
      for (const opt of LANGUAGES) {
        const option = document.createElement('option');
        option.value = opt.code;
        option.textContent = opt.label;
        if (opt.code === state.targetLang) option.selected = true;
        select.appendChild(option);
      }
      select.addEventListener('change', () => {
        emit('set_target_lang', { targetLang: select.value });
      });
      langRow.appendChild(langLbl);
      langRow.appendChild(select);
      menu.appendChild(langRow);

      const addMenuItem = (labelText, checked, onClick) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'menu-item';
        const left = document.createElement('span');
        left.textContent = labelText;
        const right = document.createElement('span');
        right.textContent = checked ? '✓' : '';
        item.appendChild(left);
        item.appendChild(right);
        item.addEventListener('click', onClick);
        menu.appendChild(item);
      };

      addMenuItem('检测到任意外语自动翻译', state.autoTranslateForeign, () => emit('toggle_auto_translate_foreign'));

      if (state.detectedLang && state.detectedLang !== 'unknown' && state.detectedLabel && state.detectedLabel !== '外语') {
        addMenuItem('一律翻译' + state.detectedLabel, state.alwaysLang, () => emit('toggle_always_lang'));
        addMenuItem('绝不翻译' + state.detectedLabel, state.neverLang, () => emit('toggle_never_lang'));
      }

      if (state.host) {
        addMenuItem('始终翻译 ' + state.host, state.alwaysHost, () => emit('toggle_always_host'));
        addMenuItem('永不翻译 ' + state.host, state.neverHost, () => emit('toggle_never_host'));
      }

      card.appendChild(menu);
    }

    root.appendChild(card);
    scheduleAutoHide();
  }

  function showSelectionPopover(originalText, translatedText, engine) {
    if (state.selHost && state.selHost.parentNode) {
      state.selHost.parentNode.removeChild(state.selHost);
    }
    const host = document.createElement('div');
    host.id = '__agy_translate_sel_host__';
    host.setAttribute('translate', 'no');
    host.style.cssText = 'all:initial;position:fixed;bottom:18px;right:18px;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = \`
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
      .box {
        width: 340px; max-width: calc(100vw - 36px); max-height: 260px;
        border-radius: 14px; padding: 12px 14px;
        background: rgba(255, 255, 255, 0.95); color: #1f2328;
        border: 1px solid rgba(15, 23, 42, 0.14);
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.2);
        backdrop-filter: blur(18px);
        display: flex; flex-direction: column; gap: 8px;
      }
      @media (prefers-color-scheme: dark) {
        .box { background: rgba(28, 30, 36, 0.96); color: #f1f5f9; border-color: rgba(255,255,255,0.16); }
        .orig { color: #94a3b8; border-bottom-color: rgba(255,255,255,0.1); }
        .btn { background: rgba(255,255,255,0.1); color: #e2e8f0; }
      }
      .top { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; }
      .orig { font-size: 12px; color: #57606a; border-bottom: 1px solid rgba(15,23,42,0.08); padding-bottom: 6px; max-height: 68px; overflow: auto; }
      .trans { font-size: 13.5px; line-height: 1.5; max-height: 120px; overflow: auto; user-select: text; }
      .actions { display: flex; justify-content: flex-end; gap: 6px; }
      .btn { border: none; border-radius: 7px; padding: 4px 10px; font-size: 12px; cursor: pointer; background: rgba(15,23,42,0.07); color: #1f2328; }
    \`;
    const box = document.createElement('div');
    box.className = 'box';
    const top = document.createElement('div');
    top.className = 'top';
    const topTitle = document.createElement('span');
    topTitle.textContent = '划词翻译' + (engine === 'bing' ? ' · Bing' : ' · Google');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn';
    close.textContent = '关闭';
    close.addEventListener('click', () => {
      if (host.parentNode) host.parentNode.removeChild(host);
    });
    top.appendChild(topTitle);
    top.appendChild(close);

    const orig = document.createElement('div');
    orig.className = 'orig';
    orig.textContent = originalText;

    const trans = document.createElement('div');
    trans.className = 'trans';
    trans.textContent = translatedText;

    const actions = document.createElement('div');
    actions.className = 'actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn';
    copyBtn.textContent = '复制译文';
    copyBtn.addEventListener('click', () => {
      try {
        navigator.clipboard.writeText(translatedText);
        copyBtn.textContent = '已复制';
      } catch {}
    });
    actions.appendChild(copyBtn);

    box.appendChild(top);
    box.appendChild(orig);
    box.appendChild(trans);
    box.appendChild(actions);
    shadow.appendChild(style);
    shadow.appendChild(box);
    (document.documentElement || document.body).appendChild(host);
    state.selHost = host;
    state.selShadow = shadow;
  }

  window.__agyBrowserTranslate = {
    version: 5,
    sampleVisibleText,
    collectBatch,
    applyBatch,
    clearQueued,
    resetTranslationsForNewTarget,
    showSelectionPopover,
    isBubbleVisible,
    setState(patch) {
      if (!patch || typeof patch !== 'object') return;
      const modeChanged = typeof patch.mode === 'string' && patch.mode !== state.mode;
      const activeChanged = typeof patch.active === 'boolean' && patch.active !== state.active;
      if (typeof patch.active === 'boolean') state.active = patch.active;
      if (typeof patch.mode === 'string') state.mode = patch.mode;
      if (typeof patch.status === 'string') state.status = patch.status;
      if (typeof patch.targetLang === 'string') state.targetLang = patch.targetLang;
      if (typeof patch.detectedLang === 'string') state.detectedLang = patch.detectedLang;
      if (typeof patch.detectedLabel === 'string') state.detectedLabel = patch.detectedLabel;
      if (typeof patch.host === 'string') state.host = patch.host;
      if (typeof patch.autoTranslateForeign === 'boolean') state.autoTranslateForeign = patch.autoTranslateForeign;
      if (typeof patch.alwaysLang === 'boolean') state.alwaysLang = patch.alwaysLang;
      if (typeof patch.neverLang === 'boolean') state.neverLang = patch.neverLang;
      if (typeof patch.alwaysHost === 'boolean') state.alwaysHost = patch.alwaysHost;
      if (typeof patch.neverHost === 'boolean') state.neverHost = patch.neverHost;
      if (typeof patch.engine === 'string') state.engine = patch.engine;
      if (typeof patch.errorMsg === 'string') state.errorMsg = patch.errorMsg;
      if (typeof patch.autoHide === 'boolean') state.autoHide = patch.autoHide;
      if (state.active) ensureObservers();
      if (modeChanged || activeChanged) {
        applyAllTranslatedNodes();
      }
      if (patch.showBubble === false) {
        hideBubble(false);
      } else {
        renderBubble();
      }
    },
    hideBubble: () => hideBubble(true)
  };
  return true;
})();`;
}
// ─── Main Process Controller & Native Context Menu Integration ─────────────
let browserTranslateInstalled = false;
function installBrowserTranslate(options) {
    const settingsPath = options?.settingsPath || resolveTranslateSettingsPath();
    let settings = loadBrowserTranslateSettings(settingsPath);
    const client = new BrowserTranslationClient(options?.fetcher);
    const guestStates = new Map();
    let lastGuestContextMenu = null;
    if (browserTranslateInstalled && !options) {
        return { getSettings: () => settings, client };
    }
    if (!options) {
        browserTranslateInstalled = true;
    }
    function persistSettings(next) {
        settings = normalizeTranslateSettings(next);
        saveBrowserTranslateSettings(settings, settingsPath);
    }
    async function execIsolated(wc, code) {
        if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed()))
            return undefined;
        if (typeof wc.executeJavaScriptInIsolatedWorld !== 'function')
            return undefined;
        try {
            return (await wc.executeJavaScriptInIsolatedWorld(exports.TRANSLATE_ISOLATED_WORLD_ID, [{ code }]));
        }
        catch {
            return undefined;
        }
    }
    async function ensureGuestRuntime(st) {
        if (st.wc.isDestroyed?.())
            return false;
        const ok = await execIsolated(st.wc, buildGuestTranslatorScript());
        st.runtimeInjected = Boolean(ok);
        return st.runtimeInjected;
    }
    function normalizeUrlForMatch(raw) {
        const trimmed = (raw || '').trim();
        if (!trimmed)
            return '';
        try {
            const u = new URL(trimmed);
            return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`;
        }
        catch {
            return trimmed.replace(/\/+$/, '');
        }
    }
    function toToolbarState(st) {
        const langOpt = getTargetLanguageOption(st?.targetLang || settings.targetLang);
        if (!st || st.wc.isDestroyed?.()) {
            return {
                supported: false,
                active: false,
                mode: settings.defaultMode,
                status: 'idle',
                targetLang: langOpt.code,
                targetLabel: langOpt.label,
                detectedLang: 'unknown',
                detectedLabel: '外语',
                host: '',
                url: '',
                engine: '',
                bubbleOpen: false,
            };
        }
        const liveUrl = st.wc.getURL?.() || st.url;
        const supported = isTranslatableUrl(liveUrl);
        return {
            supported,
            active: supported && st.active,
            mode: st.mode,
            status: supported ? st.status : 'idle',
            targetLang: langOpt.code,
            targetLabel: langOpt.label,
            detectedLang: st.detectedLang,
            detectedLabel: st.detectedLabel || getLanguageDisplayLabel(st.detectedLang),
            host: extractHost(liveUrl) || st.host,
            url: liveUrl,
            engine: st.lastEngine || '',
            bubbleOpen: supported && st.bubbleOpen,
        };
    }
    function resolveActiveGuest(win, hintUrl) {
        const liveGuests = Array.from(guestStates.values()).filter((st) => !st.wc.isDestroyed?.());
        if (liveGuests.length === 0)
            return null;
        if (hintUrl && typeof hintUrl === 'string') {
            const normalizedHint = normalizeUrlForMatch(hintUrl);
            if (normalizedHint) {
                const matched = liveGuests.find((st) => {
                    const cur = normalizeUrlForMatch(st.wc.getURL?.() || st.url);
                    return cur === normalizedHint || cur.endsWith(normalizedHint) || normalizedHint.endsWith(cur);
                });
                if (matched)
                    return matched;
            }
        }
        if (win) {
            try {
                const wcvMod = getVendorWcvModule();
                const registry = wcvMod?.wcvBrowserRegistry;
                const visibleEntry = registry?.getVisibleEntryForWindow?.(win);
                if (visibleEntry && typeof visibleEntry.webContentsId === 'number') {
                    const st = guestStates.get(visibleEntry.webContentsId);
                    if (st && !st.wc.isDestroyed?.())
                        return st;
                }
            }
            catch {
                // Ignore optional vendor lookup errors.
            }
        }
        const translatable = liveGuests
            .filter((st) => isTranslatableUrl(st.wc.getURL?.() || st.url))
            .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
        return translatable[0] || liveGuests.sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0] || null;
    }
    function broadcastToolbarState() {
        try {
            if (!electron_1.BrowserWindow || typeof electron_1.BrowserWindow.getAllWindows !== 'function')
                return;
            const wins = electron_1.BrowserWindow.getAllWindows();
            for (const win of wins) {
                if (!win || win.isDestroyed?.() || !win.webContents)
                    continue;
                const activeGuest = resolveActiveGuest(win);
                win.webContents.send(exports.BROWSER_TRANSLATE_STATE_CHANGED_CHANNEL, toToolbarState(activeGuest));
            }
        }
        catch {
            // Ignore broadcast errors during window teardown.
        }
    }
    async function pushUiState(st, status, extra) {
        st.status = status;
        st.lastActivityAt = Date.now();
        const shouldShow = status !== 'idle' && extra?.showBubble !== false;
        st.bubbleOpen = shouldShow;
        broadcastToolbarState();
        if (!(await ensureGuestRuntime(st)))
            return;
        const langFam = normalizeLangFamily(st.detectedLang);
        const payload = {
            active: st.active,
            mode: st.mode,
            status,
            targetLang: st.targetLang,
            detectedLang: langFam || 'unknown',
            detectedLabel: st.detectedLabel || getLanguageDisplayLabel(st.detectedLang),
            host: st.host,
            autoTranslateForeign: settings.autoTranslateForeign,
            alwaysLang: Boolean(langFam && settings.alwaysTranslateLangs.includes(langFam)),
            neverLang: Boolean(langFam && settings.neverTranslateLangs.includes(langFam)),
            alwaysHost: Boolean(st.host && settings.alwaysTranslateHosts.includes(st.host)),
            neverHost: Boolean(st.host && settings.neverTranslateHosts.includes(st.host)),
            engine: st.lastEngine || '',
            errorMsg: extra?.errorMsg || '',
            autoHide: extra?.autoHide !== false,
            showBubble: shouldShow,
        };
        await execIsolated(st.wc, `window.__agyBrowserTranslate && window.__agyBrowserTranslate.setState(${JSON.stringify(payload)});`);
    }
    async function pumpTranslation(st, opts) {
        const silent = Boolean(opts?.silent);
        const viewportOnly = opts?.viewportOnly !== false;
        if (!st.active || st.wc.isDestroyed?.())
            return;
        if (st.translating) {
            st.pendingPump = true;
            return;
        }
        st.translating = true;
        st.pendingPump = false;
        let translatedCount = 0;
        try {
            if (!(await ensureGuestRuntime(st)))
                return;
            // Ensure explicit sourceLang is known locally before calling Google /t (5.6x faster than sl=auto).
            if (!st.detectedLang || st.detectedLang === 'unknown') {
                const sampled = await execIsolated(st.wc, 'window.__agyBrowserTranslate ? window.__agyBrowserTranslate.sampleVisibleText() : { sample: "", htmlLang: "" }');
                const det = detectPageLanguage(sampled?.sample || '', sampled?.htmlLang || '');
                if (det.lang !== 'unknown') {
                    st.detectedLang = det.lang;
                    st.detectedLabel = det.label;
                }
            }
            const maxRounds = viewportOnly ? 3 : 8;
            let rounds = 0;
            while (st.active && !st.wc.isDestroyed?.() && rounds < maxRounds) {
                rounds++;
                const batch = await execIsolated(st.wc, `window.__agyBrowserTranslate ? window.__agyBrowserTranslate.collectBatch(${MAX_BATCH_ITEMS}, ${viewportOnly ? 'true' : 'false'}) : { items: [], hasMore: false }`);
                const items = batch?.items;
                if (!Array.isArray(items) || items.length === 0)
                    break;
                try {
                    const res = await client.translateBatch(items.map((item) => item.text), st.targetLang, settings.engineOrder, st.detectedLang);
                    st.lastEngine = res.engine;
                    if (res.detectedLang && (!st.detectedLang || st.detectedLang === 'unknown')) {
                        st.detectedLang = res.detectedLang;
                        st.detectedLabel = getLanguageDisplayLabel(res.detectedLang);
                    }
                    const applied = items.map((item, idx) => ({ id: item.id, text: res.translations[idx] ?? item.text }));
                    await execIsolated(st.wc, `window.__agyBrowserTranslate && window.__agyBrowserTranslate.applyBatch(${JSON.stringify(applied)});`);
                    translatedCount += items.length;
                }
                catch (err) {
                    await execIsolated(st.wc, `window.__agyBrowserTranslate && window.__agyBrowserTranslate.clearQueued(${JSON.stringify(items.map((i) => i.id))});`);
                    if (!silent || st.bubbleOpen) {
                        await pushUiState(st, 'error', {
                            errorMsg: `翻译请求失败 (${err?.message || '网络异常'})`,
                            autoHide: false,
                        });
                    }
                    return;
                }
                if (!batch?.hasMore)
                    break;
            }
            if (st.active && !st.wc.isDestroyed?.()) {
                st.status = 'translated';
                if (!silent) {
                    // Immediately hide the popup once visible viewport finishes; off-screen content lazy-translates on scroll.
                    await pushUiState(st, 'translated', { autoHide: true, showBubble: false });
                }
                else if (translatedCount > 0) {
                    broadcastToolbarState();
                }
            }
        }
        finally {
            st.translating = false;
            if (st.pendingPump && st.active && !st.wc.isDestroyed?.()) {
                st.pendingPump = false;
                if (st.pumpTimer)
                    clearTimeout(st.pumpTimer);
                st.pumpTimer = setTimeout(() => {
                    st.pumpTimer = null;
                    void pumpTranslation(st, { silent: true, viewportOnly: true });
                }, 160);
            }
        }
    }
    async function startPageTranslation(st, mode, opts) {
        if (st.wc.isDestroyed?.())
            return;
        if (!isTranslatableUrl(st.wc.getURL?.() || st.url))
            return;
        const silent = Boolean(opts?.silent);
        st.mode = mode || st.mode || settings.defaultMode;
        st.active = true;
        await pushUiState(st, 'translating', { autoHide: false, showBubble: !silent });
        await pumpTranslation(st, { silent });
    }
    async function restoreOriginalPage(st) {
        if (st.wc.isDestroyed?.())
            return;
        st.active = false;
        await pushUiState(st, 'prompt', { autoHide: true, showBubble: st.bubbleOpen });
    }
    async function toggleBilingualMode(st) {
        if (st.wc.isDestroyed?.())
            return;
        if (!st.active) {
            await startPageTranslation(st, 'bilingual');
            return;
        }
        st.mode = st.mode === 'bilingual' ? 'replace' : 'bilingual';
        await pushUiState(st, 'translated', { autoHide: false, showBubble: st.bubbleOpen });
    }
    async function changeTargetLanguage(st, newLang) {
        const opt = getTargetLanguageOption(newLang);
        persistSettings({ ...settings, targetLang: opt.code });
        st.targetLang = opt.code;
        const wasActive = st.active;
        await execIsolated(st.wc, 'window.__agyBrowserTranslate && window.__agyBrowserTranslate.resetTranslationsForNewTarget();');
        if (wasActive) {
            await startPageTranslation(st, st.mode);
        }
        else {
            await pushUiState(st, 'prompt', { autoHide: false });
        }
    }
    async function translateSelectionText(st, selectionText) {
        const text = selectionText.trim();
        if (!text || st.wc.isDestroyed?.())
            return;
        if (!(await ensureGuestRuntime(st)))
            return;
        try {
            const res = await client.translateBatch([text], st.targetLang, settings.engineOrder);
            const translated = res.translations[0] || text;
            await execIsolated(st.wc, `window.__agyBrowserTranslate && window.__agyBrowserTranslate.showSelectionPopover(${JSON.stringify(text.slice(0, 600))}, ${JSON.stringify(translated)}, ${JSON.stringify(res.engine)});`);
        }
        catch (err) {
            await execIsolated(st.wc, `window.__agyBrowserTranslate && window.__agyBrowserTranslate.showSelectionPopover(${JSON.stringify(text.slice(0, 600))}, ${JSON.stringify('翻译失败：' + (err?.message || '网络异常'))}, "google");`);
        }
    }
    function toggleLangRule(st, list) {
        const langFam = normalizeLangFamily(st.detectedLang);
        if (!langFam || langFam === 'unknown')
            return;
        let always = settings.alwaysTranslateLangs.filter((l) => l !== langFam);
        let never = settings.neverTranslateLangs.filter((l) => l !== langFam);
        if (list === 'always') {
            const wasAlways = settings.alwaysTranslateLangs.includes(langFam);
            if (!wasAlways)
                always = [...always, langFam];
            persistSettings({ ...settings, alwaysTranslateLangs: always, neverTranslateLangs: never });
            if (!wasAlways && !st.active) {
                void startPageTranslation(st, settings.defaultMode, { silent: true });
            }
            else {
                void pushUiState(st, st.active ? 'translated' : 'prompt', { autoHide: false, showBubble: st.bubbleOpen });
            }
        }
        else {
            const wasNever = settings.neverTranslateLangs.includes(langFam);
            if (!wasNever)
                never = [...never, langFam];
            persistSettings({ ...settings, alwaysTranslateLangs: always, neverTranslateLangs: never });
            if (!wasNever) {
                st.active = false;
                void pushUiState(st, 'idle', { showBubble: false });
            }
            else {
                void pushUiState(st, 'prompt', { autoHide: false, showBubble: st.bubbleOpen });
            }
        }
    }
    function toggleAutoTranslateForeign(st) {
        const nextVal = !settings.autoTranslateForeign;
        persistSettings({ ...settings, autoTranslateForeign: nextVal });
        if (nextVal && !st.active && isTranslatableUrl(st.wc.getURL?.() || st.url)) {
            const langFam = normalizeLangFamily(st.detectedLang);
            const blockedBySite = Boolean(st.host && settings.neverTranslateHosts.includes(st.host));
            const blockedByLang = Boolean(langFam && settings.neverTranslateLangs.includes(langFam));
            if (!blockedBySite && !blockedByLang && st.detectedLang !== 'unknown' && normalizeLangFamily(st.detectedLang) !== normalizeLangFamily(st.targetLang)) {
                void startPageTranslation(st, settings.defaultMode, { silent: true });
                return;
            }
        }
        void pushUiState(st, st.active ? 'translated' : 'prompt', { autoHide: false, showBubble: st.bubbleOpen });
    }
    function toggleHostRule(st, list) {
        if (!st.host)
            return;
        const host = st.host;
        let always = settings.alwaysTranslateHosts.filter((h) => h !== host);
        let never = settings.neverTranslateHosts.filter((h) => h !== host);
        if (list === 'always') {
            const wasAlways = settings.alwaysTranslateHosts.includes(host);
            if (!wasAlways)
                always = [...always, host];
            persistSettings({ ...settings, alwaysTranslateHosts: always, neverTranslateHosts: never });
            if (!wasAlways && !st.active) {
                void startPageTranslation(st, settings.defaultMode, { silent: true });
            }
            else {
                void pushUiState(st, st.active ? 'translated' : 'prompt', { autoHide: false, showBubble: st.bubbleOpen });
            }
        }
        else {
            const wasNever = settings.neverTranslateHosts.includes(host);
            if (!wasNever)
                never = [...never, host];
            persistSettings({ ...settings, alwaysTranslateHosts: always, neverTranslateHosts: never });
            if (!wasNever) {
                st.active = false;
                void pushUiState(st, 'idle', { showBubble: false });
            }
            else {
                void pushUiState(st, 'prompt', { autoHide: false, showBubble: st.bubbleOpen });
            }
        }
    }
    async function runAutoDetectForPage(st) {
        if (!settings.enabled || st.wc.isDestroyed?.())
            return;
        const url = st.wc.getURL?.() || '';
        if (!isTranslatableUrl(url))
            return;
        // Never disturb the page when Antigravity's browser subagent is driving it.
        if (isAgentControllingGuest(st.wcId))
            return;
        const host = extractHost(url);
        st.url = url;
        st.host = host;
        st.targetLang = settings.targetLang;
        if (host && settings.neverTranslateHosts.includes(host)) {
            return;
        }
        if (!(await ensureGuestRuntime(st)))
            return;
        const sampled = await execIsolated(st.wc, 'window.__agyBrowserTranslate ? window.__agyBrowserTranslate.sampleVisibleText() : { sample: "", htmlLang: "" }');
        const detection = detectPageLanguage(sampled?.sample || '', sampled?.htmlLang || '');
        st.detectedLang = detection.lang;
        st.detectedLabel = detection.label;
        if (detection.lang !== 'unknown') {
            st.detectedForUrl = url;
        }
        const decision = decideAutoTranslateAction(settings, host, detection);
        if (decision === 'none') {
            if (shouldOfferTranslation(detection, st.targetLang)) {
                st.status = 'prompt';
                st.bubbleOpen = false;
                broadcastToolbarState();
            }
            return;
        }
        if (decision === 'auto-translate') {
            await startPageTranslation(st, settings.defaultMode, { silent: true });
            return;
        }
        if (st.dismissedForUrl === url) {
            st.status = 'prompt';
            st.bubbleOpen = false;
            broadcastToolbarState();
            return;
        }
        await pushUiState(st, 'prompt', { autoHide: true });
    }
    async function toggleToolbarBubble(st) {
        if (st.wc.isDestroyed?.())
            return;
        const curUrl = st.wc.getURL?.() || st.url;
        if (!isTranslatableUrl(curUrl))
            return;
        st.url = curUrl;
        st.host = extractHost(curUrl);
        st.targetLang = settings.targetLang;
        st.lastActivityAt = Date.now();
        if (!(await ensureGuestRuntime(st)))
            return;
        const visible = Boolean(await execIsolated(st.wc, 'window.__agyBrowserTranslate ? window.__agyBrowserTranslate.isBubbleVisible() : false'));
        if (visible) {
            st.bubbleOpen = false;
            await execIsolated(st.wc, 'window.__agyBrowserTranslate && window.__agyBrowserTranslate.hideBubble();');
            broadcastToolbarState();
            return;
        }
        if (!st.detectedLang || st.detectedLang === 'unknown') {
            const sampled = await execIsolated(st.wc, 'window.__agyBrowserTranslate ? window.__agyBrowserTranslate.sampleVisibleText() : { sample: "", htmlLang: "" }');
            const detection = detectPageLanguage(sampled?.sample || '', sampled?.htmlLang || '');
            st.detectedLang = detection.lang;
            st.detectedLabel = detection.label;
        }
        await pushUiState(st, st.active ? 'translated' : 'prompt', { autoHide: false, showBubble: true });
    }
    function scheduleDetect(st, delayMs) {
        if (st.detectTimer)
            clearTimeout(st.detectTimer);
        st.detectTimer = setTimeout(() => {
            st.detectTimer = null;
            void runAutoDetectForPage(st);
        }, delayMs);
    }
    function handleGuestConsoleEvent(st, rawMessage) {
        if (!rawMessage || !rawMessage.startsWith(exports.TRANSLATE_CONSOLE_PREFIX))
            return;
        let payload;
        try {
            payload = JSON.parse(rawMessage.slice(exports.TRANSLATE_CONSOLE_PREFIX.length));
        }
        catch {
            return;
        }
        switch (payload.action) {
            case 'translate_page':
                void startPageTranslation(st, payload.mode === 'bilingual' ? 'bilingual' : 'replace');
                break;
            case 'show_original':
                void restoreOriginalPage(st);
                break;
            case 'toggle_bilingual':
                void toggleBilingualMode(st);
                break;
            case 'need_batch':
                if (st.active && !isAgentControllingGuest(st.wcId)) {
                    void pumpTranslation(st, { silent: true });
                }
                break;
            case 'dismiss_prompt':
                st.dismissedForUrl = st.wc.getURL?.() || st.url;
                st.bubbleOpen = false;
                broadcastToolbarState();
                break;
            case 'bubble_hidden':
                st.bubbleOpen = false;
                broadcastToolbarState();
                break;
            case 'set_target_lang':
                if (typeof payload.targetLang === 'string') {
                    void changeTargetLanguage(st, payload.targetLang);
                }
                break;
            case 'toggle_auto_translate_foreign':
                toggleAutoTranslateForeign(st);
                break;
            case 'toggle_always_lang':
                toggleLangRule(st, 'always');
                break;
            case 'toggle_never_lang':
                toggleLangRule(st, 'never');
                break;
            case 'toggle_always_host':
                toggleHostRule(st, 'always');
                break;
            case 'toggle_never_host':
                toggleHostRule(st, 'never');
                break;
            default:
                break;
        }
    }
    function buildTranslateContextMenuItems(st, selectionText) {
        const langOpt = getTargetLanguageOption(settings.targetLang);
        const items = [{ type: 'separator' }];
        if (selectionText && selectionText.trim()) {
            const cleaned = selectionText.trim().replace(/\s+/g, ' ');
            const preview = cleaned.length > 18 ? `${cleaned.slice(0, 18)}…` : cleaned;
            items.push({
                label: `翻译所选内容 “${preview}”`,
                click: () => {
                    void translateSelectionText(st, selectionText);
                },
            });
        }
        items.push({
            label: st.active ? '显示网页原文 (Alt+T)' : `翻译成${langOpt.label} (Alt+T)`,
            click: () => {
                if (st.active) {
                    void restoreOriginalPage(st);
                }
                else {
                    void startPageTranslation(st, settings.defaultMode);
                }
            },
        });
        items.push({
            label: '双语对照模式 (Alt+Shift+T)',
            type: 'checkbox',
            checked: st.active && st.mode === 'bilingual',
            click: () => {
                void toggleBilingualMode(st);
            },
        });
        const host = extractHost(st.wc.getURL?.() || st.url);
        const detectedFam = normalizeLangFamily(st.detectedLang);
        const detectedLabel = st.detectedLabel || getLanguageDisplayLabel(st.detectedLang);
        const hasSpecificLang = Boolean(detectedFam && detectedFam !== 'unknown' && detectedLabel && detectedLabel !== '外语');
        const submenu = [
            ...exports.SUPPORTED_TARGET_LANGUAGES.map((opt) => ({
                label: `目标语言：${opt.label}`,
                type: 'radio',
                checked: settings.targetLang === opt.code,
                click: () => {
                    void changeTargetLanguage(st, opt.code);
                },
            })),
            { type: 'separator' },
            {
                label: '检测到任意外语自动翻译',
                type: 'checkbox',
                checked: settings.autoTranslateForeign,
                click: () => {
                    toggleAutoTranslateForeign(st);
                },
            },
            ...(hasSpecificLang
                ? [
                    {
                        label: `一律翻译${detectedLabel}`,
                        type: 'checkbox',
                        checked: settings.alwaysTranslateLangs.includes(detectedFam),
                        click: () => {
                            toggleLangRule(st, 'always');
                        },
                    },
                    {
                        label: `绝不翻译${detectedLabel}`,
                        type: 'checkbox',
                        checked: settings.neverTranslateLangs.includes(detectedFam),
                        click: () => {
                            toggleLangRule(st, 'never');
                        },
                    },
                ]
                : []),
            ...(host
                ? [
                    {
                        label: `始终翻译 ${host}`,
                        type: 'checkbox',
                        checked: settings.alwaysTranslateHosts.includes(host),
                        click: () => {
                            st.host = host;
                            toggleHostRule(st, 'always');
                        },
                    },
                    {
                        label: `永不翻译 ${host}`,
                        type: 'checkbox',
                        checked: settings.neverTranslateHosts.includes(host),
                        click: () => {
                            st.host = host;
                            toggleHostRule(st, 'never');
                        },
                    },
                ]
                : []),
            {
                label: '外语网页自动弹出翻译提示气泡 (3秒)',
                type: 'checkbox',
                checked: settings.autoPrompt,
                click: () => {
                    persistSettings({ ...settings, autoPrompt: !settings.autoPrompt });
                },
            },
            { type: 'separator' },
            {
                label: '引擎：Google 优先 (Bing 自动回退)',
                type: 'radio',
                checked: settings.engineOrder === 'google-first',
                click: () => {
                    persistSettings({ ...settings, engineOrder: 'google-first' });
                },
            },
            {
                label: '引擎：Bing 优先 (Google 自动回退)',
                type: 'radio',
                checked: settings.engineOrder === 'bing-first',
                click: () => {
                    persistSettings({ ...settings, engineOrder: 'bing-first' });
                },
            },
        ];
        items.push({
            label: '网页翻译设置',
            submenu,
        });
        return items;
    }
    function installContextMenuWrapper() {
        if (!electron_1.Menu || typeof electron_1.Menu.buildFromTemplate !== 'function')
            return;
        const menuClass = electron_1.Menu;
        if (menuClass.__agyTranslateWrapped)
            return;
        const originalBuild = menuClass.buildFromTemplate.bind(electron_1.Menu);
        menuClass.__agyTranslateWrapped = true;
        menuClass.buildFromTemplate = (template) => {
            if (Array.isArray(template) &&
                template.length > 0 &&
                lastGuestContextMenu &&
                Date.now() - lastGuestContextMenu.timestamp <= CONTEXT_MENU_FRESHNESS_MS) {
                const isAppMenuBar = template.some((item) => item?.role === 'fileMenu' ||
                    item?.role === 'editMenu' ||
                    item?.role === 'viewMenu' ||
                    item?.role === 'windowMenu' ||
                    item?.label === 'File' ||
                    item?.label === 'Edit');
                if (!isAppMenuBar) {
                    const snap = lastGuestContextMenu;
                    lastGuestContextMenu = null;
                    const st = guestStates.get(snap.wcId);
                    if (st && !snap.wc.isDestroyed?.() && isTranslatableUrl(snap.wc.getURL?.() || st.url)) {
                        const augmented = [...template, ...buildTranslateContextMenuItems(st, snap.selectionText)];
                        return originalBuild(augmented);
                    }
                }
            }
            return originalBuild(template);
        };
    }
    function attachGuest(wc) {
        const wcId = typeof wc.id === 'number' ? wc.id : -1;
        if (wcId < 0 || guestStates.has(wcId))
            return;
        const st = {
            wc,
            wcId,
            url: wc.getURL?.() || '',
            host: extractHost(wc.getURL?.() || ''),
            runtimeInjected: false,
            active: false,
            mode: settings.defaultMode,
            status: 'idle',
            bubbleOpen: false,
            lastActivityAt: Date.now(),
            targetLang: settings.targetLang,
            detectedLang: 'unknown',
            detectedLabel: '外语',
            detectedForUrl: null,
            lastEngine: null,
            dismissedForUrl: null,
            translating: false,
            pendingPump: false,
            detectTimer: null,
            pumpTimer: null,
        };
        guestStates.set(wcId, st);
        wc.on('context-menu', (_event, params) => {
            if (wc.isDestroyed?.())
                return;
            const curUrl = wc.getURL?.() || '';
            if (!isTranslatableUrl(curUrl))
                return;
            st.url = curUrl;
            st.host = extractHost(curUrl);
            lastGuestContextMenu = {
                wcId,
                wc,
                selectionText: typeof params?.selectionText === 'string' ? params.selectionText : '',
                timestamp: Date.now(),
            };
        });
        wc.on('before-input-event', (event, input) => {
            if (!input || input.type !== 'keyDown')
                return;
            if (input.alt && !input.control && !input.meta && typeof input.key === 'string' && input.key.toLowerCase() === 't') {
                const curUrl = wc.getURL?.() || '';
                if (!isTranslatableUrl(curUrl))
                    return;
                st.url = curUrl;
                st.host = extractHost(curUrl);
                event?.preventDefault?.();
                if (input.shift) {
                    void toggleBilingualMode(st);
                }
                else if (st.active) {
                    void restoreOriginalPage(st);
                }
                else {
                    void startPageTranslation(st, settings.defaultMode);
                }
            }
        });
        wc.on('console-message', (...args) => {
            // Electron 35+ passes an Event object `{ message }`; older Electron passes `(event, level, message)`.
            let msg = '';
            if (args[0] && typeof args[0] === 'object' && typeof args[0].message === 'string') {
                msg = args[0].message;
            }
            else if (typeof args[2] === 'string') {
                msg = args[2];
            }
            if (msg.startsWith(exports.TRANSLATE_CONSOLE_PREFIX)) {
                handleGuestConsoleEvent(st, msg);
            }
        });
        wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
            if (isMainFrame === false || isInPlace)
                return;
            st.runtimeInjected = false;
            st.active = false;
            st.status = 'idle';
            st.bubbleOpen = false;
            st.lastActivityAt = Date.now();
            st.translating = false;
            st.pendingPump = false;
            st.detectedLang = 'unknown';
            st.detectedLabel = '外语';
            st.detectedForUrl = null;
            if (typeof url === 'string') {
                st.url = url;
                st.host = extractHost(url);
            }
            if (st.detectTimer) {
                clearTimeout(st.detectTimer);
                st.detectTimer = null;
            }
            broadcastToolbarState();
        });
        wc.on('dom-ready', () => {
            const curUrl = wc.getURL?.() || '';
            if (!isTranslatableUrl(curUrl))
                return;
            st.url = curUrl;
            st.host = extractHost(curUrl);
            st.lastActivityAt = Date.now();
            broadcastToolbarState();
            if (!st.active && st.detectedForUrl !== curUrl) {
                scheduleDetect(st, 180);
            }
        });
        wc.on('did-finish-load', () => {
            const curUrl = wc.getURL?.() || '';
            if (!isTranslatableUrl(curUrl)) {
                st.status = 'idle';
                st.bubbleOpen = false;
                broadcastToolbarState();
                return;
            }
            st.url = curUrl;
            st.host = extractHost(curUrl);
            st.lastActivityAt = Date.now();
            broadcastToolbarState();
            if (!st.active && st.detectedForUrl !== curUrl) {
                scheduleDetect(st, 250);
            }
        });
        wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
            if (isMainFrame === false)
                return;
            const curUrl = typeof url === 'string' && url ? url : wc.getURL?.() || '';
            if (!isTranslatableUrl(curUrl))
                return;
            st.url = curUrl;
            st.host = extractHost(curUrl);
            st.lastActivityAt = Date.now();
            broadcastToolbarState();
            if (st.active) {
                if (!isAgentControllingGuest(wcId)) {
                    void pumpTranslation(st, { silent: true });
                }
            }
            else {
                scheduleDetect(st, 800);
            }
        });
        wc.once('destroyed', () => {
            if (st.detectTimer)
                clearTimeout(st.detectTimer);
            if (st.pumpTimer)
                clearTimeout(st.pumpTimer);
            guestStates.delete(wcId);
            if (lastGuestContextMenu?.wcId === wcId) {
                lastGuestContextMenu = null;
            }
            broadcastToolbarState();
        });
    }
    function registerToolbarIpc() {
        if (!electron_1.ipcMain || typeof electron_1.ipcMain.handle !== 'function')
            return;
        try {
            electron_1.ipcMain.removeHandler?.(exports.BROWSER_TRANSLATE_GET_STATE_CHANNEL);
            electron_1.ipcMain.removeHandler?.(exports.BROWSER_TRANSLATE_TOOLBAR_ACTION_CHANNEL);
        }
        catch {
            // Ignore if handlers were not previously registered.
        }
        electron_1.ipcMain.handle(exports.BROWSER_TRANSLATE_GET_STATE_CHANNEL, (event, hintUrl) => {
            const win = electron_1.BrowserWindow?.fromWebContents?.(event?.sender) || null;
            const st = resolveActiveGuest(win, typeof hintUrl === 'string' ? hintUrl : undefined);
            return toToolbarState(st);
        });
        electron_1.ipcMain.handle(exports.BROWSER_TRANSLATE_TOOLBAR_ACTION_CHANNEL, async (event, payload) => {
            const win = electron_1.BrowserWindow?.fromWebContents?.(event?.sender) || null;
            const st = resolveActiveGuest(win, typeof payload?.hintUrl === 'string' ? payload.hintUrl : undefined);
            if (!st || !isTranslatableUrl(st.wc.getURL?.() || st.url)) {
                return { ok: false, state: toToolbarState(null) };
            }
            if (payload?.action === 'toggle-translate') {
                if (st.active) {
                    await restoreOriginalPage(st);
                }
                else {
                    await startPageTranslation(st, settings.defaultMode);
                }
            }
            else {
                await toggleToolbarBubble(st);
            }
            return { ok: true, state: toToolbarState(st) };
        });
    }
    installContextMenuWrapper();
    registerToolbarIpc();
    electron_1.app.on('web-contents-created', (_event, wc) => {
        if (!wc)
            return;
        if (isBrowserGuestWebContents(wc)) {
            attachGuest(wc);
            return;
        }
        // Some WCV instances are registered with wcvBrowserRegistry right after creation; recheck on first load.
        wc.once('did-finish-load', () => {
            if (isBrowserGuestWebContents(wc)) {
                attachGuest(wc);
                const st = typeof wc.id === 'number' ? guestStates.get(wc.id) : undefined;
                if (st && isTranslatableUrl(wc.getURL?.() || '')) {
                    scheduleDetect(st, 450);
                }
            }
        });
    });
    return { getSettings: () => settings, client };
}
//# sourceMappingURL=browserTranslate.js.map