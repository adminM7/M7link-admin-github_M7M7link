// =========================================================================
// m7-suite-v19.js — M7 v19 Essential Systems Suite (Offline-First)
// รวมระบบจำเป็นที่ใช้งานได้จริงในเครื่อง:
// 1. ตรวจโควตาพื้นที่เก็บข้อมูล (Storage & IndexedDB Quota)
// 2. สำรอง/กู้คืนข้อมูลทั้งระบบ (Backup & Restore JSON)
// 3. ทดสอบ API ในเครื่อง (API Tester / Console)
// 4. จำลอง Route / Latency / Error Rate สำหรับทดสอบ Server
// 5. ตรวจความปลอดภัย (SHA-256 / PIN / JS Kill-Switch Audit)
// 6. ซ่อมแคช/รีเฟรช Service Worker แบบปลอดภัย
// =========================================================================
(function (global) {
  'use strict';

  const VERSION = '19.0.0';
  const ROUTES_KEY = 'm7_v19_custom_routes';
  const SIM_KEY = 'm7_v19_sim_config';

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

  function getSimConfig() {
    return Object.assign({ latencyMs: 0, errorRate: 0, enabled: true }, loadJson(SIM_KEY, {}));
  }

  function setSimConfig(cfg) {
    const next = Object.assign(getSimConfig(), cfg || {});
    next.latencyMs = Math.max(0, Number(next.latencyMs || 0));
    next.errorRate = Math.min(1, Math.max(0, Number(next.errorRate || 0)));
    saveJson(SIM_KEY, next);
    return next;
  }

  function getCustomRoutes() {
    const list = loadJson(ROUTES_KEY, []);
    return Array.isArray(list) ? list : [];
  }

  function addCustomRoute(route) {
    const list = getCustomRoutes();
    const item = {
      id: 'rt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      method: String((route && route.method) || 'GET').toUpperCase(),
      path: String((route && route.path) || '/api/custom').trim(),
      status: Number((route && route.status) || 200),
      response: (route && route.response !== undefined) ? route.response : { ok: true }
    };
    list.unshift(item);
    saveJson(ROUTES_KEY, list);
    return item;
  }

  function removeCustomRoute(id) {
    const list = getCustomRoutes().filter(r => r.id !== id);
    saveJson(ROUTES_KEY, list);
  }

  async function getStorageReport() {
    let estimate = { quota: 0, usage: 0 };
    if (global.navigator && global.navigator.storage && typeof global.navigator.storage.estimate === 'function') {
      try { estimate = await global.navigator.storage.estimate(); } catch (e) {}
    }
    let lsBytes = 0;
    try {
      for (let i = 0; i < global.localStorage.length; i++) {
        const k = global.localStorage.key(i);
        const v = global.localStorage.getItem(k) || '';
        lsBytes += (k.length + v.length) * 2;
      }
    } catch (e) {}
    const swCount = (global.navigator && global.navigator.serviceWorker)
      ? (await global.navigator.serviceWorker.getRegistrations().catch(() => [])).length
      : 0;

    return {
      quotaBytes: estimate.quota || 0,
      usageBytes: estimate.usage || 0,
      localStorageBytes: lsBytes,
      serviceWorkers: swCount,
      customRoutes: getCustomRoutes().length,
      sim: getSimConfig()
    };
  }

  function formatBytes(n) {
    const num = Number(n || 0);
    if (!num) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = num;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return v.toFixed(i ? 2 : 0) + ' ' + units[i];
  }

  function exportBackup() {
    const dump = {};
    try {
      for (let i = 0; i < global.localStorage.length; i++) {
        const k = global.localStorage.key(i);
        if (k && (k.startsWith('m7_') || k.startsWith('M7'))) {
          dump[k] = global.localStorage.getItem(k);
        }
      }
    } catch (e) {}
    const payload = {
      type: 'M7_FULL_BACKUP_V19',
      exportedAt: new Date().toISOString(),
      version: VERSION,
      localStorage: dump
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = global.document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `m7-backup-v19-${Date.now()}.json`;
    a.click();
    return payload;
  }

  function importBackup(jsonText) {
    const parsed = JSON.parse(jsonText);
    const map = parsed && parsed.localStorage ? parsed.localStorage : {};
    let count = 0;
    Object.entries(map).forEach(([k, v]) => {
      try {
        global.localStorage.setItem(k, String(v));
        count++;
      } catch (e) {}
    });
    return { ok: true, restoredKeys: count };
  }

  async function healCaches() {
    let cleared = 0;
    if ('caches' in global) {
      const keys = await global.caches.keys();
      await Promise.all(keys.map(k => global.caches.delete(k)));
      cleared = keys.length;
    }
    if (global.navigator && global.navigator.serviceWorker) {
      const regs = await global.navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.update().catch(() => {})));
    }
    return { ok: true, clearedCaches: cleared };
  }

  async function runApiTest(method, url, bodyText) {
    const m = String(method || 'GET').toUpperCase();
    const target = String(url || '/api/health').trim();
    const t0 = performance.now ? performance.now() : Date.now();
    const init = { method: m, headers: { 'Content-Type': 'application/json' } };
    if (m !== 'GET' && m !== 'HEAD' && bodyText) init.body = bodyText;
    try {
      const res = await global.fetch(target, init);
      const text = await res.text();
      const ms = Math.round((performance.now ? performance.now() : Date.now()) - t0);
      return { ok: res.ok, status: res.status, ms, body: text };
    } catch (e) {
      const ms = Math.round((performance.now ? performance.now() : Date.now()) - t0);
      return { ok: false, status: 0, ms, body: String(e && e.message || e) };
    }
  }

  // Install non-intrusive simulator hook for custom routes / latency / error rate on /api/*
  if (typeof global.fetch === 'function' && !global.__M7_SUITE_V19_FETCH__) {
    global.__M7_SUITE_V19_FETCH__ = true;
    const origFetch = global.fetch.bind(global);
    global.fetch = async function (input, init) {
      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      let pathname = urlStr;
      let sameOrigin = true;
      try {
        const u = new URL(urlStr, global.location ? global.location.origin : 'http://localhost');
        sameOrigin = !global.location || u.origin === global.location.origin;
        pathname = u.pathname;
      } catch (e) {}

      const cfg = getSimConfig();
      if (sameOrigin && pathname.startsWith('/api/') && cfg.enabled) {
        if (cfg.latencyMs > 0) {
          await new Promise(r => setTimeout(r, cfg.latencyMs));
        }
        const method = ((init && init.method) || (typeof input === 'object' && input && input.method) || 'GET').toUpperCase();
        const custom = getCustomRoutes().find(r => r.method === method && r.path === pathname);
        if (custom && typeof Response !== 'undefined') {
          const payload = typeof custom.response === 'string' ? custom.response : JSON.stringify(custom.response);
          return new Response(payload, {
            status: Number(custom.status || 200),
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Custom-Route': '1' }
          });
        }
        if (cfg.errorRate > 0 && Math.random() < cfg.errorRate && typeof Response !== 'undefined') {
          return new Response(JSON.stringify({ ok: false, error: 'Simulated 503 error (M7 v19)' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Sim-Error': '1' }
          });
        }
      }
      return origFetch(input, init);
    };
  }

  function openModal() {
    let modal = global.document && global.document.getElementById('m7SuiteV19Modal');
    if (!modal && global.document) {
      modal = global.document.createElement('div');
      modal.id = 'm7SuiteV19Modal';
      modal.className = 'modal-backdrop';
      modal.innerHTML = `
        <div class="modal" style="max-width:780px;">
          <div class="modal-head">
            <span>🧰 ชุดเครื่องมือระบบ M7 v19 (Storage / API / Sim / Backup)</span>
            <button onclick="document.getElementById('m7SuiteV19Modal').classList.remove('open')">✕</button>
          </div>
          <div class="modal-body" id="m7SuiteV19Body"></div>
        </div>`;
      global.document.body.appendChild(modal);
    }
    renderModal();
    modal.classList.add('open');
  }

  async function renderModal() {
    const body = global.document && global.document.getElementById('m7SuiteV19Body');
    if (!body) return;
    const rep = await getStorageReport();
    const routes = getCustomRoutes();
    const jsMeta = (global.M7JsVault && typeof global.M7JsVault.getMeta === 'function') ? global.M7JsVault.getMeta() : null;

    const routesHtml = routes.length
      ? routes.map(r => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 8px;border:1px solid var(--border);border-radius:8px;font-size:12px;">
          <span><b>${r.method}</b> <code>${r.path}</code> → HTTP ${r.status}</span>
          <button class="btn-danger" style="padding:2px 8px;font-size:11px;" onclick="M7SuiteV19.removeCustomRoute('${r.id}');M7SuiteV19.renderModal();">ลบ</button>
        </div>`).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มี Custom Mock Route</div>';

    body.innerHTML = `
      <div class="info-box">
        <b>พื้นที่เก็บข้อมูล:</b> ใช้ไป ${formatBytes(rep.usageBytes)} / โควตา ${formatBytes(rep.quotaBytes)} • localStorage: ${formatBytes(rep.localStorageBytes)} • SW: ${rep.serviceWorkers}<br>
        <b>สถานะความปลอดภัย:</b> JS Kill-Switch = ${jsMeta ? (jsMeta.jsEnabled ? 'เปิด' : 'ปิดอยู่') : 'N/A'} • Custom Routes = ${rep.customRoutes}
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-info" onclick="M7SuiteV19.exportBackup().then(()=>showToast('💾 สำรองข้อมูลทั้งหมดแล้ว'));">💾 Backup ทั้งระบบ</button>
        <label class="btn-warning" style="padding:8px 12px;border-radius:8px;cursor:pointer;font-size:12.5px;">
          📥 Restore Backup
          <input type="file" accept=".json" style="display:none;" onchange="const f=this.files[0];if(!f)return;f.text().then(t=>M7SuiteV19.importBackup(t)).then(r=>{M7SuiteV19.renderModal();showToast('📥 กู้คืน '+r.restoredKeys+' รายการแล้ว');});">
        </label>
        <button class="btn-primary" onclick="M7SuiteV19.healCaches().then(r=>{M7SuiteV19.renderModal();showToast('🧹 ล้างแคชเก่าแล้ว '+r.clearedCaches+' ชุด');});">🧹 ซ่อมแคช / อัปเดต SW</button>
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>🧪 ทดสอบ API ในเครื่อง (API Console)</b>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <select id="m7ApiMethod" class="input-box" style="max-width:110px;">
            <option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option>
          </select>
          <input id="m7ApiUrl" class="input-box" style="flex:1;min-width:180px;" value="/api/health">
          <button class="btn-success" onclick="(async()=>{const m=document.getElementById('m7ApiMethod').value;const u=document.getElementById('m7ApiUrl').value;const b=document.getElementById('m7ApiBody').value;const r=await M7SuiteV19.runApiTest(m,u,b);document.getElementById('m7ApiOut').textContent='HTTP '+r.status+' ('+r.ms+'ms)\\n'+r.body;})();">▶ ส่งคำขอ</button>
        </div>
        <textarea id="m7ApiBody" class="input-box" rows="2" placeholder='{"name":"test"}'></textarea>
        <pre id="m7ApiOut" style="margin:0;padding:8px;background:rgba(0,0,0,.25);border-radius:8px;font-size:11.5px;max-height:130px;overflow:auto;">พร้อมทดสอบ</pre>
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>⚙️ จำลอง Latency & Error Rate</b>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <label style="font-size:12px;">Latency (ms): <input id="m7SimLat" type="number" class="input-box" style="width:90px;display:inline-block;" value="${rep.sim.latencyMs}"></label>
          <label style="font-size:12px;">Error Rate (0-1): <input id="m7SimErr" type="number" step="0.1" min="0" max="1" class="input-box" style="width:90px;display:inline-block;" value="${rep.sim.errorRate}"></label>
          <button class="btn-primary" onclick="M7SuiteV19.setSimConfig({latencyMs:document.getElementById('m7SimLat').value,errorRate:document.getElementById('m7SimErr').value,enabled:true});showToast('⚙️ บันทึกการจำลองแล้ว');">บันทึก</button>
        </div>
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>🛣️ Custom Mock Routes</b>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <select id="m7RtMethod" class="input-box" style="max-width:100px;"><option>GET</option><option>POST</option></select>
          <input id="m7RtPath" class="input-box" style="flex:1;min-width:150px;" placeholder="/api/demo">
          <input id="m7RtStatus" class="input-box" style="width:80px;" value="200">
          <button class="btn-success" onclick="M7SuiteV19.addCustomRoute({method:document.getElementById('m7RtMethod').value,path:document.getElementById('m7RtPath').value,status:document.getElementById('m7RtStatus').value,response:{ok:true,custom:true}});M7SuiteV19.renderModal();">+ เพิ่ม</button>
        </div>
        ${routesHtml}
      </div>
    `;
  }

  global.M7SuiteV19 = {
    version: VERSION,
    getStorageReport,
    formatBytes,
    exportBackup,
    importBackup,
    healCaches,
    runApiTest,
    getSimConfig,
    setSimConfig,
    getCustomRoutes,
    addCustomRoute,
    removeCustomRoute,
    openModal,
    renderModal
  };
})(typeof window !== 'undefined' ? window : globalThis);
