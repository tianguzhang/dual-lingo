const $ = (id) => document.getElementById(id);

let cfg = null;

function el(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return n;
}

function field(label, input) {
  return el('label', { class: 'field' }, [el('span', { text: label }), input]);
}

function makeInput(value, type = 'text', extra = {}) {
  const i = el('input', { type, ...extra });
  i.value = value == null ? '' : value;
  return i;
}

/* ---------------- 服务卡片 ---------------- */

let serviceSeq = 0;

function newService() {
  return {
    id: 'svc-' + Date.now() + '-' + ++serviceSeq,
    name: '新服务',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiKey: '',
    model: '',
    temperature: 0,
    maxTokens: 2048,
    batchSize: 4,
    maxChars: 900,
    concurrency: 2,
    lockTerms: true,
    keepAlive: '30m'
  };
}

function serviceCard(svc, isActive) {
  const card = el('div', { class: 'svc', 'data-id': svc.id });

  const head = el('div', { class: 'svc-head' }, [
    el('span', { class: 'svc-name', text: svc.name || '未命名' }),
    isActive ? el('span', { class: 'tag', text: '默认' }) : null
  ]);

  const nameInput = makeInput(svc.name);
  nameInput.dataset.k = 'name';
  nameInput.addEventListener('input', () => {
    head.querySelector('.svc-name').textContent = nameInput.value || '未命名';
  });

  const kindSel = el('select', { 'data-k': 'kind' }, [
    el('option', { value: 'ollama', text: 'Ollama 原生' }),
    el('option', { value: 'openai', text: 'OpenAI 兼容' })
  ]);
  kindSel.value = svc.kind || 'openai';

  const baseInput = makeInput(svc.baseUrl);
  baseInput.dataset.k = 'baseUrl';
  const keyInput = makeInput(svc.apiKey, 'password');
  keyInput.dataset.k = 'apiKey';
  const modelInput = makeInput(svc.model);
  modelInput.dataset.k = 'model';
  modelInput.setAttribute('list', 'models-' + svc.id);

  const datalist = el('datalist', { id: 'models-' + svc.id });

  const pullBtn = el('button', { class: 'btn small', type: 'button', text: '拉取模型' });
  pullBtn.addEventListener('click', async () => {
    pullBtn.disabled = true;
    pullBtn.textContent = '拉取中…';
    const resp = await chrome.runtime.sendMessage({
      type: 'LIST_MODELS',
      service: collectService(card)
    });
    pullBtn.disabled = false;
    pullBtn.textContent = '拉取模型';
    if (resp && resp.ok) {
      datalist.innerHTML = '';
      for (const m of resp.models) datalist.appendChild(el('option', { value: m }));
      if (!modelInput.value && resp.models.length) modelInput.value = resp.models[0];
      status(card, `找到 ${resp.models.length} 个模型`);
    } else {
      status(card, (resp && resp.error) || '拉取失败', true);
    }
  });

  const testBtn = el('button', { class: 'btn small', type: 'button', text: '测试' });
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testBtn.textContent = '测试中…';
    const resp = await chrome.runtime.sendMessage({
      type: 'TEST',
      service: collectService(card)
    });
    testBtn.disabled = false;
    testBtn.textContent = '测试';
    if (resp && resp.ok) status(card, '通了：' + String(resp.text || '').slice(0, 20));
    else status(card, (resp && resp.error) || '失败', true);
  });

  const delBtn = el('button', { class: 'btn small danger', type: 'button', text: '删除' });
  delBtn.addEventListener('click', () => {
    card.remove();
  });

  const statusEl = el('span', { class: 'svc-status' });
  card._status = statusEl;

  const lockSel = el('select', { 'data-k': 'lockTerms' }, [
    el('option', { value: 'lock', text: '占位符锁定（推荐本地模型）' }),
    el('option', { value: 'soft', text: '提示词术语表（云模型）' })
  ]);
  lockSel.value = svc.lockTerms === false ? 'soft' : 'lock';

  const grid = el('div', { class: 'svc-grid' }, [
    field('名称', nameInput),
    field('类型', kindSel),
    field('接口地址', baseInput),
    field('API Key', keyInput),
    field('模型', el('div', { class: 'with-btn' }, [modelInput, pullBtn, datalist])),
    field('术语锁定方式', lockSel),
    field('模型保活（Ollama）', makeInput(svc.keepAlive || '30m', 'text', { 'data-k': 'keepAlive' })),
    field('每批段数', makeInput(svc.batchSize, 'number', { min: 1, max: 20, 'data-k': 'batchSize' })),
    field('每批最大字符', makeInput(svc.maxChars, 'number', { min: 100, max: 8000, 'data-k': 'maxChars' })),
    field('并发请求数', makeInput(svc.concurrency, 'number', { min: 1, max: 8, 'data-k': 'concurrency' })),
    field('temperature', makeInput(svc.temperature, 'number', { min: 0, max: 2, step: 0.1, 'data-k': 'temperature' })),
    field('max_tokens', makeInput(svc.maxTokens, 'number', { min: 128, max: 32768, 'data-k': 'maxTokens' }))
  ]);

  const actions = el('div', { class: 'svc-actions' }, [testBtn, delBtn, statusEl]);

  card.appendChild(head);
  card.appendChild(grid);
  card.appendChild(actions);
  return card;
}

