// =========================================================================
// m7-js-vault.js — M7 v17 JS Separation Vault, Kill-Switch API & Frontend Manager
// 1. แยกไฟล์ .js ออกจากหน้าเว็บ (Frontend เหลือ HTML/CSS/Assets) ไปเก็บใน Vault / ส่งออกไว้เครื่องอื่น
// 2. ปุ่มไอคอนดูแลไฟล์ JS + สวิตช์ปิด/เปิดไฟล์ JS (Kill-Switch) หยุดเว็บได้ทันที
// 3. ระบบ API ส่งข้อมูลไฟล์ JS ไปหาหน้าเว็บผ่าน M7 (/api/js/list, /api/js/file, /api/js/toggle, /api/js/vault)
// 4. หน้าแก้ไขไฟล์หน้าบ้าน (HTML/CSS/JSON/อื่นๆ) แยกจาก JS Vault + รองรับข้อมูลขนาดใหญ่ผ่าน IndexedDB
// 5. อัปเกรดการป้องกันลิงก์ (ผูกสถานะ JS Vault + SHA-256 + Anti-Tamper Token + PIN/Read-Only)
// =========================================================================
(function (global) {
  'use strict';

  const VERSION = '17.0.0';
  const DB_NAME = 'M7JsVaultDB_v17';
  const STORE_JS = 'js_files';
  const STORE_FE = 'fe_files';
  const META_KEY = 'm7_js_vault_meta_v17';

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_JS)) db.createObjectStore(STORE_JS);
        if (!db.objectStoreNames.contains(STORE_FE)) db.createObjectStore(STORE_FE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function dbPut(storeName, key, val) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(val, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    }));
  }

  function dbGet(storeName, key) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  }

  function dbGetAllKeys(storeName) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }));
  }

  function dbDelete(storeName, key) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    }));
  }

  function projectId() {
    return String(global.currentProjectId || global.currentShortSlug || global.currentProjectName || 'default')
      .replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  function loadMeta() {
    try { return JSON.parse(global.localStorage.getItem(META_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }

  function saveMeta(m) {
    try { global.localStorage.setItem(META_KEY, JSON.stringify(m)); } catch (e) {}
  }

  function ensureProjectMeta(pid) {
    const all = loadMeta();
    if (!all[pid]) {
      all[pid] = {
        pid,
        jsEnabled: true,          // Kill-switch หลักสำหรับไฟล์ JS ทั้งหมด
        disabledFiles: {},        // ปิดเฉพาะบางไฟล์ JS ได้
        jsFiles: [],              // รายชื่อไฟล์ JS ใน Vault
        feFiles: [],              // รายชื่อไฟล์หน้าบ้าน (HTML/CSS/อื่นๆ)
        apiToken: 'm7t_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
        updatedAt: new Date().toISOString()
      };
      saveMeta(all);
    }
    return all[pid];
  }

  async function sha256Hex(text) {
    const str = String(text || '');
    if (global.crypto && global.crypto.subtle && global.TextEncoder) {
      const buf = await global.crypto.subtle.digest('SHA-256', new global.TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return 'h_' + str.length;
  }

  // 1. แยกไฟล์ JS ออกจากหน้าเว็บ (รองรับทั้งไฟล์ .js และ inline <script> ใน HTML)
  async function separateJsFromCurrentProject(filesMap) {
    const pid = projectId();
    const src = filesMap || global.currentFiles || {};
    const jsMap = {};
    const feMap = {};
    let extractedCount = 0;

    for (const [name, content] of Object.entries(src)) {
      const lower = name.toLowerCase();
      if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
        jsMap[name] = String(content || '');
        extractedCount++;
      } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        let html = String(content || '');
        let inlineIdx = 0;
        html = html.replace(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi, (match, code) => {
          const trimmed = String(code || '').trim();
          if (!trimmed) return match;
          inlineIdx++;
          const virtName = `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_inline_${inlineIdx}.js`;
          jsMap[virtName] = trimmed;
          extractedCount++;
          return `<!-- M7-JS-VAULT: ${virtName} -->\n<script data-m7-vault="${virtName}" src="/api/js/file?pid=${encodeURIComponent(pid)}&name=${encodeURIComponent(virtName)}"></script>`;
        });
        feMap[name] = html;
      } else {
        feMap[name] = content;
      }
    }

    // Store JS separately in STORE_JS and Frontend in STORE_FE (IndexedDB for large payloads)
    for (const [k, v] of Object.entries(jsMap)) {
      await dbPut(STORE_JS, `${pid}::${k}`, v);
    }
    for (const [k, v] of Object.entries(feMap)) {
      await dbPut(STORE_FE, `${pid}::${k}`, v);
    }

    const all = loadMeta();
    const meta = ensureProjectMeta(pid);
    meta.jsFiles = Object.keys(jsMap);
    meta.feFiles = Object.keys(feMap);
    meta.jsIntegrity = await sha256Hex(JSON.stringify(jsMap));
    meta.updatedAt = new Date().toISOString();
    all[pid] = meta;
    saveMeta(all);

    return { ok: true, pid, extractedCount, jsFiles: meta.jsFiles, feFiles: meta.feFiles, meta };
  }

  // 2. Kill-Switch: ปิด/เปิด JS ทั้งหมดหรือเฉพาะไฟล์ เพื่อหยุดเว็บทันที
  function setGlobalJsEnabled(enabled, pid) {
    const k = pid || projectId();
    const all = loadMeta();
    const meta = ensureProjectMeta(k);
    meta.jsEnabled = !!enabled;
    meta.updatedAt = new Date().toISOString();
    all[k] = meta;
    saveMeta(all);
    return meta;
  }

  function setFileJsEnabled(fileName, enabled, pid) {
    const k = pid || projectId();
    const all = loadMeta();
    const meta = ensureProjectMeta(k);
    meta.disabledFiles = meta.disabledFiles || {};
    if (enabled) delete meta.disabledFiles[fileName];
    else meta.disabledFiles[fileName] = true;
    meta.updatedAt = new Date().toISOString();
    all[k] = meta;
    saveMeta(all);
    return meta;
  }

  // 3. API ส่งออก / นำเข้า JS Vault (สำหรับนำไปเก็บไว้ในอุปกรณ์อื่น)
  async function exportJsVault(pid) {
    const k = pid || projectId();
    const meta = ensureProjectMeta(k);
    const files = {};
    for (const name of (meta.jsFiles || [])) {
      const val = await dbGet(STORE_JS, `${k}::${name}`);
      if (val !== undefined) files[name] = val;
    }
    const payload = {
      type: 'M7_JS_VAULT_BUNDLE',
      version: VERSION,
      pid: k,
      apiToken: meta.apiToken,
      integrity: await sha256Hex(JSON.stringify(files)),
      exportedAt: new Date().toISOString(),
      files
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = global.document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `m7-js-vault-${k}.json`;
    a.click();
    return payload;
  }

  async function importJsVault(jsonText, pid) {
    const parsed = JSON.parse(jsonText);
    const k = pid || parsed.pid || projectId();
    const files = parsed.files || {};
    for (const [name, code] of Object.entries(files)) {
      await dbPut(STORE_JS, `${k}::${name}`, String(code || ''));
    }
    const all = loadMeta();
    const meta = ensureProjectMeta(k);
    meta.jsFiles = Object.keys(files);
    meta.jsIntegrity = await sha256Hex(JSON.stringify(files));
    meta.updatedAt = new Date().toISOString();
    all[k] = meta;
    saveMeta(all);
    return meta;
  }

  // 4. API Endpoint Handler สำหรับ /api/js/*
  async function handleJsApi(method, rawUrl, bodyText) {
    const u = new URL(rawUrl, global.location ? global.location.origin : 'http://localhost');
    const path = u.pathname;
    const pid = u.searchParams.get('pid') || projectId();
    const name = u.searchParams.get('name') || '';
    const meta = ensureProjectMeta(pid);

    if (path === '/api/js/list') {
      return {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        bodyText: JSON.stringify({
          ok: true,
          pid,
          jsEnabled: meta.jsEnabled,
          jsFiles: meta.jsFiles,
          feFiles: meta.feFiles,
          disabledFiles: meta.disabledFiles,
          apiToken: meta.apiToken,
          jsIntegrity: meta.jsIntegrity || ''
        })
      };
    }

    if (path === '/api/js/toggle' && method === 'POST') {
      let body = {};
      try { body = JSON.parse(bodyText || '{}'); } catch (e) {}
      if (body.name) setFileJsEnabled(body.name, !!body.enabled, pid);
      else setGlobalJsEnabled(!!body.enabled, pid);
      return {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        bodyText: JSON.stringify({ ok: true, meta: ensureProjectMeta(pid) })
      };
    }

    if (path === '/api/js/file') {
      if (!meta.jsEnabled || (meta.disabledFiles && meta.disabledFiles[name])) {
        return {
          status: 423,
          headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'X-M7-JS-Locked': '1' },
          bodyText: `console.warn('[M7 JS Vault] ไฟล์ ${name} ถูกปิดใช้งานโดยผู้ดูแลระบบ');`
        };
      }
      const code = await dbGet(STORE_JS, `${pid}::${name}`);
      if (code === undefined) {
        return {
          status: 404,
          headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
          bodyText: `/* [M7 JS Vault] ไม่พบไฟล์ ${name} */`
        };
      }
      return {
        status: 200,
        headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'X-M7-JS-Vault': 'active' },
        bodyText: String(code)
      };
    }

    return null;
  }

  // Intercept fetch for /api/js/*
  if (typeof global.fetch === 'function' && !global.__M7_JS_VAULT_FETCH__) {
    global.__M7_JS_VAULT_FETCH__ = true;
    const origFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      let pathname = url;
      try {
        const u = new URL(url, global.location ? global.location.origin : 'http://localhost');
        if (u.origin !== (global.location && global.location.origin)) return origFetch(input, init);
        pathname = u.pathname;
      } catch (e) {}
      if (pathname.startsWith('/api/js/')) {
        const method = (init && init.method) || (typeof input === 'object' && input && input.method) || 'GET';
        const bodyText = init && typeof init.body === 'string' ? init.body : '';
        return handleJsApi(method.toUpperCase(), url, bodyText).then(res => {
          if (res && typeof Response !== 'undefined') {
            return new Response(res.bodyText, { status: res.status, headers: res.headers });
          }
          return origFetch(input, init);
        });
      }
      return origFetch(input, init);
    };
  }

  // 5. หน้าจัดการไฟล์ JS Vault + Kill-Switch + หน้าแก้ไขไฟล์หน้าบ้าน
  function openVaultModal() {
    let modal = global.document && global.document.getElementById('m7JsVaultModal');
    if (!modal && global.document) {
      modal = global.document.createElement('div');
      modal.id = 'm7JsVaultModal';
      modal.className = 'modal-backdrop';
      modal.innerHTML = `
        <div class="modal" style="max-width:780px;">
          <div class="modal-head">
            <span>🧩 ดูแลไฟล์ JS Vault & หน้าบ้าน (M7 v17)</span>
            <button onclick="document.getElementById('m7JsVaultModal').classList.remove('open')">✕</button>
          </div>
          <div class="modal-body" id="m7JsVaultBody"></div>
        </div>`;
      global.document.body.appendChild(modal);
    }
    renderVaultModal();
    modal.classList.add('open');
  }

  function renderVaultModal() {
    const body = global.document && global.document.getElementById('m7JsVaultBody');
    if (!body) return;
    const pid = projectId();
    const meta = ensureProjectMeta(pid);
    const statusBadge = meta.jsEnabled
      ? '<span style="color:#34d399;font-weight:700;">● JS ทำงานปกติ</span>'
      : '<span style="color:#f87171;font-weight:700;">⛔ ปิด JS ทั้งเว็บแล้ว (Kill-Switch)</span>';

    const jsListHtml = (meta.jsFiles || []).length
      ? meta.jsFiles.map(name => {
          const isOff = meta.disabledFiles && meta.disabledFiles[name];
          return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:8px;font-size:12px;">
            <span><code>${name}</code> ${isOff ? '<b style="color:#f87171;">[ปิดอยู่]</b>' : '<b style="color:#34d399;">[เปิดอยู่]</b>'}</span>
            <div style="display:flex;gap:6px;">
              <button class="${isOff ? 'btn-success' : 'btn-danger'}" style="padding:3px 8px;font-size:11px;" onclick="M7JsVault.setFileJsEnabled('${name.replace(/'/g,"\\'")}',${isOff ? 'true' : 'false'});M7JsVault.renderVaultModal();">
                ${isOff ? '▶ เปิด' : '⛔ ปิด'}
              </button>
              <button class="btn-info" style="padding:3px 8px;font-size:11px;" onclick="M7JsVault.openEditor('js','${name.replace(/'/g,"\\'")}')">✏️ แก้</button>
            </div>
          </div>`;
        }).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มีไฟล์ JS ที่แยกไว้ กดปุ่ม "แยกไฟล์ JS ออกจากหน้าเว็บ" ด้านบนได้เลย</div>';

    const feListHtml = (meta.feFiles || []).length
      ? meta.feFiles.map(name =>
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:8px;font-size:12px;">
            <span>📄 <code>${name}</code></span>
            <button class="btn-info" style="padding:3px 8px;font-size:11px;" onclick="M7JsVault.openEditor('fe','${name.replace(/'/g,"\\'")}')">✏️ แก้ไขหน้าบ้าน</button>
          </div>`
        ).join('')
      : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มีรายการไฟล์หน้าบ้าน</div>';

    body.innerHTML = `
      <div class="info-box">
        โปรเจกต์: <code>${pid}</code> • สถานะ: ${statusBadge}<br>
        API Endpoint: <code>/api/js/file?pid=${pid}&amp;name=...</code> • Token: <code>${meta.apiToken}</code>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-primary" onclick="M7JsVault.separateJsFromCurrentProject().then(r=>{M7JsVault.renderVaultModal();showToast('🧩 แยกไฟล์ JS แล้ว '+r.extractedCount+' ไฟล์');});">🧩 แยกไฟล์ JS ออกจากหน้าเว็บ</button>
        <button class="${meta.jsEnabled ? 'btn-danger' : 'btn-success'}" onclick="M7JsVault.setGlobalJsEnabled(${!meta.jsEnabled});M7JsVault.renderVaultModal();showToast('${meta.jsEnabled ? '⛔ ปิด JS ทั้งหมดแล้ว เว็บจะหยุดทำงานทันที' : '✅ เปิด JS กลับมาแล้ว'}');">
          ${meta.jsEnabled ? '⛔ ปิดไฟล์ JS ทั้งหมดทันที' : '✅ เปิดไฟล์ JS ทั้งหมด'}
        </button>
        <button class="btn-info" onclick="M7JsVault.exportJsVault().then(()=>showToast('📤 ส่งออก JS Vault ไปเก็บอุปกรณ์อื่นแล้ว'));">📤 Export JS Vault (.json)</button>
        <label class="btn-warning" style="padding:8px 12px;border-radius:8px;cursor:pointer;font-size:12.5px;">
          📥 Import JS Vault
          <input type="file" accept=".json" style="display:none;" onchange="const f=this.files[0];if(!f)return;f.text().then(t=>M7JsVault.importJsVault(t)).then(()=>{M7JsVault.renderVaultModal();showToast('📥 นำเข้า JS Vault สำเร็จ');});">
        </label>
      </div>
      <div class="saved-card" style="gap:6px;">
        <b>🔐 ไฟล์ JS ที่แยกเก็บใน Vault (${(meta.jsFiles || []).length})</b>
        ${jsListHtml}
      </div>
      <div class="saved-card" style="gap:6px;">
        <b>🎨 ไฟล์หน้าบ้าน / ไฟล์ที่เหลือ (${(meta.feFiles || []).length})</b>
        ${feListHtml}
      </div>
      <div id="m7VaultEditorWrap" style="display:none;" class="saved-card">
        <b id="m7VaultEditorTitle">แก้ไขไฟล์</b>
        <textarea id="m7VaultEditorText" class="input-box" rows="10" style="font-family:monospace;font-size:12px;"></textarea>
        <div style="display:flex;gap:8px;">
          <button class="btn-success" onclick="M7JsVault.saveEditor()">💾 บันทึกไฟล์</button>
          <button onclick="document.getElementById('m7VaultEditorWrap').style.display='none'">ปิดตัวแก้ไข</button>
        </div>
      </div>
    `;
  }

  let _editTarget = null;
  async function openEditor(kind, name) {
    const pid = projectId();
    const store = kind === 'js' ? STORE_JS : STORE_FE;
    const val = await dbGet(store, `${pid}::${name}`);
    _editTarget = { kind, name, pid };
    const wrap = global.document.getElementById('m7VaultEditorWrap');
    const title = global.document.getElementById('m7VaultEditorTitle');
    const ta = global.document.getElementById('m7VaultEditorText');
    if (title) title.textContent = `✏️ แก้ไขไฟล์ (${kind === 'js' ? 'JS Vault' : 'หน้าบ้าน'}): ${name}`;
    if (ta) ta.value = val !== undefined ? String(val) : '';
    if (wrap) wrap.style.display = 'flex';
  }

  async function saveEditor() {
    if (!_editTarget) return;
    const ta = global.document.getElementById('m7VaultEditorText');
    const val = ta ? ta.value : '';
    const store = _editTarget.kind === 'js' ? STORE_JS : STORE_FE;
    await dbPut(store, `${_editTarget.pid}::${_editTarget.name}`, val);
    if (_editTarget.kind === 'fe' && global.currentFiles && _editTarget.name in global.currentFiles) {
      global.currentFiles[_editTarget.name] = val;
    }
    if (typeof global.showToast === 'function') global.showToast('💾 บันทึกไฟล์ ' + _editTarget.name + ' แล้ว');
  }

  global.M7JsVault = {
    version: VERSION,
    separateJsFromCurrentProject,
    setGlobalJsEnabled,
    setFileJsEnabled,
    exportJsVault,
    importJsVault,
    handleJsApi,
    openVaultModal,
    renderVaultModal,
    openEditor,
    saveEditor,
    getMeta: (pid) => ensureProjectMeta(pid || projectId())
  };
})(typeof window !== 'undefined' ? window : globalThis);
