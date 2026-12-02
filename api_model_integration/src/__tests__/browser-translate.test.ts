import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []), fromWebContents: vi.fn(() => null) },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  Menu: { buildFromTemplate: vi.fn((tpl) => tpl) },
  net: { fetch: vi.fn() },
}));

import {
  BrowserTranslationClient,
  buildGuestTranslatorScript,
  decideAutoTranslateAction,
  DEFAULT_BROWSER_TRANSLATE_SETTINGS,
  detectPageLanguage,
  isBrowserGuestWebContents,
  isTranslatableUrl,
  loadBrowserTranslateSettings,
  mapTargetLangForBing,
  parseBingTranslateResponse,
  parseGoogleTranslateArrayResponse,
  parseGoogleTranslateSingleResponse,
  saveBrowserTranslateSettings,
  shouldOfferTranslation,
  TRANSLATE_CONSOLE_PREFIX,
  type FetchLike,
} from '../browserTranslate';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('browserTranslate language detection & URL gating', () => {
  it('detects English, Japanese, Korean, and Chinese pages accurately', () => {
    const en = detectPageLanguage(
      'Antigravity is an agentic desktop environment with an integrated browser and developer tools for engineering workflows.',
      'en-US',
    );
    expect(en.lang).toBe('en');
    expect(shouldOfferTranslation(en, 'zh-CN')).toBe(true);
    expect(shouldOfferTranslation(en, 'en')).toBe(false);

    const zh = detectPageLanguage(
      '欢迎使用内置浏览器翻译补丁，它会自动识别外语网页并提供一键整页替换与双语对照功能，同时保护代码块不被误翻。',
      'zh-CN',
    );
    expect(zh.lang).toBe('zh');
    expect(shouldOfferTranslation(zh, 'zh-CN')).toBe(false);
    expect(shouldOfferTranslation(zh, 'en')).toBe(true);

    const ja = detectPageLanguage('これはテストページです。内蔵ブラウザの翻訳機能を自動的に検出して日本語から中国語へ翻訳します。', 'ja');
    expect(ja.lang).toBe('ja');
    expect(shouldOfferTranslation(ja, 'zh-CN')).toBe(true);

    const ko = detectPageLanguage('이것은 내장 브라우저 자동 번역 테스트 페이지입니다. 외국어 웹페이지를 자동으로 감지합니다.', 'ko');
    expect(ko.lang).toBe('ko');
    expect(shouldOfferTranslation(ko, 'zh-CN')).toBe(true);
  });

  it('does not auto-prompt on sparse pages with too little visible text', () => {
    const sparse = detectPageLanguage('Login Sign in OK', 'en');
    expect(shouldOfferTranslation(sparse, 'zh-CN')).toBe(false);
  });

  it('allows only http/https URLs and identifies hub-browser partitions cleanly', () => {
    expect(isTranslatableUrl('https://github.com/openai/openai-node')).toBe(true);
    expect(isTranslatableUrl('http://example.com/docs')).toBe(true);
    expect(isTranslatableUrl('devtools://devtools/bundled/inspector.html')).toBe(false);
    expect(isTranslatableUrl('about:blank')).toBe(false);
    expect(isTranslatableUrl('antigravity://open')).toBe(false);

    expect(
      isBrowserGuestWebContents({
        id: 7,
        isDestroyed: () => false,
        session: { getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\hub-browser-main' },
      } as never),
    ).toBe(true);

    expect(
      isBrowserGuestWebContents({
        id: 1,
        isDestroyed: () => false,
        getType: () => 'window',
        session: { getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity' },
      } as never),
    ).toBe(false);

    // Antigravity 2.37.0+ MCP App views use <webview> with persist:agy-mcp-app-* and agy-mcp-app://h-<id>/;
    // they must never be treated as built-in browser tabs.
    expect(isTranslatableUrl('agy-mcp-app://h-12345678/')).toBe(false);
    expect(
      isBrowserGuestWebContents({
        id: 12,
        isDestroyed: () => false,
        getType: () => 'webview',
        getURL: () => '',
        session: {
          getStoragePath: () =>
            'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\agy-mcp-app-0123456789abcdef0123456789abcdef',
        },
      } as never),
    ).toBe(false);
    expect(
      isBrowserGuestWebContents({
        id: 13,
        isDestroyed: () => false,
        getType: () => 'webview',
        getURL: () => 'agy-mcp-app://h-abcdef01/',
        session: {},
      } as never),
    ).toBe(false);
    expect(
      isBrowserGuestWebContents({
        id: 14,
        isDestroyed: () => false,
        getType: () => 'webview',
        getURL: () => 'https://developer.mozilla.org/en-US/',
        session: {
          getStoragePath: () => 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\Partitions\\hub-browser-default',
        },
      } as never),
    ).toBe(true);
  });
});

describe('browserTranslate parsers, failover, and LRU caching', () => {
  it('parses Google /t array, Google /single, and Bing v3 responses', () => {
    expect(parseGoogleTranslateArrayResponse('[["你好世界","en"],["设置","en"]]', 2)).toEqual({
      translations: ['你好世界', '设置'],
      detectedLang: 'en',
    });
    expect(parseGoogleTranslateArrayResponse('["你好世界","en"]', 1)).toEqual({
      translations: ['你好世界'],
      detectedLang: 'en',
    });
    expect(
      parseGoogleTranslateSingleResponse(JSON.stringify({ sentences: [{ trans: '你好' }, { trans: '世界' }], src: 'en' })),
    ).toEqual({
      translation: '你好世界',
      detectedLang: 'en',
    });
    expect(
      parseBingTranslateResponse(
        JSON.stringify([{ translations: [{ text: '你好，世界' }], detectedLanguage: { language: 'en' } }]),
      ),
    ).toEqual({
      translation: '你好，世界',
      detectedLang: 'en',
    });
    expect(mapTargetLangForBing('zh-CN')).toBe('zh-Hans');
    expect(mapTargetLangForBing('zh-TW')).toBe('zh-Hant');
  });

  it('uses Google primary with LRU cache and falls back to Bing on Google failure', async () => {
    const calls: string[] = [];
    const googleOkFetcher: FetchLike = async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        text: async () => '[["你好世界","en"],["文档","en"]]',
      };
    };
    const client = new BrowserTranslationClient(googleOkFetcher);
    const first = await client.translateBatch(['Hello world', 'Documentation'], 'zh-CN', 'google-first');
    expect(first).toEqual({
      translations: ['你好世界', '文档'],
      detectedLang: 'en',
      engine: 'google',
    });
    expect(calls).toHaveLength(1);
    expect(client.getCacheSize()).toBe(2);

    // Second call with same texts hits LRU cache with zero network requests.
    const second = await client.translateBatch(['Hello world', 'Documentation'], 'zh-CN', 'google-first');
    expect(second.translations).toEqual(['你好世界', '文档']);
    expect(calls).toHaveLength(1);

    // Failover test: Google returns 503 -> automatically falls back to Bing.
    const failoverFetcher: FetchLike = async (url) => {
      if (url.includes('translate.googleapis.com')) {
        return { ok: false, status: 503, text: async () => 'Service Unavailable' };
      }
      if (url.includes('/translator')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            '<script>IG:"ABC123";var params_AbusePreventionHelper = [1730000000,"tok_xyz",3600];</script><div data-iid="translator.5023"></div>',
        };
      }
      if (url.includes('/ttranslatev3')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              {
                translations: [{ text: '你好\n⟦AGY_TR_SEP⟧\n再见' }],
                detectedLanguage: { language: 'en' },
              },
            ]),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const failoverClient = new BrowserTranslationClient(failoverFetcher);
    const fallbackRes = await failoverClient.translateBatch(['Hello', 'Goodbye'], 'zh-CN', 'google-first');
    expect(fallbackRes).toEqual({
      translations: ['你好', '再见'],
      detectedLang: 'en',
      engine: 'bing',
    });
  });

  it('passes explicit sourceLang (sl=en) and deduplicates repeated strings within a batch', async () => {
    const captured: Array<{ url: string; body: string }> = [];
    const fetcher: FetchLike = async (url, init) => {
      captured.push({ url, body: String(init?.body || '') });
      return {
        ok: true,
        status: 200,
        text: async () => '["复制","了解更多"]',
      };
    };
    const client = new BrowserTranslationClient(fetcher);
    const res = await client.translateBatch(['Copy', 'Learn more', 'Copy', 'Copy', 'Learn more'], 'zh-CN', 'google-first', 'en');
    expect(captured).toHaveLength(1);
    expect(captured[0].url).toContain('sl=en&tl=zh-CN');
    expect(captured[0].body).toBe('q=Copy&q=Learn+more');
    expect(res).toEqual({
      translations: ['复制', '了解更多', '复制', '复制', '了解更多'],
      detectedLang: 'en',
      engine: 'google',
    });
  });
});