function status(card, text, isError) {
  const s = card._status;
  if (!s) return;
  s.textContent = text || '';
  s.className = 'svc-status' + (isError ? ' err' : '');
  if (text) setTimeout(() => (s.textContent = ''), 4000);
}

function collectService(card) {
  const get = (k) => {
    const n = card.querySelector(`[data-k="${k}"]`);
    if (!n) return undefined;
    if (n.type === 'number') return Number(n.value);
    return n.value;
  };
  return {
    id: card.dataset.id,
    name: get('name') || '未命名',
    kind: get('kind'),
    baseUrl: get('baseUrl'),
    apiKey: get('apiKey'),
    model: get('model'),
    temperature: get('temperature'),
    maxTokens: get('maxTokens'),
    batchSize: get('batchSize'),
    maxChars: get('maxChars'),
    concurrency: get('concurrency'),
    lockTerms: get('lockTerms') !== 'soft',
    keepAlive: get('keepAlive') || '30m'
  };
}

function renderServices() {
  const box = $('services');
  box.innerHTML = '';
  (cfg.services || []).forEach((s) => {
    box.appendChild(serviceCard(s, s.id === cfg.activeServiceId));
  });
  fillAuxSelect();
}

function fillAuxSelect() {
  const sel = $('auxService');
  if (!sel) return;
  const keep = sel.value || cfg.auxServiceId || '';
  sel.innerHTML = '';
  const follow = el('option', { value: '', text: '跟随主服务' });
  sel.appendChild(follow);
  document.querySelectorAll('.svc:not(.expert):not(.glossary)').forEach((card) => {
    const nameInput = card.querySelector('[data-k="name"]');
    const o = el('option', {
      value: card.dataset.id,
      text: (nameInput && nameInput.value) || '未命名服务'
    });
    sel.appendChild(o);
  });
  sel.value = keep;
}

/* ---------------- 专家 ---------------- */

function expertCard(e) {
  const card = el('div', { class: 'svc expert', 'data-id': e.id });

  const radio = el('input', { type: 'radio', name: 'activeExpert' });
  radio.checked = e.id === cfg.activeExpertId;

  const nameInput = makeInput(e.name, 'text', { 'data-k': 'name' });
  const delBtn = el('button', { class: 'btn small danger', type: 'button', text: '删除' });
  delBtn.addEventListener('click', () => card.remove());

  const head = el('div', { class: 'svc-head' }, [
    el('label', { class: 'inline-radio' }, [radio, el('span', { text: '使用中' })]),
    nameInput,
    e.builtin ? el('span', { class: 'tag', text: '内置' }) : null,
    e.builtin ? null : delBtn
  ]);

  const prompt = el('textarea', { rows: '3', 'data-k': 'prompt' });
  prompt.value = e.prompt || '';
  prompt.placeholder = '留空表示不加风格约束，用通用译法';

  card.appendChild(head);
  card.appendChild(field('风格指令（追加到系统提示词）', prompt));
  return card;
}

