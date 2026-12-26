// =========================================================================
// m7-core-pack-v21.js — M7 v21 Critical Systems Pack (100% Offline-First)
// รวมระบบสำคัญที่ใช้งานได้จริงบนเครื่อง:
// 1. Feature Flags & Config Manager (เปิด/ปิดฟีเจอร์แบบสด)
// 2. API Response Cache & Request Deduplicator (TTL Cache + กันยิงซ้ำ)
// 3. Env Profiles & Secret Masking (จัดการตัวแปรสภาพแวดล้อม + ปิดบังคีย์)
// 4. Payload / Schema Validator (ตรวจโครงสร้าง JSON ก่อนส่ง)
// 5. Offline Task Queue & Retry (คิวงาน + ลองใหม่แบบ backoff)
// 6. IndexedDB Inspector & Cleaner (ดู/ลบฐานข้อมูลหรือแคชที่ค้าง)
// 7. Global Error Boundary & Diagnostic Export (ดัก error/promise แล้วส่งออก)
// =========================================================================
(function (global) {
  'use strict';

  const VERSION = '21.0.0';
  const FLAGS_KEY = 'm7_v21_flags';
  const ENV_KEY = 'm7_v21_env_profiles';
  const QUEUE_KEY = 'm7_v21_task_queue';
  const ERR_KEY = 'm7_v21_errors';

  const cacheStore = new Map();
  const inFlightStore = new Map();

  function loadJson(key, fallback) {
    try {
      const raw = global.localStorage ? global.localStorage.getItem(key) : null;
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      if (global.localStorage) global.localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  }

  function audit(type, detail) {
    if (global.M7PowerV20 && typeof global.M7PowerV20.getAudit === 'function') {
      try {
        if (global.M7PowerV20.triggerWebhook) global.M7PowerV20.triggerWebhook('core.' + type.toLowerCase(), { detail });
      } catch (_) {}
    }
  }

  // 1. Feature Flags
  function getFlags() {
    return Object.assign({
      apiCache: true,
      requestDedup: true,
      secretMasking: true,
      errorBoundary: true,
      autoRetryQueue: true
    }, loadJson(FLAGS_KEY, {}));
  }

  function setFlag(name, enabled) {
    const f = getFlags();
    f[name] = !!enabled;
    saveJson(FLAGS_KEY, f);
    audit('FLAG', `${name}=${f[name]}`);
    return f;
  }

  // 2. TTL Cache & Deduplication
  function setCache(key, value, ttlMs = 15000) {
    cacheStore.set(key, { value, expiresAt: Date.now() + Math.max(100, Number(ttlMs || 15000)) });
  }

  function getCache(key) {
    const row = cacheStore.get(key);
    if (!row) return null;
    if (Date.now() > row.expiresAt) {
      cacheStore.delete(key);
      return null;
    }
    return row.value;
  }

  function clearCache() {
    cacheStore.clear();
  }

  // 3. Env Profiles & Secret Masking
  function getEnvProfiles() {
    return loadJson(ENV_KEY, {
      active: 'local',
      profiles: {
        local: { API_BASE: 'http://127.0.0.1:8787', MODE: 'offline-first', DEBUG: 'true' },
        staging: { API_BASE: 'http://127.0.0.1:8787', MODE: 'sandbox', DEBUG: 'false' }
      }
    });
  }

  function setActiveEnv(name) {
    const env = getEnvProfiles();
    if (env.profiles && env.profiles[name]) {
      env.active = name;
      saveJson(ENV_KEY, env);
    }
    return env;
  }

  function maskSecret(val) {
    const s = String(val || '');
    if (s.length <= 6) return '***';
    return s.slice(0, 3) + '***' + s.slice(-3);
  }

  function maskTextSecrets(text) {
    if (!getFlags().secretMasking) return String(text || '');
    return String(text || '')
      .replace(/(bearer\s+)[a-z0-9._-]+/gi, '$1***')
      .replace(/([a-z0-9_-]*(?:key|token|secret|password|pin)[a-z0-9_-]*["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi, '$1***');
  }

  // 4. Schema / Payload Validator
  function validatePayload(payload, requiredKeys = []) {
    const missing = [];
    if (!payload || typeof payload !== 'object') {
      return { ok: false, missing: requiredKeys, error: 'Payload ต้องเป็น JSON Object' };
    }
    (requiredKeys || []).forEach(k => {
      if (!(k in payload) || payload[k] === undefined || payload[k] === null || payload[k] === '') {
        missing.push(k);
      }
    });
    return { ok: missing.length === 0, missing, error: missing.length ? ('ขาดฟิลด์: ' + missing.join(', ')) : '' };
  }

  // 5. Offline Task Queue & Retry
  function listTasks() {
    return loadJson(QUEUE_KEY, []);
  }

  function enqueueTask(name, action, payload = {}, maxRetries = 3) {
    const q = listTasks();
    const task = {
      id: 'task_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      name: String(name || 'job'),
      action: String(action || 'noop'),
      payload,
      retries: 0,
      maxRetries: Math.max(1, Number(maxRetries || 3)),
      status: 'pending',
      createdAt: new Date().toISOString()
    };
    q.unshift(task);
    if (q.length > 100) q.length = 100;
    saveJson(QUEUE_KEY, q);
    return task;
  }

  async function runNextTask() {
    const q = listTasks();
    const idx = q.findIndex(t => t.status === 'pending' || t.status === 'retry');
    if (idx < 0) return { ok: false, error: 'ไม่มีงานค้างในคิว' };
    const t = q[idx];
    t.retries += 1;
    try {
      if (t.action === 'health') {
        const res = await global.fetch('/api/health', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
      }
      t.status = 'done';
      t.finishedAt = new Date().toISOString();
    } catch (e) {
      t.lastError = String(e && e.message || e);
      t.status = t.retries >= t.maxRetries ? 'failed' : 'retry';
    }
    q[idx] = t;
    saveJson(QUEUE_KEY, q);
    return { ok: t.status === 'done', task: t };
  }

  function clearCompletedTasks() {
    saveJson(QUEUE_KEY, listTasks().filter(t => t.status === 'pending' || t.status === 'retry'));
  }

  // 6. IndexedDB Inspector
  async function inspectIndexedDb() {
    if (global.indexedDB && typeof global.indexedDB.databases === 'function') {
      try {
        const dbs = await global.indexedDB.databases();
        return (dbs || []).map(d => ({ name: d.name || '(unnamed)', version: d.version || 1 }));
      } catch (e) {}
    }
    return ['M7ServiceWorkerDB', 'M7LinkV15ChunkDB', 'M7JsVaultDB_v17', 'M7LargeAssetChunkDB_v12'].map(name => ({ name, version: 1 }));
  }

  async function deleteIndexedDb(name) {
    if (!name || !global.indexedDB) return { ok: false };
    return new Promise(resolve => {
      const req = global.indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve({ ok: true, name });
      req.onerror = () => resolve({ ok: false, name });
      req.onblocked = () => resolve({ ok: false, blocked: true, name });
    });
  }

  // 7. Error Boundary & Telemetry
  function recordError(kind, message, stack) {
    const list = loadJson(ERR_KEY, []);
    list.unshift({
      at: new Date().toISOString(),
      kind: String(kind || 'error'),
      message: maskTextSecrets(String(message || '')),
      stack: maskTextSecrets(String(stack || '')).slice(0, 600)
    });
    if (list.length > 100) list.length = 100;
    saveJson(ERR_KEY, list);
  }

  function getErrors() {
    return loadJson(ERR_KEY, []);
  }

  function clearErrors() {
    saveJson(ERR_KEY, []);
  }

  function exportDiagnosticsReport() {
    const report = {
      version: VERSION,
      exportedAt: new Date().toISOString(),
      flags: getFlags(),
      env: getEnvProfiles(),
      tasks: listTasks(),
      errors: getErrors(),
      checklist: (global.M7PowerV20 && global.M7PowerV20.runChecklist) ? global.M7PowerV20.runChecklist() : {}
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const a = global.document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `m7-diagnostics-v21-${Date.now()}.json`;
    a.click();
    return report;
  }

  // Install global error boundary
  if (!global.__M7_CORE_V21_ERRORS__) {
    global.__M7_CORE_V21_ERRORS__ = true;
    global.addEventListener('error', (ev) => {
      if (getFlags().errorBoundary) recordError('error', ev.message, ev.error && ev.error.stack);
    });
    global.addEventListener('unhandledrejection', (ev) => {
      if (getFlags().errorBoundary) {
        const r = ev.reason;
        recordError('promise', r && r.message ? r.message : String(r), r && r.stack);
      }
    });
  }

  // Install GET /api/* deduplication & short TTL cache
  if (typeof global.fetch === 'function' && !global.__M7_CORE_V21_FETCH__) {
    global.__M7_CORE_V21_FETCH__ = true;
    const origFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      const flags = getFlags();
      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      const method = ((init && init.method) || (typeof input === 'object' && input && input.method) || 'GET').toUpperCase();
      let sameOrigin = true;
      let pathname = urlStr;
      try {
        const u = new URL(urlStr, global.location ? global.location.origin : 'http://localhost');
        sameOrigin = !global.location || u.origin === global.location.origin;
        pathname = u.pathname;
      } catch (e) {}

      if (sameOrigin && method === 'GET' && pathname.startsWith('/api/') && pathname !== '/api/health') {
        const cacheNoStore = init && init.cache === 'no-store';
        const key = method + ':' + urlStr;
        if (flags.apiCache && !cacheNoStore) {
          const hit = getCache(key);
          if (hit && typeof Response !== 'undefined') {
            return Promise.resolve(new Response(hit.bodyText, {
              status: hit.status,
              headers: Object.assign({}, hit.headers, { 'X-M7-Cache': 'HIT' })
            }));
          }
        }
        if (flags.requestDedup && inFlightStore.has(key)) {
          return inFlightStore.get(key).then(r => r.clone());
        }
        const p = origFetch(input, init).then(async (res) => {
          if (flags.apiCache && res.ok && typeof Response !== 'undefined') {
            const clone = res.clone();
            const bodyText = await clone.text();
            const hdrs = {};
            clone.headers.forEach((v, k) => { hdrs[k] = v; });
            setCache(key, { status: clone.status, headers: hdrs, bodyText }, 10000);
          }
          return res;
        }).finally(() => {
          inFlightStore.delete(key);
        });
        if (flags.requestDedup) inFlightStore.set(key, p);
        return p;
      }
      return origFetch(input, init);
    };
  }

  function openModal() {
    let modal = global.document && global.document.getElementById('m7CoreV21Modal');
    if (!modal && global.document) {
      modal = global.document.createElement('div');
      modal.id = 'm7CoreV21Modal';
      modal.className = 'modal-backdrop';
      modal.innerHTML = `
        <div class="modal" style="max-width:820px;">
          <div class="modal-head">
            <span>🛡️ ระบบสำคัญเพิ่มเติม M7 v21 (Flags / Queue / Env / IDB / Errors)</span>
            <button onclick="document.getElementById('m7CoreV21Modal').classList.remove('open')">✕</button>
          </div>
          <div class="modal-body" id="m7CoreV21Body"></div>
        </div>`;
      global.document.body.appendChild(modal);
    }
    renderModal();
    modal.classList.add('open');
  }

  async function renderModal() {
    const body = global.document && global.document.getElementById('m7CoreV21Body');
    if (!body) return;
    const flags = getFlags();
    const env = getEnvProfiles();
    const tasks = listTasks();
    const errs = getErrors();
    const dbs = await inspectIndexedDb();

    const flagHtml = Object.entries(flags).map(([k, v]) =>
      `<button class="${v ? 'btn-success' : ''}" style="padding:5px 10px;font-size:11.5px;" onclick="M7CoreV21.setFlag('${k}',${!v});M7CoreV21.renderModal();">
        ${v ? '●' : '○'} ${k}: ${v ? 'ON' : 'OFF'}
      </button>`
    ).join('');

    const taskHtml = tasks.length
      ? tasks.slice(0, 10).map(t => `<div style="display:flex;justify-content:space-between;font-size:11.5px;padding:4px 8px;border:1px solid var(--border);border-radius:8px;">
          <span><b>${t.name}</b> (<code>${t.action}</code>) • ลอง ${t.retries}/${t.maxRetries}</span>
          <span><b>${t.status}</b></span>
        </div>`).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ไม่มีงานในคิว</div>';

    const dbHtml = dbs.map(d =>
      `<div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;padding:4px 8px;border:1px solid var(--border);border-radius:8px;">
        <span>🗄️ <code>${d.name}</code> (v${d.version})</span>
        <button class="btn-danger" style="padding:2px 8px;font-size:11px;" onclick="M7CoreV21.deleteIndexedDb('${d.name}').then(r=>{showToast(r.ok?'ลบ '+r.name+' แล้ว':'ลบไม่สำเร็จ');M7CoreV21.renderModal();});">ลบ DB</button>
      </div>`
    ).join('');

    const errHtml = errs.length
      ? errs.slice(0, 10).map(e => `<div style="font-size:11px;font-family:monospace;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.06);">[${e.at.slice(11,19)}] <b>${e.kind}</b> ${e.message}</div>`).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ไม่พบ Error ที่บันทึกไว้</div>';

    body.innerHTML = `
      <div class="saved-card" style="gap:6px;">
        <b>🎛️ Feature Flags (เปิด/ปิดสด)</b>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">${flagHtml}</div>
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>🌍 Environment Profile</b>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span style="font-size:12px;">Active: <code>${env.active}</code></span>
          <button class="btn-info" onclick="M7CoreV21.setActiveEnv('local');M7CoreV21.renderModal();">สลับเป็น local</button>
          <button class="btn-info" onclick="M7CoreV21.setActiveEnv('staging');M7CoreV21.renderModal();">สลับเป็น staging</button>
          <button class="btn-warning" onclick="M7CoreV21.clearCache();showToast('🧹 ล้าง API Cache แล้ว');">ล้าง API Cache</button>
          <button class="btn-primary" onclick="M7CoreV21.exportDiagnosticsReport();showToast('📄 ส่งออก Diagnostics แล้ว');">📄 Export Report</button>
        </div>
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>⏳ Offline Task Queue & Retry</b>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn-primary" onclick="M7CoreV21.enqueueTask('Health Check','health',{});M7CoreV21.renderModal();">+ เพิ่มงาน Health</button>
          <button class="btn-success" onclick="M7CoreV21.runNextTask().then(r=>{showToast(r.ok?'✅ สำเร็จ':'⚠️ '+r.error);M7CoreV21.renderModal();});">▶ รันงานถัดไป</button>
          <button onclick="M7CoreV21.clearCompletedTasks();M7CoreV21.renderModal();">ล้างงานเสร็จแล้ว</button>
        </div>
        ${taskHtml}
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>🗄️ IndexedDB Inspector</b>
        ${dbHtml}
      </div>

      <div class="saved-card" style="gap:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <b>🚨 Global Error Boundary Log (${errs.length})</b>
          <button class="btn-danger" style="padding:2px 8px;font-size:11px;" onclick="M7CoreV21.clearErrors();M7CoreV21.renderModal();">ล้าง Error</button>
        </div>
        <div style="max-height:120px;overflow:auto;">${errHtml}</div>
      </div>
    `;
  }

  global.M7CoreV21 = {
    version: VERSION,
    getFlags,
    setFlag,
    setCache,
    getCache,
    clearCache,
    getEnvProfiles,
    setActiveEnv,
    maskSecret,
    maskTextSecrets,
    validatePayload,
    listTasks,
    enqueueTask,
    runNextTask,
    clearCompletedTasks,
    inspectIndexedDb,
    deleteIndexedDb,
    recordError,
    getErrors,
    clearErrors,
    exportDiagnosticsReport,
    openModal,
    renderModal
  };
})(typeof window !== 'undefined' ? window : globalThis);
