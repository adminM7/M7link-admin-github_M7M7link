// =========================================================================
// m7-power-v20.js — M7 v20 Power Systems Pack (100% Offline-First)
// เพิ่มระบบจำเป็นที่ใช้งานได้จริงบนเครื่อง:
// 1. Version Snapshots & Rollback (เซฟ/ย้อนเวอร์ชันโปรเจกต์ได้)
// 2. Local Rate Limiter (กันยิง /api/* รัวเกินกำหนด)
// 3. Auto-Health Monitor (เช็กสถานะ /api/health อัตโนมัติ + กราฟ latency)
// 4. Activity & Security Audit Log (บันทึกเหตุการณ์สำคัญ)
// 5. Local Webhook Dispatcher (จำลองการยิง Webhook ภายใน)
// 6. Quick Diagnostics Checklist (ตรวจความพร้อมทั้งระบบในคลิกเดียว)
// =========================================================================
(function (global) {
  'use strict';

  const VERSION = '20.0.0';
  const SNAP_KEY = 'm7_v20_snapshots';
  const AUDIT_KEY = 'm7_v20_audit_log';
  const RL_KEY = 'm7_v20_ratelimit_cfg';
  const WH_KEY = 'm7_v20_webhooks';

  const reqHits = new Map();
  let healthHistory = [];
  let healthTimer = null;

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

  function addAudit(type, detail) {
    const list = loadJson(AUDIT_KEY, []);
    list.unshift({ at: new Date().toISOString(), type: String(type || 'INFO'), detail: String(detail || '') });
    if (list.length > 200) list.length = 200;
    saveJson(AUDIT_KEY, list);
    return list[0];
  }

  function getAudit() {
    return loadJson(AUDIT_KEY, []);
  }

  function clearAudit() {
    saveJson(AUDIT_KEY, []);
  }

  // 1. Version Snapshots & Rollback
  function listSnapshots() {
    return loadJson(SNAP_KEY, []);
  }

  function saveSnapshot(label) {
    const files = (global.currentFiles && typeof global.currentFiles === 'object') ? Object.assign({}, global.currentFiles) : {};
    const list = listSnapshots();
    const snap = {
      id: 'snap_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      label: String(label || ('Snapshot ' + new Date().toLocaleTimeString())).trim(),
      createdAt: new Date().toISOString(),
      fileCount: Object.keys(files).length,
      files
    };
    list.unshift(snap);
    if (list.length > 25) list.length = 25;
    saveJson(SNAP_KEY, list);
    addAudit('SNAPSHOT', `บันทึก "${snap.label}" (${snap.fileCount} ไฟล์)`);
    return snap;
  }

  function restoreSnapshot(id) {
    const list = listSnapshots();
    const snap = list.find(s => s.id === id);
    if (!snap) return { ok: false, error: 'ไม่พบ Snapshot' };
    if (typeof global.currentFiles === 'object') {
      global.currentFiles = Object.assign({}, snap.files);
      if (typeof global.renderFileList === 'function') global.renderFileList();
      if (typeof global.runPreview === 'function') global.runPreview();
    }
    addAudit('ROLLBACK', `ย้อนกลับไปที่ "${snap.label}"`);
    return { ok: true, snap };
  }

  function deleteSnapshot(id) {
    const list = listSnapshots().filter(s => s.id !== id);
    saveJson(SNAP_KEY, list);
    addAudit('SNAPSHOT_DEL', `ลบ Snapshot ${id}`);
  }

  // 2. Local Rate Limiter
  function getRateLimitConfig() {
    return Object.assign({ enabled: false, maxPerMin: 60 }, loadJson(RL_KEY, {}));
  }

  function setRateLimitConfig(cfg) {
    const next = {
      enabled: !!(cfg && cfg.enabled),
      maxPerMin: Math.max(1, Number((cfg && cfg.maxPerMin) || 60))
    };
    saveJson(RL_KEY, next);
    addAudit('RATELIMIT', `${next.enabled ? 'เปิด' : 'ปิด'} (จำกัด ${next.maxPerMin} req/นาที)`);
    return next;
  }

  // 3. Auto-Health Monitor
  async function pingHealth() {
    const t0 = performance.now ? performance.now() : Date.now();
    try {
      const res = await global.fetch('/api/health', { cache: 'no-store' });
      const ms = Math.round((performance.now ? performance.now() : Date.now()) - t0);
      const entry = { at: new Date().toISOString(), ok: res.ok, status: res.status, ms };
      healthHistory.unshift(entry);
      if (healthHistory.length > 20) healthHistory.length = 20;
      return entry;
    } catch (e) {
      const ms = Math.round((performance.now ? performance.now() : Date.now()) - t0);
      const entry = { at: new Date().toISOString(), ok: false, status: 0, ms, error: String(e && e.message || e) };
      healthHistory.unshift(entry);
      if (healthHistory.length > 20) healthHistory.length = 20;
      return entry;
    }
  }

  function toggleAutoHealth(enable) {
    if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }
    if (enable) {
      pingHealth();
      healthTimer = setInterval(pingHealth, 15000);
      addAudit('HEALTH', 'เปิด Auto-Health Monitor ทุก 15 วินาที');
    } else {
      addAudit('HEALTH', 'ปิด Auto-Health Monitor');
    }
  }

  // 4. Local Webhook Simulator
  function listWebhooks() {
    return loadJson(WH_KEY, []);
  }

  function addWebhook(eventName, targetLabel) {
    const list = listWebhooks();
    const wh = {
      id: 'wh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      event: String(eventName || 'link.open').trim(),
      target: String(targetLabel || 'local://console').trim(),
      createdAt: new Date().toISOString()
    };
    list.unshift(wh);
    saveJson(WH_KEY, list);
    addAudit('WEBHOOK_ADD', `${wh.event} → ${wh.target}`);
    return wh;
  }

  function deleteWebhook(id) {
    saveJson(WH_KEY, listWebhooks().filter(w => w.id !== id));
  }

  function triggerWebhook(eventName, payload) {
    const matched = listWebhooks().filter(w => w.event === eventName || w.event === '*');
    matched.forEach(w => {
      addAudit('WEBHOOK_FIRE', `${eventName} → ${w.target} | ${JSON.stringify(payload || {})}`);
    });
    return { ok: true, fired: matched.length };
  }

  // 5. Rate-limit fetch interceptor for /api/*
  if (typeof global.fetch === 'function' && !global.__M7_POWER_V20_FETCH__) {
    global.__M7_POWER_V20_FETCH__ = true;
    const origFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      let pathname = urlStr;
      let sameOrigin = true;
      try {
        const u = new URL(urlStr, global.location ? global.location.origin : 'http://localhost');
        sameOrigin = !global.location || u.origin === global.location.origin;
        pathname = u.pathname;
      } catch (e) {}

      if (sameOrigin && pathname.startsWith('/api/') && pathname !== '/api/health') {
        const cfg = getRateLimitConfig();
        if (cfg.enabled) {
          const now = Date.now();
          const bucket = (reqHits.get(pathname) || []).filter(ts => now - ts < 60000);
          if (bucket.length >= cfg.maxPerMin) {
            addAudit('RATELIMIT_BLOCK', `429 ${pathname} (${bucket.length}/${cfg.maxPerMin})`);
            return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'Too Many Requests (M7 Rate Limiter)' }), {
              status: 429,
              headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Rate-Limited': '1' }
            }));
          }
          bucket.push(now);
          reqHits.set(pathname, bucket);
        }
      }
      return origFetch(input, init);
    };
  }

  function runChecklist() {
    return {
      linkV15: !!global.M7LinkV15,
      linkManager: !!global.M7LinkManager,
      jsVault: !!global.M7JsVault,
      mockServer: !!global.M7MockServer,
      projectServer: !!global.M7ProjectServer,
      suiteV19: !!global.M7SuiteV19,
      serviceWorkerSupported: !!(global.navigator && global.navigator.serviceWorker),
      indexedDbSupported: typeof indexedDB !== 'undefined'
    };
  }

  function openModal() {
    let modal = global.document && global.document.getElementById('m7PowerV20Modal');
    if (!modal && global.document) {
      modal = global.document.createElement('div');
      modal.id = 'm7PowerV20Modal';
      modal.className = 'modal-backdrop';
      modal.innerHTML = `
        <div class="modal" style="max-width:800px;">
          <div class="modal-head">
            <span>🚀 ระบบเสริม M7 v20 (Snapshots / Rate-Limit / Health / Webhooks / Audit)</span>
            <button onclick="document.getElementById('m7PowerV20Modal').classList.remove('open')">✕</button>
          </div>
          <div class="modal-body" id="m7PowerV20Body"></div>
        </div>`;
      global.document.body.appendChild(modal);
    }
    renderModal();
    modal.classList.add('open');
  }

  function renderModal() {
    const body = global.document && global.document.getElementById('m7PowerV20Body');
    if (!body) return;
    const snaps = listSnapshots();
    const rl = getRateLimitConfig();
    const audits = getAudit().slice(0, 15);
    const whs = listWebhooks();
    const chk = runChecklist();

    const snapHtml = snaps.length
      ? snaps.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 8px;border:1px solid var(--border);border-radius:8px;font-size:12px;">
          <span><b>${s.label}</b> (${s.fileCount} ไฟล์) <span style="opacity:.65;">${s.createdAt.slice(11,19)}</span></span>
          <div style="display:flex;gap:4px;">
            <button class="btn-success" style="padding:2px 8px;font-size:11px;" onclick="M7PowerV20.restoreSnapshot('${s.id}');M7PowerV20.renderModal();showToast('↩️ ย้อนเวอร์ชันแล้ว');">ย้อนกลับ</button>
            <button class="btn-danger" style="padding:2px 8px;font-size:11px;" onclick="M7PowerV20.deleteSnapshot('${s.id}');M7PowerV20.renderModal();">ลบ</button>
          </div>
        </div>`).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มี Snapshot</div>';

    const whHtml = whs.length
      ? whs.map(w => `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:4px 8px;border:1px solid var(--border);border-radius:8px;">
          <span><code>${w.event}</code> → ${w.target}</span>
          <button class="btn-danger" style="padding:2px 8px;font-size:11px;" onclick="M7PowerV20.deleteWebhook('${w.id}');M7PowerV20.renderModal();">ลบ</button>
        </div>`).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มี Webhook</div>';

    const auditHtml = audits.length
      ? audits.map(a => `<div style="font-size:11px;font-family:monospace;padding:2px 0;border-bottom:1px solid rgba(255,255,255,.06);">[${a.at.slice(11,19)}] <b>${a.type}</b> ${a.detail}</div>`).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มีบันทึก</div>';

    body.innerHTML = `
      <div class="info-box">
        <b>Checklist ความพร้อมระบบ:</b>
        LinkV15 ${chk.linkV15 ? '✅' : '❌'} • LinkMgr ${chk.linkManager ? '✅' : '❌'} • JSVault ${chk.jsVault ? '✅' : '❌'} • MockSrv ${chk.mockServer ? '✅' : '❌'} • ProjSrv ${chk.projectServer ? '✅' : '❌'} • SuiteV19 ${chk.suiteV19 ? '✅' : '❌'}
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>📸 Version Snapshots & Rollback</b>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <input id="m7SnapLabel" class="input-box" style="flex:1;min-width:160px;" placeholder="ชื่อ Snapshot เช่น ก่อนแก้หน้าแรก">
          <button class="btn-primary" onclick="M7PowerV20.saveSnapshot(document.getElementById('m7SnapLabel').value);M7PowerV20.renderModal();showToast('📸 บันทึก Snapshot แล้ว');">+ บันทึก</button>
        </div>
        ${snapHtml}
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>🛡️ Local Rate Limiter & Health Monitor</b>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <label style="font-size:12px;"><input id="m7RlOn" type="checkbox" ${rl.enabled ? 'checked' : ''}> เปิดจำกัด</label>
          <label style="font-size:12px;">สูงสุด/นาที: <input id="m7RlMax" type="number" class="input-box" style="width:80px;display:inline-block;" value="${rl.maxPerMin}"></label>
          <button class="btn-success" onclick="M7PowerV20.setRateLimitConfig({enabled:document.getElementById('m7RlOn').checked,maxPerMin:document.getElementById('m7RlMax').value});M7PowerV20.renderModal();showToast('🛡️ บันทึก Rate Limiter แล้ว');">บันทึก</button>
          <button class="btn-info" onclick="M7PowerV20.pingHealth().then(r=>{showToast((r.ok?'✅ Online':'❌ Offline')+' ('+r.ms+'ms)');M7PowerV20.renderModal();});">💓 เช็ก Health</button>
          <button class="btn-warning" onclick="M7PowerV20.toggleAutoHealth(true);showToast('💓 เปิด Auto-Health ทุก 15 วินาที');">▶ Auto-Health</button>
        </div>
      </div>

      <div class="saved-card" style="gap:6px;">
        <b>🔔 Local Webhook Simulator</b>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <input id="m7WhEv" class="input-box" style="width:140px;" value="link.open">
          <input id="m7WhTarget" class="input-box" style="flex:1;min-width:140px;" value="local://log">
          <button class="btn-primary" onclick="M7PowerV20.addWebhook(document.getElementById('m7WhEv').value,document.getElementById('m7WhTarget').value);M7PowerV20.renderModal();">+ เพิ่ม</button>
          <button class="btn-info" onclick="const r=M7PowerV20.triggerWebhook(document.getElementById('m7WhEv').value,{test:true});M7PowerV20.renderModal();showToast('🔔 ยิงแล้ว '+r.fired+' รายการ');">ยิงทดสอบ</button>
        </div>
        ${whHtml}
      </div>

      <div class="saved-card" style="gap:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <b>📋 Activity & Security Audit Log</b>
          <button class="btn-danger" style="padding:2px 8px;font-size:11px;" onclick="M7PowerV20.clearAudit();M7PowerV20.renderModal();">ล้าง Log</button>
        </div>
        <div style="max-height:130px;overflow:auto;">${auditHtml}</div>
      </div>
    `;
  }

  global.M7PowerV20 = {
    version: VERSION,
    listSnapshots,
    saveSnapshot,
    restoreSnapshot,
    deleteSnapshot,
    getRateLimitConfig,
    setRateLimitConfig,
    pingHealth,
    toggleAutoHealth,
    listWebhooks,
    addWebhook,
    deleteWebhook,
    triggerWebhook,
    getAudit,
    clearAudit,
    runChecklist,
    openModal,
    renderModal
  };
})(typeof window !== 'undefined' ? window : globalThis);