function renderExperts() {
  const box = $('experts');
  box.innerHTML = '';
  (cfg.experts || []).forEach((e) => box.appendChild(expertCard(e)));
}

/* ---------------- 术语库 ---------------- */

function glossaryCard(g) {
  const card = el('div', { class: 'svc glossary', 'data-id': g.id });

  const on = el('input', { type: 'checkbox', 'data-k': 'enabled' });
  on.checked = g.enabled !== false;

  const nameInput = makeInput(g.name, 'text', { 'data-k': 'name' });

  const delBtn = el('button', { class: 'btn small danger', type: 'button', text: '删除' });
  delBtn.addEventListener('click', () => card.remove());

  const head = el('div', { class: 'svc-head' }, [
    el('label', { class: 'inline-radio' }, [on, el('span', { text: '启用' })]),
    nameInput,
    delBtn
  ]);

  const terms = el('textarea', { rows: '4', 'data-k': 'terms' });
  terms.value = g.terms || '';
  terms.placeholder = '每行一条，原文 = 译文\noptimizer = 优化器\nintermediate representation = 中间表示';

  card.appendChild(head);
  card.appendChild(field('词条', terms));
  return card;
}

function renderGlossaries() {
  const box = $('glossaries');
  box.innerHTML = '';
  (cfg.glossaries || []).forEach((g) => box.appendChild(glossaryCard(g)));
}

/* ---------------- 本地模型检测 / 安装 ---------------- */

let localFound = [];
let localRecommended = 'hy-mt3:1.8b';

async function detectLocal(manual) {
  const box = $('localList');
  box.innerHTML = '<div class="local-empty">检测中…</div>';
  $('pullMsg').textContent = '';
  let resp = null;
  try {
    resp = await chrome.runtime.sendMessage({ type: 'DETECT_LOCAL' });
  } catch (e) {
    box.innerHTML = '<div class="local-empty">检测失败：' + e.message + '</div>';
    return;
  }
  if (!resp || !resp.ok) {
    box.innerHTML = '<div class="local-empty">检测失败：' + ((resp && resp.error) || '未知错误') + '</div>';
    return;
  }
  localFound = resp.found || [];
  localRecommended = resp.recommended || localRecommended;
  renderLocal();
  const status = $('sideStatus');
  const dot = $('sideDot');
  if (status && dot) {
    if (localFound.length) {
      status.textContent = `${localFound.length} 个本地服务在线`;
      dot.classList.add('on');
    } else {
      status.textContent = '本地模型未运行';
      dot.classList.remove('on');
    }
  }
  if (manual && !localFound.length) {
    $('pullMsg').textContent = '没发现本机服务。装了 Ollama 的话，确认它正在运行（ollama serve）。';
  }
}

