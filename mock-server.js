// =========================================================================
// mock-server.js — M7 Local Mock Server v3 (Full Server Manager + Isolation)
// =========================================================================
(function (global) {
  'use strict';

  const STORAGE_PREFIX = 'm7_server_v3_';
  const REGISTRY_KEY = 'm7_server_v3_registry';

  function sanitizeId(id) {
    return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'default';
  }

  function getActiveProjectId() {
    if (global.__M7_SERVER_PROJECT_ID__) return sanitizeId(global.__M7_SERVER_PROJECT_ID__);
    if (global.currentProjectId) return sanitizeId(global.currentProjectId);
    if (global.currentShortSlug) return sanitizeId('slug_' + global.currentShortSlug);
    if (global.currentProjectName) return sanitizeId(global.currentProjectName);
    return 'default';
  }

  function loadRegistry() {
    try { return JSON.parse(global.localStorage.getItem(REGISTRY_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }

  function saveRegistry(reg) {
    try { global.localStorage.setItem(REGISTRY_KEY, JSON.stringify(reg)); } catch (e) {}
  }

  function defaultServerState(projectId, ownerLabel) {
    return {
      projectId: projectId,
      owner: ownerLabel || 'guest',
      status: 'running', // running | stopped
      latencyMs: 0,
      errorRate: 0, // 0..1
      collections: {
        items: [],
        users: [],
        posts: []
      },
      routes: [
        { id: 'r_health', method: 'GET', path: '/api/health', status: 200, response: { ok: true, engine: 'M7-Local-Server-v3' } },
        { id: 'r_info', method: 'GET', path: '/api/server/info', status: 200, response: { ok: true, projectId: projectId } }
      ],
      logs: [],
      updatedAt: new Date().toISOString()
    };
  }

  function readState(projectId) {
    const pid = sanitizeId(projectId || getActiveProjectId());
    try {
      const raw = global.localStorage.getItem(STORAGE_PREFIX + pid);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (e) {}
    const init = defaultServerState(pid, (global.getCreatorMeta && global.getCreatorMeta().name) || 'user');
    writeState(pid, init);
    return init;
  }

  function writeState(projectId, state) {
    const pid = sanitizeId(projectId || getActiveProjectId());
    state.projectId = pid;
    state.updatedAt = new Date().toISOString();
    try { global.localStorage.setItem(STORAGE_PREFIX + pid, JSON.stringify(state)); } catch (e) {}
    const reg = loadRegistry();
    reg[pid] = {
      projectId: pid,
      owner: state.owner || 'user',
      status: state.status || 'running',
      routesCount: (state.routes || []).length,
      logsCount: (state.logs || []).length,
      updatedAt: state.updatedAt
    };
    saveRegistry(reg);
  }

  function normalizePath(url) {
    try {
      const u = new URL(url, global.location ? global.location.origin : 'http://localhost');
      return u.pathname;
    } catch (e) {
      return String(url || '').split('?')[0].split('#')[0];
    }
  }

  function matchCustomRoute(routes, method, path) {
    const m = String(method || 'GET').toUpperCase();
    for (let i = 0; i < (routes || []).length; i++) {
      const r = routes[i];
      if (r && String(r.method || '').toUpperCase() === m && r.path === path) {
        return r;
      }
    }
    return null;
  }

  function handleRequest(method, rawUrl, bodyText, opts) {
    const pid = sanitizeId((opts && opts.projectId) || getActiveProjectId());
    const state = readState(pid);
    const m = String(method || 'GET').toUpperCase();
    const path = normalizePath(rawUrl);

    let parsedBody = null;
    if (bodyText) {
      try { parsedBody = JSON.parse(bodyText); } catch (e) { parsedBody = bodyText; }
    }

    const logEntry = {
      id: 'log_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      method: m,
      path: path,
      status: 200,
      serverStatus: state.status,
      at: new Date().toISOString()
    };

    if (state.status !== 'running') {
      logEntry.status = 503;
      state.logs = [logEntry].concat(state.logs || []).slice(0, 300);
      writeState(pid, state);
      return {
        status: 503,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Server': 'stopped' },
        bodyText: JSON.stringify({ ok: false, error: 'Server is stopped', projectId: pid })
      };
    }

    if (state.errorRate > 0 && Math.random() < Number(state.errorRate)) {
      logEntry.status = 500;
      state.logs = [logEntry].concat(state.logs || []).slice(0, 300);
      writeState(pid, state);
      return {
        status: 500,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Server': 'simulated-error' },
        bodyText: JSON.stringify({ ok: false, error: 'Simulated 500 error', projectId: pid })
      };
    }

    let status = 200;
    let payload = null;

    const custom = matchCustomRoute(state.routes, m, path);
    if (custom) {
      status = Number(custom.status || 200);
      payload = custom.response !== undefined ? custom.response : { ok: true, route: path };
    } else if (path === '/api/health' && m === 'GET') {
      payload = { ok: true, projectId: pid, status: state.status, timestamp: new Date().toISOString() };
    } else if (path === '/api/server/info' && m === 'GET') {
      payload = {
        ok: true,
        projectId: pid,
        owner: state.owner,
        status: state.status,
        collections: Object.keys(state.collections || {}),
        routesCount: (state.routes || []).length
      };
    } else if (path === '/api/db/export' && m === 'GET') {
      payload = { ok: true, projectId: pid, collections: state.collections, routes: state.routes };
    } else if (path === '/api/db/reset' && m === 'POST') {
      state.collections = { items: [], users: [], posts: [] };
      payload = { ok: true, reset: true };
    } else if (path.startsWith('/api/')) {
      const parts = path.replace(/^\/api\//, '').split('/').filter(Boolean);
      const colName = parts[0] || 'items';
      const recId = parts[1] || null;
      if (!state.collections[colName]) state.collections[colName] = [];
      const col = state.collections[colName];

      if (m === 'GET') {
        if (recId) {
          const found = col.find(x => String(x.id) === String(recId));
          if (!found) { status = 404; payload = { ok: false, error: 'Not found' }; }
          else payload = { ok: true, data: found };
        } else {
          payload = { ok: true, collection: colName, data: col };
        }
      } else if (m === 'POST') {
        const record = Object.assign(
          { id: 'rec_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString() },
          (typeof parsedBody === 'object' && parsedBody !== null) ? parsedBody : { value: parsedBody }
        );
        col.push(record);
        status = 201;
        payload = { ok: true, collection: colName, data: record };
      } else if (m === 'PUT' || m === 'PATCH') {
        if (!recId) { status = 400; payload = { ok: false, error: 'Missing id' }; }
        else {
          const idx = col.findIndex(x => String(x.id) === String(recId));
          if (idx < 0) { status = 404; payload = { ok: false, error: 'Not found' }; }
          else {
            col[idx] = Object.assign({}, col[idx], (typeof parsedBody === 'object' && parsedBody !== null) ? parsedBody : { value: parsedBody }, { updatedAt: new Date().toISOString() });
            payload = { ok: true, data: col[idx] };
          }
        }
      } else if (m === 'DELETE') {
        if (recId) {
          const before = col.length;
          state.collections[colName] = col.filter(x => String(x.id) !== String(recId));
          payload = { ok: true, deleted: before - state.collections[colName].length };
        } else {
          state.collections[colName] = [];
          payload = { ok: true, cleared: true };
        }
      } else {
        status = 405;
        payload = { ok: false, error: 'Method Not Allowed' };
      }
    } else {
      return null;
    }

    logEntry.status = status;
    state.logs = [logEntry].concat(state.logs || []).slice(0, 300);
    writeState(pid, state);

    return {
      status: status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Server': 'local-v3' },
      bodyText: JSON.stringify(payload)
    };
  }

  // Install fetch interceptor for /api/*
  if (typeof global.fetch === 'function' && !global.__M7_SERVER_V3_FETCH__) {
    global.__M7_SERVER_V3_FETCH__ = true;
    const origFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      const path = normalizePath(url);
      if (path.startsWith('/api/')) {
        const pid = getActiveProjectId();
        const st = readState(pid);
        const method = (init && init.method) || (typeof input === 'object' && input && input.method) || 'GET';
        const bodyText = init && typeof init.body === 'string' ? init.body : '';
        const delay = Math.max(0, Number(st.latencyMs || 0));
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            try {
              const mockRes = handleRequest(method, url, bodyText, { projectId: pid });
              if (mockRes && typeof Response !== 'undefined') {
                resolve(new Response(mockRes.bodyText, { status: mockRes.status, headers: mockRes.headers }));
              } else {
                resolve(origFetch(input, init));
              }
            } catch (e) { reject(e); }
          }, delay);
        });
      }
      return origFetch(input, init);
    };
  }

  // Server Manager API
  const Manager = {
    version: '3.0.0',
    listServers: function () {
      const reg = loadRegistry();
      return Object.keys(reg).map(k => reg[k]).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },
    getState: function (projectId) { return readState(projectId); },
    setStatus: function (status, projectId) {
      const pid = sanitizeId(projectId || getActiveProjectId());
      const st = readState(pid);
      st.status = status === 'stopped' ? 'stopped' : 'running';
      writeState(pid, st);
      return st;
    },
    restart: function (projectId) {
      const pid = sanitizeId(projectId || getActiveProjectId());
      const st = readState(pid);
      st.status = 'running';
      st.logs = [{ id: 'log_' + Date.now(), method: 'SYS', path: '/restart', status: 200, at: new Date().toISOString() }].concat(st.logs || []).slice(0, 300);
      writeState(pid, st);
      return st;
    },
    configure: function (patch, projectId) {
      const pid = sanitizeId(projectId || getActiveProjectId());
      const st = readState(pid);
      if (patch && typeof patch.latencyMs !== 'undefined') st.latencyMs = Math.max(0, Number(patch.latencyMs) || 0);
      if (patch && typeof patch.errorRate !== 'undefined') st.errorRate = Math.min(1, Math.max(0, Number(patch.errorRate) || 0));
      writeState(pid, st);
      return st;
    },
    addRoute: function (route, projectId) {
      const pid = sanitizeId(projectId || getActiveProjectId());
      const st = readState(pid);
      st.routes = st.routes || [];
      let resp = route.response;
      if (typeof resp === 'string') {
        try { resp = JSON.parse(resp); } catch (e) {}
      }
      st.routes.push({
        id: 'r_' + Date.now(),
        method: String(route.method || 'GET').toUpperCase(),
        path: String(route.path || '/api/custom'),
        status: Number(route.status || 200),
        response: resp
      });
      writeState(pid, st);
      return st;
    },
    removeRoute: function (routeId, projectId) {
      const pid = sanitizeId(projectId || getActiveProjectId());
      const st = readState(pid);
      st.routes = (st.routes || []).filter(r => r.id !== routeId);
      writeState(pid, st);
      return st;
    },
    resetDb: function (projectId) {
      const pid = sanitizeId(projectId || getActiveProjectId());
      const st = readState(pid);
      st.collections = { items: [], users: [], posts: [] };
      st.logs = [];
      writeState(pid, st);
      return st;
    },
    exportJson: function (projectId) {
      return JSON.stringify(readState(projectId), null, 2);
    },
    importJson: function (jsonText, projectId) {
      const pid = sanitizeId(projectId || getActiveProjectId());
      const parsed = JSON.parse(jsonText);
      const st = Object.assign(defaultServerState(pid), parsed || {}, { projectId: pid });
      writeState(pid, st);
      return st;
    },
    deleteServer: function (projectId) {
      const pid = sanitizeId(projectId);
      try { global.localStorage.removeItem(STORAGE_PREFIX + pid); } catch (e) {}
      const reg = loadRegistry();
      delete reg[pid];
      saveRegistry(reg);
    },
    request: handleRequest,
    openManagerModal: function () {
      let modal = global.document && global.document.getElementById('m7ServerManagerModal');
      if (!modal && global.document) {
        modal = global.document.createElement('div');
        modal.id = 'm7ServerManagerModal';
        modal.className = 'modal-backdrop';
        modal.innerHTML = `
          <div class="modal" style="max-width:720px;">
            <div class="modal-head">
              <span>🖥️ ศูนย์ดูแล Server จำลองเต็มระบบ (M7 Local Server v3)</span>
              <button onclick="document.getElementById('m7ServerManagerModal').classList.remove('open')">✕</button>
            </div>
            <div class="modal-body" id="m7ServerManagerBody"></div>
          </div>`;
        global.document.body.appendChild(modal);
      }
      Manager.renderManagerModal();
      modal.classList.add('open');
    },
    renderManagerModal: function () {
      const body = global.document && global.document.getElementById('m7ServerManagerBody');
      if (!body) return;
      const servers = Manager.listServers();
      const activePid = getActiveProjectId();
      const st = readState(activePid);

      const serverOptions = servers.length
        ? servers.map(s => `<option value="${s.projectId}" ${s.projectId === activePid ? 'selected' : ''}>${s.projectId} (${s.status})</option>`).join('')
        : `<option value="${activePid}">${activePid} (${st.status})</option>`;

      const routesHtml = (st.routes || []).map(r => `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:8px;font-size:12px;">
          <span><b>${r.method}</b> <code>${r.path}</code> → HTTP ${r.status}</span>
          <button class="btn-danger" style="padding:3px 8px;font-size:11px;" onclick="M7MockServer.removeRoute('${r.id}','${activePid}');M7MockServer.renderManagerModal();">ลบ</button>
        </div>`).join('') || '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มี Custom Route</div>';

      const logsHtml = (st.logs || []).slice(0, 25).map(l => `
        <div style="font-size:11.5px;font-family:monospace;padding:4px 6px;border-bottom:1px solid rgba(255,255,255,0.06);">
          [${l.at.slice(11, 19)}] <b>${l.method}</b> ${l.path} → <b>${l.status}</b>
        </div>`).join('') || '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มี Log</div>';

      body.innerHTML = `
        <div class="info-box">
          ทำงานในเครื่อง 100% ไม่พึ่งเซิร์ฟเวอร์ภายนอก • แยกฐานข้อมูลและ Route ต่อโปรเจกต์ (รองรับโปรเจกต์ที่คนอื่นสร้าง/เปิดจากลิงก์สั้น)
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <select id="m7SrvSelect" class="input-box" style="flex:1;min-width:200px;" onchange="window.__M7_SERVER_PROJECT_ID__=this.value;M7MockServer.renderManagerModal();">${serverOptions}</select>
          <button class="btn-success" onclick="M7MockServer.setStatus('running','${activePid}');M7MockServer.renderManagerModal();">▶ Start</button>
          <button class="btn-warning" onclick="M7MockServer.setStatus('stopped','${activePid}');M7MockServer.renderManagerModal();">⏹ Stop</button>
          <button class="btn-info" onclick="M7MockServer.restart('${activePid}');M7MockServer.renderManagerModal();">🔄 Restart</button>
          <button class="btn-danger" onclick="M7MockServer.resetDb('${activePid}');M7MockServer.renderManagerModal();">🧹 Reset DB</button>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:12px;">
          <label style="flex:1;min-width:160px;">Latency (ms): <input id="m7SrvLatency" type="number" class="input-box" value="${st.latencyMs || 0}" onchange="M7MockServer.configure({latencyMs:this.value},'${activePid}')"></label>
          <label style="flex:1;min-width:160px;">Error Rate (0-1): <input id="m7SrvErrRate" type="number" step="0.1" min="0" max="1" class="input-box" value="${st.errorRate || 0}" onchange="M7MockServer.configure({errorRate:this.value},'${activePid}')"></label>
        </div>
        <div class="saved-card">
          <b>เพิ่ม Custom Route</b>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <select id="m7RouteMethod" class="input-box" style="width:100px;"><option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option></select>
            <input id="m7RoutePath" class="input-box" style="flex:1;min-width:150px;" placeholder="/api/hello">
            <input id="m7RouteStatus" type="number" class="input-box" style="width:85px;" value="200">
          </div>
          <textarea id="m7RouteResp" class="input-box" rows="2" placeholder='{"ok":true,"message":"hello"}'></textarea>
          <button class="btn-primary" onclick="M7MockServer.addRoute({method:document.getElementById('m7RouteMethod').value,path:document.getElementById('m7RoutePath').value,status:document.getElementById('m7RouteStatus').value,response:document.getElementById('m7RouteResp').value},'${activePid}');M7MockServer.renderManagerModal();">+ เพิ่ม Route</button>
          <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;">${routesHtml}</div>
        </div>
        <div class="saved-card">
          <b>ฐานข้อมูล (Collections JSON)</b>
          <textarea id="m7SrvDbEditor" class="input-box" rows="5" style="font-family:monospace;font-size:11.5px;">${JSON.stringify(st.collections || {}, null, 2)}</textarea>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn-success" onclick="try{const s=M7MockServer.getState('${activePid}');s.collections=JSON.parse(document.getElementById('m7SrvDbEditor').value);localStorage.setItem('${STORAGE_PREFIX}${activePid}',JSON.stringify(s));showToast('💾 บันทึก DB แล้ว');}catch(e){showToast('❌ JSON ไม่ถูกต้อง');}">💾 บันทึก DB</button>
            <button class="btn-info" onclick="const b=new Blob([M7MockServer.exportJson('${activePid}')],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='m7-server-${activePid}.json';a.click();">📤 Export JSON</button>
          </div>
        </div>
        <div class="saved-card">
          <b>Server Logs (ล่าสุด)</b>
          <div style="max-height:170px;overflow:auto;">${logsHtml}</div>
        </div>
      `;
    }
  };

  global.M7MockServer = Manager;
})(typeof window !== 'undefined' ? window : globalThis);
