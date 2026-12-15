#!/usr/bin/env node
/**
 * Antigravity Frontend i18n Coverage Auditor (scripts/audit-i18n.mjs)
 *
 * Dynamically locates the installed Antigravity `language_server` binary,
 * extracts the embedded frontend `main.js` bundle via ZIP EOCD parsing
 * (no hardcoded byte offsets, zero external dependencies), and reports any
 * untranslated user-facing English UI strings not covered by
 * `theme-patch/core/i18n.json` or `scripts/i18n-ignore.json`.
 *
 * Usage:
 *   npm run audit:i18n
 *   node scripts/audit-i18n.mjs --binary "C:\...\language_server.exe"
 *   node scripts/audit-i18n.mjs --json
 *   node scripts/audit-i18n.mjs --strict
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_I18N_PATH = path.join(PROJECT_ROOT, 'theme-patch', 'core', 'i18n.json');
const DEFAULT_IGNORE_PATH = path.join(__dirname, 'i18n-ignore.json');

const EOCD_SIG = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const LFH_SIG = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const CDH_SIG = 0x02014b50;

export function resolveLanguageServerBinary(explicitBinary, explicitResources, platform = process.platform, env = process.env) {
  if (explicitBinary) {
    const p = path.resolve(explicitBinary);
    if (!fs.existsSync(p)) {
      throw new Error(`Specified --binary not found: ${p}`);
    }
    return p;
  }

  const binName = platform === 'win32' ? 'language_server.exe' : 'language_server';
  const resourceCandidates = explicitResources
    ? [
        path.resolve(explicitResources),
        path.resolve(explicitResources, 'Contents', 'Resources'),
        path.resolve(explicitResources, 'resources'),
      ]
    : platform === 'darwin'
      ? [
          '/Applications/Antigravity.app/Contents/Resources',
          path.join(os.homedir(), 'Applications', 'Antigravity.app', 'Contents', 'Resources'),
        ]
      : platform === 'win32'
        ? [
            path.join(env.LOCALAPPDATA || os.homedir(), 'Programs', 'Antigravity', 'resources'),
            path.join(env.LOCALAPPDATA || os.homedir(), 'Programs', 'antigravity', 'resources'),
          ]
        : [
            path.join(os.homedir(), '.local', 'share', 'Programs', 'antigravity', 'resources'),
            '/opt/antigravity/resources',
            '/usr/lib/antigravity/resources',
            '/usr/local/lib/antigravity/resources',
          ];

  const checked = [];
  for (const resDir of resourceCandidates) {
    const candidate = path.join(resDir, 'bin', binName);
    checked.push(candidate);
    if (fs.existsSync(candidate)) {
      return fs.realpathSync(candidate);
    }
  }
  throw new Error(`Could not locate ${binName}. Pass --binary <path> or --resources <dir>. Checked:\n  - ${checked.join('\n  - ')}`);
}

/**
 * Scan binary for embedded ZIP archives via PK\x05\x06 EOCD records and
 * extract the frontend `main.js` bundle (plus Antigravity 2.41.1+ embedded
 * `i18n/en.json` and `i18n/zh-CN.json` catalogs when present).
 */
