/* ============================================================
   双译 · background service worker
   职责：配置管理 / 模型调用 / 分批 / 结果切分与容错 / 缓存
   ============================================================ */

const SEP = '\n\n%%\n\n';

const DEFAULT_SYSTEM_PROMPT = `你是一名专业译者，把用户给出的文本翻译成{{to}}。

规则：
1. 只输出译文，不要解释、不要加引号、不要写"译文："或"以下是翻译"。
2. 输入用 %% 分隔多个段落时，输出必须用 %% 分隔，段数与顺序完全一致。
3. 原样保留数字、代码、URL，以及形如 @0# 的占位符，不要翻译、不要删除。
4. 保持原文语气，术语前后一致。`;

const DEFAULT_USER_PROMPT = `翻译成{{to}}：

{{text}}`;

const DEFAULTS = {
  services: [
    {
      id: 'ollama-local',
      name: 'Ollama 本地',
      kind: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      apiKey: '',
      model: 'hy-mt3:1.8b',
      temperature: 0,
      maxTokens: 2048,
      batchSize: 4,
      maxChars: 900,
      concurrency: 2,
      lockTerms: true,
      keepAlive: '30m'
    },
    {
      id: 'lmstudio-local',
      name: 'LM Studio 本地',
      kind: 'openai',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: '',
      model: '',
      temperature: 0,
      maxTokens: 2048,
      batchSize: 4,
      maxChars: 900,
      concurrency: 2,
      lockTerms: true
    },
    {
      id: 'agnes-cloud',
      name: 'Agnes 3.0 Flash（免费）',
      kind: 'openai',
      baseUrl: 'https://apihub.agnes-ai.com/v1',
      apiKey: '',
      model: 'agnes-3.0-flash',
      temperature: 0,
      maxTokens: 1024,
      batchSize: 2,
      maxChars: 900,
      concurrency: 1,
      lockTerms: false
    }
  ],
  activeServiceId: 'ollama-local',
  auxServiceId: '',
  targetLang: 'zh-CN',
  sourceLang: 'auto',
  onlyTranslation: false,
  theme: 'underline',
  minChars: 2,
  lazyScreens: 1.5,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  userPrompt: DEFAULT_USER_PROMPT,
  glossary: '',
  glossaries: [
    {
      id: 'default',
      name: '默认术语库',
      enabled: true,
      terms: ''
    }
  ],
  experts: [
    {
      id: 'general',
      name: '通用',
      builtin: true,
      prompt: ''
    },
    {
      id: 'tech',
      name: '技术文档',
      builtin: true,
      prompt:
        '面向工程师读者。术语按行业通行译法，句子拆短，被动语态改主动，保留代码、命令与标识符原样，不意译专有名词。'
    },
    {
      id: 'paper',
      name: '学术论文',
      builtin: true,
      prompt:
        '保持学术书面语，使用「本文提出」「实验表明」这类表述，严谨克制，避免口语化与感叹，长句可拆分但逻辑连接词要保留。'
    },
    {
      id: 'news',
      name: '新闻媒体',
      builtin: true,
      prompt:
        '客观简洁，符合中文新闻语体。消息来源前置，避免翻译腔的「进行」「使得」，人名机构名按通行译法。'
    },
    {
      id: 'fiction',
      name: '小说文学',
      builtin: true,
      prompt:
        '保留原文语气、节奏与人物口吻，对白要像真人说话。允许调整语序与断句，意象优先于字面对应。'
    },
    {
      id: 'casual',
      name: '意译大师',
      builtin: true,
      prompt:
        '优先传达意思而不是字面。允许合句、调序、增删虚词，中文要像中文写的，读不出翻译痕迹。'
    },
    {
      id: 'ecommerce',
      name: '电商文案',
      builtin: true,
      prompt:
        '卖点前置，短句为主，动词有力。规格参数原样保留，营销语气适度本地化，不要逐字直译。'
    },
    {
      id: 'ebook',
      name: '电子书',
      builtin: true,
      prompt:
        '长文连贯优先，段落之间保持指代清晰，术语前后统一。风格平实，适合连续阅读。'
    }
  ],
  activeExpertId: 'general',
  enableContext: true,
  contextChars: 400,
  refineOn: false,
  refineChars: 1200,
  cacheEnabled: true,
  cacheDays: 30,
  termsOn: true,
  selectionOn: true,
  hoverTranslate: false,
  compact: false
};

/* ---------------- 专家 / 术语 ---------------- */

/** 当前专家注入的风格段 */
function expertBlock(cfg) {
  const list = cfg.experts || [];
  const e = list.find((x) => x.id === cfg.activeExpertId);
  if (!e || !e.prompt || !e.prompt.trim()) return '';
  return `\n\n## 翻译风格\n${e.prompt.trim()}`;
}

