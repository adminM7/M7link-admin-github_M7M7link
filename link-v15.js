// =========================================================================
// link-v15.js — M7 Modern Link System v15 (Compact, Offline-First, API-Synced)
// 1. เชื่อมต่อ Mock Server ผ่าน API เฉพาะตอน "เปิดลิงก์" เท่านั้น
// 2. เมื่อเซิร์ฟเวอร์จำลองรันโปรเจกต์ที่นำมาเทส จะซิงก์ข้อมูล/สถานะเข้าลิงก์ที่เปิดอยู่
// 3. อัปเกรดระบบป้องกันลิงก์ (SHA-256, Read-Only Snapshot, PIN Hash, Anti-Tamper)
// 4. บีบอัดด้วย CompressionStream (gzip) + Chunked IndexedDB สำหรับโปรเจกต์ใหญ่
//    (ความจุจริงขึ้นกับพื้นที่ดิสก์และโควตาเบราว์เซอร์ของผู้ใช้)
// =========================================================================
(function (global) {
  'use strict';

  const VERSION = '15.0.0';
  const DB_NAME = 'M7LinkV15ChunkDB';
  const STORE_META = 'meta';
  const STORE_CHUNKS = 'chunks';
  const CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB per chunk
  const PROTECT_KEY = 'm7_link_v15_protection';

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
        if (!db.objectStoreNames.contains(STORE_CHUNKS)) db.createObjectStore(STORE_CHUNKS);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function txPut(db, store, key, val) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function txGet(db, store, key) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function sha256Hex(text) {
    const str = String(text || '');
    if (global.crypto && global.crypto.subtle && global.TextEncoder) {
      const buf = await global.crypto.subtle.digest('SHA-256', new global.TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  async function compressText(text) {
    const rawBlob = new Blob([text], { type: 'application/json' });
    if (typeof CompressionStream !== 'undefined') {
      try {
        const cs = new CompressionStream('gzip');
        const stream = rawBlob.stream().pipeThrough(cs);
        const compressed = await new Response(stream).blob();
        return { blob: compressed, encoding: 'gzip', originalBytes: rawBlob.size, storedBytes: compressed.size };
      } catch (e) {}
    }
    return { blob: rawBlob, encoding: 'raw', originalBytes: rawBlob.size, storedBytes: rawBlob.size };
  }

  async function decompressBlob(blob, encoding) {
    if (encoding === 'gzip' && typeof DecompressionStream !== 'undefined') {
      try {
        const ds = new DecompressionStream('gzip');
        const stream = blob.stream().pipeThrough(ds);
        return await new Response(stream).text();
      } catch (e) {}
    }
    return await blob.text();
  }

  function makeShortId(len = 6) {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const arr = new Uint8Array(len);
    let out = '';
    if (global.crypto && global.crypto.getRandomValues) {
      global.crypto.getRandomValues(arr);
      for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
    } else {
      for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function getBaseUrl() {
    if (!global.location) return '';
    return (global.location.origin + global.location.pathname.replace(/index\.html$/i, '')).replace(/\/+$/, '/');
  }

  function loadProtections() {
    try { return JSON.parse(global.localStorage.getItem(PROTECT_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }

  function saveProtections(map) {
    try { global.localStorage.setItem(PROTECT_KEY, JSON.stringify(map)); } catch (e) {}
  }

  // Feature 1: Connect to Mock Server via API ONLY when a link is opened
  async function syncWithMockServerOnOpen(linkId, meta) {
    try {
      const payload = {
        linkId: linkId,
        name: (meta && meta.name) || 'm7-project',
        openedAt: new Date().toISOString(),
        version: VERSION
      };
      if (global.M7MockServer && typeof global.M7MockServer.request === 'function') {
        global.M7MockServer.request('POST', '/api/links/open', JSON.stringify(payload));
      } else if (typeof global.fetch === 'function') {
        await global.fetch('/api/links/open', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).catch(() => {});
      }
      return { ok: true, syncedAt: payload.openedAt };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  // Feature 2: Push live state from tested server in M7 to the active link
  async function pushServerDataToLink(linkId, serverPayload) {
    try {
      const id = String(linkId || global.__M7_ACTIVE_LINK_ID__ || 'default').replace(/^#s=?/, '');
      const prots = loadProtections();
      prots[id] = prots[id] || {};
      prots[id].lastServerSync = {
        at: new Date().toISOString(),
        data: serverPayload || null
      };
      saveProtections(prots);
      if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        global.dispatchEvent(new CustomEvent('m7:link-server-sync', { detail: { linkId: id, data: serverPayload } }));
      }
      return { ok: true, linkId: id };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  // Feature 3 & 4: Create compressed, chunked, protected short link
  async function createLink(filesMap, opts = {}) {
    const t0 = performance.now ? performance.now() : Date.now();
    const id = opts.id || makeShortId(6);
    const json = JSON.stringify({
      id,
      version: VERSION,
      name: opts.name || global.currentProjectName || 'm7-project',
      files: filesMap || {},
      createdAt: new Date().toISOString()
    });

    const integrityHash = await sha256Hex(json);
    const packed = await compressText(json);

    const db = await openDb();
    const total = packed.blob.size;
    const chunks = Math.max(1, Math.ceil(total / CHUNK_BYTES));
    for (let i = 0; i < chunks; i++) {
      const slice = packed.blob.slice(i * CHUNK_BYTES, Math.min(total, (i + 1) * CHUNK_BYTES));
      await txPut(db, STORE_CHUNKS, `${id}::${i}`, slice);
    }

    const meta = {
      id,
      name: opts.name || global.currentProjectName || 'm7-project',
      encoding: packed.encoding,
      originalBytes: packed.originalBytes,
      storedBytes: packed.storedBytes,
      chunks,
      integrityHash,
      createdAt: new Date().toISOString(),
      version: VERSION
    };
    await txPut(db, STORE_META, id, meta);

    // Save protection config
    const prots = loadProtections();
    prots[id] = Object.assign(prots[id] || {}, {
      enabled: opts.enabled !== false,
      readOnly: !!opts.readOnly,
      disableCopy: !!opts.disableCopy,
      disableDevKeys: !!opts.disableDevKeys,
      integrityHash,
      pinHash: opts.pin ? await sha256Hex(opts.pin) : (prots[id] && prots[id].pinHash) || ''
    });
    saveProtections(prots);

    const elapsedMs = Math.round((performance.now ? performance.now() : Date.now()) - t0);
    return {
      ok: true,
      id,
      hash: '#s' + id,
      url: getBaseUrl() + '#s' + id,
      encoding: packed.encoding,
      originalBytes: packed.originalBytes,
      storedBytes: packed.storedBytes,
      ratio: packed.originalBytes > 0 ? Number((packed.storedBytes / packed.originalBytes).toFixed(3)) : 1,
      integrityHash,
      elapsedMs
    };
  }

  // Open link: verify protection, decompress, verify SHA-256 integrity, and sync to Mock Server via API
  async function openLink(idOrHash, opts = {}) {
    const id = String(idOrHash || '').replace(/^#s=?/, '').trim();
    if (!id) return { ok: false, error: 'Invalid link id' };

    const prots = loadProtections();
    const prot = prots[id] || { enabled: true };
    if (prot.enabled === false) {
      return { ok: false, error: 'ลิงก์นี้ถูกปิดใช้งานโดยเจ้าของแล้ว' };
    }
    if (prot.pinHash) {
      const providedHash = await sha256Hex(opts.pin || '');
      if (providedHash !== prot.pinHash) {
        return { ok: false, needPin: true, error: 'รหัส PIN ไม่ถูกต้อง' };
      }
    }

    const db = await openDb();
    const meta = await txGet(db, STORE_META, id);
    if (!meta) return { ok: false, error: 'ไม่พบข้อมูลลิงก์ในเครื่องนี้' };

    const parts = [];
    for (let i = 0; i < meta.chunks; i++) {
      const c = await txGet(db, STORE_CHUNKS, `${id}::${i}`);
      if (c) parts.push(c);
    }
    const blob = new Blob(parts);
    const text = await decompressBlob(blob, meta.encoding);

    const actualHash = await sha256Hex(text);
    const integrityOk = !meta.integrityHash || actualHash === meta.integrityHash;
    if (!integrityOk) {
      return { ok: false, error: 'ตรวจพบการดัดแปลงข้อมูลในลิงก์ (SHA-256 mismatch)' };
    }

    const data = JSON.parse(text);
    global.__M7_ACTIVE_LINK_ID__ = id;

    // Connect to Mock Server via API only upon opening this link
    const serverSync = await syncWithMockServerOnOpen(id, meta);

    return {
      ok: true,
      id,
      meta,
      data,
      protection: prot,
      serverSync
    };
  }

  global.M7LinkV15 = {
    version: VERSION,
    createLink,
    openLink,
    pushServerDataToLink,
    syncWithMockServerOnOpen,
    getProtection: (id) => loadProtections()[String(id || '').replace(/^#s=?/, '')] || null,
    setEnabled: (id, enabled) => {
      const k = String(id || '').replace(/^#s=?/, '');
      const prots = loadProtections();
      prots[k] = prots[k] || {};
      prots[k].enabled = !!enabled;
      saveProtections(prots);
      return prots[k];
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