export function extractEmbeddedMainJs(binaryPath) {
  const buf = fs.readFileSync(binaryPath);
  let searchFrom = 0;

  const readEntryText = (zipStart, lfhRelOffset, compressionMethod, compSize) => {
    const lfhAbs = zipStart + lfhRelOffset;
    if (lfhAbs + 30 > buf.length || !buf.subarray(lfhAbs, lfhAbs + 4).equals(LFH_SIG)) return null;
    const lfhNameLen = buf.readUInt16LE(lfhAbs + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhAbs + 28);
    const dataStart = lfhAbs + 30 + lfhNameLen + lfhExtraLen;
    if (dataStart + compSize > buf.length) return null;
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    if (compressionMethod === 0) return compressed.toString('utf8');
    if (compressionMethod === 8) return zlib.inflateRawSync(compressed).toString('utf8');
    return null;
  };

  while (true) {
    const eocd = buf.indexOf(EOCD_SIG, searchFrom);
    if (eocd === -1) break;
    searchFrom = eocd + 4;
    if (eocd + 22 > buf.length) continue;

    const totalEntries = buf.readUInt16LE(eocd + 10);
    const cdSize = buf.readUInt32LE(eocd + 12);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    const zipStart = eocd - cdSize - cdOffset;

    if (zipStart < 0 || zipStart >= eocd) continue;
    if (!buf.subarray(zipStart, zipStart + 4).equals(LFH_SIG)) continue;

    // Walk Central Directory entries to locate main.js and optional i18n JSON catalogs
    const cdStart = zipStart + cdOffset;
    const cdEnd = cdStart + cdSize;
    if (cdEnd > eocd) continue;

    let mainEntry = null;
    let enCatalogEntry = null;
    let zhCatalogEntry = null;

    let pos = cdStart;
    for (let i = 0; i < totalEntries && pos + 46 <= cdEnd; i++) {
      if (buf.readUInt32LE(pos) !== CDH_SIG) break;
      const compressionMethod = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const lfhRelOffset = buf.readUInt32LE(pos + 42);
      const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
      pos += 46 + nameLen + extraLen + commentLen;

      if (name === 'main.js' || (name.endsWith('/main.js') && compSize > 500_000)) {
        const text = readEntryText(zipStart, lfhRelOffset, compressionMethod, compSize);
        if (
          text &&
          text.includes('createElement(') &&
          (text.includes('Keyboard shortcuts') || text.includes('chrome.i18n.getMessage('))
        ) {
          mainEntry = { entryName: name, zipStart, content: text };
        }
      } else if (name === 'i18n/en.json' || name.endsWith('/i18n/en.json')) {
        enCatalogEntry = { name, lfhRelOffset, compressionMethod, compSize };
      } else if (name === 'i18n/zh-CN.json' || name.endsWith('/i18n/zh-CN.json')) {
        zhCatalogEntry = { name, lfhRelOffset, compressionMethod, compSize };
      }
    }

    if (mainEntry) {
      let enCatalog = null;
      let zhCatalog = null;
      if (enCatalogEntry) {
        try {
          const rawEn = readEntryText(
            zipStart,
            enCatalogEntry.lfhRelOffset,
            enCatalogEntry.compressionMethod,
            enCatalogEntry.compSize,
          );
          if (rawEn) enCatalog = JSON.parse(rawEn);
        } catch {
          enCatalog = null;
        }
      }
      if (zhCatalogEntry) {
        try {
          const rawZh = readEntryText(
            zipStart,
            zhCatalogEntry.lfhRelOffset,
            zhCatalogEntry.compressionMethod,
            zhCatalogEntry.compSize,
          );
          if (rawZh) zhCatalog = JSON.parse(rawZh);
        } catch {
          zhCatalog = null;
        }
      }
      return {
        ...mainEntry,
        enCatalog,
        zhCatalog,
        enCatalogName: enCatalogEntry?.name ?? null,
      };
    }
  }

  throw new Error(`No embedded frontend main.js bundle found inside ${binaryPath}`);
}

const TW_PREFIX_RE =
  /^(?:flex|grid|text-|bg-|px-|py-|mx-|my-|w-|h-|gap-|rounded|border|items-|justify-|hover:|focus:|dark:|min-|max-|shrink-|grow|overflow-|relative|absolute|fixed|inset-|z-|opacity-|transition|duration-|font-|leading-|tracking-|cursor-|select-|pointer-events-|space-)/;

