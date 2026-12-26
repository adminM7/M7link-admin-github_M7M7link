// m7-sw.js — M7 Offline Service Worker Runtime Server (Zero External Server)
const SW_VERSION = 'm7-sw-v21';
const DB_NAME = 'M7ServiceWorkerDB';
const STORE_NAME = 'kv';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbSet(key, val) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

async function handleApiRequest(request) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // Only handle local /api/* routes (never touch external origins)
  if (url.origin !== self.location.origin) return fetch(request);

  const state = (await dbGet('server_state')) || { collections: { items: [] }, routes: [], logs: [] };
  let body = null;
  if (method !== 'GET' && method !== 'HEAD') {
    try { body = await request.clone().json(); }
    catch (e) { try { body = await request.clone().text(); } catch (_) { body = null; } }
  }

  let status = 200;
  let payload = null;

  const custom = (state.routes || []).find(r => String(r.method || '').toUpperCase() === method && r.path === path);
  if (custom) {
    status = Number(custom.status || 200);
    payload = custom.response !== undefined ? custom.response : { ok: true, route: path };
  } else if (path === '/api/health' && method === 'GET') {
    payload = { ok: true, runtime: 'service-worker', version: SW_VERSION, timestamp: new Date().toISOString() };
  } else if (path.startsWith('/api/')) {
    const parts = path.replace(/^\/api\//, '').split('/').filter(Boolean);
    const colName = parts[0] || 'items';
    const recId = parts[1] || null;
    state.collections = state.collections || {};
    state.collections[colName] = state.collections[colName] || [];
    const col = state.collections[colName];

    if (method === 'GET') {
      payload = recId ? (col.find(x => String(x.id) === String(recId)) || { ok: false, error: 'Not found' }) : { ok: true, collection: colName, data: col };
      if (recId && payload.ok === false) status = 404;
    } else if (method === 'POST') {
      const rec = Object.assign({ id: 'rec_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString() }, (body && typeof body === 'object') ? body : { value: body });
      col.push(rec);
      status = 201;
      payload = { ok: true, data: rec };
    } else if (method === 'PUT' || method === 'PATCH') {
      const idx = col.findIndex(x => String(x.id) === String(recId));
      if (idx < 0) { status = 404; payload = { ok: false, error: 'Not found' }; }
      else {
        col[idx] = Object.assign({}, col[idx], (body && typeof body === 'object') ? body : { value: body }, { updatedAt: new Date().toISOString() });
        payload = { ok: true, data: col[idx] };
      }
    } else if (method === 'DELETE') {
      if (recId) state.collections[colName] = col.filter(x => String(x.id) !== String(recId));
      else state.collections[colName] = [];
      payload = { ok: true, deleted: true };
    } else {
      status = 405;
      payload = { ok: false, error: 'Method Not Allowed' };
    }
  } else {
    return fetch(request);
  }

  state.logs = [{ at: new Date().toISOString(), method, path, status, runtime: 'sw' }].concat(state.logs || []).slice(0, 200);
  await dbSet('server_state', state);

  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-M7-Runtime': 'service-worker' }
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    event.respondWith(handleApiRequest(event.request));
  }
});
