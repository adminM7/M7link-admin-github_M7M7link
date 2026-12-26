// =========================================================================
// m7-runtime-server.js — M7 Builder Output Guard & Local Server Runner (v9)
// แก้ปัญหาโค้ด Backend/Server โผล่เป็นข้อความดิบในหน้าเว็บ + ช่วยรันเซิร์ฟเวอร์จริง
// =========================================================================
(function (global) {
  'use strict';

  function installRawCodeGuard() {
    if (!global.document || global.__M7_RAW_CODE_GUARD__) return;
    global.__M7_RAW_CODE_GUARD__ = true;

    const scanAndContain = () => {
      const walker = global.document.createTreeWalker(global.document.body || global.document.documentElement, NodeFilter.SHOW_TEXT);
      const targets = [];
      let node;
      while ((node = walker.nextNode())) {
        const txt = (node.nodeValue || '').trim();
        if (txt.length > 260 && (txt.includes('app.listen(') || txt.includes('archiver(') || txt.includes('writeGeneratedBackend') || txt.includes('fs.cpSync('))) {
          const parent = node.parentElement;
          if (parent && !parent.closest('#m7ServerSourceModal') && !parent.dataset.m7Contained) {
            targets.push(parent);
          }
        }
      }
      targets.forEach(el => {
        el.dataset.m7Contained = '1';
        const raw = el.textContent;
        el.innerHTML = `<div class="saved-card" style="margin:10px 0;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <b>📦 ตรวจพบโค้ด Backend/Server ที่ถูกพ่นออกมาในหน้าเว็บ</b>
            <button class="btn-info" onclick="M7RuntimeServer.openSourceModal()">ดู/คัดลอกโค้ด Server</button>
          </div>
          <div style="font-size:12px;color:var(--text-muted);">ซ่อนข้อความดิบไว้เพื่อไม่ให้หน้าเว็บพัง — แนะนำให้รันผ่าน <code>m7-local-server.js</code> หรือโฮสต์ Node.js</div>
        </div>`;
        global.__M7_LAST_LEAKED_SERVER_CODE__ = raw;
      });
    };

    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', () => setTimeout(scanAndContain, 300));
    } else {
      setTimeout(scanAndContain, 300);
    }
  }

  const RuntimeServer = {
    version: '10.0.0',
    openSourceModal: function () {
      let modal = global.document.getElementById('m7ServerSourceModal');
      if (!modal) {
        modal = global.document.createElement('div');
        modal.id = 'm7ServerSourceModal';
        modal.className = 'modal-backdrop';
        modal.innerHTML = `
          <div class="modal" style="max-width:780px;">
            <div class="modal-head">
              <span>🖥️ โค้ด Backend/Server ที่แยกออกมา (M7 v9)</span>
              <button onclick="document.getElementById('m7ServerSourceModal').classList.remove('open')">✕</button>
            </div>
            <div class="modal-body">
              <div class="info-box">เบราว์เซอร์รันโค้ด Node.js (<code>fs</code>, <code>archiver</code>, <code>app.listen</code>) ตรงๆ ไม่ได้ — คัดลอกไปรันด้วย <code>node m7-local-server.js</code> หรือโฮสต์ Node.js/Worker</div>
              <textarea id="m7LeakedCodeBox" class="input-box" rows="14" style="font-family:monospace;font-size:11.5px;"></textarea>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn-primary" onclick="const t=document.getElementById('m7LeakedCodeBox').value;navigator.clipboard&&navigator.clipboard.writeText(t);showToast('📋 คัดลอกโค้ด Server แล้ว');">📋 คัดลอกโค้ด</button>
                <button class="btn-success" onclick="const b=new Blob([document.getElementById('m7LeakedCodeBox').value],{type:'application/javascript'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='server.js';a.click();">💾 ดาวน์โหลด server.js</button>
              </div>
            </div>
          </div>`;
        global.document.body.appendChild(modal);
      }
      const box = global.document.getElementById('m7LeakedCodeBox');
      if (box) box.value = global.__M7_LAST_LEAKED_SERVER_CODE__ || '// ยังไม่มีโค้ดที่หลุดออกมา';
      modal.classList.add('open');
    },
    checkLocalServer: async function (url) {
      const target = (url || 'http://127.0.0.1:8787') + '/api/health';
      try {
        const res = await fetch(target, { cache: 'no-store' });
        const data = await res.json();
        return { ok: res.ok, data };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    }
  };

  installRawCodeGuard();
  global.M7RuntimeServer = RuntimeServer;
})(typeof window !== 'undefined' ? window : globalThis);