export function isUiEnglishCandidate(str) {
  const s = str.trim();
  if (s.length < 3 || s.length > 220) return false;
  if (!/[A-Za-z]{2,}/.test(s)) return false;
  if (/https?:\/\/|file:\/\/|^[./~]|[{}<>]|::|=>|\$\{|^\s*--|^data:|^rgba?\(|^#[0-9a-fA-F]{3,8}$/.test(s)) {
    return false;
  }
  if (!s.includes(' ')) {
    if (/[_./-]/.test(s)) return false;
    if (/^[a-z]+[A-Z]/.test(s)) return false;
    if (/^[A-Z0-9_]+$/.test(s) && s.length <= 5) return false;
    if (!/^[A-Z][a-z]{2,}[.!?:…]?$/.test(s)) return false;
  } else {
    if (!/^[A-Z0-9"'(+]/.test(s)) return false;
    const words = s.split(/\s+/);
    let twHits = 0;
    for (const w of words) {
      if (TW_PREFIX_RE.test(w)) twHits++;
    }
    if (twHits >= 2) return false;
    if (/[;={}]|\b(?:function|const|let|var|return|typeof|instanceof)\b/.test(s)) return false;
  }
  return true;
}

function decodeJsString(raw) {
  try {
    return JSON.parse(`"${raw}"`).trim();
  } catch {
    return null;
  }
}

export function extractUiStrings(mainJs) {
  const results = new Map(); // text -> { source, pos }
  const record = (text, source, pos) => {
    if (!text || results.has(text)) return;
    if (!isUiEnglishCandidate(text)) return;
    results.set(text, { source, pos });
  };

  // 1. Shortcut command labels (ml registry + shortcuts settings overrides/descriptions)
  const shortcutStart = mainJs.indexOf('acceptAgentStep:{get label()');
  if (shortcutStart !== -1) {
    const block = mainJs.slice(shortcutStart, shortcutStart + 9000);
    const mlRe = /(?:get label\(\)\{return"((?:[^"\\]|\\.)+)"\}|label:"((?:[^"\\]|\\.)+)")/g;
    let m;
    while ((m = mlRe.exec(block)) !== null) {
      const val = decodeJsString(m[1] || m[2]);
      if (val) record(val, 'shortcut_registry', shortcutStart + m.index);
    }
  }

  // 2. React UI code scan (skip initial vendor/polyfill preamble before first dense createElement block)
  const firstCe = mainJs.indexOf('createElement(');
  const scanStart = firstCe !== -1 ? Math.max(0, firstCe - 1000) : 0;
  const body = mainJs.slice(scanStart);

  // 2a. High-signal React component props
  const propRe =
    /\b(title|label|description|placeholder|tooltip|heading|subtitle|confirmLabel|cancelLabel|emptyMessage|emptyTitle|buttonLabel):"((?:[^"\\]|\\.){2,220})"/g;
  let m;
  while ((m = propRe.exec(body)) !== null) {
    const val = decodeJsString(m[2]);
    if (val) record(val, m[1], scanStart + m.index);
  }

  // 2b. Direct JSX text children on semantic HTML tags
  const jsxRe =
    /\.createElement\("(?:span|div|p|button|h[1-4]|label|a|li|th|td|strong)",(?:null|\{[^()]{0,300}\}),"((?:[^"\\]|\\.){2,200})"\)/g;
  while ((m = jsxRe.exec(body)) !== null) {
    const val = decodeJsString(m[1]);
    if (val) record(val, 'jsx_text', scanStart + m.index);
  }

  // 2c. Getter-based label/description overrides (e.g. shortcuts settings getLabel/getDescription)
  const getterRe = /\b(getLabel|getDescription):\(\)=>"((?:[^"\\]|\\.){2,220})"/g;
  while ((m = getterRe.exec(body)) !== null) {
    const val = decodeJsString(m[2]);
    if (val) record(val, m[1], scanStart + m.index);
  }

  return results;
}

export function loadIgnoreSet(ignorePath) {
  if (!fs.existsSync(ignorePath)) return new Set();
  const raw = JSON.parse(fs.readFileSync(ignorePath, 'utf8'));
  const set = new Set();
  if (Array.isArray(raw)) {
    for (const item of raw) if (typeof item === 'string') set.add(item);
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith('$') || k.startsWith('_')) continue;
      if (Array.isArray(v)) {
        for (const item of v) if (typeof item === 'string') set.add(item);
      }
    }
  }
  return set;
}