function renderLocal() {
  const box = $('localList');
  box.innerHTML = '';
  if (!localFound.length) {
    box.innerHTML =
      '<div class="local-empty">没有发现本机服务。装了 Ollama 的话，确认它正在运行（ollama serve 或打开桌面端）。</div>';
    return;
  }
  localFound.forEach((f) => {
    const hasModel = f.models.includes(localRecommended);
    const useBtn = el('button', { class: 'btn small', type: 'button', text: '使用' });
    useBtn.addEventListener('click', () => useLocal(f));

    const actions = [];
    if (f.kind === 'ollama') {
      const ins = el('button', {
        class: 'btn small',
        type: 'button',
        text: hasModel ? '已有 ' + localRecommended : '安装 ' + localRecommended
      });
      if (hasModel) ins.disabled = true;
      else ins.addEventListener('click', () => installModel(f));
      actions.push(ins);
    }
    actions.push(useBtn);

    box.appendChild(
      el('div', { class: 'local-row' }, [
        el('span', { class: 'dot-ok' }),
        el('span', { class: 'nm', text: f.name }),
        el('span', { class: 'addr', text: f.baseUrl }),
        el('span', { class: 'mdl', text: f.models.length ? f.models.slice(0, 3).join('、') : '无模型' }),
        el('span', { class: 'spacer' }),
        ...actions
      ])
    );
  });
}

async function useLocal(f) {
  const resp = await chrome.runtime.sendMessage({ type: 'GET_CONFIG' });
  const cfg0 = resp.config || {};
  const services = [...(cfg0.services || [])];
  const model = f.models.includes(localRecommended) ? localRecommended : f.models[0] || '';
  const norm = (u) => String(u || '').replace(/\/+$/, '');
  const idx = services.findIndex((s) => norm(s.baseUrl) === norm(f.baseUrl));
  let id;
  if (idx >= 0) {
    services[idx] = { ...services[idx], kind: f.kind, model: services[idx].model || model };
    id = services[idx].id;
  } else {
    id = 'local-' + Date.now();
    services.unshift({
      id,
      name: f.name + '（自动检测）',
      kind: f.kind,
      baseUrl: f.baseUrl,
      apiKey: '',
      model,
      temperature: 0,
      maxTokens: 2048,
      batchSize: 4,
      maxChars: 900,
      concurrency: 2,
      lockTerms: true,
      keepAlive: '30m'
    });
  }
  await chrome.runtime.sendMessage({
    type: 'SET_CONFIG',
    patch: { services, activeServiceId: id }
  });
  $('pullMsg').textContent = `已启用 ${f.name}${model ? ' · ' + model : ''}，正在刷新…`;
  setTimeout(() => location.reload(), 500);
}

function installModel(f) {
  const bar = $('pullBar');
  const msg = $('pullMsg');
  bar.style.width = '0%';
  msg.textContent = '连接 Ollama…';
  const port = chrome.runtime.connect({ name: 'bt-pull' });
  port.onMessage.addListener((m) => {
    if (m.type === 'progress') {
      if (m.pct != null) bar.style.width = m.pct + '%';
      const size = m.total
        ? ` (${Math.round(m.completed / 1e6)}/${Math.round(m.total / 1e6)} MB)`
        : '';
      msg.textContent = `${m.status || '下载中'}${m.pct != null ? ' ' + m.pct + '%' : ''}${size}`;
    } else if (m.type === 'done') {
      bar.style.width = '100%';
      try { port.disconnect(); } catch {}
      detectLocal().then(() => {
        $('pullMsg').textContent = '安装完成，已可用';
        setTimeout(() => ($('pullMsg').textContent = ''), 4000);
      });
    } else if (m.type === 'error') {
      msg.textContent = '安装失败：' + m.message;
      try { port.disconnect(); } catch {}
    }
  });
  port.postMessage({ type: 'start', baseUrl: f.baseUrl, model: localRecommended });
}

/* ---------------- 载入 / 保存 ---------------- */

