const $ = (id) => document.getElementById(id);

let cfg = null;
let tabId = null;
let textPort = null;

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function setMsg(text, isError) {
  const el = $('msg');
  el.textContent = text || '';
  el.className = 'msg' + (isError ? ' err' : '');
  if (text) setTimeout(() => (el.textContent = ''), 3000);
}

async function loadConfig() {
  const resp = await chrome.runtime.sendMessage({ type: 'GET_CONFIG' });
  cfg = (resp && resp.config) || {};
}

/* ---------------- 填充 ---------------- */

function fillSelectors() {
  $('sourceLang').value = cfg.sourceLang || 'auto';
  $('targetLang').value = cfg.targetLang || 'zh-CN';
  $('termsOn').checked = cfg.termsOn !== false;
  $('refineOn').checked = !!cfg.refineOn;

  const sel = $('service');
  sel.innerHTML = '';
  (cfg.services || []).forEach((s) => {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.model ? `${s.name} · ${s.model}` : s.name;
    sel.appendChild(o);
  });
  sel.value = cfg.activeServiceId;

  const ex = $('expert');
  ex.innerHTML = '';
  (cfg.experts || []).forEach((e) => {
    const o = document.createElement('option');
    o.value = e.id;
    o.textContent = e.name;
    ex.appendChild(o);
  });
  ex.value = cfg.activeExpertId || (cfg.experts && cfg.experts[0] && cfg.experts[0].id) || '';

  paintTiles();
}

function paintTiles() {
  $('tileSelect').classList.toggle('on', cfg.selectionOn !== false);
  $('tileHover').classList.toggle('on', !!cfg.hoverTranslate);
  $('tileOnly').classList.toggle('on', !!cfg.onlyTranslation);
  $('tileText').classList.toggle('on', !$('textbox').hidden);
}

/* ---------------- 与页面通信 ---------------- */

async function refreshState() {
  const btn = $('toggle');
  const dot = $('dot');
  const stat = $('stat');

  if (!tabId) {
    btn.textContent = '当前页面不可用';
    btn.disabled = true;
    dot.className = 'dot';
    return;
  }

  try {
    const st = await chrome.tabs.sendMessage(tabId, { type: 'STATE' });
    if (st && st.ok) {
      btn.disabled = false;
      if (st.enabled) {
        btn.innerHTML = '还原原文 <span class="kbd">Alt+A</span>';
        btn.classList.add('on');
        dot.className = 'dot on';
        stat.textContent = `已翻译 ${st.count} / ${st.total} 段`;
      } else {
        btn.innerHTML = '翻译 <span class="kbd">Alt+A</span>';
        btn.classList.remove('on');
        dot.className = 'dot';
        stat.textContent = '';
      }
      if (typeof st.onlyTranslation === 'boolean') {
        cfg.onlyTranslation = st.onlyTranslation;
        paintTiles();
      }
      return;
    }
  } catch {
    /* content script 尚未注入 */
  }

  btn.disabled = false;
  btn.innerHTML = '翻译 <span class="kbd">Alt+A</span>';
  dot.className = 'dot';
  stat.textContent = '';
}

async function applyToTab() {
  if (!tabId) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'APPLY_CONFIG', config: cfg });
  } catch {
    /* ignore */
  }
}

async function save(patch) {
  const resp = await chrome.runtime.sendMessage({ type: 'SET_CONFIG', patch });
  cfg = (resp && resp.config) || cfg;
  await applyToTab();
}

/* ---------------- 事件 ---------------- */

$('toggle').addEventListener('click', async () => {
  if (!tabId) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'TOGGLE' });
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tabId, { type: 'TOGGLE' });
    } catch (e) {
      setMsg('当前页面不允许注入脚本', true);
      return;
    }
  }
  setTimeout(refreshState, 200);
});

$('sourceLang').addEventListener('change', async (e) => {
  await save({ sourceLang: e.target.value });
  setMsg('已切换源语言');
});