export function extractCatalogStrings(enCatalog, zhCatalog = null) {
  const results = new Map(); // text -> { source, key, officialZh }
  if (!enCatalog || typeof enCatalog !== 'object') return results;
  let totalKeys = 0;
  let placeholderKeys = 0;
  for (const [key, entry] of Object.entries(enCatalog)) {
    totalKeys++;
    const rawMsg = typeof entry === 'string' ? entry : entry && typeof entry.message === 'string' ? entry.message : '';
    const msg = rawMsg.trim();
    if (!msg) continue;
    if (/\$[A-Z0-9_]+\$|\{\w+|\$\d+/.test(msg)) {
      placeholderKeys++;
      continue;
    }
    if (results.has(msg)) continue;
    if (!isUiEnglishCandidate(msg)) continue;
    const zhEntry = zhCatalog && zhCatalog[key];
    const zhMsg =
      typeof zhEntry === 'string'
        ? zhEntry.trim()
        : zhEntry && typeof zhEntry.message === 'string'
          ? zhEntry.message.trim()
          : '';
    results.set(msg, { source: 'i18n_catalog', key, officialZh: zhMsg || null });
  }
  results._meta = { totalKeys, placeholderKeys };
  return results;
}

export function auditI18n({
  binaryPath,
  resourcesPath,
  i18nPath = DEFAULT_I18N_PATH,
  ignorePath = DEFAULT_IGNORE_PATH,
  includeCatalog = false,
} = {}) {
  const resolvedBin = resolveLanguageServerBinary(binaryPath, resourcesPath);
  const { entryName, content: mainJs, enCatalog, zhCatalog, enCatalogName } = extractEmbeddedMainJs(resolvedBin);

  const i18nDict = JSON.parse(fs.readFileSync(i18nPath, 'utf8'));
  const exactSet = new Set(Object.keys(i18nDict));
  const lowerSet = new Set(Object.keys(i18nDict).map((k) => k.toLowerCase().trim()));
  const ignoreSet = loadIgnoreSet(ignorePath);
  const isCovered = (text) => exactSet.has(text) || (text.includes(' ') && lowerSet.has(text.toLowerCase()));

  const extracted = extractUiStrings(mainJs);
  const untranslated = [];
  let translatedCount = 0;
  let ignoredCount = 0;

  for (const [text, meta] of extracted.entries()) {
    if (isCovered(text)) {
      translatedCount++;
    } else if (ignoreSet.has(text)) {
      ignoredCount++;
    } else {
      untranslated.push({ text, source: meta.source, pos: meta.pos });
    }
  }

  untranslated.sort((a, b) => a.pos - b.pos);

  let catalogSummary = null;
  if (enCatalog) {
    const catalogExtracted = extractCatalogStrings(enCatalog, zhCatalog);
    let catalogCovered = 0;
    let catalogIgnored = 0;
    const catalogUntranslated = [];
    for (const [text, meta] of catalogExtracted.entries()) {
      if (isCovered(text)) {
        catalogCovered++;
      } else if (ignoreSet.has(text)) {
        catalogIgnored++;
      } else {
        catalogUntranslated.push({ text, source: meta.source, key: meta.key, officialZh: meta.officialZh });
      }
    }
    catalogSummary = {
      catalogName: enCatalogName || 'i18n/en.json',
      totalKeys: catalogExtracted._meta.totalKeys,
      placeholderKeys: catalogExtracted._meta.placeholderKeys,
      staticCandidates: catalogExtracted.size,
      translatedCount: catalogCovered,
      ignoredCount: catalogIgnored,
      untranslatedCount: catalogUntranslated.length,
      untranslated: includeCatalog ? catalogUntranslated : [],
    };
  }

  return {
    binaryPath: resolvedBin,
    entryName,
    mainJsBytes: mainJs.length,
    dictCount: exactSet.size,
    ignoreCount: ignoreSet.size,
    extractedCount: extracted.size,
    translatedCount,
    ignoredCount,
    untranslated,
    catalog: catalogSummary,
  };
}

function parseArgs(argv) {
  const opts = { json: false, strict: false, includeCatalog: false, binaryPath: undefined, resourcesPath: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--include-catalog') opts.includeCatalog = true;
    else if (arg === '--binary' && argv[i + 1]) opts.binaryPath = argv[++i];
    else if (arg === '--resources' && argv[i + 1]) opts.resourcesPath = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/audit-i18n.mjs [--binary PATH] [--resources DIR] [--include-catalog] [--json] [--strict]',
      );
      process.exit(0);
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const report = auditI18n({
      binaryPath: opts.binaryPath,
      resourcesPath: opts.resourcesPath,
      includeCatalog: opts.includeCatalog,
    });
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`[i18n Audit] Binary: ${report.binaryPath}`);
      console.log(
        `[i18n Audit] Bundle: ${report.entryName} (${(report.mainJsBytes / 1024 / 1024).toFixed(2)} MB) | ` +
          `dict=${report.dictCount} | extracted=${report.extractedCount} | ` +
          `translated=${report.translatedCount} | ignored=${report.ignoredCount} | ` +
          `NEW_UNTRANSLATED=${report.untranslated.length}`,
      );
      if (report.catalog) {
        const c = report.catalog;
        console.log(
          `[i18n Audit] Native Catalog (${c.catalogName}): keys=${c.totalKeys} (placeholders=${c.placeholderKeys}) | ` +
            `staticCandidates=${c.staticCandidates} | covered=${c.translatedCount} | ignored=${c.ignoredCount} | ` +
            `untranslated=${c.untranslatedCount}`,
        );
      }
      if (report.untranslated.length === 0) {
        console.log('[i18n Audit] OK: 0 new untranslated hardcoded UI strings detected in main.js.');
      } else {
        console.log('\nNew untranslated hardcoded UI strings (main.js):');
        for (let i = 0; i < report.untranslated.length; i++) {
          const item = report.untranslated[i];
          console.log(`  ${String(i + 1).padStart(3)}. [${item.source.padEnd(17)}] ${item.text}`);
        }
      }
      if (opts.includeCatalog && report.catalog && report.catalog.untranslated.length > 0) {
        console.log(`\nUntranslated static strings in ${report.catalog.catalogName} (showing first 80 of ${report.catalog.untranslated.length}):`);
        const list = report.catalog.untranslated.slice(0, 80);
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const ref = item.officialZh ? `  [zh-CN: ${item.officialZh}]` : '';
          console.log(`  ${String(i + 1).padStart(3)}. ${item.text}${ref}`);
        }
      }
    }
    if (opts.strict && report.untranslated.length > 0) {
      process.exit(2);
    }
  } catch (err) {
    console.error(`[i18n Audit] Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
