// M7 Server-backed public links. Data is stored by the bundled Node server, not in browser IndexedDB.
(function (w) {
  'use strict';
  const KEY = 'm7_server_owner_key_session';
  function ownerKey() {
    let key = '';
    try { key = sessionStorage.getItem(KEY) || ''; } catch (_) {}
    if (!key) {
      key = (w.prompt && w.prompt('ใส่ M7 OWNER KEY จากหน้าต่าง Server Console (เก็บเป็นความลับ)') || '').trim();
      if (key) { try { sessionStorage.setItem(KEY, key); } catch (_) {} }
    }
    return key;
  }
  async function save(payload, meta) {
    const key = ownerKey();
    if (!key) throw new Error('ต้องใส่ M7 OWNER KEY ก่อนบันทึกลิงก์');
    const res = await fetch('./api/share', { method:'POST', headers:{'Content-Type':'application/json','x-m7-key':key}, body:JSON.stringify({payload, name:meta.name, expiryMode:meta.expiryMode, expiresAt:meta.expiresAt}) });
    const data = await res.json().catch(()=>({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Server save failed');
    return data;
  }
  async function open(id) {
    const res = await fetch('./api/share/' + encodeURIComponent(id), { cache:'no-store' });
    const data = await res.json().catch(()=>({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'เปิดลิงก์ไม่สำเร็จ');
    return data.record;
  }
  w.M7ServerShare = { save, open };
})(window);
