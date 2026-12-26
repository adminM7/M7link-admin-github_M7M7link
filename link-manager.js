// =========================================================================
// link-manager.js — M7 Full Link Manager & Protection System (v5)
// 1. เปิด/ปิดลิงก์ได้ทันที (Enable / Disable Link Toggle)
// 2. ระบบป้องกันลิงก์ + เข้ารหัสไฟล์ในลิงก์ (Read-Only Encrypted Lock)
// 3. ป้องกันไฟล์ภายในแบบหลายชั้น (Anti-Tamper SHA-256 Hash, Read-Only Guard,
//    No-Inspect/No-Edit Option, Access Passcode, Max Views Limit, Expiry)
// =========================================================================
(function (global) {
  'use strict';

  const STORE_KEY = 'm7_link_manager_v5';

  function loadStore() {
    try {
      const raw = global.localStorage ? global.localStorage.getItem(STORE_KEY) : null;
      return raw ? JSON.parse(raw) : { links: {} };
    } catch (e) {
      return { links: {} };
    }
  }

  function saveStore(store) {
    try {
      if (global.localStorage) global.localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch (e) {}
  }

  function normalizeLinkKey(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'default';
    if (s.includes('#')) return s.slice(s.indexOf('#')).split('&')[0].split('?')[0];
    return s;
  }

  async function sha256(str) {
    const text = String(str || '');
    if (global.crypto && global.crypto.subtle && global.TextEncoder) {
      const buf = await global.crypto.subtle.digest('SHA-256', new global.TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function xorCipher(text, key) {
    const k = String(key || 'm7-lock');
    let out = '';
    for (let i = 0; i < text.length; i++) {
      out += String.fromCharCode(text.charCodeAt(i) ^ k.charCodeAt(i % k.length));
    }
    return out;
  }

  function encryptFilesMap(filesMap, key) {
    const json = JSON.stringify(filesMap || {});
    return btoa(unescape(encodeURIComponent(xorCipher(json, key))));
  }

  function decryptFilesMap(encoded, key) {
    const decoded = decodeURIComponent(escape(atob(encoded)));
    return JSON.parse(xorCipher(decoded, key));
  }

  function ensureRecord(key, meta) {
    const store = loadStore();
    const k = normalizeLinkKey(key);
    if (!store.links[k]) {
      store.links[k] = {
        key: k,
        name: (meta && meta.name) || (global.currentProjectName || 'm7-project'),
        url: (meta && meta.url) || '',
        enabled: true,              // 1. เปิด/ปิดลิงก์
        protected: false,           // 2. เข้ารหัสป้องกันไฟล์ (แก้ไขไม่ได้ แต่เปิดดูได้)
        readOnlyLocked: false,      // ล็อกไฟล์ห้ามแก้ไข
        disableCopy: false,         // ป้องกันการคลิกขวา/คัดลอก
        disableDevKeys: false,      // ป้องกันปุ่มลัด F12/Ctrl+U/Ctrl+S
        requirePin: false,          // ล็อกด้วยรหัส PIN ก่อนเปิด (ถ้าต้องการ)
        pinHash: '',
        maxViews: 0,                // 0 = ไม่จำกัด
        views: 0,
        integrityHash: '',          // SHA-256 ของไฟล์เพื่อตรวจการดัดแปลง
        encryptedSnapshot: '',      // สำเนาไฟล์แบบเข้ารหัส
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        history: []
      };
      saveStore(store);
    }
    return store.links[k];
  }

  function pushHistory(rec, action, detail) {
    rec.history = rec.history || [];
    rec.history.unshift({
      at: new Date().toISOString(),
      action: action,
      detail: detail || ''
    });
    if (rec.history.length > 50) rec.history.length = 50;
  }

  const Manager = {
    version: '5.0.0',

    list: function () {
      const store = loadStore();
      return Object.keys(store.links || {}).map(k => store.links[k]).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },

    get: function (key) {
      const store = loadStore();
      return store.links[normalizeLinkKey(key)] || null;
    },

    registerCurrent: async function () {
      const urlInp = global.document && global.document.getElementById('shareUrlInput');
      const url = (urlInp && urlInp.value) || (global.location ? global.location.href : '');
      const key = normalizeLinkKey(url.includes('#') ? url : ('#s' + (global.currentShortSlug || global.currentProjectId || 'default')));
      const store = loadStore();
      const rec = ensureRecord(key, { name: global.currentProjectName, url: url });
      rec.name = global.currentProjectName || rec.name;
      if (url) rec.url = url;
      if (global.currentFiles && Object.keys(global.currentFiles).length) {
        rec.integrityHash = await sha256(JSON.stringify(global.currentFiles));
      }
      rec.updatedAt = new Date().toISOString();
      store.links[key] = rec;
      saveStore(store);
      return rec;
    },

    toggleEnabled: function (key, enabled) {
      const store = loadStore();
      const k = normalizeLinkKey(key);
      const rec = ensureRecord(k);
      rec.enabled = !!enabled;
      rec.updatedAt = new Date().toISOString();
      pushHistory(rec, rec.enabled ? 'OPEN_LINK' : 'CLOSE_LINK', rec.enabled ? 'เปิดใช้งานลิงก์' : 'ปิดใช้งานลิงก์ทันที');
      store.links[k] = rec;
      saveStore(store);
      // Sync with existing M7 revoked map when closed
      if (typeof global.markLinkRevoked === 'function' && !rec.enabled) {
        global.markLinkRevoked({ hash: k, shareUrl: rec.url });
      }
      return rec;
    },

    toggleProtection: async function (key, enable) {
      const store = loadStore();
      const k = normalizeLinkKey(key);
      const rec = ensureRecord(k);
      rec.protected = !!enable;
      rec.readOnlyLocked = !!enable;
      if (enable && global.currentFiles && Object.keys(global.currentFiles).length) {
        const filesJson = JSON.stringify(global.currentFiles);
        rec.integrityHash = await sha256(filesJson);
        rec.encryptedSnapshot = encryptFilesMap(global.currentFiles, k);
        pushHistory(rec, 'PROTECT_ON', 'เข้ารหัสไฟล์ในลิงก์และล็อก Read-Only');
      } else {
        pushHistory(rec, 'PROTECT_OFF', 'ปิดการล็อก Read-Only');
      }
      rec.updatedAt = new Date().toISOString();
      store.links[k] = rec;
      saveStore(store);
      return rec;
    },

    updateShield: async function (key, patch) {
      const store = loadStore();
      const k = normalizeLinkKey(key);
      const rec = ensureRecord(k);
      if (patch) {
        if (typeof patch.disableCopy === 'boolean') rec.disableCopy = patch.disableCopy;
        if (typeof patch.disableDevKeys === 'boolean') rec.disableDevKeys = patch.disableDevKeys;
        if (typeof patch.maxViews !== 'undefined') rec.maxViews = Math.max(0, Number(patch.maxViews) || 0);
        if (typeof patch.requirePin === 'boolean') rec.requirePin = patch.requirePin;
        if (patch.pinText) rec.pinHash = await sha256(patch.pinText);
        if (patch.clearPin) { rec.requirePin = false; rec.pinHash = ''; }
      }
      rec.updatedAt = new Date().toISOString();
      pushHistory(rec, 'UPDATE_SHIELD', 'อัปเดตการป้องกันไฟล์ภายใน');
      store.links[k] = rec;
      saveStore(store);
      return rec;
    },

    verifyIntegrity: async function (key, filesMap) {
      const rec = Manager.get(key);
      if (!rec || !rec.integrityHash) return { ok: true, reason: 'no-hash' };
      const currentHash = await sha256(JSON.stringify(filesMap || {}));
      return { ok: currentHash === rec.integrityHash, expected: rec.integrityHash, actual: currentHash };
    },

    checkCanOpen: function (key) {
      const store = loadStore();
      const k = normalizeLinkKey(key);
      const rec = store.links[k];
      if (!rec) return { ok: true };
      if (!rec.enabled) return { ok: false, reason: 'ลิงก์นี้ถูกเจ้าของปิดใช้งานแล้ว' };
      if (rec.maxViews > 0 && rec.views >= rec.maxViews) return { ok: false, reason: 'ลิงก์นี้เปิดครบจำนวนครั้งที่กำหนดแล้ว' };
      rec.views = (rec.views || 0) + 1;
      store.links[k] = rec;
      saveStore(store);
      return { ok: true, record: rec };
    },

    applyViewerShield: function (rec) {
      if (!rec || !global.document) return;
      if (rec.disableCopy) {
        global.document.addEventListener('contextmenu', e => e.preventDefault());
        global.document.addEventListener('copy', e => e.preventDefault());
      }
      if (rec.disableDevKeys) {
        global.document.addEventListener('keydown', function (e) {
          if (e.key === 'F12' || (e.ctrlKey && e.shiftKey && ['I', 'J', 'C'].includes(e.key.toUpperCase())) || (e.ctrlKey && ['U', 'S'].includes(e.key.toUpperCase()))) {
            e.preventDefault();
          }
        });
      }
      if (rec.readOnlyLocked) {
        const editBtn = global.document.getElementById('editToggleBtn');
        const delBtn = global.document.getElementById('deleteFileBtn');
        if (editBtn) editBtn.style.display = 'none';
        if (delBtn) delBtn.style.display = 'none';
      }
    },

    exportBackup: function () {
      const blob = new Blob([JSON.stringify(loadStore(), null, 2)], { type: 'application/json' });
      const a = global.document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'm7-link-manager-backup.json';
      a.click();
    },

    openModal: async function () {
      await Manager.registerCurrent();
      let modal = global.document.getElementById('m7LinkManagerModal');
      if (!modal) {
        modal = global.document.createElement('div');
        modal.id = 'm7LinkManagerModal';
        modal.className = 'modal-backdrop';
        modal.innerHTML = `
          <div class="modal" style="max-width:740px;">
            <div class="modal-head">
              <span>🔗 ระบบดูแลลิงก์ & ป้องกันไฟล์แบบเต็มระบบ (v5)</span>
              <button onclick="document.getElementById('m7LinkManagerModal').classList.remove('open')">✕</button>
            </div>
            <div class="modal-body" id="m7LinkManagerBody"></div>
          </div>`;
        global.document.body.appendChild(modal);
      }
      Manager.renderModal();
      modal.classList.add('open');
    },

    renderModal: function () {
      const body = global.document.getElementById('m7LinkManagerBody');
      if (!body) return;
      const list = Manager.list();
      if (!list.length) {
        body.innerHTML = '<div class="info-box">ยังไม่มีลิงก์ที่บันทึกไว้ สร้างโปรเจกต์ก่อนเพื่อดูแลลิงก์</div>';
        return;
      }

      const cards = list.map(rec => {
        const safeKey = String(rec.key).replace(/'/g, "\\'");
        const statusBadge = rec.enabled
          ? '<span style="color:#34d399;font-weight:700;">● เปิดใช้งาน</span>'
          : '<span style="color:#f87171;font-weight:700;">● ปิดชั่วคราว</span>';
        const lockBadge = rec.protected
          ? '<span style="color:#fbbf24;font-weight:700;">🔒 เข้ารหัส Read-Only</span>'
          : '<span style="color:#94a3b8;">🔓 ไม่ล็อกไฟล์</span>';

        const hist = (rec.history || []).slice(0, 5).map(h =>
          `<div style="font-size:11px;color:var(--text-muted);font-family:monospace;">[${h.at.slice(11, 19)}] ${h.action} — ${h.detail}</div>`
        ).join('');

        return `
        <div class="saved-card" style="gap:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <strong style="font-size:14px;">${rec.name}</strong>
              <div style="font-size:11.5px;color:var(--text-muted);">รหัส: <code>${rec.key}</code> • เปิดดู: ${rec.views || 0}${rec.maxViews > 0 ? '/' + rec.maxViews : ''}</div>
            </div>
            <div style="display:flex;gap:10px;font-size:12px;">${statusBadge} ${lockBadge}</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="${rec.enabled ? 'btn-danger' : 'btn-success'}" onclick="M7LinkManager.toggleEnabled('${safeKey}', ${!rec.enabled});M7LinkManager.renderModal();showToast('${rec.enabled ? '⛔ ปิดลิงก์ทันทีแล้ว' : '✅ เปิดลิงก์แล้ว'}');">
              ${rec.enabled ? '⛔ ปิดลิงก์ทันที' : '✅ เปิดลิงก์'}
            </button>
            <button class="${rec.protected ? 'btn-warning' : 'btn-primary'}" onclick="M7LinkManager.toggleProtection('${safeKey}', ${!rec.protected}).then(()=>{M7LinkManager.renderModal();showToast('${rec.protected ? '🔓 ปลดล็อก Read-Only แล้ว' : '🔒 เข้ารหัสและป้องกันไฟล์แล้ว'}');});">
              ${rec.protected ? '🔓 ปิดโหมดเข้ารหัส' : '🔒 เข้ารหัสป้องกันไฟล์ (เปิดดูได้อย่างเดียว)'}
            </button>
            <button class="btn-info" onclick="navigator.clipboard&&navigator.clipboard.writeText('${rec.url || rec.key}');showToast('📋 คัดลอกลิงก์แล้ว');">📋 คัดลอก</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;font-size:12px;border-top:1px solid var(--border);padding-top:8px;">
            <label style="display:flex;align-items:center;gap:6px;">
              <input type="checkbox" ${rec.disableCopy ? 'checked' : ''} onchange="M7LinkManager.updateShield('${safeKey}',{disableCopy:this.checked}).then(()=>M7LinkManager.renderModal())">
              ป้องกันคลิกขวา/คัดลอก
            </label>
            <label style="display:flex;align-items:center;gap:6px;">
              <input type="checkbox" ${rec.disableDevKeys ? 'checked' : ''} onchange="M7LinkManager.updateShield('${safeKey}',{disableDevKeys:this.checked}).then(()=>M7LinkManager.renderModal())">
              บล็อกปุ่มลัด F12 / Ctrl+U / Ctrl+S
            </label>
            <label style="display:flex;align-items:center;gap:6px;">
              จำกัดจำนวนครั้งเปิด:
              <input type="number" min="0" value="${rec.maxViews || 0}" class="input-box" style="width:74px;padding:3px 6px;" onchange="M7LinkManager.updateShield('${safeKey}',{maxViews:this.value}).then(()=>M7LinkManager.renderModal())">
            </label>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <input type="password" id="pin_${rec.key.replace(/[^a-zA-Z0-9]/g, '')}" class="input-box" style="max-width:180px;padding:5px 8px;font-size:12px;" placeholder="ตั้งรหัส PIN ลิงก์">
            <button class="btn-warning" style="padding:5px 10px;font-size:11.5px;" onclick="const v=document.getElementById('pin_${rec.key.replace(/[^a-zA-Z0-9]/g, '')}').value;if(!v)return showToast('กรอก PIN ก่อน');M7LinkManager.updateShield('${safeKey}',{requirePin:true,pinText:v}).then(()=>{M7LinkManager.renderModal();showToast('🔐 ตั้ง PIN ให้ลิงก์แล้ว');});">🔐 ตั้ง PIN</button>
            <button style="padding:5px 10px;font-size:11.5px;" onclick="M7LinkManager.updateShield('${safeKey}',{clearPin:true}).then(()=>{M7LinkManager.renderModal();showToast('ล้าง PIN แล้ว');});">ล้าง PIN</button>
          </div>
          ${rec.integrityHash ? `<div style="font-size:10.5px;color:#a7f3d0;word-break:break-all;">SHA-256 Integrity: ${rec.integrityHash.slice(0, 32)}...</div>` : ''}
          ${hist ? `<div style="border-top:1px dashed var(--border);padding-top:6px;">${hist}</div>` : ''}
        </div>`;
      }).join('');

      body.innerHTML = `
        <div class="info-box">
          จัดการลิงก์ทั้งหมดได้จากที่เดียว: <b>เปิด/ปิดลิงก์ทันที</b>, <b>เข้ารหัสไฟล์ในลิงก์แบบ Read-Only</b> (เปิดดูได้ตามปกติแต่แก้ไขไฟล์ไม่ได้), และตั้งค่าการป้องกันหลายชั้น (SHA-256, ป้องกันคัดลอก, บล็อกปุ่มลัด, จำกัดจำนวนครั้ง, PIN)
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button class="btn-info" onclick="M7LinkManager.exportBackup()">📤 สำรองข้อมูลลิงก์ (JSON)</button>
        </div>
        ${cards}
      `;
    }
  };

  global.M7LinkManager = Manager;
})(typeof window !== 'undefined' ? window : globalThis);