async function load() {
  const resp = await chrome.runtime.sendMessage({ type: 'GET_CONFIG' });
  cfg = (resp && resp.config) || {};
  renderServices();
  renderExperts();
  renderGlossaries();
  $('targetLang').value = cfg.targetLang || 'zh-CN';
  $('auxService').value = cfg.auxServiceId || '';
  $('theme').value = cfg.theme || 'underline';
  $('lazyScreens').value = cfg.lazyScreens ?? 1.5;
  $('minChars').value = cfg.minChars ?? 2;
  $('onlyTranslation').checked = !!cfg.onlyTranslation;
  $('systemPrompt').value = cfg.systemPrompt || '';
  $('userPrompt').value = cfg.userPrompt || '';
  $('enableContext').checked = cfg.enableContext !== false;
  $('contextChars').value = cfg.contextChars ?? 400;
  $('refineOn').checked = !!cfg.refineOn;
  $('refineChars').value = cfg.refineChars ?? 1200;
  $('selectionOn').checked = cfg.selectionOn !== false;
  $('hoverTranslate').checked = !!cfg.hoverTranslate;
  $('cacheEnabled').checked = cfg.cacheEnabled !== false;
  $('cacheDays').value = cfg.cacheDays ?? 30;
  $('aboutVersion').textContent = 'v' + (chrome.runtime.getManifest().version || '1.0.0');
  detectLocal();
}

function collectAll() {
  const cards = Array.from(document.querySelectorAll('.svc:not(.expert):not(.glossary)'));
  const services = cards.map(collectService).filter((s) => s.name && s.baseUrl);
  const activeServiceId =
    (cfg && cfg.activeServiceId && services.some((s) => s.id === cfg.activeServiceId))
      ? cfg.activeServiceId
      : services[0] && services[0].id;

  const experts = Array.from(document.querySelectorAll('.expert')).map((card) => {
    const get = (k) => card.querySelector(`[data-k="${k}"]`);
    const known = (cfg.experts || []).find((x) => x.id === card.dataset.id);
    return {
      id: card.dataset.id,
      name: get('name').value || '未命名专家',
      prompt: get('prompt').value,
      builtin: !!(known && known.builtin)
    };
  });
  const checked = document.querySelector('.expert input[name="activeExpert"]:checked');
  const activeExpertId = checked
    ? checked.closest('.expert').dataset.id
    : (experts[0] && experts[0].id);

  const glossaries = Array.from(document.querySelectorAll('.glossary')).map((card) => {
    const get = (k) => card.querySelector(`[data-k="${k}"]`);
    return {
      id: card.dataset.id,
      name: get('name').value || '未命名术语库',
      enabled: get('enabled').checked,
      terms: get('terms').value
    };
  });

  return {
    services,
    activeServiceId,
    auxServiceId: $('auxService').value || '',
    experts,
    activeExpertId,
    glossaries,
    targetLang: $('targetLang').value,
    theme: $('theme').value,
    lazyScreens: Number($('lazyScreens').value) || 1.5,
    minChars: Number($('minChars').value) || 2,
    onlyTranslation: $('onlyTranslation').checked,
    systemPrompt: $('systemPrompt').value,
    userPrompt: $('userPrompt').value,
    enableContext: $('enableContext').checked,
    contextChars: Number($('contextChars').value) || 400,
    refineOn: $('refineOn').checked,
    refineChars: Number($('refineChars').value) || 1200,
    selectionOn: $('selectionOn').checked,
    hoverTranslate: $('hoverTranslate').checked,
    cacheEnabled: $('cacheEnabled').checked,
    cacheDays: Number($('cacheDays').value) || 30
  };
}

$('addService').addEventListener('click', () => {
  $('services').appendChild(serviceCard(newService(), false));
  fillAuxSelect();
});

$('addExpert').addEventListener('click', () => {
  const n = document.querySelectorAll('.expert').length + 1;
  $('experts').appendChild(
    expertCard({ id: 'exp-' + Date.now(), name: '自定义专家 ' + n, prompt: '' })
  );
});

$('addGlossary').addEventListener('click', () => {
  const n = document.querySelectorAll('.glossary').length + 1;
  $('glossaries').appendChild(
    glossaryCard({ id: 'glo-' + Date.now(), name: '术语库 ' + n, enabled: true, terms: '' })
  );
});

$('detectLocal').addEventListener('click', () => detectLocal(true));

