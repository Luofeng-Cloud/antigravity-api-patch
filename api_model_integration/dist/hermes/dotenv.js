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
exports.hasUsableSecret = hasUsableSecret;
exports.parseDotEnv = parseDotEnv;
exports.loadHermesDotEnv = loadHermesDotEnv;
exports.getEnvPreferDotEnv = getEnvPreferDotEnv;
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const PLACEHOLDER_SECRET_VALUES = new Set([
    '*',
    '**',
    '***',
    'changeme',
    'your_api_key',
    'your_api_key_here',
    'your-api-key',
    'placeholder',
    'example',
    'dummy',
    'null',
    'none',
]);
const PLACEHOLDER_KEY_PREFIXES = ['sk-', 'ghp_', 'hf_'];
function isPlaceholderShape(value) {
    const lowered = value.toLowerCase();
    if (lowered.startsWith('your_') && lowered.endsWith('_here'))
        return true;
    if (lowered.startsWith('your-') && lowered.endsWith('-here'))
        return true;
    for (const prefix of PLACEHOLDER_KEY_PREFIXES) {
        if (lowered.startsWith(prefix)) {
            const tail = lowered.slice(prefix.length);
            if (tail.length > 0 && /^x+$/.test(tail))
                return true;
        }
    }
    const stripped = lowered.replace(/[\s_-]+/g, '');
    return stripped.length > 0 && /^x+$/.test(stripped);
}
/** Matches Hermes `hermes_cli.auth.has_usable_secret` validation. */
function hasUsableSecret(value, minLength = 4) {
    if (typeof value !== 'string')
        return false;
    const cleaned = value.trim();
    return (cleaned.length >= minLength &&
        !PLACEHOLDER_SECRET_VALUES.has(cleaned.toLowerCase()) &&
        !isPlaceholderShape(cleaned));
}
function unescapeDoubleQuoted(raw) {
    return raw.replace(/\\([nrt"\\])/g, (_match, ch) => ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch);
}
function parseEnvValue(rawValue) {
    const trimmed = rawValue.trim();
    if (!trimmed)
        return '';
    if (trimmed.startsWith('"')) {
        let end = -1;
        for (let i = 1; i < trimmed.length; i++) {
            if (trimmed[i] === '\\') {
                i++;
                continue;
            }
            if (trimmed[i] === '"') {
                end = i;
                break;
            }
        }
        const inner = end >= 0 ? trimmed.slice(1, end) : trimmed.slice(1);
        return unescapeDoubleQuoted(inner);
    }
    if (trimmed.startsWith("'")) {
        const end = trimmed.indexOf("'", 1);
        return end >= 0 ? trimmed.slice(1, end) : trimmed.slice(1);
    }
    const commentIndex = trimmed.search(/\s+#/);
    return (commentIndex >= 0 ? trimmed.slice(0, commentIndex) : trimmed).trim();
}
function parseDotEnv(content) {
    const result = {};
    const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    for (const rawLine of normalized.split('\n')) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trimStart() : trimmed;
        const eqIndex = withoutExport.indexOf('=');
        if (eqIndex <= 0)
            continue;
        const key = withoutExport.slice(0, eqIndex).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
            continue;
        const value = parseEnvValue(withoutExport.slice(eqIndex + 1));
        result[key] = value;
    }
    return result;
}
function loadHermesDotEnv(dataDirectory) {
    const envPath = path.join(dataDirectory, '.env');
    try {
        const content = fs.readFileSync(envPath, 'utf8');
        return parseDotEnv(content);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return {};
        throw error;
    }
}
/** Prefer `.env` over `process.env` so key updates are not shadowed by stale shell exports. */
function getEnvPreferDotEnv(key, dotEnv, processEnv = process.env) {
    const trimmedKey = key.trim();
    if (!trimmedKey)
        return '';
    if (Object.prototype.hasOwnProperty.call(dotEnv, trimmedKey)) {
        const val = dotEnv[trimmedKey]?.trim();
        if (val)
            return val;
    }
    return (processEnv[trimmedKey] || '').trim();
}
//# sourceMappingURL=dotenv.js.map