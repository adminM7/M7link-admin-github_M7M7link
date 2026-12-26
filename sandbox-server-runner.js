// =========================================================================
// sandbox-server-runner.js — M7 In-Browser Project Server Runner (v8)
// รันโค้ด Server ของโปรเจกต์ที่คนอื่นสร้างในเว็บ M7 ได้โดยตรง
// แบบไม่พึ่งเซิร์ฟเวอร์ภายนอกเลย (Zero External Server)
// =========================================================================
(function (global) {
  'use strict';

  const STORE_PREFIX = 'm7_proj_server_v8_';

  function projectKey() {
    return String(global.currentProjectId || global.currentShortSlug || global.currentProjectName || 'default')
      .replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  function loadDb(pk) {
    try {
      const raw = global.localStorage ? global.localStorage.getItem(STORE_PREFIX + pk + '_db') : null;
      return raw ? JSON.parse(raw) : { items: [], users: [], posts: [] };
    } catch (e) {
      return { items: [], users: [], posts: [] };
    }
  }

  function saveDb(pk, db) {
    try {
      if (global.localStorage) global.localStorage.setItem(STORE_PREFIX + pk + '_db', JSON.stringify(db));
    } catch (e) {}
  }

  function loadServerCode(pk) {
    try {
      return (global.localStorage && global.localStorage.getItem(STORE_PREFIX + pk + '_code')) || '';
    } catch (e) { return ''; }
  }

  function saveServerCode(pk, code) {
    try {
      if (global.localStorage) global.localStorage.setItem(STORE_PREFIX + pk + '_code', String(code || ''));
    } catch (e) {}
  }

  const DEFAULT_TEMPLATE = `// ตัวอย่างโค้ด Server ของโปรเจกต์ (รันใน M7 ทันที ไม่ใช้ Server ภายนอก)
// มีตัวแปร app (คล้าย Express) และ db (บันทึกลงเครื่องอัตโนมัติ) พร้อมใช้

app.get('/api/hello', (req, res) => {
  res.json({ ok: true, message: 'สวัสดีจาก Server ของโปรเจกต์นี้ใน M7!', query: req.query });
});

app.get('/api/items', (req, res) => {
  res.json({ ok: true, data: db.get('items') });
});

app.post('/api/items', (req, res) => {
  const item = db.add('items', req.body || {});
  res.status(201).json({ ok: true, data: item });
});

app.delete('/api/items', (req, res) => {
  db.clear('items');
  res.json({ ok: true, cleared: true });
});
`;

  // Per-project compiled runtime registry
  const runtimes = {};

  function compileRuntime(pk, code) {
    const routes = [];
    const logs = [];
    const dbState = loadDb(pk);

    const dbApi = {
      get: (col) => Array.isArray(dbState[col]) ? dbState[col] : [],
      set: (col, arr) => { dbState[col] = Array.isArray(arr) ? arr : []; saveDb(pk, dbState); return dbState[col]; },
      add: (col, doc) => {
        if (!Array.isArray(dbState[col])) dbState[col] = [];
        const rec = Object.assign({ id: 'rec_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString() }, doc || {});
        dbState[col].push(rec);
        saveDb(pk, dbState);
        return rec;
      },
      clear: (col) => { dbState[col] = []; saveDb(pk, dbState); },
      all: () => dbState
    };

    const appApi = {
      get: (path, handler) => routes.push({ method: 'GET', path, handler }),
      post: (path, handler) => routes.push({ method: 'POST', path, handler }),
      put: (path, handler) => routes.push({ method: 'PUT', path, handler }),
      patch: (path, handler) => routes.push({ method: 'PATCH', path, handler }),
      delete: (path, handler) => routes.push({ method: 'DELETE', path, handler }),
      use: () => {}
    };

    const consoleApi = {
      log: (...args) => logs.unshift({ at: new Date().toISOString(), level: 'log', msg: args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ') }),
      error: (...args) => logs.unshift({ at: new Date().toISOString(), level: 'error', msg: args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ') })
    };

    let error = null;
    try {
      const fn = new Function('app', 'db', 'console', code);
      fn(appApi, dbApi, consoleApi);
    } catch (e) {
      error = String(e && e.message || e);
    }

    const rt = { pk, routes, logs, dbApi, error, running: !error, updatedAt: new Date().toISOString() };
    runtimes[pk] = rt;
    return rt;
  }

  function matchRoute(rt, method, pathname) {
    const m = String(method || 'GET').toUpperCase();
    return (rt.routes || []).find(r => r.method === m && r.path === pathname) || null;
  }

  async function dispatch(pk, method, rawUrl, bodyText, headers) {
    let rt = runtimes[pk];
    if (!rt) {
      const savedCode = loadServerCode(pk);
      if (savedCode) rt = compileRuntime(pk, savedCode);
    }
    if (!rt || !rt.running) return null;

    let pathname = rawUrl;
    const query = {};
    try {
      const u = new URL(rawUrl, global.location ? global.location.origin : 'http://localhost');
      pathname = u.pathname;
      u.searchParams.forEach((v, k) => { query[k] = v; });
    } catch (e) {
      pathname = String(rawUrl || '').split('?')[0];
    }

    const route = matchRoute(rt, method, pathname);
    if (!route) return null;

    let parsedBody = null;
    if (bodyText) {
      try { parsedBody = JSON.parse(bodyText); } catch (e) { parsedBody = bodyText; }
    }

    let statusCode = 200;
    let resHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Project-Server': pk };
    let resBody = '';

    const res = {
      status(code) { statusCode = Number(code || 200); return res; },
      setHeader(k, v) { resHeaders[k] = v; return res; },
      json(obj) { resHeaders['Content-Type'] = 'application/json; charset=utf-8'; resBody = JSON.stringify(obj); return res; },
      send(val) {
        if (typeof val === 'object' && val !== null) return res.json(val);
        resHeaders['Content-Type'] = 'text/plain; charset=utf-8';
        resBody = String(val ?? '');
        return res;
      }
    };

    const req = { method: String(method || 'GET').toUpperCase(), path: pathname, query, headers: headers || {}, body: parsedBody };

    try {
      await route.handler(req, res);
    } catch (e) {
      statusCode = 500;
      resBody = JSON.stringify({ ok: false, error: String(e && e.message || e) });
    }

    rt.logs.unshift({ at: new Date().toISOString(), level: 'http', msg: `${req.method} ${pathname} → ${statusCode}` });
    if (rt.logs.length > 100) rt.logs.length = 100;

    return { status: statusCode, headers: resHeaders, bodyText: resBody };
  }

  // Intercept /api/* BEFORE external/mock fallback if current project has a running server.js
  if (typeof global.fetch === 'function' && !global.__M7_SANDBOX_RUNNER_FETCH__) {
    global.__M7_SANDBOX_RUNNER_FETCH__ = true;
    const origFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      let pathname = url;
      try {
        const u = new URL(url, global.location ? global.location.origin : 'http://localhost');
        if (u.origin !== (global.location && global.location.origin)) return origFetch(input, init);
        pathname = u.pathname;
      } catch (e) {}

      if (pathname.startsWith('/api/')) {
        const pk = projectKey();
        const method = (init && init.method) || (typeof input === 'object' && input && input.method) || 'GET';
        const bodyText = init && typeof init.body === 'string' ? init.body : '';
        return dispatch(pk, method, url, bodyText, (init && init.headers) || {}).then(r => {
          if (r && typeof Response !== 'undefined') {
            return new Response(r.bodyText, { status: r.status, headers: r.headers });
          }
          return origFetch(input, init);
        });
      }
      return origFetch(input, init);
    };
  }

  const Runner = {
    version: '8.0.0',
    startFromCode: function (code, pk) {
      const key = pk || projectKey();
      saveServerCode(key, code);
      return compileRuntime(key, code);
    },
    stop: function (pk) {
      const key = pk || projectKey();
      if (runtimes[key]) runtimes[key].running = false;
    },
    getRuntime: function (pk) { return runtimes[pk || projectKey()] || null; },
    getCode: function (pk) { return loadServerCode(pk || projectKey()) || DEFAULT_TEMPLATE; },
    test: function (method, path, bodyText, pk) {
      return dispatch(pk || projectKey(), method, path, bodyText || '', {});
    },
    openModal: function () {
      let modal = global.document && global.document.getElementById('m7ProjectServerModal');
      if (!modal && global.document) {
        modal = global.document.createElement('div');
        modal.id = 'm7ProjectServerModal';
        modal.className = 'modal-backdrop';
        modal.innerHTML = `
          <div class="modal" style="max-width:760px;">
            <div class="modal-head">
              <span>⚡ รัน Server ของโปรเจกต์ใน M7 (ไม่ใช้ Server ภายนอก)</span>
              <button onclick="document.getElementById('m7ProjectServerModal').classList.remove('open')">✕</button>
            </div>
            <div class="modal-body" id="m7ProjectServerBody"></div>
          </div>`;
        global.document.body.appendChild(modal);
      }
      Runner.renderModal();
      modal.classList.add('open');
    },
    renderModal: function () {
      const body = global.document && global.document.getElementById('m7ProjectServerBody');
      if (!body) return;
      const pk = projectKey();
      const rt = runtimes[pk];
      const code = Runner.getCode(pk);
      const statusHtml = rt && rt.running
        ? `<span style="color:#34d399;font-weight:700;">● กำลังรัน (${rt.routes.length} routes)</span>`
        : (rt && rt.error ? `<span style="color:#f87171;font-weight:700;">✖ Error: ${rt.error}</span>` : `<span style="color:#94a3b8;">● ยังไม่ได้รัน</span>`);

      const logsHtml = rt && rt.logs.length
        ? rt.logs.slice(0, 20).map(l => `<div style="font-size:11px;font-family:monospace;padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.06);">[${l.at.slice(11,19)}] ${l.msg}</div>`).join('')
        : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มี Log</div>';

      body.innerHTML = `
        <div class="info-box">
          โปรเจกต์: <code>${pk}</code> • สถานะ: ${statusHtml}<br>
          เขียน/วางโค้ด <code>server.js</code> ของโปรเจกต์ (ใช้ <code>app.get/post/put/delete</code> และ <code>db.get/add/set/clear</code>) แล้วกดรันได้ทันทีโดยไม่พึ่ง Server ภายนอก
        </div>
        <textarea id="m7ProjSrvCode" class="input-box" rows="12" style="font-family:monospace;font-size:12px;line-height:1.45;"></textarea>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn-success" onclick="const c=document.getElementById('m7ProjSrvCode').value;const r=M7ProjectServer.startFromCode(c);M7ProjectServer.renderModal();showToast(r.error?'❌ '+r.error:'⚡ รัน Server ของโปรเจกต์แล้ว');">▶ รัน Server นี้</button>
          <button class="btn-warning" onclick="M7ProjectServer.stop();M7ProjectServer.renderModal();showToast('⏹ หยุด Server แล้ว');">⏹ หยุด</button>
          <button class="btn-info" onclick="M7ProjectServer.test('GET','/api/hello').then(r=>showToast(r?('HTTP '+r.status+': '+r.bodyText):'ไม่พบ route /api/hello'));">🧪 ทดสอบ /api/hello</button>
        </div>
        <div class="saved-card">
          <b>Server Logs</b>
          <div style="max-height:140px;overflow:auto;">${logsHtml}</div>
        </div>
      `;
      const ta = global.document.getElementById('m7ProjSrvCode');
      if (ta) ta.value = code;
    }
  };

  global.M7ProjectServer = Runner;
})(typeof window !== 'undefined' ? window : globalThis);