$('save').addEventListener('click', async () => {
  const patch = collectAll();
  if (!patch.services.length) {
    $('saveMsg').textContent = '至少保留一个可用服务';
    $('saveMsg').style.color = '#d9534f';
    return;
  }
  const resp = await chrome.runtime.sendMessage({ type: 'SET_CONFIG', patch });
  if (resp && resp.ok) {
    cfg = { ...cfg, ...patch };
    $('saveMsg').textContent = '已保存';
    $('saveMsg').style.color = '#3fbf6f';
    setTimeout(() => ($('saveMsg').textContent = ''), 2000);
  } else {
    $('saveMsg').textContent = (resp && resp.error) || '保存失败';
    $('saveMsg').style.color = '#d9534f';
  }
});

$('clearCache').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
  $('cacheMsg').textContent = '缓存已清空';
  setTimeout(() => ($('cacheMsg').textContent = ''), 2000);
});

/* ---------------- 标签页路由 ---------------- */

const PANELS = {
  general: ['基本设置', '语言、样式与页面扫描的基本行为'],
  selection: ['划词翻译', '选中即译，解释 / 润色 / 摘要可单独指定服务'],
  hover: ['悬停取词', '按住 Alt 划过单词，光标旁出译词'],
  service: ['翻译服务', '本地模型自动检测、一键安装，以及自定义接口'],
  expert: ['AI 专家', '给翻译加一层风格，不动核心规则'],
  terms: ['AI 术语库', '术语先替换成占位符，回来再还原'],
  refine: ['AI 精翻', '开译前先通读全文，产出摘要与术语表'],
  prompt: ['提示词', '前文参考与系统 / 用户提示词'],
  cache: ['缓存与诊断', '本地缓存、清理与自查'],
  io: ['导入 / 导出', '把整套配置备份成一个 JSON'],
  about: ['关于', '这个扩展是怎么工作的']
};

function showPanel(name) {
  const key = PANELS[name] ? name : 'general';
  for (const p of document.querySelectorAll('.panel')) {
    p.classList.toggle('on', p.dataset.panel === key);
  }
  for (const a of document.querySelectorAll('.nav a')) {
    a.classList.toggle('on', a.dataset.panel === key);
  }
  const [title, sub] = PANELS[key];
  $('pageTitle').textContent = title;
  $('pageSub').textContent = sub;
  window.scrollTo({ top: 0 });
}

function initRouter() {
  for (const a of document.querySelectorAll('.nav a')) {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const name = a.dataset.panel;
      history.replaceState(null, '', '#' + name);
      showPanel(name);
    });
  }
  window.addEventListener('hashchange', () => showPanel(location.hash.slice(1)));
  showPanel(location.hash.slice(1));
}

/* ---------------- 导入 / 导出 ---------------- */

$('exportBtn').addEventListener('click', async () => {
  const resp = await chrome.runtime.sendMessage({ type: 'GET_CONFIG' });
  const data = (resp && resp.config) || {};
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `dual-lingo-config-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  $('ioMsg').textContent = '已导出';
  setTimeout(() => ($('ioMsg').textContent = ''), 2500);
});

$('importBtn').addEventListener('click', () => $('importFile').click());

$('importFile').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    const text = await f.text();
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') throw new Error('不是有效的配置');
    const resp = await chrome.runtime.sendMessage({ type: 'SET_CONFIG', patch: data });
    if (resp && resp.ok) {
      $('ioMsg').textContent = '已导入，正在刷新…';
      setTimeout(() => location.reload(), 600);
    } else {
      throw new Error((resp && resp.error) || '导入失败');
    }
  } catch (err) {
    $('ioMsg').textContent = '导入失败：' + err.message;
    $('ioMsg').style.color = '#d9534f';
  } finally {
    e.target.value = '';
  }
});

$('openTestPage').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('test-page.html') }).catch(() => {
    $('diagMsg').textContent = '这个版本没有内置测试页，随便开一个英文网页试也行';
  });
});

load().then(initRouter);
