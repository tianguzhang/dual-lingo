/* ============================================================
   双译 · content script
   职责：段落切分 / 双语注入 / 懒加载 / 缓存复用 / 划词翻译
   ============================================================ */

(() => {
  if (window.__DUAL_LINGO__) return;
  window.__DUAL_LINGO__ = true;

  /* ---------------- 常量 ---------------- */

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'PRE', 'TEXTAREA', 'SELECT', 'OPTION',
    'SVG', 'CANVAS', 'IFRAME', 'VIDEO', 'AUDIO', 'MATH', 'TEMPLATE',
    'HEAD', 'TITLE', 'META', 'LINK', 'OBJECT', 'EMBED', 'MAP', 'AREA'
  ]);

  // 作为占位符整体保留，不参与翻译文本
  const ATOMIC_TAGS = new Set([
    'A', 'CODE', 'KBD', 'SAMP', 'IMG', 'INPUT', 'BUTTON', 'TIME', 'ABBR',
    'METER', 'PROGRESS'
  ]);

  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'ARTICLE', 'SECTION', 'HEADER', 'FOOTER', 'NAV', 'MAIN', 'ASIDE',
    'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD', 'TABLE',
    'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'FORM',
    'FIELDSET', 'LEGEND', 'ADDRESS', 'DETAILS', 'SUMMARY', 'BODY', 'HTML',
    'HR', 'CENTER', 'MENU', 'DIALOG'
  ]);

  const INLINE_TAGS = new Set([
    'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SMALL', 'BIG',
    'SUB', 'SUP', 'MARK', 'FONT', 'LABEL', 'CITE', 'Q', 'VAR', 'BDI',
    'BDO', 'RUBY', 'RT', 'RP', 'WBR', 'BR', 'INS', 'DEL', 'DFN'
  ]);

  const INLINE_DISPLAYS = new Set([
    'inline', 'inline-block', 'inline-flex', 'inline-grid', 'inline-table',
    'contents', 'ruby', 'ruby-base', 'ruby-text'
  ]);

  // 译文不能塞进这些容器里
  const SURROUND_TAGS = new Set(['UL', 'OL', 'TR', 'TBODY', 'THEAD', 'TFOOT', 'TABLE', 'SELECT']);

  /* ---------------- 状态 ---------------- */

  const state = {
    enabled: false,
    targetLang: 'zh-CN',
    sourceLang: 'auto',
    serviceId: '',
    expertId: '',
    minChars: 2,
    lazyScreens: 1.5,
    onlyTranslation: false,
    theme: 'underline',
    enableContext: true,
    refineOn: false,
    refineChars: 1200,
    briefPending: false,
    selectionOn: true,
    hoverTranslate: false,
    suppress: false
  };

  const paras = [];
  let byBlock = new WeakMap();
  let io = null;
  let mo = null;
  let scanTimer = null;
  let flushTimer = null;
  let inflight = 0;
  let paraSeq = 0;
  let globalPh = 0;
  let translatedCount = 0;

  const MAX_INFLIGHT = 2;
  const MAX_PER_REQUEST = 12;
  const pending = [];

  /* ---------------- 基础工具 ---------------- */

  const displayCache = new WeakMap();

  function displayOf(el) {
    let d = displayCache.get(el);
    if (d === undefined) {
      try {
        d = getComputedStyle(el).display || 'block';
      } catch {
        d = 'block';
      }
      displayCache.set(el, d);
    }
    return d;
  }

  function isBlock(el) {
    if (BLOCK_TAGS.has(el.tagName)) return true;
    if (INLINE_TAGS.has(el.tagName)) return false;
    return !INLINE_DISPLAYS.has(displayOf(el));
  }

  function shouldSkip(el) {
    const tag = el.tagName;
    if (SKIP_TAGS.has(tag)) return true;
    if (el.hasAttribute('data-bt')) return true;
    if (el.hasAttribute('data-bt-skip')) return true;
    if (el.getAttribute('translate') === 'no') return true;
    if (el.isContentEditable) return true;
    const cls = el.classList;
    if (cls && (cls.contains('notranslate') || cls.contains('bt-target') || cls.contains('bt-src'))) {
      return true;
    }
    return false;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /* ---------------- 扫描与切段 ---------------- */

  function collect(root) {
    const out = [];
    if (!root) return out;

    /** 是不是「本身即文案」的短标签：导航项、按钮、面包屑 */
    function isShortLabel(el, block) {
      const t = (el.textContent || '').trim();
      if (!t || t.length > 40) return false;
      if (el.querySelector('p,div,li,ul,ol,h1,h2,h3,h4,table,section,article')) return false;
      const host = block || el.parentElement;
      if (!host) return false;
      const hostText = (host.textContent || '').trim();
      if (!hostText || hostText.length > 90) return false;
      return t.length / hostText.length > 0.5;
    }

    /** 列表 / 工具栏里的短标签：每个都该单独成段 */
    function isListLabel(el) {
      const p = el.parentElement;
      if (!p) return false;
      if (/^(UL|OL|NAV|MENU|DL)$/.test(p.tagName)) return true;
      for (const c of p.children) {
        if (c === el) continue;
        if ((c.tagName === 'A' || c.tagName === 'BUTTON') && (c.textContent || '').trim().length <= 40) {
          return true;
        }
      }
      return false;
    }

    function visit(el, block, tokens) {
      const kids = el.childNodes;
      for (let i = 0; i < kids.length; i++) {
        const node = kids[i];
        if (node.nodeType === 3) {
          if (tokens && node.data) tokens.push({ t: 'text', v: node.data });
        } else if (node.nodeType === 1) {
          if (shouldSkip(node)) continue;
          const tag = node.tagName;
          if (tag === 'BR') {
            if (tokens) tokens.push({ t: 'text', v: ' ' });
            continue;
          }
          if (ATOMIC_TAGS.has(tag)) {
            // 导航项 / 按钮这类「一个链接就是一条文案」的元素要翻，
            // 正文里的行内链接要原样保留——靠文本占比区分
            const label = (tag === 'A' || tag === 'BUTTON') && isShortLabel(node, block);
            if (label) {
              if (isListLabel(node)) {
                const t = [];
                out.push({ block: node, tokens: t });
                visit(node, node, t);
              } else {
                visit(node, block, tokens);
              }
              continue;
            }
            if (tokens) tokens.push({ t: 'ph', el: node });
            continue;
          }
          if (isBlock(node)) {
            // 跳过彻底不可见 / 零尺寸的容器（图标按钮、隐藏菜单）
            let disp = '';
            try {
              disp = getComputedStyle(node).display;
            } catch {
              disp = '';
            }
            if (disp === 'none') continue;
            if (!node.getClientRects().length) continue;
            const t = [];
            out.push({ block: node, tokens: t });
            visit(node, node, t);
          } else {
            visit(node, block, tokens);
          }
        }
      }
    }

    if (isBlock(root)) {
      const t = [];
      out.push({ block: root, tokens: t });
      visit(root, root, t);
    } else {
      visit(root, null, null);
    }
    return out;
  }

  const WORD_RE = /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;

  function makePara(block, tokens) {
    if (!tokens || !tokens.length) return null;
    const pieces = [];
    const phPairs = [];
    for (const tk of tokens) {
      if (tk.t === 'text') {
        pieces.push(tk.v.replace(/\s+/g, ' '));
      } else {
        const id = globalPh++;
        phPairs.push([id, tk.el]);
        pieces.push('@' + id + '#');
      }
    }
    const text = pieces
      .join('')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/\s*\n\s*/g, ' ')
      .trim();
    if (!text) return null;

    const probe = text.replace(/@\d+#/g, ' ').trim();
    if (probe.length < state.minChars) return null;
    if (!WORD_RE.test(probe)) return null;

    // 导航项常带计数角标（"Pull requests 824"），把角标摘掉再送，模型更容易译对
    let sendText = text;
    if (block && (block.tagName === 'A' || block.tagName === 'BUTTON')) {
      const stripped = text.replace(/\s*\d[\d,]*\s*(\(\d[\d,]*\))?\s*$/, '').trim();
      if (stripped.length >= state.minChars) sendText = stripped;
    }

    const phHtml = new Map();
    for (const [id, el] of phPairs) phHtml.set(id, el.outerHTML);

    const uiLike =
      !!(block && (block.tagName === 'A' || block.tagName === 'BUTTON' || block.tagName === 'SUMMARY')) ||
      !!(block && block.tagName === 'LI' && text.length <= 40 && block.querySelector('a,button'));

    return {
      id: ++paraSeq,
      block,
      tokens,
      text: sendText,
      rawText: text,
      ui: uiLike,
      phHtml,
      el: null,
      srcWrap: null,
      translation: null,
      state: 'idle'
    };
  }

  function scan() {
    if (!document.body) return [];
    const found = collect(document.body);
    const fresh = [];
    for (const { block, tokens } of found) {
      if (byBlock.has(block)) continue;
      const p = makePara(block, tokens);
      if (!p) continue;
      byBlock.set(block, p);
      paras.push(p);
      fresh.push(p);
    }
    return fresh;
  }

  /* ---------------- 渲染 ---------------- */

  function ensureTarget(p) {
    if (p.el && p.el.isConnected) return p.el;

    const el = document.createElement('span');
    el.className = 'bt-target bt-loading';
    el.setAttribute('data-bt', '1');
    el.setAttribute('translate', 'no');
    el.setAttribute('lang', state.targetLang);
    el.textContent = '···';

    let display = 'block';
    try {
      display = getComputedStyle(p.block).display || 'block';
    } catch {
      /* ignore */
    }

    // 导航链接 / 按钮：译文塞进元素内部，跟着文字走，不破坏一行排列
    if (p.block.tagName === 'A' || p.block.tagName === 'BUTTON' || p.block.tagName === 'SUMMARY') {
      el.classList.add('bt-tag');
      p.block.appendChild(el);
      p.el = el;
      return el;
    }

    // 列表项里只有一个链接（GitHub 那种导航）：塞进链接里
    if (p.block.tagName === 'LI') {
      const a = p.block.querySelector(':scope > a, :scope > button');
      if (a && (a.textContent || '').trim()) {
        el.classList.add('bt-tag');
        a.appendChild(el);
        p.el = el;
        return el;
      }
    }

    const surround =
      /flex|grid/.test(display) || SURROUND_TAGS.has(p.block.tagName);

    if (surround) {
      el.classList.add('bt-outer');
      p.block.insertAdjacentElement('afterend', el);
    } else {
      el.classList.add('bt-inner');
      p.block.appendChild(el);
    }
    p.el = el;
    return el;
  }

  function ensureSourceWrap(p) {
    if (p.srcWrap || p.el?.classList.contains('bt-outer')) return;
    const w = document.createElement('span');
    w.className = 'bt-src';
    const kids = Array.from(p.block.childNodes).filter((n) => n !== p.el);
    for (const n of kids) w.appendChild(n);
    p.block.insertBefore(w, p.block.firstChild);
    p.srcWrap = w;
  }

  function fill(p, text) {
    // 模型原样返回（短标签常见）：不画红字，直接当作「不需要翻」
    const norm = (s) => String(s || '').replace(/[\s\p{P}]+/gu, '').toLowerCase();
    if (norm(text) === norm(p.text) || norm(text) === norm(p.rawText)) {
      removePara(p);
      p.state = 'done';
      return;
    }
    const el = ensureTarget(p);
    el.classList.remove('bt-loading', 'bt-error');
    el.removeAttribute('title');
    el.onclick = null;

    const html = escapeHtml(text).replace(/[@＠]\s*(\d+)\s*[#＃]/g, (m, d) => {
      const h = p.phHtml.get(Number(d));
      return h != null ? h : m;
    });
    el.innerHTML = html;

    p.translation = text;
    if (state.onlyTranslation) ensureSourceWrap(p);
    translatedCount++;
  }

  function fail(p, msg) {
    const el = ensureTarget(p);
    el.classList.remove('bt-loading');
    el.classList.add('bt-error');
    el.textContent = '翻译失败 · 点此重试';
    el.title = msg || '';
    el.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      p.state = 'idle';
      schedule(p);
    };
  }

  function removePara(p) {
    if (p.el && p.el.parentNode) p.el.remove();
    if (p.srcWrap) {
      const w = p.srcWrap;
      const parent = w.parentNode;
      if (parent) {
        while (w.firstChild) parent.insertBefore(w.firstChild, w);
        w.remove();
      }
    }
    p.el = null;
    p.srcWrap = null;
  }

  function unwrapSource(p) {
    if (!p.srcWrap) return;
    const w = p.srcWrap;
    const parent = w.parentNode;
    if (parent) {
      while (w.firstChild) parent.insertBefore(w.firstChild, w);
      w.remove();
    }
    p.srcWrap = null;
  }

  function applyOnlyMode() {
    if (!state.enabled) return;
    for (const p of paras) {
      if (p.state !== 'done') continue;
      if (state.onlyTranslation) ensureSourceWrap(p);
      else unwrapSource(p);
    }
  }

  /* ---------------- 调度 ---------------- */

  function schedule(p) {
    if (p.state !== 'idle') return;
    p.state = 'queued';
    pending.push(p);
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 100);
  }

  /** 取最近一段已译完的「原文 + 译文」作为前文参考 */
  function contextFor(p) {
    if (!state.enableContext) return null;
    const idx = paras.indexOf(p);
    if (idx <= 0) return null;
    const lower = Math.max(0, idx - 40);
    for (let i = idx - 1; i >= lower; i--) {
      const q = paras[i];
      if (q && q.translation) return { src: q.text, tgt: q.translation };
    }
    return null;
  }

  function flush() {
    if (state.briefPending) {
      // AI 精翻正在通读全文：先等它，别用没有背景的批次开场
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 250);
      return;
    }
    while (inflight < MAX_INFLIGHT && pending.length) {
      const batch = pending.splice(0, MAX_PER_REQUEST);
      for (const p of batch) {
        p.state = 'loading';
        ensureTarget(p);
      }
      inflight++;
      const items = batch.map((p) => ({
        id: p.id,
        text: p.text,
        ui: p.ui || undefined,
        ctx: p === batch[0] ? contextFor(p) : undefined
      }));
      chrome.runtime
        .sendMessage({
          type: 'TRANS',
          items,
          opts: { to: state.targetLang, from: state.sourceLang }
        })
        .then((resp) => {
          if (!resp || !resp.ok) throw new Error((resp && resp.error) || '请求失败');
          const map = new Map((resp.results || []).map((r) => [r.id, r]));
          for (const p of batch) {
            const r = map.get(p.id);
            if (r && !r.error) {
              fill(p, r.text);
              p.state = 'done';
            } else {
              fail(p, r && r.error);
              p.state = 'error';
            }
          }
        })
        .catch((err) => {
          for (const p of batch) {
            fail(p, String((err && err.message) || err));
            p.state = 'error';
          }
        })
        .finally(() => {
          inflight--;
          flush();
        });
    }
  }

  function inViewport(el, margin) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    return r.bottom > -margin && r.top < window.innerHeight + margin;
  }

  function observe(list) {
    if (!list.length) return;
    if (!io) {
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const p = byBlock.get(e.target);
            if (p) {
              schedule(p);
              io.unobserve(e.target);
            }
          }
        },
        { rootMargin: `${Math.round(state.lazyScreens * 100)}% 0px` }
      );
    }
    const margin = window.innerHeight * state.lazyScreens;
    let probed = 0;
    for (const p of list) {
      if (p.state !== 'idle') continue;
      // 首屏 / 接近视口的段落直接排队，不依赖观察器（后台标签页里观察器会停摆）
      if (probed < 300 && inViewport(p.block, margin)) {
        schedule(p);
      } else {
        io.observe(p.block);
      }
      probed++;
    }
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      if (!state.enabled) return;
      state.suppress = true;
      const fresh = scan();
      observe(fresh);
      setTimeout(() => {
        state.suppress = false;
      }, 60);
    }, 400);
  }

  function startObserver() {
    if (mo || !document.body) return;
    mo = new MutationObserver((muts) => {
      if (state.suppress || !state.enabled) return;
      for (const m of muts) {
        const nodes = m.addedNodes;
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          if (n.nodeType === 1) {
            if (n.classList && (n.classList.contains('bt-target') || n.classList.contains('bt-src'))) continue;
            if (n.closest && n.closest('.bt-target')) continue;
            scheduleScan();
            return;
          }
          if (n.nodeType === 3 && n.data && n.data.trim()) {
            scheduleScan();
            return;
          }
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  /* ---------------- 主流程 ---------------- */

  function looksAlreadyInTarget() {
    if (!document.body) return false;
    const sample = (document.body.innerText || '').slice(0, 4000);
    if (!sample.trim()) return false;
    const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    if (state.targetLang.startsWith('zh')) {
      return cjk > 40 && cjk / (cjk + latin + 1) > 0.45;
    }
    if (state.targetLang.startsWith('en')) {
      return latin > 200 && cjk / (cjk + latin + 1) < 0.02;
    }
    return false;
  }

  /** AI 精翻：开工前先让模型通读一遍（标题 / 小标题 / 正文片段） */
  async function requestBrief(list) {
    const heads = [...document.querySelectorAll('h1,h2,h3')]
      .slice(0, 18)
      .map((e) => e.textContent.trim())
      .filter(Boolean)
      .join(' / ');
    const body = list
      .slice(0, 14)
      .map((p) => p.text)
      .join('\n')
      .slice(0, Number(state.refineChars) || 1200);
    const sample = `页面标题：${document.title || ''}\n小标题：${heads}\n正文：${body}`;
    toast('AI 精翻：正在通读全文…');
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'PAGE_BRIEF',
        sample,
        to: state.targetLang,
        from: state.sourceLang
      });
      if (resp && resp.ok && resp.brief) {
        const n = (resp.brief.terms || []).length;
        toast(`AI 精翻：已带 ${n} 个术语开译`);
      } else {
        toast('AI 精翻没成功，按普通模式继续');
      }
    } catch {
      toast('AI 精翻没成功，按普通模式继续');
    }
  }

  function start() {
    if (state.enabled) return;
    state.enabled = true;
    document.documentElement.setAttribute('data-bt-active', '1');

    if (looksAlreadyInTarget()) {
      toast('这个页面看起来已经是目标语言了，仍然继续翻译');
    }

    const fresh = scan();
    observe(fresh);
    startObserver();
    if (!paras.length) toast('没有找到需要翻译的段落');

    if (state.refineOn && fresh.length) {
      state.briefPending = true;
      requestBrief(fresh).finally(() => {
        state.briefPending = false;
        if (pending.length) flush();
      });
    }
  }

  function restore() {
    state.enabled = false;
    if (io) {
      io.disconnect();
      io = null;
    }
    pending.length = 0;
    for (const p of paras) removePara(p);
    paras.length = 0;
    byBlock = new WeakMap();
    paraSeq = 0;
    translatedCount = 0;
    document.documentElement.removeAttribute('data-bt-active');
  }

  /* ---------------- 提示条 ---------------- */

  let toastEl = null;
  let toastTimer = null;

  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'bt-toast';
      toastEl.setAttribute('data-bt', '1');
      (document.body || document.documentElement).appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add('bt-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('bt-show'), 2400);
  }

  /* ---------------- 划词翻译 ---------------- */

  let bubble = null;
  let panel = null;
  let port = null;

  function hideSelectionUI() {
    if (bubble) {
      bubble.remove();
      bubble = null;
    }
    if (panel) {
      panel.remove();
      panel = null;
    }
    if (port) {
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
      port = null;
    }
  }

  function showBubble(rect, text) {
    hideSelectionUI();
    const b = document.createElement('div');
    b.className = 'bt-bubble';
    b.setAttribute('data-bt', '1');
    b.textContent = '译';
    b.style.top = Math.min(window.innerHeight - 60, rect.bottom + 8) + 'px';
    b.style.left = Math.min(window.innerWidth - 60, rect.left) + 'px';
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPanel(rect, text);
    });
    document.body.appendChild(b);
    bubble = b;
  }

  const MODES = [
    { id: 'translate', label: '翻译' },
    { id: 'explain', label: '解释' },
    { id: 'polish', label: '润色' },
    { id: 'summary', label: '摘要' }
  ];

  function openPanel(rect, text, mode = 'translate') {
    hideSelectionUI();
    const p = document.createElement('div');
    p.className = 'bt-panel';
    p.setAttribute('data-bt', '1');

    const head = document.createElement('div');
    head.className = 'bt-panel-head';
    const title = document.createElement('span');
    title.textContent = '双译';
    const close = document.createElement('button');
    close.textContent = '×';
    close.className = 'bt-panel-close';
    close.addEventListener('click', hideSelectionUI);
    head.appendChild(title);
    head.appendChild(close);

    const tabs = document.createElement('div');
    tabs.className = 'bt-panel-tabs';

    const body = document.createElement('div');
    body.className = 'bt-panel-body';
    body.textContent = '处理中…';

    let currentPort = null;

    function run(m) {
      if (currentPort) {
        try {
          currentPort.disconnect();
        } catch {
          /* ignore */
        }
      }
      body.classList.remove('bt-panel-error');
      body.textContent = '处理中…';
      const pr = chrome.runtime.connect({ name: 'bt-stream' });
      currentPort = pr;
      port = pr;
      pr.onMessage.addListener((msg) => {
        if (msg.type === 'delta' || msg.type === 'done') {
          body.textContent = msg.text || '';
        } else if (msg.type === 'error') {
          body.textContent = '失败：' + msg.message;
          body.classList.add('bt-panel-error');
        }
      });
      pr.postMessage({
        type: 'start',
        text,
        opts: { to: state.targetLang, from: state.sourceLang, mode: m }
      });
    }

    const buttons = [];
    for (const m of MODES) {
      const b = document.createElement('button');
      b.className = 'bt-tab' + (m.id === mode ? ' bt-tab-on' : '');
      b.textContent = m.label;
      b.addEventListener('click', () => {
        if (b.classList.contains('bt-tab-on')) return;
        buttons.forEach((x) => x.classList.remove('bt-tab-on'));
        b.classList.add('bt-tab-on');
        run(m.id);
      });
      buttons.push(b);
      tabs.appendChild(b);
    }

    p.appendChild(head);
    p.appendChild(tabs);
    p.appendChild(body);

    const left = Math.max(8, Math.min(window.innerWidth - 380, rect.left));
    const top = Math.max(8, Math.min(window.innerHeight - 240, rect.bottom + 10));
    p.style.left = left + 'px';
    p.style.top = top + 'px';

    document.body.appendChild(p);
    panel = p;

    run(mode);
  }

  document.addEventListener('mouseup', (e) => {
    if (e.target && e.target.closest && e.target.closest('.bt-panel,.bt-bubble')) return;
    if (!state.selectionOn) return;
    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel ? String(sel).trim() : '';
      if (!text || text.length > 1200) {
        hideSelectionUI();
        return;
      }
      let rect;
      try {
        rect = sel.getRangeAt(0).getBoundingClientRect();
      } catch {
        return;
      }
      if (!rect || (!rect.width && !rect.height)) return;
      showBubble(rect, text);
    }, 10);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideSelectionUI();
  });

  document.addEventListener('mousedown', (e) => {
    if (e.target && e.target.closest && e.target.closest('.bt-panel,.bt-bubble')) return;
    if (panel || bubble) hideSelectionUI();
  });

  /* ---------------- 悬停取词（按住 Alt 划过） ---------------- */

  let hoverTip = null;
  let hoverTimer = null;
  let hoverSeq = 0;
  let lastX = 0;
  let lastY = 0;
  const hoverCache = new Map();

  function hideHoverTip() {
    if (hoverTip) {
      hoverTip.remove();
      hoverTip = null;
    }
  }

  function wordAtPoint(x, y) {
    let node = null;
    let off = 0;
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p) {
        node = p.offsetNode;
        off = p.offset;
      }
    } else if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      if (r) {
        node = r.startContainer;
        off = r.startOffset;
      }
    }
    if (!node || node.nodeType !== 3) return '';
    if (node.parentElement && node.parentElement.closest('.bt-target,[data-bt]')) return '';
    const t = node.textContent || '';
    if (!t.trim()) return '';
    if (/[\u4e00-\u9fff]/.test(t)) {
      const s = Math.max(0, off - 2);
      return t.slice(s, Math.min(t.length, off + 3)).replace(/\s+/g, '');
    }
    const re = /[A-Za-z][A-Za-z'-]*/g;
    let m;
    while ((m = re.exec(t))) {
      if (m.index <= off && off <= m.index + m[0].length) return m[0];
      if (m.index > off) break;
    }
    return '';
  }

  function showHoverTip(text) {
    if (!hoverTip) {
      hoverTip = document.createElement('div');
      hoverTip.className = 'bt-hover-tip';
      hoverTip.setAttribute('data-bt', '1');
      document.body.appendChild(hoverTip);
    }
    hoverTip.textContent = text;
    const w = hoverTip.offsetWidth;
    const h = hoverTip.offsetHeight;
    hoverTip.style.left = Math.min(window.innerWidth - w - 12, lastX + 14) + 'px';
    hoverTip.style.top = Math.min(window.innerHeight - h - 12, lastY + 18) + 'px';
  }

  function lookupWord(word) {
    const key = state.targetLang + '|' + word;
    if (hoverCache.has(key)) {
      showHoverTip(hoverCache.get(key));
      return;
    }
    const seq = ++hoverSeq;
    showHoverTip('…');
    let out = '';
    let pr = null;
    try {
      pr = chrome.runtime.connect({ name: 'bt-stream' });
    } catch {
      showHoverTip('不可用');
      return;
    }
    pr.onMessage.addListener((msg) => {
      if (seq !== hoverSeq) {
        try {
          pr.disconnect();
        } catch {
          /* ignore */
        }
        return;
      }
      if (msg.type === 'delta' || msg.type === 'done') {
        out = msg.text || '';
        showHoverTip(out);
        if (msg.type === 'done' && out) hoverCache.set(key, out);
      } else if (msg.type === 'error') {
        showHoverTip('翻译失败');
        console.warn('[bt-hover] fail', msg.message || '');
      }
    });
    pr.postMessage({
      type: 'start',
      text: word,
      opts: { to: state.targetLang, from: state.sourceLang, mode: 'translate' }
    });
  }

  document.addEventListener('mousemove', (e) => {
    lastX = e.clientX;
    lastY = e.clientY;
    if (!state.hoverTranslate || !e.altKey) {
      clearTimeout(hoverTimer);
      hideHoverTip();
      return;
    }
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      const w = wordAtPoint(lastX, lastY);
      if (!w || w.length < 2) {
        hideHoverTip();
        return;
      }
      lookupWord(w);
    }, 300);
  });

  window.addEventListener('scroll', hideHoverTip, { passive: true });

  /* ---------------- 消息 ---------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    switch (msg.type) {
      case 'TOGGLE':
        if (state.enabled) restore();
        else start();
        sendResponse({ ok: true, enabled: state.enabled });
        break;
      case 'TOGGLE_ONLY':
        state.onlyTranslation = !state.onlyTranslation;
        applyOnlyMode();
        sendResponse({ ok: true, onlyTranslation: state.onlyTranslation });
        break;
      case 'SET_ONLY':
        state.onlyTranslation = !!msg.value;
        applyOnlyMode();
        sendResponse({ ok: true, onlyTranslation: state.onlyTranslation });
        break;
      case 'STATE':
        sendResponse({
          ok: true,
          enabled: state.enabled,
          onlyTranslation: state.onlyTranslation,
          count: translatedCount,
          total: paras.length
        });
        break;
      case 'APPLY_CONFIG': {
        const c = msg.config || {};
        const nextLang = c.targetLang || state.targetLang;
        const nextSrc = c.sourceLang || state.sourceLang;
        const needRestart =
          nextLang !== state.targetLang ||
          nextSrc !== state.sourceLang ||
          (c.activeServiceId && c.activeServiceId !== state.serviceId) ||
          (c.activeExpertId && c.activeExpertId !== state.expertId);
        state.targetLang = nextLang;
        state.sourceLang = nextSrc;
        if (c.activeServiceId) state.serviceId = c.activeServiceId;
        if (c.activeExpertId) state.expertId = c.activeExpertId;
        state.minChars = Number(c.minChars) || 2;
        state.lazyScreens = Number(c.lazyScreens) || 1.5;
        state.theme = c.theme || 'plain';
        if (typeof c.enableContext === 'boolean') state.enableContext = c.enableContext;
        if (typeof c.refineOn === 'boolean') state.refineOn = c.refineOn;
        if (c.refineChars) state.refineChars = Number(c.refineChars) || 1200;
        if (typeof c.selectionOn === 'boolean') state.selectionOn = c.selectionOn;
        if (typeof c.hoverTranslate === 'boolean') {
          state.hoverTranslate = c.hoverTranslate;
          if (!state.hoverTranslate) hideHoverTip();
        }
        document.documentElement.setAttribute('data-bt-theme', state.theme);
        if (typeof c.onlyTranslation === 'boolean') state.onlyTranslation = c.onlyTranslation;
        if (state.enabled && needRestart) {
          // 语言或服务/专家变了：清空重来
          restore();
          start();
        }
        sendResponse({ ok: true });
        break;
      }
      case 'TRANSLATE_SELECTION': {
        const text = String(window.getSelection() || '').trim();
        if (!text) {
          sendResponse({ ok: false });
          break;
        }
        let rect = { left: 40, bottom: 80, top: 40, width: 0, height: 0 };
        try {
          const r = window.getSelection().getRangeAt(0).getBoundingClientRect();
          if (r && r.width) rect = r;
        } catch {
          /* ignore */
        }
        openPanel(rect, text);
        sendResponse({ ok: true });
        break;
      }
      default:
        return false;
    }
    return true;
  });

  /* ---------------- 初始化 ---------------- */

  chrome.runtime
    .sendMessage({ type: 'GET_CONFIG' })
    .then((resp) => {
      if (resp && resp.ok && resp.config) {
        const c = resp.config;
        state.targetLang = c.targetLang || state.targetLang;
        state.sourceLang = c.sourceLang || state.sourceLang;
        state.serviceId = c.activeServiceId || '';
        state.expertId = c.activeExpertId || '';
        state.minChars = Number(c.minChars) || 2;
        state.lazyScreens = Number(c.lazyScreens) || 1.5;
        state.onlyTranslation = !!c.onlyTranslation;
        state.theme = c.theme || 'plain';
        state.enableContext = c.enableContext !== false;
        state.refineOn = !!c.refineOn;
        state.refineChars = Number(c.refineChars) || 1200;
        state.selectionOn = c.selectionOn !== false;
        state.hoverTranslate = !!c.hoverTranslate;
        document.documentElement.setAttribute('data-bt-theme', state.theme);
      }
    })
    .catch(() => {});
})();