describe('browserTranslate settings persistence', () => {
  it('saves, reloads, deduplicates hosts, and falls back safely on missing/corrupt JSON', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-tr-cfg-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, 'browser_translate.json');

    expect(loadBrowserTranslateSettings(filePath)).toEqual(DEFAULT_BROWSER_TRANSLATE_SETTINGS);

    saveBrowserTranslateSettings(
      {
        ...DEFAULT_BROWSER_TRANSLATE_SETTINGS,
        targetLang: 'ja',
        autoTranslateForeign: true,
        alwaysTranslateLangs: ['EN-US', 'en', 'fr'],
        neverTranslateLangs: ['KO-KR', 'ko'],
        alwaysTranslateHosts: ['Docs.Python.org', 'docs.python.org', 'github.com'],
        neverTranslateHosts: ['LOCALHOST'],
      },
      filePath,
    );
    const loaded = loadBrowserTranslateSettings(filePath);
    expect(loaded.targetLang).toBe('ja');
    expect(loaded.autoTranslateForeign).toBe(true);
    expect(loaded.alwaysTranslateLangs).toEqual(['en', 'fr']);
    expect(loaded.neverTranslateLangs).toEqual(['ko']);
    expect(loaded.alwaysTranslateHosts).toEqual(['docs.python.org', 'github.com']);
    expect(loaded.neverTranslateHosts).toEqual(['localhost']);

    fs.writeFileSync(filePath, '{corrupt json', 'utf8');
    expect(loadBrowserTranslateSettings(filePath)).toEqual(DEFAULT_BROWSER_TRANSLATE_SETTINGS);
  });

  it('enforces Chrome-aligned auto-translate precedence across site, language, and global flags', () => {
    const enDetection = detectPageLanguage(
      'This documentation explains how Chromium automatic webpage translation preferences work across sites and languages.',
      'en',
    );
    // Default -> prompt
    expect(decideAutoTranslateAction(DEFAULT_BROWSER_TRANSLATE_SETTINGS, 'docs.example.com', enDetection)).toBe('prompt');
    // Always translate language -> auto-translate
    expect(
      decideAutoTranslateAction(
        { ...DEFAULT_BROWSER_TRANSLATE_SETTINGS, alwaysTranslateLangs: ['en'] },
        'docs.example.com',
        enDetection,
      ),
    ).toBe('auto-translate');
    // Global auto-translate foreign -> auto-translate
    expect(
      decideAutoTranslateAction(
        { ...DEFAULT_BROWSER_TRANSLATE_SETTINGS, autoTranslateForeign: true },
        'docs.example.com',
        enDetection,
      ),
    ).toBe('auto-translate');
    // Never translate language overrides global auto-translate foreign
    expect(
      decideAutoTranslateAction(
        { ...DEFAULT_BROWSER_TRANSLATE_SETTINGS, autoTranslateForeign: true, neverTranslateLangs: ['en'] },
        'docs.example.com',
        enDetection,
      ),
    ).toBe('none');
    // Never translate site overrides everything (including alwaysTranslateHosts / alwaysTranslateLangs / global)
    expect(
      decideAutoTranslateAction(
        {
          ...DEFAULT_BROWSER_TRANSLATE_SETTINGS,
          autoTranslateForeign: true,
          alwaysTranslateLangs: ['en'],
          alwaysTranslateHosts: ['docs.example.com'],
          neverTranslateHosts: ['docs.example.com'],
        },
        'docs.example.com',
        enDetection,
      ),
    ).toBe('none');
  });
});