/** "原文 = 译文" 每行一条 */
function parseTerms(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.search(/[=＝]/);
      if (idx <= 0) return null;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (!k || !v) return null;
      return { k, v };
    })
    .filter(Boolean);
}

function activeTerms(cfg) {
  if (cfg.termsOn === false) return [];
  const out = [];
  for (const g of cfg.glossaries || []) {
    if (!g.enabled) continue;
    out.push(...parseTerms(g.terms));
  }
  // 兼容旧版单术语表字段
  if (!(cfg.glossaries || []).length && cfg.glossary) out.push(...parseTerms(cfg.glossary));
  return out;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 术语锁定：把源文里的术语换成占位符，模型没机会译错。
 * 关键：绝不在提示词里说明占位符对应什么，否则模型会去"翻译"它。
 */
const TERM_BASE = 900000;
let termSeq = 0;

/** 英文术语的复数变体：extension -> extensions，city -> cities */
function termPattern(k) {
  const esc = escapeRe(k);
  if (!/^[A-Za-z][A-Za-z\s'-]*$/.test(k) || /s$/i.test(k)) return esc;
  const alts = [esc + '(?:s|es)'];
  if (/[^aeiou]y$/i.test(k)) alts.push(escapeRe(k.slice(0, -1)) + 'ies');
  if (/fe$/i.test(k)) alts.push(escapeRe(k.slice(0, -2)) + 'ves');
  return `(?:${[esc, ...alts].join('|')})`;
}

function lockTerms(text, terms) {
  const map = {};
  if (!terms || !terms.length) return { text, map };
  let out = text;
  // 长词优先，避免 "translation" 抢先吃掉 "machine translation"
  const sorted = [...terms].sort((a, b) => (b.k || '').length - (a.k || '').length);
  for (const { k, v } of sorted) {
    if (!k) continue;
    const re = new RegExp(`(?<![A-Za-z])${termPattern(k)}(?![A-Za-z])`, 'gi');
    out = out.replace(re, () => {
      const id = TERM_BASE + (termSeq++ % 90000);
      map[id] = v;
      return `@${id}#`;
    });
  }
  return { text: out, map };
}

function restoreTerms(text, map) {
  if (!map || !Object.keys(map).length) return text;
  let out = String(text).replace(/[@＠]\s*(\d+)\s*[#＃]/g, (m, d) =>
    map[d] !== undefined ? map[d] : m
  );
  // 术语两侧残留的空格：中文之间不需要
  out = out.replace(/([\u4e00-\u9fff])[ \t]+([\u4e00-\u9fff])/g, '$1$2');
  return out;
}

/* ---------------- 配置 ---------------- */

let _configPromise = null;

async function getConfig() {
  if (!_configPromise) {
    _configPromise = chrome.storage.local.get(null).then((v) => {
      const cfg = { ...DEFAULTS, ...v };
      // 旧版单术语表 -> 默认术语库
      if (v.glossary && !v.glossaries) {
        cfg.glossaries = [
          { id: 'default', name: '默认术语库', enabled: true, terms: v.glossary }
        ];
      }
      if (!Array.isArray(cfg.glossaries) || !cfg.glossaries.length) {
        cfg.glossaries = JSON.parse(JSON.stringify(DEFAULTS.glossaries));
      }
      if (!Array.isArray(cfg.experts) || !cfg.experts.length) {
        cfg.experts = JSON.parse(JSON.stringify(DEFAULTS.experts));
      }
      // 老配置里没有 Agnes，补一个（不影响已有服务选择）
      if (
        Array.isArray(cfg.services) &&
        !cfg.services.some((s) => s.id === 'agnes-cloud')
      ) {
        const preset = DEFAULTS.services.find((s) => s.id === 'agnes-cloud');
        if (preset) cfg.services = [...cfg.services, JSON.parse(JSON.stringify(preset))];
      }
      return cfg;
    });
  }
  return _configPromise;
}

async function setConfig(patch) {
  const cur = await getConfig();
  const next = { ...cur, ...patch };
  _configPromise = Promise.resolve(next);
  await chrome.storage.local.set(next);
  return next;
}

function activeService(cfg) {
  const list = cfg.services || [];
  return list.find((s) => s.id === cfg.activeServiceId) || list[0];
}

/** 划词面板的解释 / 润色 / 摘要可以单独走一个服务（比如免费的 Agnes） */
function activeAuxService(cfg) {
  const list = cfg.services || [];
  const aux = list.find((s) => s.id === cfg.auxServiceId);
  return aux || activeService(cfg);
}

/* ---------------- 哈希 / 缓存 ---------------- */

async function sha1(str) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open('dual-lingo', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('cache')) db.createObjectStore('cache');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _dbPromise;
}

async function cacheGet(key) {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const tx = db.transaction('cache', 'readonly');
      const r = tx.objectStore('cache').get(key);
      r.onsuccess = () => {
        const row = r.result;
        if (!row) return resolve(null);
        if (row.exp && row.exp < Date.now()) return resolve(null);
        resolve(row.v);
      };
      r.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function cacheSet(key, value, days) {
  try {
    const db = await openDB();
    const tx = db.transaction('cache', 'readwrite');
    tx.objectStore('cache').put(
      { v: value, exp: days > 0 ? Date.now() + days * 864e5 : 0 },
      key
    );
  } catch {
    /* 缓存失败不影响主流程 */
  }
}

async function cacheClear() {
  try {
    const db = await openDB();
    await new Promise((resolve) => {
      const tx = db.transaction('cache', 'readwrite');
      tx.objectStore('cache').clear();
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  } catch {
    /* ignore */
  }
}

/* ---------------- 语言名 ---------------- */

const LANG_NAMES = {
  'zh-CN': '简体中文',
  'zh-TW': '繁体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  ru: 'Русский',
  pt: 'Português',
  it: 'Italiano',
  ar: 'العربية',
  th: 'ไทย',
  vi: 'Tiếng Việt',
  id: 'Bahasa Indonesia',
  tr: 'Türkçe',
  nl: 'Nederlands',
  pl: 'Polski'
};

function langName(code) {
  return LANG_NAMES[code] || code;
}

/* ---------------- 提示词渲染 ---------------- */

function renderTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) =>
    vars[k] !== undefined ? vars[k] : m
  );
}

function glossaryBlock(glossary) {
  const lines = String(glossary || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  return '\n\n术语表（必须遵守）：\n' + lines.map((l) => '- ' + l).join('\n');
}

/**
 * 软术语表：给「不保留占位符」的模型用（如 Agnes）。
 * 实测 Agnes 3.0 Flash 在纯软表下 3/3 命中，且不会像占位符那样产生重复。
 */
function softTermsBlock(terms) {
  if (!terms || !terms.length) return '';
  return (
    '\n\n## 术语表（必须使用下列译法）\n' +
    terms.map((t) => `- ${t.k} = ${t.v}`).join('\n')
  );
}

/**
 * 前文参考块：把上一段「原文 + 译文」成对喂给模型。
 * 实测这是唯一能稳定提升术语一致性的上下文形式——
 * 只给自然上文无效，模型会自己重选译法。
 */
function contextBlock(pair, maxChars) {
  if (!pair || !pair.src || !pair.tgt) return '';
  const lim = Number(maxChars) || 400;
  const src = String(pair.src).replace(/[@＠]\s*\d+\s*[#＃]/g, ' ').trim().slice(0, lim);
  const tgt = String(pair.tgt).replace(/<[^>]+>/g, '').trim().slice(0, lim);
  if (!src || !tgt) return '';
  return `\n\n## 前文参考（用于保持术语与语气一致，不要翻译、不要输出）
原文：${src}
译文：${tgt}`;
}

/* ---------------- AI 精翻：整页预读 ---------------- */

/** 每页只做一次「通读」，结果按 标签页 + URL + 语言 缓存 */
const pageBriefs = new Map();

function briefBaseOf(sender) {
  const tabId = (sender && sender.tab && sender.tab.id) || 0;
  const url = (sender && sender.tab && sender.tab.url) || (sender && sender.url) || '';
  return `${tabId}|${url}`;
}

function briefFor(base, to) {
  const hit = pageBriefs.get(`${base}|${to}`);
  if (!hit) return null;
  if (Date.now() - hit.ts > 30 * 60 * 1000) {
    pageBriefs.delete(`${base}|${to}`);
    return null;
  }
  return hit.brief;
}

function parseBrief(raw) {
  const s = String(raw || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    const terms = Array.isArray(j.terms)
      ? j.terms
          .filter((t) => t && t.s && t.t)
          .slice(0, 12)
          .map((t) => ({ s: String(t.s).slice(0, 40), t: String(t.t).slice(0, 60) }))
      : [];
    return {
      summary: String(j.summary || '').slice(0, 300),
      tone: String(j.tone || '').slice(0, 80),
      terms
    };
  } catch {
    return null;
  }
}

async function makeBrief(service, sample, toName, fromName) {
  const sys = `你是翻译前的文档分析器。读下面这段网页内容，先用两句话概括它在讲什么，再判断文档类型与语气，然后挑出最关键的 5-12 个专业术语并给出在「${toName}」里的推荐译法。
只输出 JSON，不要解释、不要代码围栏：
{"summary":"两句话概括","tone":"文档类型与语气","terms":[{"s":"原文术语","t":"推荐译法"}]}
规则：代码标识符、命令、API 名、品牌名保持原样，不要硬译；terms 里的 s 必须原样出现在原文中。`;
  const usr = `原文语言：${fromName}\n目标语言：${toName}\n\n内容片段：\n${sample}`;
  const raw = await chat(service, [
    { role: 'system', content: sys },
    { role: 'user', content: usr }
  ], 30000);
  return parseBrief(raw);
}

/** 把页面概要接进 system：这是「AI 精翻」与普通翻译的唯一区别 */
function refineBlock(brief) {
  if (!brief) return '';
  const lines = [];
  if (brief.summary) lines.push(`全文概要：${brief.summary}`);
  if (brief.tone) lines.push(`文档类型与语气：${brief.tone}`);
  if (brief.terms && brief.terms.length) {
    lines.push(`本文关键术语（按此译法统一）：${brief.terms.map((t) => `${t.s} = ${t.t}`).join('；')}`);
  }
  if (!lines.length) return '';
  return `\n\n## 全文背景（翻译前已通读全文，务必遵循，不要输出这段）
${lines.join('\n')}`;
}

/* ---------------- HTTP ---------------- */

function joinUrl(base, path) {
  const b = String(base || '').replace(/\/+$/, '');
  const p = String(path || '').replace(/^\/+/, '');
  return `${b}/${p}`;
}

async function readErr(res) {
  try {
    const t = await res.text();
    return t.slice(0, 300);
  } catch {
    return '';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function chat(service, messages, timeoutMs = 60000, attempt = 0) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    if (service.kind === 'ollama') {
      const url = joinUrl(service.baseUrl || 'http://127.0.0.1:11434', '/api/chat');
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: service.model,
          messages,
          stream: false,
          // 让模型常驻内存，避免 5 分钟空闲后被卸载、下次冷启动
          keep_alive: service.keepAlive || '30m',
          options: {
            temperature: Number(service.temperature) || 0,
            num_predict: Number(service.maxTokens) || 2048
          }
        }),
        signal: ctl.signal
      });
      if (!res.ok) throw new Error(`Ollama HTTP ${res.status} ${await readErr(res)}`);
      const j = await res.json();
      return (j && j.message && j.message.content) || '';
    }

    const url = joinUrl(service.baseUrl, '/chat/completions');
    const headers = { 'Content-Type': 'application/json' };
    if (service.apiKey) headers.Authorization = 'Bearer ' + service.apiKey;
    const body = {
      model: service.model,
      messages,
      temperature: Number(service.temperature) || 0,
      stream: false
    };
    if (service.maxTokens) body.max_tokens = Number(service.maxTokens);
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ctl.signal
    });
    if (!res.ok) {
      const detail = await readErr(res);
      // 免费额度限速：退避重试两次，再失败给出人能看懂的话
      if (res.status === 429 && attempt < 2) {
        clearTimeout(timer);
        await sleep([3000, 9000][attempt] || 9000);
        return chat(service, messages, timeoutMs, attempt + 1);
      }
      if (res.status === 429) {
        throw new Error('服务限速中（免费额度每分钟请求数很少），等一分钟再试');
      }
      throw new Error(`HTTP ${res.status} ${detail}`);
    }
    const j = await res.json();
    const msg = j && j.choices && j.choices[0] && j.choices[0].message;
    return (msg && msg.content) || '';
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('请求超时');
    if (e instanceof TypeError) throw new Error('无法连接模型服务，请检查地址和服务是否启动');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function listModels(service) {
  if (service.kind === 'ollama') {
    const res = await fetch(joinUrl(service.baseUrl || 'http://127.0.0.1:11434', '/api/tags'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    return (j.models || []).map((m) => m.name);
  }
  const res = await fetch(joinUrl(service.baseUrl, '/models'), {
    headers: service.apiKey ? { Authorization: 'Bearer ' + service.apiKey } : {}
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  return (j.data || []).map((m) => m.id);
}

/* ---------------- 输出清洗与切分 ---------------- */

function cleanRaw(raw) {
  let t = String(raw || '').trim();
  // 去掉整体代码围栏
  if (t.startsWith('```')) {
    t = t.replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```\s*$/, '');
  }
  // 去掉常见前缀
  t = t.replace(/^(以下是|下面是)?(翻译|译文)(如下)?[：:]\s*/i, '');
  t = t.replace(/^(here('| i)s|sure[,，]?)[^\n]{0,40}[:：]\s*/i, '');
  return t.trim();
}

/**
 * 把模型返回的整段文本切回 n 段。
 * 切失败返回 null，由上层降级为单段请求。
 */
function splitParts(raw, n, sep) {
  const text = cleanRaw(raw);
  if (!text) return n === 0 ? [] : null;
  if (n === 1) return [text];

  const tries = [
    sep,
    sep.trim(),
    /\n+\s*%%\s*\n+/,
    /\n*%%\n*/,
    /\n{2,}/
  ];

  for (const t of tries) {
    const parts = typeof t === 'string' ? text.split(t) : text.split(t);
    const cleaned = parts
      .map((p) => p.replace(/^\s*%%+\s*/, '').replace(/\s*%%+\s*$/, '').trim())
      .filter((p) => p !== '' || parts.length <= n);
    if (cleaned.length === n) return cleaned;
    if (cleaned.length > n) {
      // 多切了：把多余的并进最后一段，避免整体作废
      const head = cleaned.slice(0, n - 1);
      head.push(cleaned.slice(n - 1).join('\n\n'));
      return head;
    }
  }
  return null;
}

function looksSane(src, dst, to) {
  if (!dst || !dst.trim()) return false;
  // 占位符不算有效长度，否则「链接多的短句」会被误判
  const plain = String(src).replace(/[@＠]\s*\d+\s*[#＃]/g, ' ').trim();
  const s = plain.length || String(src).length;
  const d = dst.length;
  const short = s <= 24; // 导航项、按钮文案：宽松放行，宁可原样也不报错
  if (!short && s > 4 && d > s * 8 + 60) return false;
  if (!short && s > 40 && d < s * 0.08) return false;
  if (/^[\s\S]{0,12}(翻译|译文|translation|translate)[:：]/i.test(dst)) return false;
  // 目标是中文却没有一个汉字，多半没翻（短标签允许专有名词原样保留）
  if (!short && to.startsWith('zh') && /[a-zA-Z]{4,}/.test(plain) && !/[\u4e00-\u9fff]/.test(dst)) {
    return false;
  }
  return true;
}

/* ---------------- 分批 ---------------- */

function planBatches(items, service) {
  const maxChars = Number(service.maxChars) || 900;
  const maxItems = Math.max(1, Number(service.batchSize) || 4);
  const out = [];
  let cur = [];
  let chars = 0;
  for (const it of items) {
    const len = it.text.length;
    if (cur.length && (cur.length >= maxItems || chars + len > maxChars)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += len + SEP.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function runPool(tasks, limit, worker) {
  const queue = tasks.slice();
  const runners = new Array(Math.min(limit, queue.length)).fill(0).map(async () => {
    while (queue.length) {
      const t = queue.shift();
      await worker(t);
    }
  });
  await Promise.all(runners);
}

/* ---------------- 核心翻译 ---------------- */

/** 连续批量失败次数，用于自动缩小批次 */
let degradeStreak = 0;

async function translateBatch(service, batch, ctx) {
  const { toName, fromName, systemPrompt, userPrompt, glossary } = ctx;
  const joined = batch.map((b) => b.text).join(SEP);
  // 占位符锁定只对「能原样保留占位符」的模型用；否则退回软术语表
  const useLock = service.lockTerms !== false && ctx.terms.length > 0;
  const locked = useLock
    ? lockTerms(joined, ctx.terms)
    : { text: joined, map: {} };
  const pair = ctx.enableContext ? batch[0] && batch[0].ctx : null;
  const sys =
    renderTemplate(service.systemPrompt || systemPrompt, {
      to: toName,
      from: fromName
    }) +
    glossaryBlock(glossary) +
    (useLock ? '' : softTermsBlock(ctx.terms)) +
    (ctx.styleBlock || '') +
    refineBlock(ctx.brief) +
    contextBlock(pair, ctx.contextChars);
  const usr = renderTemplate(service.userPrompt || userPrompt, {
    to: toName,
    from: fromName,
    text: locked.text
  });
  const raw = await chat(service, [
    { role: 'system', content: sys },
    { role: 'user', content: usr }
  ]);
  let parts = splitParts(raw, batch.length, SEP);
  if (!parts) throw new Error('段落切分失败（模型未按 %% 输出）');
  // 回填术语：占位符 -> 指定译法
  parts = parts.map((p) => restoreTerms(p, locked.map));
  for (let i = 0; i < batch.length; i++) {
    if (!looksSane(batch[i].text, parts[i], ctx.to)) {
      throw new Error('译文质量校验未通过');
    }
  }
  return parts;
}

/** 界面文案：一条一条问，避免小模型把整批原样吐回来 */
async function translateUiBatch(service, batch, ctx) {
  const parts = [];
  const sys =
    `你是界面本地化译者。把用户给出的一条界面文案翻译成${ctx.toName}。` +
    '只输出译文本身：不要解释，不要加引号，不要保留英文原文。' +
    '人名、用户名、仓库名、分支名、代码标识符、版本号一律原样返回，不要意译。';
  for (const it of batch) {
    const ask = async (strict) => {
      const raw = await chat(
        service,
        [
          {
            role: 'system',
            content: strict
              ? sys + ' 必须给出中文译名，禁止把英文原样返回。'
              : sys
          },
          { role: 'user', content: it.text }
        ],
        20000
      );
      let t =
        String(cleanRaw(raw) || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)[0] || '';
      return t.replace(/^["'「『]+|["'」』]+$/g, '').trim();
    };
    let t = await ask(false);
    // 模型原样吐回英文时，换更硬的系统提示再问一次
    if (t && t.trim().toLowerCase() === String(it.text).trim().toLowerCase()) {
      t = await ask(true);
    }
    if (!t) throw new Error('界面文案翻译为空');
    parts.push(t);
  }
  return parts;
}

async function translateItems(items, opts) {  const cfg = await getConfig();
  const service = activeService(cfg);
  if (!service) throw new Error('没有可用的翻译服务，请先在设置里添加');

  const to = opts.to || cfg.targetLang;
  const toName = langName(to);
  const fromName = opts.from && opts.from !== 'auto' ? langName(opts.from) : '原文语言';
  const terms = activeTerms(cfg);
  const termSig = terms.map((t) => `${t.k}=${t.v}`).join('|');
  const styleBlock = expertBlock(cfg);
  const brief = opts.briefBase && cfg.refineOn ? briefFor(opts.briefBase, to) : null;
  const ctx = {
    to,
    toName,
    fromName,
    brief,
    systemPrompt: cfg.systemPrompt,
    userPrompt: cfg.userPrompt,
    glossary: '',
    terms,
    styleBlock,
    enableContext: cfg.enableContext !== false,
    contextChars: cfg.contextChars
  };

  const results = new Map();
  const todo = [];
  const keyOf = (text) =>
    sha1(
      [service.id, service.model, to, cfg.activeExpertId || '', termSig, text].join('\u0001')
    );

  for (const it of items) {
    if (!opts.force && cfg.cacheEnabled) {
      const key = await keyOf(it.text);
      const hit = await cacheGet(key);
      if (hit) {
        results.set(it.id, { id: it.id, text: hit, cached: true });
        continue;
      }
    }
    todo.push(it);
  }

  if (todo.length) {
    const effective = { ...service };
    if (degradeStreak >= 2) {
      effective.batchSize = 1;
    } else if (degradeStreak === 1) {
      effective.batchSize = Math.max(1, Math.floor((service.batchSize || 4) / 2));
    }

    // 界面文案（导航项、按钮）单独走一条「只翻这一条」的路子，
    // 和正文混批时小模型容易原样吐回来
    const bodyTodo = todo.filter((t) => !t.ui);
    const uiTodo = todo.filter((t) => t.ui);
    const jobs = [
      ...planBatches(bodyTodo, effective).map((b) => ({ batch: b, ui: false })),
      ...planBatches(uiTodo, effective).map((b) => ({ batch: b, ui: true }))
    ];

    await runPool(jobs, Math.max(1, Number(service.concurrency) || 2), async (job) => {
      const batch = job.batch;
      const run = (list) =>
        job.ui ? translateUiBatch(service, list, ctx) : translateBatch(service, list, ctx);
      try {
        const parts = await run(batch);
        degradeStreak = 0;
        for (let i = 0; i < batch.length; i++) {
          results.set(batch[i].id, { id: batch[i].id, text: parts[i] });
          if (cfg.cacheEnabled) {
            const key = await keyOf(batch[i].text);
            await cacheSet(key, parts[i], cfg.cacheDays);
          }
        }
      } catch (e) {
        degradeStreak++;
        // 降级：逐条重试
        for (const it of batch) {
          try {
            const parts = await run([it]);
            results.set(it.id, { id: it.id, text: parts[0] });
            if (cfg.cacheEnabled) {
              const key = await keyOf(it.text);
              await cacheSet(key, parts[0], cfg.cacheDays);
            }
          } catch (e2) {
            results.set(it.id, {
              id: it.id,
              error: String((e2 && e2.message) || e2 || '翻译失败')
            });
          }
        }
      }
    });
  }

  return { results: Array.from(results.values()) };
}

/** 划词面板的四种动作 */
const MODE_PROMPTS = {
  explain: {
    system:
      '你是耐心的技术讲解者。用简体中文解释用户给出的内容：先用一句话说清它在讲什么，再拆解关键概念，必要时给例子。不要逐句翻译全文。',
    user: '{{text}}'
  },
  polish: {
    system:
      '你是中文编辑。把用户给出的文本润色得通顺、自然、书面化，保持原意与信息量不变，只输出润色后的文本，不要解释。',
    user: '{{text}}'
  },
  summary: {
    system: '你是摘要助手。用简体中文概括用户给出的内容，三句以内，只输出摘要。',
    user: '{{text}}'
  }
};

/** 划词翻译：流式 */
async function streamTranslate(text, opts, port) {
  const cfg = await getConfig();
  const isAux = opts.mode && opts.mode !== 'translate';
  const service = isAux ? activeAuxService(cfg) : activeService(cfg);
  if (!service) throw new Error('没有可用的翻译服务');
  const mode = opts.mode || 'translate';
  const to = opts.to || cfg.targetLang;
  const toName = langName(to);

  let sys;
  let usr;
  if (mode !== 'translate' && MODE_PROMPTS[mode]) {
    sys = MODE_PROMPTS[mode].system;
    usr = MODE_PROMPTS[mode].user.replace('{{text}}', text);
  } else {
    sys =
      renderTemplate(cfg.systemPrompt, {
        to: toName,
        from: langName(opts.from || cfg.sourceLang)
      }) + glossaryBlock(cfg.glossary);
    usr = renderTemplate(cfg.userPrompt, {
      to: toName,
      from: langName(opts.from || cfg.sourceLang),
      text
    });
  }

  const ctl = new AbortController();
  port.onDisconnect.addListener(() => ctl.abort());

  const isOllama = service.kind === 'ollama';
  const url = isOllama
    ? joinUrl(service.baseUrl || 'http://127.0.0.1:11434', '/api/chat')
    : joinUrl(service.baseUrl, '/chat/completions');

  const headers = { 'Content-Type': 'application/json' };
  if (!isOllama && service.apiKey) headers.Authorization = 'Bearer ' + service.apiKey;

  const body = isOllama
    ? {
        model: service.model,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: usr }
        ],
        stream: true,
        keep_alive: service.keepAlive || '30m',
        options: { temperature: Number(service.temperature) || 0 }
      }
    : {
        model: service.model,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: usr }
        ],
        stream: true,
        temperature: Number(service.temperature) || 0
      };

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: ctl.signal
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${await readErr(res)}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let out = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const l = line.trim();
      if (!l) continue;
      if (isOllama) {
        try {
          const j = JSON.parse(l);
          const d = j.message && j.message.content;
          if (d) {
            out += d;
            port.postMessage({ type: 'delta', text: out });
          }
        } catch {
          /* 半包 */
        }
      } else {
        if (!l.startsWith('data:')) continue;
        const payload = l.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (d) {
            out += d;
            port.postMessage({ type: 'delta', text: out });
          }
        } catch {
          /* 半包 */
        }
      }
    }
  }
  return out;
}

/* ---------------- 本地服务探测 / 模型安装 ---------------- */

/** 常见本地推理服务的默认地址，2 秒探不通就当没装 */
const LOCAL_PROBES = [
  {
    kind: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434',
    path: '/api/tags',
    pick: (j) => (j.models || []).map((m) => m.name)
  },
  {
    kind: 'openai',
    name: 'LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    path: '/models',
    pick: (j) => (j.data || []).map((m) => m.id)
  },
  {
    kind: 'openai',
    name: 'llama.cpp',
    baseUrl: 'http://127.0.0.1:8080/v1',
    path: '/models',
    pick: (j) => (j.data || []).map((m) => m.id)
  },
  {
    kind: 'openai',
    name: 'vLLM',
    baseUrl: 'http://127.0.0.1:8000/v1',
    path: '/models',
    pick: (j) => (j.data || []).map((m) => m.id)
  }
];

const RECOMMENDED_MODEL = 'hy-mt3:1.8b';

async function detectLocalServices() {
  const hits = await Promise.all(
    LOCAL_PROBES.map(async (p) => {
      try {
        const res = await fetch(p.baseUrl + p.path, { signal: AbortSignal.timeout(2000) });
        if (!res.ok) return null;
        const j = await res.json();
        return { kind: p.kind, name: p.name, baseUrl: p.baseUrl, models: p.pick(j) };
      } catch {
        return null;
      }
    })
  );
  return hits.filter(Boolean);
}

const PULL_STATUS_CN = {
  'pulling manifest': '读取清单',
  'downloading': '下载中',
  'pulling': '下载中',
  'verifying sha256 digest': '校验文件',
  'writing manifest': '写入清单',
  'removing any unused layers': '清理旧层',
  'success': '完成'
};

/** Ollama 拉模型：/api/pull 是 NDJSON 流，边下边报进度 */
async function pullOllamaModel(baseUrl, model, port) {
  const res = await fetch(joinUrl(baseUrl || 'http://127.0.0.1:11434', '/api/pull'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${await readErr(res)}`);
  if (!res.body) throw new Error('服务没有返回进度流');

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let last = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (j.error) throw new Error(j.error);
      const pct = j.total ? Math.min(100, Math.round((j.completed / j.total) * 100)) : null;
      const status = PULL_STATUS_CN[String(j.status || '').trim()] || String(j.status || '').trim();
      if (status !== last || pct !== null) {
        last = status;
        try {
          port.postMessage({ type: 'progress', status, pct, total: j.total, completed: j.completed });
        } catch {
          /* 页面关了 */
        }
      }
    }
  }
  return true;
}

/* ---------------- 消息路由 ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'TRANS': {
          const opts = { ...(msg.opts || {}) };
          opts.briefBase = briefBaseOf(sender);
          const out = await translateItems(msg.items || [], opts);
          sendResponse({ ok: true, ...out });
          break;
        }
        case 'PAGE_BRIEF': {
          const cfg = await getConfig();
          const service = activeService(cfg);
          if (!service) throw new Error('没有可用的翻译服务');
          const to = msg.to || cfg.targetLang;
          const toName = langName(to);
          const fromName = msg.from && msg.from !== 'auto' ? langName(msg.from) : '原文语言';
          const sample = String(msg.sample || '').slice(0, Number(cfg.refineChars) || 1200);
          if (!sample.trim()) throw new Error('页面内容为空');
          const brief = await makeBrief(service, sample, toName, fromName);
          if (!brief) throw new Error('模型没有返回可解析的分析结果');
          const base = briefBaseOf(sender);
          if (pageBriefs.size > 60) {
            const first = pageBriefs.keys().next().value;
            pageBriefs.delete(first);
          }
          pageBriefs.set(`${base}|${to}`, { brief, ts: Date.now() });
          sendResponse({ ok: true, brief });
          break;
        }
        case 'GET_CONFIG': {
          sendResponse({ ok: true, config: await getConfig() });
          break;
        }
        case 'SET_CONFIG': {
          const next = await setConfig(msg.patch || {});
          sendResponse({ ok: true, config: next });
          // 广播给所有标签页，已打开的页面即时生效
          try {
            const tabs = await chrome.tabs.query({});
            for (const t of tabs) {
              if (!t.id) continue;
              chrome.tabs.sendMessage(t.id, { type: 'APPLY_CONFIG', config: next }).catch(() => {});
            }
          } catch {
            /* ignore */
          }
          break;
        }
        case 'PING': {
          const cfg = await getConfig();
          const service =
            (cfg.services || []).find((s) => s.id === msg.serviceId) || activeService(cfg);
          const models = await listModels(service);
          sendResponse({ ok: true, models });
          break;
        }
        case 'TEST': {
          const cfg = await getConfig();
          const service =
            msg.service || (cfg.services || []).find((s) => s.id === msg.serviceId) || activeService(cfg);
          const t = await chat(service, [
            { role: 'user', content: '只回复两个字：通了' }
          ], 30000);
          sendResponse({ ok: true, text: t });
          break;
        }
        case 'LIST_MODELS': {
          const cfg = await getConfig();
          const service =
            msg.service || (cfg.services || []).find((s) => s.id === msg.serviceId) || activeService(cfg);
          const models = await listModels(service);
          sendResponse({ ok: true, models });
          break;
        }
        case 'CLEAR_CACHE': {
          await cacheClear();
          sendResponse({ ok: true });
          break;
        }
        case 'DETECT_LOCAL': {
          const found = await detectLocalServices();
          sendResponse({
            ok: true,
            found,
            recommended: RECOMMENDED_MODEL,
            hasRecommended: found.some((f) => f.models.includes(RECOMMENDED_MODEL))
          });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'unknown message' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e) });
    }
  })();
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'bt-pull') {
    port.onMessage.addListener(async (msg) => {
      if (msg.type !== 'start') return;
      try {
        await pullOllamaModel(msg.baseUrl, msg.model, port);
        try {
          port.postMessage({ type: 'done' });
        } catch {
          /* 页面关了 */
        }
      } catch (e) {
        try {
          port.postMessage({ type: 'error', message: String((e && e.message) || e) });
        } catch {
          /* ignore */
        }
      }
    });
    return;
  }
  if (port.name !== 'bt-stream') return;
  port.onMessage.addListener(async (msg) => {
    if (msg.type !== 'start') return;
    try {
      const text = await streamTranslate(msg.text, msg.opts || {}, port);
      try {
        port.postMessage({ type: 'done', text });
      } catch {
        /* 端口已关闭 */
      }
    } catch (e) {
      try {
        port.postMessage({ type: 'error', message: String((e && e.message) || e) });
      } catch {
        /* ignore */
      }
    }
  });
});

/* ---------------- 快捷键 / 右键 ---------------- */

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  if (command === 'toggle-translate') {
    sendToTab(tab.id, { type: 'TOGGLE' });
  } else if (command === 'toggle-only') {
    sendToTab(tab.id, { type: 'TOGGLE_ONLY' });
  }
});

async function sendToTab(tabId, msg) {
  try {
    await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    // 有些页面 content script 尚未就绪，尝试注入
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tabId, msg);
    } catch {
      /* 忽略 */
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'bt-translate-selection',
    title: '用双译翻译选中内容',
    contexts: ['selection']
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'bt-translate-selection' || !tab || !tab.id) return;
  sendToTab(tab.id, { type: 'TRANSLATE_SELECTION' });
});