$('targetLang').addEventListener('change', async (e) => {
  await save({ targetLang: e.target.value });
  setMsg('已切换目标语言');
});

$('swap').addEventListener('click', async () => {
  const src = $('sourceLang').value;
  const tgt = $('targetLang').value;
  if (src === 'auto') {
    $('sourceLang').value = tgt;
    $('targetLang').value = 'en';
  } else {
    $('sourceLang').value = tgt;
    $('targetLang').value = src;
  }
  await save({ sourceLang: $('sourceLang').value, targetLang: $('targetLang').value });
  setMsg('已交换');
});

$('service').addEventListener('change', async (e) => {
  await save({ activeServiceId: e.target.value });
  setMsg('已切换服务');
});

$('expert').addEventListener('change', async (e) => {
  await save({ activeExpertId: e.target.value });
  setMsg('已切换专家');
});

$('termsOn').addEventListener('change', async (e) => {
  await save({ termsOn: e.target.checked });
  setMsg(e.target.checked ? '术语库已启用' : '术语库已关闭');
});

$('refineOn').addEventListener('change', async (e) => {
  await save({ refineOn: e.target.checked });
  setMsg(e.target.checked ? 'AI 精翻已开：下页先通读全文' : 'AI 精翻已关');
});

$('tileSelect').addEventListener('click', async () => {
  const next = cfg.selectionOn === false;
  cfg.selectionOn = next;
  paintTiles();
  await save({ selectionOn: next });
  setMsg(next ? '划词翻译已开' : '划词翻译已关');
});

$('tileHover').addEventListener('click', async () => {
  const next = !cfg.hoverTranslate;
  cfg.hoverTranslate = next;
  paintTiles();
  await save({ hoverTranslate: next });
  setMsg(next ? '按住 Alt 划过文字试试' : '悬停取词已关');
});

$('tileOnly').addEventListener('click', async () => {
  const next = !cfg.onlyTranslation;
  cfg.onlyTranslation = next;
  paintTiles();
  await save({ onlyTranslation: next });
  if (tabId) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'SET_ONLY', value: next });
    } catch {
      /* ignore */
    }
  }
});

$('openOptions').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

/* ---------------- 文本翻译 ---------------- */

function openTextbox() {
  $('textbox').hidden = false;
  $('srcText').focus();
  paintTiles();
}

function closeTextbox() {
  $('textbox').hidden = true;
  $('outText').textContent = '';
  $('outText').className = 'out';
  if (textPort) {
    try {
      textPort.disconnect();
    } catch {
      /* ignore */
    }
    textPort = null;
  }
}

async function runTextTranslate() {
  const text = $('srcText').value.trim();
  if (!text) return;
  const out = $('outText');
  out.className = 'out';
  out.textContent = '翻译中…';

  if (textPort) {
    try {
      textPort.disconnect();
    } catch {
      /* ignore */
    }
  }
  textPort = chrome.runtime.connect({ name: 'bt-stream' });
  const port = textPort;
  port.onMessage.addListener((msg) => {
    if (msg.type === 'delta' || msg.type === 'done') {
      out.textContent = msg.text || '';
    } else if (msg.type === 'error') {
      out.textContent = '失败：' + msg.message;
      out.className = 'out err';
    }
  });
  port.postMessage({
    type: 'start',
    text,
    opts: { to: $('targetLang').value, from: $('sourceLang').value, mode: 'translate' }
  });
}

$('tileText').addEventListener('click', () => {
  if ($('textbox').hidden) openTextbox();
  else closeTextbox();
});

$('srcText').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    runTextTranslate();
  }
});

/* ---------------- 启动 ---------------- */

(async () => {
  const tab = await getActiveTab();
  tabId = tab && tab.id;
  await loadConfig();
  fillSelectors();
  await refreshState();
  setInterval(refreshState, 1500);
})();