describe('browserTranslate isolated-world guest DOM engine', () => {
  it('performs Chrome-style replace, preserves code blocks & padding, supports bilingual & lossless restore', () => {
    const dom = new JSDOM(
      `<!doctype html>
      <html lang="en">
        <head><title>Getting Started</title></head>
        <body>
          <h1>  Welcome to Antigravity  </h1>
          <p id="prose">This browser translator replaces text nodes cleanly without breaking page scripts.</p>
          <pre><code>const keepUntouched = "do not translate code";</code></pre>
          <span class="notranslate">KeepBrandName</span>
          <div contenteditable="true">User draft text</div>
          <footer id="far-footer">Offscreen footer paragraph far below viewport</footer>
        </body>
      </html>`,
      { url: 'https://docs.example.com/guide', runScripts: 'outside-only' },
    );
    const win = dom.window as unknown as Window & {
      __agyBrowserTranslate: {
        sampleVisibleText: () => { sample: string; htmlLang: string };
        collectBatch: (limit?: number) => { items: Array<{ id: number; text: string }>; hasMore: boolean };
        applyBatch: (results: Array<{ id: number; text: string }>) => void;
        setState: (patch: Record<string, unknown>) => void;
        isBubbleVisible: () => boolean;
      };
    };

    // Mock getBoundingClientRect in JSDOM so elements appear inside viewport (except #far-footer far below).
    for (const el of Array.from(win.document.querySelectorAll('h1, p, pre, code, span, div'))) {
      el.getBoundingClientRect = () =>
        ({ top: 20, bottom: 80, left: 0, right: 400, width: 400, height: 60, x: 0, y: 20, toJSON: () => ({}) }) as DOMRect;
    }
    const farFooter = win.document.querySelector('#far-footer')!;
    farFooter.getBoundingClientRect = () =>
      ({ top: 3200, bottom: 3260, left: 0, right: 400, width: 400, height: 60, x: 0, y: 3200, toJSON: () => ({}) }) as DOMRect;

    const debugLogs: string[] = [];
    win.console.debug = (msg: string) => debugLogs.push(String(msg));

    dom.window.eval(buildGuestTranslatorScript());
    const api = win.__agyBrowserTranslate;
    expect(api).toBeDefined();

    const sampled = api.sampleVisibleText();
    expect(sampled.htmlLang).toBe('en');
    expect(sampled.sample).toContain('Welcome to Antigravity');
    expect(sampled.sample).not.toContain('keepUntouched');
    expect(sampled.sample).not.toContain('KeepBrandName');
    expect(sampled.sample).not.toContain('User draft text');

    api.setState({ active: true, mode: 'replace', status: 'translating', targetLang: 'zh-CN', detectedLabel: '英语' });
    const batch = api.collectBatch(20);
    const texts = batch.items.map((i) => i.text);
    expect(texts).toContain('Getting Started');
    expect(texts).toContain('Welcome to Antigravity');
    expect(texts).toContain('This browser translator replaces text nodes cleanly without breaking page scripts.');
    expect(texts.join(' ')).not.toContain('keepUntouched');
    expect(texts.join(' ')).not.toContain('KeepBrandName');
    // Viewport-first batch skips far off-screen footer nodes so first paint finishes in a single fast request.
    expect(texts.join(' ')).not.toContain('Offscreen footer paragraph');

    const map: Record<string, string> = {
      'Getting Started': '快速开始',
      'Welcome to Antigravity': '欢迎使用 Antigravity',
      'This browser translator replaces text nodes cleanly without breaking page scripts.':
        '此浏览器翻译器无损替换文本节点且不破坏页面脚本。',
    };
    api.applyBatch(batch.items.map((item) => ({ id: item.id, text: map[item.text] || item.text })));

    // Chrome native full-page replace preserves leading/trailing spaces & leaves code intact.
    expect(win.document.title).toBe('快速开始');
    expect(win.document.querySelector('h1')?.textContent).toBe('  欢迎使用 Antigravity  ');
    expect(win.document.querySelector('#prose')?.textContent).toBe('此浏览器翻译器无损替换文本节点且不破坏页面脚本。');
    expect(win.document.querySelector('code')?.textContent).toBe('const keepUntouched = "do not translate code";');

    // Switch to bilingual mode -> keeps original text + inserts data-agy-tr-bi span.
    api.setState({ active: true, mode: 'bilingual', status: 'translated' });
    expect(win.document.querySelectorAll('span[data-agy-tr-bi="1"]').length).toBeGreaterThanOrEqual(2);
    expect(win.document.querySelector('#prose')?.textContent).toContain('This browser translator replaces text nodes');
    expect(win.document.querySelector('#prose')?.textContent).toContain('此浏览器翻译器无损替换文本节点');

    // Restore original -> 0ms lossless revert and removes all bilingual spans.
    api.setState({ active: false, status: 'prompt' });
    expect(win.document.title).toBe('Getting Started');
    expect(win.document.querySelector('h1')?.textContent).toBe('  Welcome to Antigravity  ');
    expect(win.document.querySelectorAll('span[data-agy-tr-bi="1"]').length).toBe(0);

    // Clicking the translate tab inside Shadow DOM bubble emits the expected console command.
    const host = win.document.getElementById('__agy_translate_host__');
    expect(host?.shadowRoot).toBeTruthy();
    expect(api.isBubbleVisible()).toBe(true);
    const tabs = host!.shadowRoot!.querySelectorAll('button.tab');
    expect(tabs.length).toBe(2);
    (tabs[1] as HTMLButtonElement).click();
    expect(debugLogs.some((line) => line.startsWith(TRANSLATE_CONSOLE_PREFIX) && line.includes('translate_page'))).toBe(
      true,
    );

    // Closing the bubble leaves zero lingering floating pills in the webpage DOM,
    // and updating state while already open does NOT replay the entrance animation.
    api.setState({ active: true, mode: 'replace', status: 'translated', autoHide: false });
    expect(api.isBubbleVisible()).toBe(true);
    const firstCard = win.document.getElementById('__agy_translate_host__')!.shadowRoot!.querySelector('.card');
    expect(firstCard?.classList.contains('card-enter')).toBe(false);
    const closeBtn = win.document
      .getElementById('__agy_translate_host__')!
      .shadowRoot!.querySelectorAll('button.icon-btn')[1] as HTMLButtonElement;
    closeBtn.click();
    expect(api.isBubbleVisible()).toBe(false);
    expect(win.document.getElementById('__agy_translate_host__')).toBeNull();
    expect(debugLogs.some((line) => line.startsWith(TRANSLATE_CONSOLE_PREFIX) && line.includes('bubble_hidden'))).toBe(
      true,
    );
    // Re-opening after close plays entrance animation once, then subsequent updates stay steady.
    api.setState({ active: true, mode: 'replace', status: 'translated', autoHide: false, showBubble: true });
    const reopenedCard = win.document.getElementById('__agy_translate_host__')!.shadowRoot!.querySelector('.card');
    expect(reopenedCard?.classList.contains('card-enter')).toBe(true);
    api.setState({ active: true, mode: 'bilingual', status: 'translated', autoHide: false, showBubble: true });
    const updatedCard = win.document.getElementById('__agy_translate_host__')!.shadowRoot!.querySelector('.card');
    expect(updatedCard?.classList.contains('card-enter')).toBe(false);
    // Opening the ⋮ menu renders Chrome-aligned language & auto-translate rules.
    api.setState({
      active: true,
      mode: 'replace',
      status: 'translated',
      detectedLang: 'en',
      detectedLabel: '英语',
      host: 'docs.example.com',
      autoHide: false,
      showBubble: true,
    });
    const moreBtn = win.document
      .getElementById('__agy_translate_host__')!
      .shadowRoot!.querySelectorAll('button.icon-btn')[0] as HTMLButtonElement;
    moreBtn.click();
    const menuText = win.document.getElementById('__agy_translate_host__')!.shadowRoot!.textContent || '';
    expect(menuText).toContain('检测到任意外语自动翻译');
    expect(menuText).toContain('一律翻译英语');
    expect(menuText).toContain('绝不翻译英语');
    expect(menuText).toContain('始终翻译 docs.example.com');
    // Close menu and verify translated + autoHide=true disappears immediately (0ms).
    moreBtn.click();
    api.setState({ active: true, mode: 'replace', status: 'translated', autoHide: true, showBubble: true });
    expect(api.isBubbleVisible()).toBe(false);
    expect(win.document.getElementById('__agy_translate_host__')).toBeNull();
    // Active full-page translation stays intact after instant hide.
    expect(win.document.querySelector('#prose')?.textContent).toBe('此浏览器翻译器无损替换文本节点且不破坏页面脚本。');
  });
});
